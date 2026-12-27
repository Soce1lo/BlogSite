import path from "node:path";
import { userInfo, tmpdir } from "node:os";
import { lstat, realpath } from "node:fs/promises";
import { ensure, digest, sha256 } from "../protocol";
import { outsideLibrary, storage } from "../files";
import { productionTarget } from "../site/engagement";
import { isLocalRehearsalTarget } from "./delivery-artifact";
import { createDeviceStore, deviceDirectory } from "./device";
import { createDelivery, createPublicReader, createRehearsalDelivery } from "./delivery";
import { createFileCredentialStore, privateDirectory } from "./private-store";
import { Journal, requireState, type Site } from "./journal";
import type { Runtime } from "./jobs";

export const installationRoot = () => path.join(userInfo().homedir, "Library", "Application Support", "BlogSite");
export const defaultHome = () => path.join(installationRoot(), "publisher-v2");

// Check the device marker before opening the database. The device store
// independently authenticates the invitation or the paired client.
export async function boundHome(selector: { clientId: string } | { code: string }, root = defaultHome()) {
  const invite = "code" in selector;
  if (!invite) requireState(/^client-[0-9a-f]{32}$/u.test(selector.clientId), "UNAUTHORIZED");
  const name = invite ? sha256(selector.code) : selector.clientId;
  const target = path.join(root, deviceDirectory, invite ? "invitations" : "clients", name);
  const info = await lstat(target).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    return null;
  });
  requireState(info?.isFile() && info.nlink === 1 && info.uid === process.getuid?.() && !(info.mode & 0o077),
    "UNAUTHORIZED");
  return root;
}

export function requireTargetHome(directory: string, mode: Site["mode"]) {
  const primary = directory === defaultHome();
  requireState((mode === "production" && primary) || (mode === "rehearsal" && !primary), "TARGET_MISMATCH");
}

export async function openHome(input: string, create = false) {
  const name = path.resolve(input);
  const synthetic = /^blogsite-test-[a-zA-Z0-9_-]+$/u.test(path.basename(name)) &&
    await realpath(path.dirname(name)).catch(() => "") === await realpath(tmpdir());
  requireState(synthetic || name === defaultHome(), "TARGET_MISMATCH");
  if (create) {
    await outsideLibrary(path.dirname(name));
    await privateDirectory(name);
  }
  const directory = await storage(name);
  await privateDirectory(directory);
  const dbFile = path.join(directory, "publisher.sqlite");
  for (const suffix of ["", "-shm", "-wal", "-journal"]) {
    const stat = await lstat(dbFile + suffix).catch((e: NodeJS.ErrnoException) => {
      if (e.code !== "ENOENT") throw e;
      return null;
    });
    if (!suffix && !create) ensure(stat, "BASE_MISSING");
    if (stat) ensure(stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid?.(), "UNSAFE_INPUT");
  }
  const credentials = createFileCredentialStore(directory);
  const devices = createDeviceStore({ directory, credentials });
  const journal = new Journal(dbFile);
  return { directory, journal, credentials, devices, synthetic };
}
export type Home = Awaited<ReturnType<typeof openHome>>;

export function runtime(home: Home, site: Site | undefined = home.journal.site()): Runtime {
  ensure(site, "BASE_MISSING");
  requireTargetHome(home.directory, site.mode);
  requireState(home.synthetic === (site.mode === "rehearsal"), "TARGET_MISMATCH");
  requireState(site.mode === "production"
    ? digest(site.target) === digest(productionTarget)
    : isLocalRehearsalTarget(site.target), "TARGET_MISMATCH");
  const { directory, credentials, journal, devices } = home;
  return {
    directory, credentials, journal, site,
    async stillAuthorized(client) {
      if (client === "operator") return true;
      return devices.isActive(client, site.siteId, site.target);
    },
    async delivery() {
      const options = { directory: path.join(directory, "delivery"), target: site.target };
      if (site.mode === "rehearsal") {
        ensure(site.remote && path.isAbsolute(site.remote), "INVALID_REQUEST");
        return createRehearsalDelivery({ ...options, remote: site.remote });
      }
      const token = await credentials.get("github:" + digest(site.target));
      if (!token && !site.enabled) return createPublicReader(options);
      requireState(token, "DELIVERY_AUTH_REQUIRED");
      return createDelivery({ ...options, token });
    },
  };
}
