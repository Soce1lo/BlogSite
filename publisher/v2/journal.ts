import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { type Confirmation, type FrozenPlan, type JobView } from "./ports";
import { canonical, digest, ensure, type Target } from "../protocol";
import { type ResticConfig } from "./backup-restic";

export class Fault extends Error {
  constructor(readonly code: string) { super(code); }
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
  siteId: string; target: Target; mode: "rehearsal" | "trial" | "production";
  enabled: boolean; sourceCommit: string; remote?: string;
  backup?: Omit<ResticConfig, "password">;
};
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
  replaces?: string;
};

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
      "CREATE TABLE IF NOT EXISTS builds(plan TEXT PRIMARY KEY, pid INTEGER NOT NULL);",
    );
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
  site() { return this.get<Site>("SELECT data FROM settings WHERE name=?", "site"); }
  configure(site: Site) {
    this.transaction(() => {
      const old = this.site();
      if (old) requireState(digest([old.target, old.siteId, old.mode, old.remote]) ===
        digest([site.target, site.siteId, site.mode, site.remote]), "TARGET_MISMATCH");
      if (old?.backup) {
        const oldLocation = old.backup.location;
        const next = site.backup?.location;
        requireState(next && digest({ ...oldLocation, identityFile: null }) ===
          digest({ ...next, identityFile: null }), "BACKUP_CONFLICT");
      }
      this.set("site", site);
    });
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
      const row = this.db.prepare("SELECT pid FROM builds WHERE plan=?").get(id);
      if (row) requireState(!alive(Number(row.pid)), "BUILD_BUSY");
      this.db.prepare("INSERT OR REPLACE INTO builds VALUES(?,?)").run(id, process.pid);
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
    requireState(!this.get("SELECT data FROM jobs WHERE plan=?", confirmation.planId), "PLAN_ALREADY_ACCEPTED");
    requireState(!this.db.prepare("SELECT 1 FROM backups WHERE req=?").get(confirmation.requestId), "REQUEST_CONFLICT");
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
  accept(job: Job) {
    return this.transaction(() => {
      const existing = this.duplicate(job.confirmation, job.clientId);
      if (existing) return { job: existing, fresh: false };
      ensure(this.base().releaseId === job.view.baseRelease, "BASE_MISMATCH");
      const prior = this.held();
      if (prior) {
        const draft = this.draft(job.view.planId);
        requireState(draft.plan.intent === "recovery" && !alive(prior.worker) &&
          prior.view.pushState === "confirmed" && prior.view.outcome === "needsAttention" &&
          prior.commit === job.expectedHead, "TARGET_BUSY");
        job.replaces = prior.view.requestId;
        this.save(prior, false);
      }
      this.insert(job, true);
      return { job, fresh: true };
    });
  }
  private save(job: Job, held: boolean) {
    job.view.revision++;
    if (job.view.receipt) job.view.receipt.revision = job.view.revision;
    this.db.prepare("UPDATE jobs SET commit_id=?,held=?,data=? WHERE req=?").run(
      job.commit ?? null, held ? 1 : null, canonical(job), job.view.requestId);
    this.event(job);
    return job;
  }
  claim(req: string, action: "release" | "verify") {
    return this.transaction(() => {
      const job = this.find({ requestId: req });
      requireState(job && !job.superseded && !alive(job.worker), "TARGET_BUSY");
      if (!job.view.receipt) requireState(this.held()?.view.requestId === req, "TASK_CLOSED");
      if (action === "release") {
        requireState(job.view.stage === "accepted" && job.view.outcome === "running" && !job.worker, "PLAN_ALREADY_ACCEPTED");
      } else requireState(!alive(job.launcher), "TARGET_BUSY");
      delete job.launcher;
      job.worker = process.pid;
      return this.save(job, !job.view.receipt && this.held()?.view.requestId === req);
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
      this.save(job, hold);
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
      requireState(!this.find({ requestId }) && (!row || row.release_id === releaseId), "REQUEST_CONFLICT");
      if (!row) this.db.prepare("INSERT INTO backups VALUES(?,?)").run(requestId, releaseId);
    });
  }
}

export function alive(pid?: number) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ESRCH"; }
}
