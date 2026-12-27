import { randomUUID } from "node:crypto";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { execFileSync } from "node:child_process";
import { type Confirmation, type FrozenPlan, type JobView } from "./ports";
import { canonical, digest, ensure, type Target } from "../protocol";
import { type ResticConfig } from "./backup-restic";

export class Fault extends Error {
  constructor(readonly code: string) { super(code); }
}

export class Refused extends Fault {
  readonly rejection;
  constructor(code: string, approval: Confirmation) {
    super(code);
    const { requestId, planId, inputDigest, artifactDigest } = approval;
    this.rejection = { accepted: false, requestId, planId, inputDigest, artifactDigest };
  }
}

export function checkTime(confirmation: Confirmation, expiresAt: string) {
  const now = Date.now();
  const expiry = Date.parse(expiresAt);
  const instant = Date.parse(confirmation.confirmedAt);
  requireState(now < expiry, "PLAN_EXPIRED");
  requireState(instant >= expiry - 2 * 60 * 60_000 && instant <= now && now - instant <= 5 * 60_000,
    "CONFIRMATION_EXPIRED");
}
export function requireState(condition: unknown, code: string): asserts condition {
  if (!condition) throw new Fault(code);
}
export function safeCode(err: unknown) {
  const code = (err as {code?: string})?.code;
  return typeof code === "string" && (code === "UNAUTHORIZED" ||
    /^[A-Z][A-Z0-9]*_[A-Z0-9_]+$/u.test(code) && !code.startsWith("ERR_"))
    ? code : "IO_ERROR";
}

export type Site = {
  siteId: string; target: Target; mode: "rehearsal" | "production";
  enabled: boolean; sourceCommit: string; remote?: string;
  credentialFormat?: 1;
  backup?: Omit<ResticConfig, "password">;
  // Kept outside the active configuration. Earlier installers must also see no upload target.
  pausedBackup?: Omit<ResticConfig, "password">;
};
export function isSiteMode(value: unknown): value is Site["mode"] {
  return value === "production" || value === "rehearsal";
}

export type Base = {
  releaseId: string; artifactDigest: string; snapshotDigest: string;
  recoveryDigest?: string; builderDigest: string;
};
export type Draft = {
  clientId: string; plan: FrozenPlan; rawInput: string; artifactDigest?: string;
  builder: { sourceCommit: string; nodeVersion: string; quartzVersion: string; publisherVersion: string };
};
export type Job = {
  view: JobView; confirmation: Confirmation; clientId: string;
  commit?: string; expectedHead: string; sourceCommit: string;
  recoveryDigest?: string; worker?: number; launcher?: number; superseded?: boolean;
  replaces?: string; ownerStarted?: number;
};

// A read can already have exposed the interrupted state at N + 1. Reclaiming
// or reconciling that task must publish a different, strictly newer revision.
export function visibleRevision(job: Job) {
  const { view, worker, launcher, ownerStarted } = job;
  return view.outcome === "running" && !alive(worker ?? launcher, ownerStarted)
    ? view.revision + 1 : view.revision;
}

function decode<T>(value: unknown) {
  return value && typeof value === "object" && "data" in value
    ? JSON.parse(String(value.data)) as T : undefined;
}

// All connections use the same data directory for the configured site. No
// network or file work occurs inside an IMMEDIATE transaction.
export class Journal {
  private db: DatabaseSync;
  constructor(filename: string) {
    const db = this.db = new DatabaseSync(filename);
    db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;");
    db.exec(
      "CREATE TABLE IF NOT EXISTS settings(name TEXT PRIMARY KEY, data TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS drafts(id TEXT PRIMARY KEY, data TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS jobs(req TEXT PRIMARY KEY, id TEXT UNIQUE NOT NULL, plan TEXT UNIQUE NOT NULL," +
      " commit_id TEXT UNIQUE, held INTEGER UNIQUE, data TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS events(seq INTEGER PRIMARY KEY, req TEXT, data TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS backups(req TEXT PRIMARY KEY, release_id TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS backup_leases(id TEXT PRIMARY KEY, pid INTEGER NOT NULL, started INTEGER NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS rejected(req TEXT PRIMARY KEY, approval TEXT NOT NULL, code TEXT NOT NULL);" +
      "CREATE TABLE IF NOT EXISTS builds(plan TEXT PRIMARY KEY, pid INTEGER NOT NULL, started INTEGER);",
    );
    if (!db.prepare("PRAGMA table_info(builds)").all().some(row => row.name === "started")) {
      this.transaction(() => {
        if (!db.prepare("PRAGMA table_info(builds)").all().some(row => row.name === "started")) {
          db.exec("ALTER TABLE builds ADD COLUMN started INTEGER");
        }
      });
    }
  }
  close() { this.db.close(); }
  private transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      this.db.exec("COMMIT");
      return result;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  private get<T>(query: string, param: SQLInputValue) {
    return decode<T>(this.db.prepare(query).get(param));
  }
  private set(name: string, value: unknown) {
    this.db.prepare("INSERT OR REPLACE INTO settings VALUES (?,?)").run(name, canonical(value));
  }
  site(): Site | undefined {
    const saved = this.get<Site & { githubIdentity?: unknown }>("SELECT data FROM settings WHERE name=?", "site");
    if (!saved) return;
    requireState(isSiteMode(saved.mode), "TARGET_MISMATCH");
    // The previous installation could have an active write grant even when
    // it had no explicit provider field. Neither legacy choice transfers.
    const { githubIdentity: legacy, ...site } = saved;
    requireState(!(site.backup && site.pausedBackup), "BACKUP_CONFLICT");
    if (site.mode === "production" && (legacy !== undefined || site.credentialFormat !== 1)) {
      return { ...site, credentialFormat: 1, enabled: false };
    }
    return site;
  }
  configure(site: Site) {
    requireState(isSiteMode(site.mode), "TARGET_MISMATCH");
    this.transaction(() => {
      const old = this.site();
      if (old) requireState(digest([old.target, old.siteId, old.mode, old.remote]) ===
        digest([site.target, site.siteId, site.mode, site.remote]), "TARGET_MISMATCH");
      requireState(!Object.hasOwn(site, "githubIdentity") &&
        (site.mode === "rehearsal" || site.credentialFormat === 1), "UNAUTHORIZED");
      // Only the targeted maintenance operation may change a suspended binding.
      requireState(!site.pausedBackup || !site.backup, "BACKUP_CONFLICT");
      requireState(digest(old?.pausedBackup ?? null) === digest(site.pausedBackup ?? null), "BACKUP_CONFLICT");
      if (site.backup && !old?.backup) this.requireBackupIdle(false);
      if (old?.backup) {
        const oldLocation = old.backup.location;
        const next = site.backup?.location;
        requireState(next && digest({ ...oldLocation, identityFile: null }) ===
          digest({ ...next, identityFile: null }), "BACKUP_CONFLICT");
      }
      this.set("site", site);
    });
  }
  private requireBackupIdle(automatic: boolean) {
    requireState(!this.held() && !this.db.prepare("SELECT pid,started FROM builds").all()
      .some(row => alive(Number(row.pid), Number(row.started))), "TARGET_BUSY");
    // Promotion drops the publishing lock before the automatic transfer starts.
    for (const job of this.releases()) {
      requireState(!alive(job.worker, job.ownerStarted), "TARGET_BUSY");
      requireState(!automatic || job.view.backup.ecs !== "pending", "BACKUP_BUSY");
    }
    for (const row of this.db.prepare("SELECT id,pid,started FROM backup_leases").all()) {
      requireState(!alive(Number(row.pid), Number(row.started)), "BACKUP_BUSY");
      this.db.prepare("DELETE FROM backup_leases WHERE id=?").run(row.id);
    }
  }
  private lastBackupLease() {
    return this.get<string>("SELECT data FROM settings WHERE name=?", "lastBackupLease");
  }
  async setBackupEnabled(enabled: boolean, inspectTransfers: (site: Site) => Promise<void>): Promise<Site> {
    const site = this.site();
    requireState(site, "BASE_MISSING");
    if (!!site.backup === enabled) return site;
    const { backup, pausedBackup, ...rest } = site;
    const config = backup ?? pausedBackup;
    requireState(config, "BACKUP_CONFIG");
    // Filesystem work stays outside SQLite. Reject a scan if another transfer
    // started after the idle check, even if it exited before we commit.
    const marker = this.transaction(() => {
      this.requireBackupIdle(!!backup);
      return this.lastBackupLease();
    });
    if (backup) await inspectTransfers(site);
    return this.transaction(() => {
      requireState(digest(this.site()) === digest(site), "BACKUP_CONFLICT");
      requireState(this.lastBackupLease() === marker, "BACKUP_BUSY");
      this.requireBackupIdle(!!backup);
      const next = enabled ? { ...rest, backup: config } : { ...rest, pausedBackup: config };
      this.set("site", next);
      return next;
    });
  }
  async useBackup<T>(work: (site: Site) => Promise<T>): Promise<T> {
    const id = randomUUID();
    const current = this.transaction(() => {
      const site = this.site();
      requireState(site?.backup, site?.pausedBackup ? "BACKUP_DISABLED" : "BACKUP_CONFIG");
      this.db.prepare("INSERT INTO backup_leases VALUES(?,?,?)").run(id, process.pid, thisProcessStarted);
      this.set("lastBackupLease", id);
      return site;
    });
    try { return await work(current); }
    finally { this.db.prepare("DELETE FROM backup_leases WHERE id=?").run(id); }
  }
  approveBuilder(base: Base, builderDigest: string) {
    this.transaction(() => {
      requireState(!this.held() && digest(this.base()) === digest(base), "BASE_MISMATCH");
      this.set("base", { ...base, builderDigest });
    });
  }
  base() {
    const base = this.get<Base>("SELECT data FROM settings WHERE name=?", "base");
    ensure(base && /^[0-9a-f]{40}$/u.test(base.releaseId), "BASE_MISSING");
    return base;
  }
  adopt(base: Base, restored?: Job, site?: Site) {
    if (site) requireState(isSiteMode(site.mode), "TARGET_MISMATCH");
    this.transaction(() => {
      requireState(!this.get("SELECT data FROM settings WHERE name=?", "base"), "BASE_MISMATCH");
      if (site) this.set("site", site);
      if (restored) this.insert(restored, false);
      this.set("base", base);
    });
  }
  draft(id: string) {
    const draft = this.get<Draft>("SELECT data FROM drafts WHERE id=?", id);
    ensure(draft && draft.plan.planId === id, "SOURCE_CHANGED");
    const { inputDigest, ...fields } = draft.plan;
    ensure(inputDigest === digest(fields), "SOURCE_CHANGED");
    return draft;
  }
  add(draft: Draft) {
    this.db.prepare("INSERT INTO drafts VALUES(?,?)").run(draft.plan.planId, canonical(draft));
  }
  async build<T>(id: string, fn: () => Promise<T>) {
    this.transaction(() => {
      const row = this.db.prepare("SELECT pid,started FROM builds WHERE plan=?").get(id);
      if (row) requireState(!alive(Number(row.pid), Number(row.started)), "BUILD_BUSY");
      this.db.prepare("INSERT OR REPLACE INTO builds VALUES(?,?,?)").run(id, process.pid, thisProcessStarted);
    });
    try { return await fn(); }
    finally { this.db.prepare("DELETE FROM builds WHERE plan=? AND pid=?").run(id, process.pid); }
  }
  freeze(id: string, artifactDigest: string) {
    this.transaction(() => {
      const draft = this.draft(id);
      ensure(!draft.artifactDigest || draft.artifactDigest === artifactDigest, "SOURCE_CHANGED");
      draft.artifactDigest = artifactDigest;
      this.db.prepare("UPDATE drafts SET data=? WHERE id=?").run(canonical(draft), id);
    });
  }
  find(which: { requestId?: string; jobId?: string; releaseId?: string }) {
    if (which.requestId) return this.get<Job>("SELECT data FROM jobs WHERE req=?", which.requestId);
    if (which.jobId) return this.get<Job>("SELECT data FROM jobs WHERE id=?", which.jobId);
    if (which.releaseId) return this.get<Job>("SELECT data FROM jobs WHERE commit_id=?", which.releaseId);
  }
  held() { return decode<Job>(this.db.prepare("SELECT data FROM jobs WHERE held=1").get()); }
  releases() {
    return this.db.prepare("SELECT data FROM jobs WHERE commit_id IS NOT NULL").all()
      .map(row => decode<Job>(row)!).filter(job => !!job.view.receipt);
  }
  duplicate(confirmation: Confirmation, clientId: string) {
    const other = this.find(confirmation);
    if (other) {
      requireState(other.clientId === clientId && digest(other.confirmation) === digest(confirmation), "REQUEST_CONFLICT");
      return other;
    }
    const refused = this.db.prepare("SELECT approval,code FROM rejected WHERE req=?").get(confirmation.requestId);
    if (refused) {
      requireState(refused.approval === digest([clientId, confirmation]), "REQUEST_CONFLICT");
      throw new Refused(String(refused.code), confirmation);
    }
    requireState(!this.get("SELECT data FROM jobs WHERE plan=?", confirmation.planId), "PLAN_ALREADY_ACCEPTED");
    requireState(!this.db.prepare("SELECT 1 FROM backups WHERE req=?").get(confirmation.requestId), "REQUEST_CONFLICT");
  }
  // A typed refusal is only safe once a concurrent or delayed call with
  // the same request ID cannot start a job, even after a process restart.
  refuse(confirmation: Confirmation, clientId: string, code: string) {
    return this.transaction(() => {
      const job = this.duplicate(confirmation, clientId);
      if (job) return job;
      this.db.prepare("INSERT INTO rejected VALUES(?,?,?)")
        .run(confirmation.requestId, digest([clientId, confirmation]), code);
    });
  }
  private insert(job: Job, held: boolean) {
    this.db.prepare("INSERT INTO jobs VALUES(?,?,?,?,?,?)").run(
      job.view.requestId, job.view.jobId, job.view.planId, job.commit ?? null,
      held ? 1 : null, canonical(job));
    this.event(job);
  }
  private event(job: Job) {
    this.db.prepare("INSERT INTO events(req,data) VALUES(?,?)").run(job.view.requestId, canonical(job.view));
  }
  accept(proposal: Omit<Job, "view"> & { view: Omit<JobView, "backup"> }, expiresAt: string) {
    return this.transaction(() => {
      const existing = this.duplicate(proposal.confirmation, proposal.clientId);
      if (existing) return { job: existing, fresh: false };
      checkTime(proposal.confirmation, expiresAt);
      const site = this.site();
      requireState(site?.enabled, "DELIVERY_DISABLED");
      // Preflight can outlive a policy change. Freeze the policy at acceptance.
      const job: Job = { ...proposal, view: { ...proposal.view,
        backup: { local: "pending", ecs: site.backup ? "pending" : "notConfigured" } } };
      ensure(this.base().releaseId === job.view.baseRelease, "BASE_MISMATCH");
      const prior = this.held();
      if (prior) {
        const draft = this.draft(job.view.planId);
        requireState(draft.plan.intent === "recovery" && !alive(prior.worker, prior.ownerStarted) &&
          prior.view.pushState === "confirmed" && prior.view.outcome === "needsAttention" &&
          prior.commit === job.expectedHead, "TARGET_BUSY");
        job.replaces = prior.view.requestId;
        this.save(prior, false);
      }
      if (job.launcher === process.pid) job.ownerStarted = thisProcessStarted;
      this.insert(job, true);
      return { job, fresh: true };
    });
  }
  private save(job: Job, held: boolean, after = job.view.revision) {
    job.view.revision = after + 1;
    if (job.view.receipt) job.view.receipt.revision = job.view.revision;
    this.db.prepare("UPDATE jobs SET commit_id=?,held=?,data=? WHERE req=?").run(
      job.commit ?? null, held ? 1 : null, canonical(job), job.view.requestId);
    this.event(job);
    return job;
  }
  claim(req: string, action: "release" | "verify") {
    return this.transaction(() => {
      const job = this.find({ requestId: req });
      requireState(job && !job.superseded && !alive(job.worker, job.ownerStarted), "TARGET_BUSY");
      if (!job.view.receipt) requireState(this.held()?.view.requestId === req, "TASK_CLOSED");
      if (action === "release") {
        requireState(job.view.stage === "accepted" && job.view.outcome === "running" && !job.worker, "PLAN_ALREADY_ACCEPTED");
      } else requireState(!alive(job.launcher, job.ownerStarted), "TARGET_BUSY");
      const priorRevision = visibleRevision(job);
      delete job.launcher;
      job.worker = process.pid;
      job.ownerStarted = thisProcessStarted;
      return this.save(job, !job.view.receipt && this.held()?.view.requestId === req, priorRevision);
    });
  }
  update(job: Job, hold: boolean, promote?: Base) {
    this.transaction(() => {
      const current = this.find(job.view);
      requireState(current && !current.superseded && current.view.revision === job.view.revision, "TASK_CHANGED");
      if (promote) {
        ensure(this.base().releaseId === job.view.baseRelease && this.held()?.view.jobId === job.view.jobId,
          "BASE_MISMATCH");
        this.set("base", promote);
      }
      this.save(job, hold, visibleRevision(current));
      if (job.replaces && (job.view.pushState === "confirmed" || !hold)) {
        const previous = this.find({ requestId: job.replaces });
        requireState(previous, "TASK_CHANGED");
        if (!previous.superseded) {
          if (job.view.pushState === "confirmed") {
            previous.superseded = true;
            previous.view.allowedActions = ["status"];
          }
          this.save(previous, !previous.superseded);
        }
      }
    });
  }
  bindBackup(requestId: string, releaseId: string) {
    this.transaction(() => {
      const row = this.db.prepare("SELECT release_id FROM backups WHERE req=?").get(requestId);
      requireState(!this.find({ requestId }) && !this.db.prepare("SELECT 1 FROM rejected WHERE req=?").get(requestId) &&
        (!row || row.release_id === releaseId), "REQUEST_CONFLICT");
      if (!row) this.db.prepare("INSERT INTO backups VALUES(?,?)").run(requestId, releaseId);
    });
  }
}

const thisProcessStarted = Math.round(Date.now() - process.uptime() * 1000);

export function alive(pid?: number, started?: number) {
  if (!pid) return false;
  try { process.kill(pid, 0); }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
  if (!started) return true;
  // A reused PID is not an owner. Only query the stored PID's start time.
  // Keep the lock on older records or if the host refuses to supply evidence.
  if (pid === process.pid) return thisProcessStarted <= started + 2000;
  try {
    const text = execFileSync("/bin/ps", ["-p", String(pid), "-o", "lstart="], {
      env: { LC_ALL: "C", TZ: "UTC" }, encoding: "utf8", timeout: 1000, stdio: ["ignore", "pipe", "ignore"],
    });
    const actual = Date.parse(text.trim() + " UTC");
    return !Number.isFinite(actual) || actual <= started + 2000;
  } catch { return true; }
}
