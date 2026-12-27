import { counterQuery, formatVisitCount } from "../../src/lib/engagement";
import { productionTarget, services } from "../site/engagement";

export const analytics = "https://soce1lo.goatcounter.com";
export const comments = "https://giscus.app";
export type Discussion = { page: string; term: string };

export function isCounterRead(url: URL, method: string, allowedPaths: ReadonlySet<string>, now = Date.now()) {
  // Permit the bare address for older frozen releases. Account for requests
  // already in flight when the UTC interval changes, but no arbitrary queries.
  return method === "GET" && url.origin === analytics && !url.username && !url.password && !url.hash &&
    url.pathname.startsWith("/counter/") && url.pathname.endsWith(".json") &&
    allowedPaths.has(url.pathname) && (url.search === "" ||
      url.search === counterQuery(now) || url.search === counterQuery(now - 60_000));
}

// The verifier stops at the reader's slow-loading threshold. All requests
// share this deadline. Playwright treats zero as infinite.
export function commentBudget(deadline: number, now = performance.now()) {
  const remaining = Math.ceil(deadline - now);
  if (remaining <= 0 || !Number.isFinite(remaining)) throw new Error("Comment load timeout");
  return Math.min(15_000, remaining);
}

// Playwright owns each intercepted request until the response reaches the
// page. Include reads started by a response while the first batch drains.
export class PendingReads {
  private readonly pending = new Set<Promise<void>>();

  async track(read: Promise<void>) {
    this.pending.add(read);
    try {
      await read;
    } finally {
      this.pending.delete(read);
    }
  }

  async settle() {
    while (this.pending.size) await Promise.all(this.pending);
  }
}

export function isGiscusWidget(url: URL) {
  return url.origin === comments && /^\/[a-z\d-]+\/widget$/iu.test(url.pathname);
}

// Only fixed labels leave the verifier. Never log URLs or values derived from
// a discussion identifier. Classification does not grant network access.
export function giscusResource(url: URL) {
  const path = url.pathname;
  if (path === "/client.js") return "client";
  if (isGiscusWidget(url)) return "widget";
  if (path === "/api/discussions") return "discussion";
  if (path === "/default.css") return "default-style";
  if (path.endsWith(".css")) return "widget-style";
  if (path.endsWith("Manifest.js")) return "manifest";
  if (path.startsWith("/_next/static/chunks/webpack-")) return "bootstrap";
  if (path.startsWith("/_next/static/chunks/pages/widget-")) return "widget-script";
  if (path.startsWith("/_next/static/chunks/")) return "chunk";
  return "widget-resource";
}

export function isPublicGiscusRead(url: URL, method: string, resourceType: string) {
  if (url.origin !== comments || url.username || url.password || method !== "GET") return false;
  if (resourceType === "document") return isGiscusWidget(url);
  if (url.search) return false;
  if (resourceType === "script") {
    return url.pathname === "/client.js" ||
      /^\/_next\/static\/chunks\/(?:pages\/)?[\w.-]+\.js$/u.test(url.pathname) ||
      /^\/_next\/static\/[\w-]+\/_(?:build|ssg)Manifest\.js$/u.test(url.pathname);
  }
  return resourceType === "stylesheet" && (
    url.pathname === "/default.css" ||
    /^\/_next\/static\/css\/[\w-]+\.css$/u.test(url.pathname) ||
    /^\/themes\/noborder_(?:light|dark)\.css$/u.test(url.pathname)
  );
}

function exact(params: URLSearchParams, fields: Record<string, string>) {
  return Object.entries(fields).every(([key, value]) => params.getAll(key).length === 1 && params.get(key) === value);
}

export function matchesWidget(url: URL, topic: Discussion) {
  const cfg = services.giscus;
  return !!cfg && topic.page.startsWith(productionTarget.baseUrl) && isGiscusWidget(url) &&
    !url.username && !url.password && url.searchParams.getAll("session").length <= 1 &&
    ["", "null"].includes(url.searchParams.get("session") ?? "") &&
    exact(url.searchParams, {
      repo: cfg.repo, repoId: cfg.repoId, category: cfg.category, categoryId: cfg.categoryId,
      term: topic.term, strict: "1", origin: topic.page + "#article-discussion", backLink: topic.page,
    });
}

// Only the initial anonymous discussion lookup, from its own verified widget.
// The ordinary static resource policy continues to reject all API calls.
export function isDiscussionRead(url: URL, method: string, resourceType: string, frame: URL, topic: Discussion) {
  const cfg = services.giscus;
  if (!cfg || url.origin !== comments || url.username || url.password || method !== "GET" ||
      resourceType !== "fetch" || url.pathname !== "/api/discussions" || url.hash || !matchesWidget(frame, topic)) return false;
  const query = url.searchParams;
  return query.size === 6 && exact(query, {
    repo: cfg.repo, term: topic.term, category: cfg.category, number: "0", strict: "true",
  }) && (query.get("first") === "15" || query.get("last") === "15");
}

export function discussionResult(status: number, payload: unknown) {
  if (!payload || typeof payload !== "object") return "unavailable";
  if (status === 404 && "error" in payload && payload.error === "Discussion not found") return "empty";
  if (status === 200 && !("error" in payload) && "discussion" in payload && payload.discussion &&
      typeof payload.discussion === "object" && "id" in payload.discussion &&
      typeof payload.discussion.id === "string" && payload.discussion.id.length > 0) return "thread";
  return "unavailable";
}

export function counterResult(status: number, data: unknown, total: boolean) {
  const count = formatVisitCount(data);
  if (status === 200 && count !== null) return { kind: "count", count } as const;
  // GoatCounter also returns a JSON zero with HTTP 404 for an unvisited
  // article. Never turn this into a displayed zero or accept it for TOTAL.
  if (!total && status === 404 && count === "0" && data && typeof data === "object" &&
      Object.keys(data).every(key => key === "count" || key === "count_unique")) return { kind: "empty" } as const;
  return { kind: "unavailable" } as const;
}
