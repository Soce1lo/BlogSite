import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Ajv2020 } from "ajv/dist/2020.js";
import schema from "../contracts/publishing/protocol/v1/schema.json" with { type: "json" };

export const root = fileURLToPath(new URL("../", import.meta.url));
export const protocolVersion = schema.$defs.handoff.properties.protocolVersion.const;
export const snapshotVersion = schema.$defs.snapshot.properties.snapshotVersion.const;
export const capabilities = ["describe", "baseline", "plan", "preview"] as const;
export const errors = {
  INCOMPATIBLE_VERSION: "交接协议或快照版本不兼容。",
  INVALID_REQUEST: "请检查交接格式、日期、字段和所需参数。",
  UNSAFE_INPUT: "内容或文件不符合公开交接边界，请在来源端核对。",
  ASSET_MISMATCH: "附件声明、共享地址或文件字节不一致。",
  BASE_MISSING: "未找到可信基准。请先导入已核对的快照。",
  BASE_MISMATCH: "站点、版本或基准摘要不匹配，请重新对账。",
  ROUTE_CONFLICT: "地址已占用、已撤下或与保留路由冲突。",
  SOURCE_CHANGED: "首发信息、构建依据或已冻结的文件发生变化，请重新制定计划。",
  DEPENDENCY_CONFLICT: "存在无法分离的站内引用，请核对受影响的页面。",
  PLAN_EXPIRED: "预览已到期，请重新制定计划。",
  BUILD_FAILED: "Quartz 构建或静态文件检查未通过。",
  QUARTZ_MISSING: "缺少锁定的 Quartz 运行环境。请先运行 pnpm publisher:setup。",
  NOT_AVAILABLE: "本版本仅开放本地计划和预览，未启用对外交付。",
  IO_ERROR: "本地文件或监听操作失败。请检查目录、权限和参数。",
};

export type Code = keyof typeof errors;
export class PublishingError extends Error {
  constructor(
    readonly code: Code,
    readonly routes: string[] = [],
  ) {
    super(errors[code]);
  }
}

export function ensure(ok: unknown, code: Code, routes: string[] = []): asserts ok {
  if (!ok) throw new PublishingError(code, routes);
}

export interface Asset {
  ref: string;
  publicPath: string;
  mediaType: string;
  bytes: number;
  sha256: string;
}
export type Target = { repository: string; branch: "gh-pages"; baseUrl: string };
export type Directory = { path: string[]; permalink: string };

interface Metadata {
  permalink: string;
  title: string;
  description?: string;
  directory: string[];
  visibility: "public" | "unlisted";
  showInDirectory: boolean;
  firstPublished: string;
  updatedAt?: string;
  collection?: "blog" | "notes" | "projects";
  category?: string;
  outputKind?: "thought" | "learned" | "built" | "revised";
  topic?: string;
  series?: string;
  seriesOrder?: number;
  tags?: string[];
  assets: Asset[];
}
export interface Change extends Metadata {
  operation: "create" | "update";
  previousPermalink?: string;
  aliases?: string[];
  markdownRef?: string;
  markdown?: string;
}
export interface Page extends Metadata {
  originalPermalink: string;
  aliases: string[];
  markdownRef: string;
  markdownSha256: string;
}
export interface Handoff {
  protocolVersion: number;
  siteId: string;
  baseRelease: string;
  changes: Change[];
  withdrawals: string[];
  directoryMoves?: { from: string[]; to: string[] }[];
}
export interface Snapshot {
  snapshotVersion: number;
  siteId: string;
  baseRelease: string;
  target: Target;
  pages: Page[];
  directories: Directory[];
  retiredRoutes: string[];
}
export interface Bundle {
  snapshot: Snapshot;
  files: Map<string, Buffer>;
}

const validator = new Ajv2020({ strictRequired: false, strictTypes: false }).addSchema(schema);
const handoff = validator.getSchema<Handoff>(schema.$id)!;
const snapshot = validator.getSchema<Snapshot>(schema.$id + "#/$defs/snapshot")!;

export function validateSnapshot(value: unknown): asserts value is Snapshot {
  ensure((value as Snapshot)?.snapshotVersion === snapshotVersion, "INCOMPATIBLE_VERSION");
  ensure(snapshot(value), "INVALID_REQUEST");
}

export function validateRequest(value: unknown): asserts value is Handoff {
  ensure((value as Handoff)?.protocolVersion === protocolVersion, "INCOMPATIBLE_VERSION");
  ensure(handoff(value), "INVALID_REQUEST");
}

export function sha256(bytes: string | Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function canonical(value: unknown): string {
  return JSON.stringify(value, (_, item) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.keys(item)
            .sort()
            .map((key) => [key, item[key]]),
        )
      : item,
  );
}

export const digest = (value: unknown) => sha256(canonical(value));

export function sitePath(target: Target, route: string): string {
  return new URL(target.baseUrl).pathname + route.slice(1);
}
