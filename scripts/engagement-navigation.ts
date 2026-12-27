import { setTimeout as delay } from "node:timers/promises";
import type { Page, Request, Response } from "playwright-core";
import { productionTarget } from "../publisher/site/engagement";
import { DesktopStop } from "../publisher/v2/desktop-state.mjs";

const site = new URL(productionTarget.baseUrl);
const transient = new Set([
  "ERR_CONNECTION_RESET", "ERR_CONNECTION_CLOSED", "ERR_NETWORK_CHANGED", "ERR_TEMPORARILY_THROTTLED",
]);
const known = new Set([...transient, "ERR_ABORTED", "ERR_TIMED_OUT", "ERR_CONNECTION_TIMED_OUT",
  "ERR_NAME_NOT_RESOLVED", "ERR_INTERNET_DISCONNECTED", "ERR_CONNECTION_REFUSED", "ERR_EMPTY_RESPONSE",
  "ERR_CERT_AUTHORITY_INVALID", "ERR_CERT_DATE_INVALID", "ERR_CERT_COMMON_NAME_INVALID", "ERR_SSL_PROTOCOL_ERROR",
  "ERR_HTTP2_PROTOCOL_ERROR", "ERR_QUIC_PROTOCOL_ERROR", "ERR_PROXY_CONNECTION_FAILED",
  "ERR_TUNNEL_CONNECTION_FAILED", "ERR_PROXY_AUTH_REQUESTED", "ERR_FAILED"]);

// Do not copy arbitrary exception text, URLs or header values into a report.
function networkCode(value?: string) {
  const code = /^(?:page\.goto: )?net::(ERR_[A-Z0-9_]+)(?=\s|$)/u.exec(value ?? "")?.[1];
  return code && known.has(code) ? code : undefined;
}

export type NavigationAttempt = {
  key: "blog" | "notes" | "projects" | "blocked" | "slow";
  attempt: number;
  durationMs: number;
  outcome: "committed" | "http-error" | "redirect" | "no-response" | "network" | "timeout" | "closed" | "failed";
  status?: number;
  code?: string;
};

// One public document GET, with at most one recovery before any response.
// Never repeat a committed page, an interaction, a context or a browser launch.
export async function openArticle(page: Page, target: URL, key: NavigationAttempt["key"], attempts: NavigationAttempt[],
  clock = { now: () => performance.now(), wait: (ms: number) => delay(ms) }) {
  if (target.origin !== site.origin || target.username || target.password || target.search || target.hash ||
    !target.pathname.startsWith(site.pathname) ||
    !/^(?:blog|notes|projects)\/(?:[\w-]+\/)+$/u.test(target.pathname.slice(site.pathname.length))) {
    throw new Error("无效的公开文章地址");
  }
  const deadline = clock.now() + 14_000;
  const pause = 750;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const start = clock.now();
    const timeout = Math.floor(deadline - start);
    if (timeout <= 0 || page.isClosed()) throw new Error("无法继续文章导航");
    let status: number | undefined;
    let failedCode: string | undefined;
    const observed = (res: Response) => {
      if (res.request().isNavigationRequest()) status = res.status();
    };
    const failed = (req: Request) => {
      if (!req.isNavigationRequest() || req.url() !== target.href || req.method() !== "GET" || req.redirectedFrom()) return;
      // Some early failures have no associated frame. Fail closed in that case.
      try {
        if (req.frame() === page.mainFrame()) failedCode = networkCode(req.failure()?.errorText);
      } catch { failedCode = undefined; }
    };
    page.on("response", observed);
    page.on("requestfailed", failed);
    let response: Response | null;
    try {
      response = await page.goto(target.href, { waitUntil: "commit", timeout });
    } catch (error) {
      if (error instanceof DesktopStop) throw error;
      const code = error instanceof Error ? networkCode(error.message) : undefined;
      const outcome = page.isClosed() ? "closed" : error instanceof Error && error.name === "TimeoutError"
        ? "timeout" : code || failedCode ? "network" : "failed";
      attempts.push({ key, attempt, durationMs: Math.round(clock.now() - start), outcome,
        code: code ?? failedCode, ...(status === undefined ? {} : { status }) });
      if (attempt !== 1 || outcome !== "network" || status !== undefined || !code || code !== failedCode ||
        !transient.has(code) || deadline - clock.now() <= pause) throw error;
      await clock.wait(pause);
      if (page.isClosed() || status !== undefined) throw error;
      continue;
    } finally {
      page.off("response", observed);
      page.off("requestfailed", failed);
    }
    const outcome = !response ? "no-response" :
      response.request().redirectedFrom() || response.url() !== target.href || page.url() !== target.href ? "redirect" :
      response.status() !== 200 ? "http-error" : "committed";
    attempts.push({ key, attempt, durationMs: Math.round(clock.now() - start), outcome, status: response?.status() });
    if (outcome !== "committed") throw new Error("文章导航未取得预期响应");
    return;
  }
}
