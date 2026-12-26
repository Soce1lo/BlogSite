import { execFile } from "node:child_process";
import { lstat, mkdtemp, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { outsideLibrary, write } from "../files";

const execute = promisify(execFile);
const safePath = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";
const ssh = "/usr/bin/ssh";

type Remote = {
  kind: "sftp";
  profile: "production" | "trial";
  host: string;
  port?: number;
  username: string;
  hostKey: string;
  identityFile: string;
  repositoryPath: string;
};

export type ResticConfig = {
  executable?: string;
  password: () => Promise<string>;
  location: { kind: "local"; path: string } | Remote;
};

const messages = {
  BACKUP_CONFIG: "备份仓库、凭据或主机固定配置不完整。",
  BACKUP_UNAVAILABLE: "备份仓库无法读取，或 restic 操作未完成。",
  BACKUP_BUSY: "此发布版本正在处理备份，请稍后查询或重试。",
  BACKUP_CONFLICT: "备份请求、发布版本或恢复包摘要不匹配。",
  BACKUP_MISSING: "未找到指定的备份快照。",
  BACKUP_INVALID: "备份快照或恢复包的完整性核验失败。",
} as const;

export class BackupError extends Error {
  constructor(readonly code: keyof typeof messages) {
    super(messages[code]);
  }
}

export function requireBackup(condition: unknown, code: keyof typeof messages): asserts condition {
  if (!condition) throw new BackupError(code);
}

function validHost(host: string) {
  return host.length <= 253 && host.split(".").every((label) =>
    /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/u.test(label),
  );
}

function validKey(key: string) {
  const match = /^ssh-ed25519 ([A-Za-z0-9+/]{68})$/u.exec(key);
  if (!match) return false;
  const bytes = Buffer.from(match[1], "base64");
  return bytes.length === 51 && bytes.readUInt32BE(0) === 11 &&
    bytes.subarray(4, 15).toString() === "ssh-ed25519" && bytes.readUInt32BE(15) === 32;
}

function pathForSsh(input: string) {
  return path.isAbsolute(input) && !/["\\%$\x00-\x1f\x7f]/u.test(input);
}

async function validateSftp(location: Remote) {
  const { port = 22, host, username, hostKey, identityFile, repositoryPath, profile } = location;
  requireBackup(
    validHost(host) && /^[a-z_][a-z_0-9-]{0,31}$/u.test(username) &&
      Number.isInteger(port) && port > 0 && port <= 65535 && validKey(hostKey) &&
      (profile === "production" || profile === "trial") &&
      /^\/(?:[a-zA-Z0-9][a-zA-Z0-9_.-]*\/)*[a-zA-Z0-9][a-zA-Z0-9_.-]*$/u.test(repositoryPath) &&
      repositoryPath.endsWith("/" + profile) && pathForSsh(identityFile),
    "BACKUP_CONFIG",
  );

  const info = await lstat(identityFile).catch(() => null);
  requireBackup(
    info?.isFile() && info.nlink === 1 && (info.mode & 0o077) === 0 && info.uid === process.getuid?.(),
    "BACKUP_CONFIG",
  );
  const fixedIdentityFile = await realpath(identityFile);
  requireBackup(pathForSsh(fixedIdentityFile), "BACKUP_CONFIG");
  await outsideLibrary(path.dirname(fixedIdentityFile));
  return { ...location, identityFile: fixedIdentityFile, port };
}

async function localRepository(input: string) {
  requireBackup(path.isAbsolute(input), "BACKUP_CONFIG");
  const info = await lstat(input).catch(() => null);
  requireBackup(info?.isDirectory(), "BACKUP_CONFIG");
  const repository = await realpath(input);
  await outsideLibrary(repository);
  return repository;
}

export async function validateResticConfig(config: Omit<ResticConfig, "password">) {
  const { executable = "restic", location } = config;
  requireBackup(executable === "restic" || path.isAbsolute(executable), "BACKUP_CONFIG");
  if (location.kind === "sftp") return { ...config, location: await validateSftp(location) };
  const directory = await localRepository(location.path);
  return { ...config, location: { kind: "local" as const, path: directory } };
}

async function writeSshConfig(temporary: string, location: Remote) {
  const { port, host, username, hostKey, identityFile, repositoryPath } = await validateSftp(location);
  const knownHosts = path.join(temporary, "known_hosts");
  const config = path.join(temporary, "ssh_config");
  await write(temporary, "known_hosts", "blogsite-restic " + hostKey + "\n");
  await write(temporary, "ssh_config", [
    "IgnoreUnknown UseKeychain",
    "Host blogsite-restic",
    "HostName " + host,
    "HostKeyAlias blogsite-restic",
    "Port " + port,
    "User " + username,
    "HostKeyAlgorithms ssh-ed25519",
    "StrictHostKeyChecking yes",
    "UserKnownHostsFile " + knownHosts,
    "GlobalKnownHostsFile /dev/null",
    "UpdateHostKeys no",
    "CheckHostIP no",
    "BatchMode yes",
    "IdentitiesOnly yes",
    "IdentityAgent none",
    "AddKeysToAgent no",
    "UseKeychain no",
    "CertificateFile none",
    "PKCS11Provider none",
    'IdentityFile "' + identityFile + '"',
    "PreferredAuthentications publickey",
    "PubkeyAuthentication yes",
    "HostbasedAuthentication no",
    "GSSAPIAuthentication no",
    "PasswordAuthentication no",
    "KbdInteractiveAuthentication no",
    "ClearAllForwardings yes",
    "ForwardAgent no",
    "PermitLocalCommand no",
    "ControlMaster no",
    "ControlPath none",
    "RequestTTY no",
    "ConnectTimeout 20",
    "ServerAliveInterval 15",
    "ServerAliveCountMax 3",
  ].join("\n") + "\n");

  return {
    repository: "sftp:blogsite-restic:" + repositoryPath,
    options: ["-o", "sftp.command=" + ssh + " -F " + config + " -s blogsite-restic sftp"],
  };
}

export function restic(config: ResticConfig) {
  const { executable = "restic", location } = config;

  return async (args: string[], cwd?: string): Promise<string> => {
    // The fixed parent also keeps the generated SSH configuration path safe for
    // restic's sftp.command argument parser.
    const temporary = await mkdtemp("/tmp/blogsite-restic-");
    try {
      requireBackup(executable === "restic" || path.isAbsolute(executable), "BACKUP_CONFIG");
      let repository: string;
      let options: string[] = [];
      if (location.kind === "local") {
        repository = await localRepository(location.path);
      } else {
        ({ repository, options } = await writeSshConfig(temporary, location));
      }
      const password = await config.password().catch(() => null);
      requireBackup(password && !password.includes("\0") && password.length <= 16384, "BACKUP_CONFIG");
      const { stdout } = await execute(executable, ["--no-cache", ...options, ...args], {
        cwd: cwd ?? temporary,
        env: {
          PATH: safePath,
          HOME: temporary,
          LANG: "C",
          TZ: "UTC",
          RESTIC_REPOSITORY: repository,
          RESTIC_PASSWORD: password,
        },
        timeout: 30 * 60 * 1000,
        killSignal: "SIGKILL",
        maxBuffer: 32 * 1024 * 1024,
      });
      return stdout;
    } catch (error) {
      if (error instanceof BackupError) throw error;
      // restic/SSH stderr and subprocess exceptions may include local details.
      throw new BackupError("BACKUP_UNAVAILABLE");
    } finally {
      await rm(temporary, { recursive: true, force: true });
    }
  };
}
