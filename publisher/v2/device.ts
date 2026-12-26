import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { readdir, rename } from "node:fs/promises";
import path from "node:path";
import type { Target } from "../protocol";
import { deletePrivateFile, privateDirectory, readPrivateFile, writePrivateFile, type CredentialStore } from "./private-store";

export class DeviceError extends Error {
  constructor(readonly code: "UNAUTHORIZED" | "IO_ERROR") {
    super(code === "UNAUTHORIZED" ? "配对码或设备授权无效。请在本机重新配对。" : "本机设备授权存储不可用。");
  }
}

export type DeviceAuth = { clientId: string; token: string };
export type DeviceBinding = { clientId: string; siteId: string; target: Target };
export type DevicePairing = DeviceBinding & DeviceAuth;

type Invitation = { siteId: string; target: Target; expiresAt: number };
export const deviceDirectory = "devices-local-v1";
const invitationLifetime = 10 * 60 * 1000;
const secretPattern = /^[a-zA-Z0-9_-]{43}$/u;
const clientPattern = /^client-[a-f0-9]{32}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;
const claimedPattern = /^[a-f0-9]{64}\.claimed-[a-f0-9-]{36}$/u;
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

async function claim(file: string): Promise<string | undefined> {
  const claimed = file + ".claimed-" + randomUUID();
  try {
    await rename(file, claimed);
    return claimed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
}

export function createDeviceStore({ directory, credentials, now = Date.now }: {
  directory: string;
  credentials: CredentialStore;
  now?: () => number;
}) {
  const root = path.resolve(directory, deviceDirectory);
  const invitations = path.join(root, "invitations");
  const clients = path.join(root, "clients");

  async function access<T>(use: () => Promise<T>): Promise<T> {
    try {
      await privateDirectory(path.dirname(root));
      await privateDirectory(root);
      await privateDirectory(invitations);
      await privateDirectory(clients);
      return await use();
    } catch (error) {
      if (error instanceof DeviceError) throw error;
      throw new DeviceError("IO_ERROR");
    }
  }

  function invitationPath(code: string) {
    return path.join(invitations, digest(code));
  }

  function clientPath(clientId: string) {
    return path.join(clients, clientId);
  }

  return {
    async issue(siteId: string, target: Target): Promise<{ code: string; expiresAt: string }> {
      if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/u.test(siteId) || target?.branch !== "gh-pages" ||
          !/^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_.-]+$/u.test(target.repository) || target.repository.length > 240 ||
          !/^https:\/\/[a-zA-Z0-9.-]+\/(?:[a-zA-Z0-9_-]+\/)*$/u.test(target.baseUrl) || target.baseUrl.length > 512) {
        throw new DeviceError("UNAUTHORIZED");
      }
      return access(async () => {
        const time = now();
        for (const name of await readdir(invitations)) {
          if (!digestPattern.test(name) && !claimedPattern.test(name)) continue;
          const file = path.join(invitations, name);
          const saved = await readPrivateFile(file);
          if (saved && (JSON.parse(saved) as Invitation).expiresAt <= time) await deletePrivateFile(file);
        }
        const code = randomBytes(32).toString("base64url");
        const expiresAt = time + invitationLifetime;
        const binding = { repository: target.repository, branch: target.branch, baseUrl: target.baseUrl };
        await writePrivateFile(invitationPath(code), JSON.stringify({ siteId, target: binding, expiresAt }));
        return { code, expiresAt: new Date(expiresAt).toISOString() };
      });
    },

    async pair(code: string): Promise<DevicePairing> {
      if (typeof code !== "string" || !secretPattern.test(code)) throw new DeviceError("UNAUTHORIZED");
      return access(async () => {
        const claimed = await claim(invitationPath(code));
        if (!claimed) throw new DeviceError("UNAUTHORIZED");
        const saved = await readPrivateFile(claimed).finally(() => deletePrivateFile(claimed));
        if (!saved) throw new DeviceError("UNAUTHORIZED");
        const { siteId, target, expiresAt } = JSON.parse(saved) as Invitation;
        if (!(expiresAt > now())) throw new DeviceError("UNAUTHORIZED");
        const clientId = "client-" + randomBytes(16).toString("hex");
        const token = randomBytes(32).toString("base64url");
        await credentials.set(clientId, digest(token));
        try {
          await writePrivateFile(clientPath(clientId), JSON.stringify({ siteId, target }));
        } catch (error) {
          await credentials.delete(clientId);
          throw error;
        }
        return { clientId, token, siteId, target };
      });
    },

    async authenticate(auth: DeviceAuth, siteId?: string): Promise<DeviceBinding> {
      if (typeof auth?.clientId !== "string" || !clientPattern.test(auth.clientId) ||
          typeof auth.token !== "string" || !secretPattern.test(auth.token)) {
        throw new DeviceError("UNAUTHORIZED");
      }
      return access(async () => {
        const { clientId, token } = auth;
        const file = clientPath(clientId);
        if (!(await readPrivateFile(file))) throw new DeviceError("UNAUTHORIZED");
        const expected = await credentials.get(clientId);
        if (!expected || !digestPattern.test(expected) ||
            !timingSafeEqual(Buffer.from(expected, "hex"), Buffer.from(digest(token), "hex"))) {
          throw new DeviceError("UNAUTHORIZED");
        }
        const saved = await readPrivateFile(file);
        if (!saved) throw new DeviceError("UNAUTHORIZED");
        const binding = JSON.parse(saved) as Omit<DeviceBinding, "clientId">;
        if (siteId !== undefined && binding.siteId !== siteId) throw new DeviceError("UNAUTHORIZED");
        return { clientId, siteId: binding.siteId, target: binding.target };
      });
    },

    async isActive(clientId: string, siteId: string, target: Target): Promise<boolean> {
      if (typeof clientId !== "string" || !clientPattern.test(clientId)) return false;
      return access(async () => {
        const file = clientPath(clientId);
        const before = await readPrivateFile(file);
        if (!before) return false;
        const binding = JSON.parse(before) as Omit<DeviceBinding, "clientId">;
        if (binding.siteId !== siteId || binding.target.repository !== target.repository ||
            binding.target.branch !== target.branch || binding.target.baseUrl !== target.baseUrl) {
          return false;
        }
        const expected = await credentials.get(clientId);
        return Boolean(expected && digestPattern.test(expected) && (await readPrivateFile(file)) === before);
      });
    },

    async revoke(clientId: string): Promise<boolean> {
      if (typeof clientId !== "string" || !clientPattern.test(clientId)) throw new DeviceError("UNAUTHORIZED");
      return access(async () => {
        const revoked = await claim(clientPath(clientId));
        // Only the caller that atomically claimed this binding owns its
        // verifier. Concurrent revocations must not race the same unlink.
        if (!revoked) return false;
        await credentials.delete(clientId);
        await deletePrivateFile(revoked);
        return true;
      });
    },
  };
}
