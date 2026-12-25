import path from "node:path";
import { userInfo, tmpdir } from "node:os";
import { lstat, realpath } from "node:fs/promises";
import { ensure, digest, sha256 } from "../protocol";
import { outsideLibrary, storage } from "../files";
import { productionTarget, trialTarget } from "../site/engagement";
import { createDeviceStore } from "./device";
import { createDelivery, createPublicReader, createRehearsalDelivery } from "./delivery";
import { createLoginDelivery } from "./login";
import { createIsolatedTestCredentialStore, createKeychainStore, privateDirectory } from "./keychain";
import { Journal, requireState, type Site } from "./journal";
import type { Runtime } from "./jobs";

export const installationRoot = () => path.join(userInfo().homedir, "Library", "Application Support", "BlogSite");
export const defaultHome = () => path.join(installationRoot(), "publisher-v2");
export const trialHome = () => path.join(installationRoot(), "publisher-v2-trial");

// Routing consults just the invitation hash or random client ID in the two
// known stores. Authentication independently validates the selected binding
// and its exact target. Never try a second site after issuing an operation.
export async function boundHome(
  selector: { clientId: string } | { code: string },
  roots: readonly string[] = [defaultHome(), trialHome()],
) {
  const invite = "code" in selector;
  if (!invite) requireState(/^client-[0-9a-f]{32}$/u.test(selector.clientId), "UNAUTHORIZED");
  const name = invite ? sha256(selector.code) : selector.clientId;
  const matches: string[] = [];
  for (const root of roots) {
    const target = path.join(root, "devices-v2", invite ? "invitations" : "clients", name);
    const info = await lstat(target).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (info?.isFile() && info.nlink === 1 && info.uid === process.getuid?.() && !(info.mode & 0o077)) {
      matches.push(root);
    }
  }
  requireState(matches.length === 1, "UNAUTHORIZED");
  return matches[0];
}

export function requireTargetHome(directory: string, mode: Site["mode"]) {
  // The account owns one journal per actual target, independent of the
  // installed program version. Only synthetic repositories can move freely.
  if (mode === "rehearsal") return;
  requireState(directory === (mode === "production" ? defaultHome() : trialHome()), "TARGET_MISMATCH");
}

export async function openHome(input: string, create = false) {
  const name = path.resolve(input);
  const synthetic = /^blogsite-test-[a-zA-Z0-9_-]+$/u.test(path.basename(name)) &&
    await realpath(path.dirname(name)).catch(() => "") === await realpath(tmpdir());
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
  const credentials = synthetic ? createIsolatedTestCredentialStore(directory) : createKeychainStore();
  const devices = createDeviceStore({ directory, credentials });
  const journal = new Journal(dbFile);
  return { directory, journal, credentials, devices, synthetic };
}
export type Home = Awaited<ReturnType<typeof openHome>>;

export function runtime(home: Home, site: Site | undefined = home.journal.site()): Runtime {
  ensure(site, "BASE_MISSING");
  requireTargetHome(home.directory, site.mode);
  requireState(home.synthetic === (site.mode === "rehearsal"), "TARGET_MISMATCH");
  const production = digest(site.target) === digest(productionTarget);
  requireState((site.mode === "production") === production, "TARGET_MISMATCH");
  if (site.mode === "trial") {
    requireState(digest(site.target) === digest(trialTarget), "TARGET_MISMATCH");
  }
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
      if (site.githubIdentity === "github-cli") {
        requireState(production, "TARGET_MISMATCH");
        return createLoginDelivery(options, "approvedProduction");
      }
      const token = await credentials.get("github:" + digest(site.target));
      if (!token && !site.enabled) return createPublicReader(options);
      requireState(token, "DELIVERY_AUTH_REQUIRED");
      return createDelivery({ ...options, token });
    },
  };
}
