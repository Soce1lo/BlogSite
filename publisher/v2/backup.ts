import { lstat, mkdir, mkdtemp, readdir, realpath, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { isPathInside } from "../../scripts/utils/path";
import { file, outsideLibrary, writeJson } from "../files";
import { canonical, type Target } from "../protocol";
import { productionTarget, trialTarget } from "../site/engagement";
import { targetMatches } from "./delivery-artifact";
import { lockedBackup } from "./backup-lock";
import { BackupError, requireBackup, restic, type ResticConfig } from "./backup-restic";
import { prepareRecoveryPackage, verifyRecoveryPackage } from "./recovery";

export { BackupError, type ResticConfig } from "./backup-restic";

const gitId = /^[a-f0-9]{40}$/u;
const sha = /^[a-f0-9]{64}$/u;
const id = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/u;
const product = "blogsite-recovery-v1";
const remoteHost = "blogsite-publisher";
const maxTreeFile = 64 * 1024 * 1024;

export interface BackupInput {
  siteId: string;
  releaseId: string;
  requestId: string;
  recoveryDir: string;
  recoveryDigest: string;
}

export interface BackupSnapshot {
  snapshotId: string;
  siteId: string;
  releaseId: string;
  recoveryDigest: string;
  time: string;
}

export interface SavedBackup {
  state: "saved";
  releaseId: string;
  recoveryDigest: string;
  snapshotId: string;
}

export type BackupStatus = SavedBackup | {
  state: "pending" | "failed";
  releaseId: string;
  recoveryDigest: string;
  snapshotId?: string;
  code?: BackupError["code"];
};

type BackupIdentity = Pick<BackupInput, "releaseId" | "recoveryDigest">;
type Runner = ReturnType<typeof restic>;

export function validateBackupId(value: string) {
  requireBackup(id.test(value), "BACKUP_CONFLICT");
}

function validatePackageId(identity: BackupIdentity) {
  requireBackup(gitId.test(identity.releaseId) && sha.test(identity.recoveryDigest), "BACKUP_CONFLICT");
}

function parse(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    throw new BackupError("BACKUP_INVALID");
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  requireBackup(value && typeof value === "object" && !Array.isArray(value), "BACKUP_INVALID");
  return value as Record<string, unknown>;
}

async function archiveInfo(directory: string, recoveryDigest: string) {
  return verifyRecoveryPackage(directory, recoveryDigest).catch(() => {
    throw new BackupError("BACKUP_INVALID");
  });
}

function tags(siteId: string, profile: string, identity?: BackupIdentity) {
  return [
    product, "profile-" + profile, "site-" + siteId,
    ...(identity ? ["release-" + identity.releaseId, "digest-" + identity.recoveryDigest] : []),
  ];
}

function snapshotsFrom(stdout: string, siteId: string, profile: string) {
  const raw = parse(stdout);
  requireBackup(Array.isArray(raw), "BACKUP_INVALID");
  return raw.map((value): BackupSnapshot => {
    const snapshot = asRecord(value);
    const { id: snapshotId, time, tags: stored } = snapshot;
    requireBackup(
      typeof snapshotId === "string" && sha.test(snapshotId) &&
        typeof time === "string" && Number.isFinite(Date.parse(time)) &&
        Array.isArray(stored) && stored.every((tag) => typeof tag === "string") &&
        stored.length === 5 && tags(siteId, profile).every((tag) => stored.includes(tag)),
      "BACKUP_INVALID",
    );
    const releaseId = stored.find((tag: string) => tag.startsWith("release-"))?.slice("release-".length);
    const recoveryDigest = stored.find((tag: string) => tag.startsWith("digest-"))?.slice("digest-".length);
    requireBackup(typeof releaseId === "string" && typeof recoveryDigest === "string", "BACKUP_INVALID");
    requireBackup(gitId.test(releaseId) && sha.test(recoveryDigest), "BACKUP_INVALID");
    return { snapshotId, siteId, releaseId, recoveryDigest, time };
  });
}

function summarizeUpload(stdout: string) {
  const entries = stdout.trim().split("\n").map((line) => asRecord(parse(line)));
  const summaries = entries.filter((entry) => entry.message_type === "summary");
  const snapshotId = summaries[0]?.snapshot_id;
  requireBackup(summaries.length === 1 && typeof snapshotId === "string" && sha.test(snapshotId), "BACKUP_INVALID");
  return snapshotId;
}

async function preflight(run: Runner, snapshot: BackupSnapshot) {
  const lines = (await run(["--json", "ls", snapshot.snapshotId])).trim().split("\n");
  const [header, ...tree] = lines.map((line) => asRecord(parse(line)));
  requireBackup(header.id === snapshot.snapshotId && header.message_type === "snapshot", "BACKUP_INVALID");
  const found = new Map<string, unknown>();
  for (const node of tree) {
    const { path: ref, type, size, permissions, links } = node;
    requireBackup(
      typeof ref === "string" && ref.length <= 1024 && !found.has(ref.toLowerCase()) &&
        /^\/recovery(?:\/[a-zA-Z0-9_.-]+)*$/u.test(ref) &&
        !ref.split("/").slice(2).some((part) => part === "." || part === ".." ||
          (part.startsWith(".") && part !== ".nojekyll")) &&
        (type === "file" || type === "dir") && typeof permissions === "string" && /^[d-][rwx-]{9}$/u.test(permissions) &&
        (type === "dir" || (typeof size === "number" && Number.isSafeInteger(size) && size >= 0 && size <= maxTreeFile &&
          (links === undefined || links === 1))),
      "BACKUP_INVALID",
    );
    found.set(ref.toLowerCase(), type);
  }
  requireBackup(found.get("/recovery") === "dir" && found.get("/recovery/recovery.json") === "file", "BACKUP_INVALID");
}

async function localFile(dir: string, name: string) {
  try {
    return await file(dir, name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
    throw error;
  }
}

async function privateDir(dir: string, create: boolean) {
  if (create) {
    await mkdir(dir, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "EEXIST") throw error;
    });
  }
  const info = await lstat(dir).catch((error: NodeJS.ErrnoException) => {
    if (!create && error.code === "ENOENT") return null;
    throw error;
  });
  if (!info) return null;
  requireBackup(info.isDirectory() && (info.mode & 0o077) === 0 && info.uid === process.getuid?.(), "BACKUP_CONFIG");
  return dir;
}

async function metadataDir(stateDir: string, profile: string, siteId: string, create: boolean) {
  validateBackupId(siteId);
  requireBackup(path.isAbsolute(stateDir), "BACKUP_CONFIG");
  const dir = await realpath(path.dirname(stateDir));
  await outsideLibrary(dir);
  const state = await privateDir(path.join(dir, path.basename(stateDir)), create);
  if (state) await outsideLibrary(state);
  const namespace = state ? await privateDir(path.join(state, profile), create) : null;
  return namespace ? privateDir(path.join(namespace, siteId), create) : null;
}

async function bindRequest(dir: string, input: BackupInput) {
  const requests = path.join(dir, "requests");
  await privateDir(requests, true);
  const name = input.requestId + ".json";
  const identity = { releaseId: input.releaseId, recoveryDigest: input.recoveryDigest };
  const key = canonical(identity);
  await lockedBackup(path.join(requests, input.requestId + ".lock"), async () => {
    const stored = await localFile(requests, name);
    if (stored) {
      requireBackup(stored.toString() === key, "BACKUP_CONFLICT");
      return;
    }
    const temporary = await mkdtemp(path.join(requests, ".request-"));
    try {
      await writeFile(path.join(temporary, name), key, { mode: 0o600, flag: "wx", flush: true });
      await rename(path.join(temporary, name), path.join(requests, name));
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  });
}

async function readStatus(dir: string, releaseId: string): Promise<BackupStatus | null> {
  const raw = await localFile(dir, releaseId + ".json");
  if (!raw) return null;
  const current = asRecord(parse(raw.toString()));
  requireBackup(
    ["saved", "pending", "failed"].includes(current.state as string) &&
      current.releaseId === releaseId && typeof current.recoveryDigest === "string" && sha.test(current.recoveryDigest) &&
      (current.state !== "saved" || typeof current.snapshotId === "string") &&
      (current.snapshotId === undefined || (typeof current.snapshotId === "string" && sha.test(current.snapshotId))),
    "BACKUP_INVALID",
  );
  return current as unknown as BackupStatus;
}

async function persistStatus(dir: string, status: BackupStatus) {
  const temporary = await mkdtemp(path.join(dir, ".backup-"));
  const name = status.releaseId + ".json";
  try {
    await writeJson(temporary, name, status);
    await rename(path.join(temporary, name), path.join(dir, name));
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

function sanitized(error: unknown, otherwise: BackupError["code"] = "BACKUP_UNAVAILABLE") {
  return error instanceof BackupError ? error : new BackupError(otherwise);
}

export function createBackup(config: ResticConfig, stateDir?: string, scope?: { siteId: string; target: Target }) {
  const command = restic(config);
  const run: Runner = (args, cwd) => command(stateDir ? args : ["--no-lock", ...args], cwd);
  const profile = config.location.kind === "sftp" ? config.location.profile : "test";

  async function list(siteId: string) {
    validateBackupId(siteId);
    requireBackup(!scope || scope.siteId === siteId, "BACKUP_CONFLICT");
    const stdout = await run(["--json", "snapshots", "--tag", tags(siteId, profile).join(",")]);
    return snapshotsFrom(stdout, siteId, profile).sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  }

  async function selectedSnapshot(siteId: string, snapshotId: string, expectedDigest?: string) {
    validateBackupId(siteId);
    requireBackup(sha.test(snapshotId) && (!expectedDigest || sha.test(expectedDigest)), "BACKUP_CONFLICT");
    requireBackup(!scope || scope.siteId === siteId, "BACKUP_CONFLICT");
    const matches = stateDir
      ? await list(siteId)
      : snapshotsFrom(await run(["--json", "snapshots", snapshotId]), siteId, profile);
    const snapshot = matches.find((match) => match.snapshotId === snapshotId);
    requireBackup(snapshot, "BACKUP_MISSING");
    requireBackup(!expectedDigest || snapshot.recoveryDigest === expectedDigest, "BACKUP_CONFLICT");
    return snapshot;
  }

  function enforceProfile(info: Awaited<ReturnType<typeof archiveInfo>>) {
    const rehearsal = info.evidence.warnings.includes("REHEARSAL_ONLY");
    requireBackup((profile === "test") === rehearsal, "BACKUP_CONFLICT");
    // Emergency exports have no local site configuration. Check the archived
    // target itself even when the remote tags match the requested profile.
    if (profile !== "test") {
      requireBackup(targetMatches(info.receipt.target, profile === "production" ? productionTarget : trialTarget),
        "BACKUP_CONFLICT");
    }
    requireBackup(
      !scope || (scope.siteId === info.receipt.siteId && targetMatches(info.receipt.target, scope.target)),
      "BACKUP_CONFLICT",
    );
  }

  async function readback<T>(
    snapshot: BackupSnapshot,
    work: (dir: string, verified: Awaited<ReturnType<typeof archiveInfo>>) => Promise<T>,
  ) {
    await preflight(run, snapshot);
    const temporary = await mkdtemp("/tmp/blogsite-backup-restore-");
    try {
      await run(["restore", snapshot.snapshotId, "--target", temporary, "--verify", "--exclude-xattr", "*"]);
      const roots = await readdir(temporary);
      requireBackup(roots.length === 1 && roots[0] === "recovery", "BACKUP_INVALID");
      const dir = path.join(temporary, "recovery");
      const verified = await archiveInfo(dir, snapshot.recoveryDigest);
      requireBackup(
        verified.receipt.siteId === snapshot.siteId && verified.receipt.releaseId === snapshot.releaseId,
        "BACKUP_CONFLICT",
      );
      enforceProfile(verified);
      return await work(dir, verified);
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }

  async function verify(siteId: string, snapshotId: string, expectedDigest?: string) {
    const snapshot = await selectedSnapshot(siteId, snapshotId, expectedDigest);
    return readback(snapshot, async () => snapshot).catch((error) => { throw sanitized(error); });
  }

  async function exportArchive(siteId: string, snapshotId: string, output: string, expectedDigest?: string) {
    if (config.location.kind === "local") {
      const repository = await realpath(config.location.path).catch(() => { throw new BackupError("BACKUP_CONFIG"); });
      const requested = path.resolve(output);
      const parent = await realpath(path.dirname(requested)).catch(() => { throw new BackupError("BACKUP_INVALID"); });
      const destination = path.join(parent, path.basename(requested));
      requireBackup(!isPathInside(repository, destination) && !isPathInside(destination, repository), "BACKUP_CONFLICT");
    }
    const snapshot = await selectedSnapshot(siteId, snapshotId, expectedDigest);
    return readback(snapshot, async (dir) => {
      await prepareRecoveryPackage(dir, output, snapshot.recoveryDigest);
      return snapshot;
    }).catch((error) => { throw sanitized(error, "BACKUP_INVALID"); });
  }

  async function status(siteId: string, releaseId: string) {
    requireBackup(stateDir, "BACKUP_CONFIG");
    requireBackup(gitId.test(releaseId), "BACKUP_CONFLICT");
    requireBackup(!scope || scope.siteId === siteId, "BACKUP_CONFLICT");
    try {
      const dir = await metadataDir(stateDir, profile, siteId, false);
      return dir ? await readStatus(dir, releaseId) : null;
    } catch (error) {
      throw sanitized(error);
    }
  }

  async function upload(input: BackupInput): Promise<BackupSnapshot> {
    const temporary = await mkdtemp("/tmp/blogsite-backup-upload-");
    try {
      await prepareRecoveryPackage(input.recoveryDir, path.join(temporary, "recovery"), input.recoveryDigest);
      const stdout = await run([
        "--json", "backup", "--host", remoteHost, "--tag", tags(input.siteId, profile, input).join(","), "recovery",
      ], temporary);
      return selectedSnapshot(input.siteId, summarizeUpload(stdout), input.recoveryDigest);
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  }

  async function retryBackup(input: BackupInput): Promise<SavedBackup> {
    requireBackup(stateDir, "BACKUP_CONFIG");
    validatePackageId(input);
    validateBackupId(input.siteId);
    validateBackupId(input.requestId);
    const verified = await archiveInfo(input.recoveryDir, input.recoveryDigest);
    requireBackup(verified.receipt.siteId === input.siteId && verified.receipt.releaseId === input.releaseId, "BACKUP_CONFLICT");
    enforceProfile(verified);
    try {
      const dir = await metadataDir(stateDir, profile, input.siteId, true);
      requireBackup(dir, "BACKUP_CONFIG");
      await bindRequest(dir, input);
      return await lockedBackup(path.join(dir, input.releaseId + ".lock"), async () => {
        const previous = await readStatus(dir, input.releaseId);
        requireBackup(!previous || previous.recoveryDigest === input.recoveryDigest, "BACKUP_CONFLICT");
        const identity = { releaseId: input.releaseId, recoveryDigest: input.recoveryDigest };
        let snapshotId = previous?.snapshotId;
        await persistStatus(dir, { ...identity, state: "pending", snapshotId });
        try {
          const existing = (await list(input.siteId)).filter((snapshot) => snapshot.releaseId === input.releaseId);
          requireBackup(
            existing.every((snapshot) => snapshot.recoveryDigest === input.recoveryDigest) && existing.length <= 1,
            "BACKUP_CONFLICT",
          );
          requireBackup(!snapshotId || existing[0]?.snapshotId === snapshotId, "BACKUP_MISSING");
          const snapshot = existing[0] ?? await upload(input);
          snapshotId = snapshot.snapshotId;
          await readback(snapshot, async () => undefined);
          const result = { ...identity, state: "saved" as const, snapshotId };
          await persistStatus(dir, result);
          return result;
        } catch (error) {
          const failure = sanitized(error);
          await persistStatus(dir, { ...identity, state: "failed", code: failure.code, snapshotId });
          throw failure;
        }
      });
    } catch (error) {
      throw sanitized(error);
    }
  }

  async function check() {
    await run(["check", "--read-data"]);
    return { state: "checked" as const };
  }

  return { retryBackup, list, status, verify, check, export: exportArchive };
}

export interface RetentionRelease {
  releaseId: string;
  verifiedAt: string;
  backup: "saved" | "pending" | "failed" | "notConfigured";
}

const releaseMonth = new Intl.DateTimeFormat("en", {
  timeZone: "Asia/Shanghai", calendar: "gregory", year: "numeric", month: "2-digit",
});

export function planBackupRetention({ releases, important }: { releases: RetentionRelease[]; important: string[] }) {
  const unique = new Map<string, RetentionRelease>();
  for (const release of releases) {
    requireBackup(
      gitId.test(release.releaseId) && Number.isFinite(Date.parse(release.verifiedAt)) &&
        ["saved", "pending", "failed", "notConfigured"].includes(release.backup) && !unique.has(release.releaseId),
      "BACKUP_CONFLICT",
    );
    unique.set(release.releaseId, release);
  }
  requireBackup(important.every((releaseId) => unique.has(releaseId)), "BACKUP_CONFLICT");
  const timeline = Array.from(unique.values()).sort((a, b) =>
    Date.parse(b.verifiedAt) - Date.parse(a.verifiedAt) || a.releaseId.localeCompare(b.releaseId),
  );
  const months = new Set<string>();
  const years = new Set<string>();
  const marked = new Set(important);
  const keep: { releaseId: string; reasons: string[] }[] = [];
  const candidates: string[] = [];
  for (const [index, release] of timeline.entries()) {
    const monthParts = releaseMonth.formatToParts(new Date(release.verifiedAt));
    const year = monthParts.find((part) => part.type === "year")!.value;
    const month = year + "-" + monthParts.find((part) => part.type === "month")!.value;
    const reasons: string[] = [];
    if (index < 30) reasons.push("recent");
    if (months.size < 12 && !months.has(month)) {
      months.add(month);
      reasons.push("month");
    }
    if (!years.has(year)) {
      years.add(year);
      reasons.push("year");
    }
    if (marked.has(release.releaseId)) reasons.push("important");
    if (release.backup === "notConfigured") reasons.push("local-only");
    else if (release.backup !== "saved") reasons.push("unbacked");
    if (reasons.length) keep.push({ releaseId: release.releaseId, reasons });
    else candidates.push(release.releaseId);
  }
  return { dryRun: true as const, keep, candidates };
}
