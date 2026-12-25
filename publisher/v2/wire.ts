import { Ajv2020 } from "ajv/dist/2020.js";
import path from "node:path";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import v1 from "../../contracts/publishing/protocol/v1/schema.json" with { type: "json" };
import schema from "../../contracts/publishing/protocol/v2/schema.json" with { type: "json" };
import v1Replies from "../../contracts/publishing/protocol/v1/responses.json" with { type: "json" };
import responses from "../../contracts/publishing/protocol/v2/responses.json" with { type: "json" };
import { file, json, limit, outsideLibrary, storage, write, writeJson } from "../files";
import { ensure, sha256, type Handoff } from "../protocol";
import type { DeviceAuth } from "./device";
import type { Confirmation } from "./ports";

export const publisherVersion = "1.0.0";
export const rejectionCodes = responses.$defs.error.then.properties.code.enum;
export const limits = {
  maxHeaderBytes: limit, maxMarkdownBytes: limit, maxAssetBytes: 5 * limit,
  maxBytes: 32 * limit, maxFiles: 512,
};
export const capabilities = ["describe", "baseline", "plan", "preview", "release", "status", "verify", "retryBackup"];
type FileInfo = { ref: string; bytes: number; sha256: string };
type PlanRequest = Handoff & { operation: "plan"; files: FileInfo[] };
type SiteCall = { siteId: string; auth: DeviceAuth };
export type Request = { protocolVersion: 2 } & (
  | { operation: "describe"; auth?: DeviceAuth }
  | { operation: "pair"; code: string }
  | (SiteCall & (
    | { operation: "baseline"; page?: string; baseRelease?: string }
    | PlanRequest
    | { operation: "preview"; planId: string; inputDigest: string }
    | ({ operation: "release" } & Confirmation)
    | { operation: "status" | "verify"; requestId?: string; jobId?: string; releaseId?: string }
    | { operation: "retryBackup"; requestId: string; releaseId: string }
  ))
);
export type Frame = { request: Request; files: Map<string, Buffer> };
const validator = new Ajv2020({ strictTypes: false, strictRequired: false })
  .addSchema(v1).addSchema(v1Replies);
const valid = validator.compile<Request>(schema);
const response = validator.compile(responses);

export function encodeResponse(value: object) {
  const bytes = JSON.stringify(value);
  ensure(Buffer.byteLength(bytes) <= 32 * 1024 * 1024 && response(JSON.parse(bytes)), "INVALID_REQUEST");
  return bytes;
}

export function parseRequest(value: unknown): Request {
  ensure((value as { protocolVersion?: unknown })?.protocolVersion === 2, "INCOMPATIBLE_VERSION");
  ensure(valid(value), "INVALID_REQUEST");
  if (value.operation === "plan") {
    const declared = new Map<string, FileInfo>();
    let size = 0;
    for (const f of value.files) {
      size += f.bytes;
      ensure(!declared.has(f.ref) && size <= limits.maxBytes &&
        f.bytes <= (f.ref.startsWith("pages/") ? limit : limits.maxAssetBytes), "INVALID_REQUEST");
      declared.set(f.ref, f);
    }
    const used = new Set<string>();
    for (const page of value.changes) {
      ensure(page.markdownRef && declared.has(page.markdownRef), "INVALID_REQUEST");
      used.add(page.markdownRef);
      for (const asset of page.assets) {
        const f = declared.get(asset.ref);
        ensure(f && f.bytes === asset.bytes && f.sha256 === asset.sha256, "ASSET_MISMATCH");
        used.add(asset.ref);
      }
    }
    ensure(used.size === declared.size, "INVALID_REQUEST");
  }
  return value;
}

// The CLI and the desktop adapter use the very same validated manifest. Neither
// the anonymous request nor a file name selects a target, workspace or program.
export async function readFrame(input: AsyncIterable<Uint8Array>, received?: (operation: string) => void): Promise<Frame> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  let header = -1;
  let expected = -1;
  let request: Request | undefined;
  for await (const raw of input) {
    const chunk = Buffer.from(raw);
    const start = bytes;
    bytes += chunk.length;
    ensure(bytes <= limits.maxHeaderBytes + limits.maxBytes + 1, "INVALID_REQUEST");
    chunks.push(chunk);
    if (!request) {
      const nl = chunk.indexOf(10);
      if (nl === -1) {
        ensure(bytes <= limits.maxHeaderBytes, "INVALID_REQUEST");
        continue;
      }
      header = start + nl;
      ensure(header > 0 && header <= limits.maxHeaderBytes, "INVALID_REQUEST");
      const decoded = json(Buffer.concat(chunks, header));
      const operation = (decoded as { operation?: unknown })?.operation;
      if (typeof operation === "string" && (operation === "pair" || capabilities.includes(operation))) received?.(operation);
      request = parseRequest(decoded);
      expected = header + 1 + (request.operation === "plan"
        ? request.files.reduce((count, f) => count + f.bytes, 0) : 0);
    }
    ensure(bytes <= expected, "INVALID_REQUEST");
  }
  ensure(request && expected === bytes, "INVALID_REQUEST");
  const files = new Map<string, Buffer>();
  if (request.operation === "plan") {
    const data = Buffer.concat(chunks);
    let offset = header + 1;
    for (const f of request.files) {
      const content = data.subarray(offset, offset + f.bytes);
      ensure(sha256(content) === f.sha256, "ASSET_MISMATCH");
      files.set(f.ref, content);
      offset += f.bytes;
    }
  }
  return { request, files };
}

// Operator-only directory mode. Credentials never go inside the on-disk package.
export async function directoryFrame(input: string, auth: DeviceAuth): Promise<Frame> {
  const dir = await storage(input);
  const manifest = json(await file(dir, "request.json"));
  ensure(manifest && typeof manifest === "object" && !Object.hasOwn(manifest, "auth"), "INVALID_REQUEST");
  const request = parseRequest({ ...manifest, auth });
  ensure(request.operation === "plan", "INVALID_REQUEST");
  const allowed = new Set(["request.json", ...request.files.map((f) => f.ref)]);
  for (const e of await readdir(dir, { withFileTypes: true })) {
    if (e.name === "request.json") continue;
    ensure(e.isDirectory() && ["pages", "assets"].includes(e.name), "UNSAFE_INPUT");
    const sub = path.join(dir, e.name);
    await outsideLibrary(sub);
    for (const item of await readdir(sub, { withFileTypes: true })) {
      ensure(item.isFile() && allowed.has(e.name + "/" + item.name), "UNSAFE_INPUT");
    }
  }
  const files = new Map<string, Buffer>();
  for (const f of request.files) {
    const data = await file(dir, f.ref, f.bytes);
    ensure(data.length === f.bytes && sha256(data) === f.sha256, "ASSET_MISMATCH");
    files.set(f.ref, data);
  }
  return { request, files };
}

export async function withHandoff<T>(
  root: string, request: PlanRequest, files: Map<string, Buffer>, fn: (directory: string) => Promise<T>,
): Promise<T> {
  const staging = await mkdtemp(path.join(root, ".handoff-"));
  try {
    const { siteId, baseRelease, changes, withdrawals, directoryMoves } = request;
    const handoff: Handoff = { protocolVersion: 1, siteId, baseRelease, changes, withdrawals, directoryMoves };
    await writeJson(staging, "request.json", handoff);
    for (const f of request.files) {
      const data = files.get(f.ref);
      ensure(data && data.length === f.bytes && sha256(data) === f.sha256, "ASSET_MISMATCH");
      await write(staging, f.ref, data);
    }
    return await fn(staging);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
