import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { isPathInside } from "../../scripts/utils/path";
import { outsideLibrary } from "../files";
import { buildPreview } from "../preview";
import { ensure } from "../protocol";
import { initialize, plan } from "../workspace";
import { BackupError, createBackup, planBackupRetention, type ResticConfig, type RetentionRelease } from "./backup";
import { requireBackup, validateResticConfig } from "./backup-restic";
import { requireState, type Journal, type Site } from "./journal";
import { readPrivateFile, type CredentialStore } from "./private-store";
import { inspectRecoveryPackage, prepareRecoveryPackage, verifyRecoveryPackage } from "./recovery";

type Values = Record<string, string | undefined>;
type BackupContext = { site: Site; directory: string; journal: Journal; credentials: CredentialStore };

const gitId = /^[a-f0-9]{40}$/u;
const sha = /^[a-f0-9]{64}$/u;
const siteId = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/u;

function args(values: Values, required: string[], optional: string[] = []) {
  requireBackup(
    required.every((key) => typeof values[key] === "string" && values[key]!.length > 0) &&
      Object.entries(values).every(([key, value]) => value === undefined || required.includes(key) || optional.includes(key)),
    "BACKUP_CONFLICT",
  );
}

function exact(value: unknown, required: string[], optional: string[] = []): Record<string, unknown> {
  requireBackup(value && typeof value === "object" && !Array.isArray(value), "BACKUP_CONFIG");
  const object = value as Record<string, unknown>;
  requireBackup(
    required.every((key) => Object.hasOwn(object, key)) &&
      Object.keys(object).every((key) => required.includes(key) || optional.includes(key)),
    "BACKUP_CONFIG",
  );
  return object;
}

async function isolatedLocalRepo(directory: string) {
  const roots = await Promise.all([tmpdir(), "/tmp"].map((root) => realpath(root)));
  return roots.some((root) => directory !== root && isPathInside(root, directory) &&
    /^blogsite-[a-zA-Z0-9_.-]+\//u.test(path.relative(root, directory)));
}

async function loadConfig(filename: string, mode: Site["mode"]) {
  try {
    const selected = path.resolve(filename);
    await outsideLibrary(path.dirname(selected));
    const text = await readPrivateFile(selected);
    requireBackup(text, "BACKUP_CONFIG");
    const input = exact(JSON.parse(text), ["location"], ["executable"]);
    const raw = input.location as Record<string, unknown> | null;
    if (raw?.kind === "local") {
      const location = exact(raw, ["kind", "path"]);
      requireBackup(
        mode === "rehearsal" && typeof location.path === "string" &&
          (input.executable === undefined || (typeof input.executable === "string" && path.isAbsolute(input.executable))),
        "BACKUP_CONFIG",
      );
      const config = await validateResticConfig({
        executable: input.executable as string | undefined,
        location: { kind: "local", path: location.path },
      });
      requireBackup(config.location.kind === "local" && await isolatedLocalRepo(config.location.path), "BACKUP_CONFIG");
      return config;
    }

    const remote = exact(raw, ["kind", "profile", "host", "username", "hostKey", "identityFile", "repositoryPath"], ["port"]);
    requireBackup(
      mode !== "rehearsal" && remote.kind === "sftp" && remote.profile === mode && input.executable === undefined &&
        [remote.host, remote.username, remote.hostKey, remote.identityFile, remote.repositoryPath]
          .every((value) => typeof value === "string") &&
        (remote.port === undefined || typeof remote.port === "number"),
      "BACKUP_CONFIG",
    );
    return await validateResticConfig({ location: remote as ResticConfig["location"] });
  } catch {
    throw new BackupError("BACKUP_CONFIG");
  }
}

export function backupForSite({ site, directory, credentials }: Pick<BackupContext, "site" | "directory" | "credentials">) {
  const settings = site.backup;
  requireBackup(settings, "BACKUP_CONFIG");
  requireBackup(
    settings.location.kind === "local"
      ? site.mode === "rehearsal"
      : site.mode === settings.location.profile,
    "BACKUP_CONFIG",
  );
  return createBackup({
    ...settings,
    password: async () => {
      const value = await credentials.get(backupAccount(site));
      requireBackup(value, "BACKUP_CONFIG");
      return value;
    },
  }, path.join(directory, "backup-state"), site);
}

export const backupAccount = (site: Pick<Site, "mode" | "siteId">) => "backup:" + site.mode + ":" + site.siteId;

function policy(site: Site) {
  return {
    policy: site.backup ? "automatic" : "local-only",
    configured: !!(site.backup ?? site.pausedBackup),
    deliveryEnabled: site.enabled, siteId: site.siteId, mode: site.mode,
  };
}

export async function backupCommand(action: string, values: Values, context: BackupContext) {
  const { site, journal } = context;
  if (action === "policy") {
    args(values, []);
    return policy(journal.site() ?? site);
  }
  if (action === "enable" || action === "disable") {
    args(values, ["repository", "base-url"]);
    requireState(values.repository === site.target.repository && values["base-url"] === site.target.baseUrl,
      "TARGET_MISMATCH");
    const current = await journal.setBackupEnabled(action === "enable", async active => {
      // A previous installer or an interrupted retry may have left a transfer
      // in progress even though the published receipt already says "saved".
      const backup = backupForSite({ ...context, site: active });
      for (const job of journal.releases()) {
        const transfer = await backup.status(active.siteId, job.view.receipt!.releaseId);
        requireState(transfer?.state !== "pending", "BACKUP_BUSY");
      }
    });
    return policy(current);
  }
  if (action === "configure") {
    args(values, ["config"]);
    requireState(!site.pausedBackup, "BACKUP_DISABLED");
    const backup = await loadConfig(values.config!, site.mode);
    journal.configure({ ...site, backup });
    return { state: "configured", siteId: site.siteId, mode: site.mode };
  }
  if (action === "status") {
    args(values, ["release"]);
    const releaseId = values.release!;
    requireBackup(gitId.test(releaseId), "BACKUP_CONFLICT");
    const job = journal.find({ releaseId });
    requireBackup(job?.view.receipt, "BACKUP_MISSING");
    // Status is a local read, including transfers made before the policy changed.
    const config = site.backup ?? site.pausedBackup;
    const transfer = config ? await backupForSite({ ...context, site: { ...site, backup: config } })
      .status(site.siteId, releaseId) : null;
    return { releaseId, local: job.view.backup.local, ecs: job.view.backup.ecs, transfer };
  }

  if (action === "retention" && !site.backup && !site.pausedBackup) {
    return remoteCommand(action, values, context);
  }
  return journal.useBackup(current => remoteCommand(action, values, { ...context, site: current }));
}

async function remoteCommand(action: string, values: Values, context: BackupContext) {
  const { site, journal } = context;
  if (action === "retention") {
    args(values, [], ["important"]);
    const named = values.important?.split(",") ?? [];
    requireBackup(named.every((releaseId) => gitId.test(releaseId)), "BACKUP_CONFLICT");
    const jobs = journal.releases().sort((a, b) => Date.parse(a.view.receipt!.verifiedAt) - Date.parse(b.view.receipt!.verifiedAt));
    const needed = new Set(named);
    if (jobs.length) {
      needed.add(jobs[0].view.receipt!.releaseId);
      const current = journal.base().releaseId;
      if (jobs.some((job) => job.view.receipt!.releaseId === current)) needed.add(current);
    }
    const backup = site.backup ? backupForSite(context) : undefined;
    const remote = backup ? await backup.list(site.siteId) : [];
    const releases: RetentionRelease[] = [];
    for (const job of jobs) {
      const { releaseId, verifiedAt } = job.view.receipt!;
      const recorded = job.view.backup.ecs;
      const transfer = recorded === "saved" ? await backup?.status(site.siteId, releaseId) : undefined;
      const hasVerifiedBackup = transfer?.state === "saved" && remote.some((snapshot) =>
        snapshot.snapshotId === transfer.snapshotId &&
        snapshot.releaseId === releaseId && snapshot.recoveryDigest === job.recoveryDigest
      );
      const status = hasVerifiedBackup ? "saved" : recorded === "saved" ? "failed" : recorded;
      releases.push({ releaseId, verifiedAt, backup: status });
    }
    return planBackupRetention({
      important: Array.from(needed),
      releases,
    });
  }

  const backup = backupForSite(context);
  switch (action) {
    case "list":
      args(values, []);
      return { snapshots: await backup.list(site.siteId) };
    case "verify":
      args(values, ["snapshot"], ["digest"]);
      return backup.verify(site.siteId, values.snapshot!, values.digest);
    case "check":
      args(values, []);
      return backup.check();
    case "export":
      args(values, ["snapshot", "out"], ["digest"]);
      return backup.export(site.siteId, values.snapshot!, values.out!, values.digest);
    default:
      throw new BackupError("BACKUP_CONFLICT");
  }
}

async function rescue(values: Values, stdin: AsyncIterable<Buffer>) {
  args(values, ["config", "site", "mode", "snapshot", "digest", "out"]);
  const { mode, snapshot, digest, config, site, out } = values;
  requireBackup(
    (mode === "production" || mode === "trial" || mode === "rehearsal") &&
      siteId.test(site!) && sha.test(snapshot!) && sha.test(digest!),
    "BACKUP_CONFLICT",
  );
  const settings = await loadConfig(config!, mode);

  const input = Buffer.alloc(8192);
  let length = 0;
  let password: string;
  try {
    for await (const chunk of stdin) {
      requireBackup(length + chunk.byteLength <= input.length, "BACKUP_CONFIG");
      length += chunk.copy(input, length);
      chunk.fill(0);
    }
    password = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
      .decode(input.subarray(0, length)).replace(/\r?\n$/u, "");
  } catch {
    throw new BackupError("BACKUP_CONFIG");
  } finally {
    input.fill(0);
  }
  requireBackup(password.length >= 12 && !/[\0\r\n]/u.test(password), "BACKUP_CONFIG");
  try {
    return await createBackup({ ...settings, password: async () => password }).export(site!, snapshot!, out!, digest!);
  } finally {
    password = "";
  }
}

async function rehearse(directory: string, archive: Awaited<ReturnType<typeof verifyRecoveryPackage>>) {
  await outsideLibrary(tmpdir());
  const temporary = await mkdtemp(path.join(tmpdir(), "blogsite-rebuild-"));
  try {
    const state = path.join(temporary, "state");
    const source = { dir: path.join(directory, "content"), sha256: archive.files["content/snapshot.json"] };
    const baseline = await initialize(state, source);
    const draft = await plan(state);
    const { snapshotDigest, releaseId, artifactDigest } = archive.receipt;
    ensure(baseline.origin === "import" && draft.intent === "site" && draft.baseRelease === releaseId &&
      draft.baseDigest === snapshotDigest && draft.candidateDigest === snapshotDigest, "BASE_MISMATCH");
    const { result } = await buildPreview(state, draft.planId, draft.inputDigest);
    ensure(result.artifactDigest === artifactDigest, "SOURCE_CHANGED");
    return { rebuilt: true, onlineVerified: false, externalEffects: false,
      staticFiles: Object.keys(archive.artifact.hashes).length, directories: baseline.directories.length,
      unlisted: baseline.pages.filter(page => page.visibility === "unlisted").length };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export async function recoveryCommand(action: string, values: Values, stdin: AsyncIterable<Buffer> = process.stdin) {
  if (action === "rescue") return rescue(values, stdin);
  if (action === "inspect") args(values, ["from"]);
  else if (action === "prepare") args(values, ["from", "out", "digest"]);
  else if (action === "verify") args(values, ["from", "digest"]);
  else if (action === "rehearse") {
    args(values, ["from", "digest", "release"]);
    requireBackup(gitId.test(values.release!), "BACKUP_CONFLICT");
  } else throw new BackupError("BACKUP_CONFLICT");
  if (values.digest !== undefined) requireBackup(sha.test(values.digest), "BACKUP_CONFLICT");

  const from = values.from!;
  const recovered = action === "inspect"
    ? await inspectRecoveryPackage(from)
    : action === "prepare"
      ? await prepareRecoveryPackage(from, values.out!, values.digest!)
      : await verifyRecoveryPackage(from, values.digest!);
  const { receipt, evidence } = recovered;
  if (action === "rehearse") requireBackup(receipt.releaseId === values.release, "BACKUP_CONFLICT");
  return {
    ...(action === "rehearse" ? await rehearse(from, recovered) : {}),
    packageVersion: recovered.packageVersion,
    recoveryDigest: recovered.recoveryDigest,
    releaseId: receipt.releaseId,
    siteId: receipt.siteId,
    snapshotDigest: receipt.snapshotDigest,
    artifactDigest: receipt.artifactDigest,
    verifiedAt: receipt.verifiedAt,
    rehearsal: evidence.warnings.includes("REHEARSAL_ONLY"),
    pages: recovered.pageCount,
    files: Object.keys(recovered.files).length,
  };
}
