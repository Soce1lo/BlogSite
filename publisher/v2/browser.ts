import { writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import type { Browser, BrowserContext, Page as BrowserPage, Request, Route } from "playwright-core";
import { chromium } from "playwright-core";
import { isChromiumDisconnect, withChromium, type ChromiumAttempt } from "./desktop-guard.mjs";
import { desktopRoot, desktopStatus, DesktopStop } from "./desktop-state.mjs";
import { DeliveryError, requireDelivery } from "./delivery-artifact";
import type { DeliveryInput } from "./ports";
import {
  analytics, commentBudget, comments, counterResult, discussionResult, giscusResource, isCounterRead, isDiscussionRead,
  isGiscusWidget, isPublicGiscusRead, matchesWidget, PendingReads, type Discussion,
} from "./engagement-reads";

export { isPublicGiscusRead } from "./engagement-reads";

const clientTimeout = 7_000;
const recoverableNetworkError = /net::ERR_(?:TIMED_OUT|CONNECTION_RESET|CONNECTION_CLOSED|NETWORK_CHANGED|TEMPORARILY_THROTTLED)/u;

export class BrowserVerificationError extends DeliveryError {
  constructor(readonly check: string) {
    super("ONLINE_BROWSER_FAILED");
  }
}

function classifyExternal(url: URL, request: Request) {
  if (url.origin === analytics && !url.username && !url.password && request.method() === "GET" &&
      url.pathname.startsWith("/counter/") && /\.json$/u.test(url.pathname)) {
    return "THIRD_PARTY_ANALYTICS_UNAVAILABLE";
  }
  if (isPublicGiscusRead(url, request.method(), request.resourceType())) {
    return "THIRD_PARTY_COMMENTS_UNAVAILABLE";
  }
  return undefined;
}

type BrowserInput = Pick<DeliveryInput, "previous" | "candidate" | "intent" | "target"> &
  Partial<Pick<DeliveryInput, "artifactDigest">>;
type ServiceEvent = {
  phase: string; part: string; outcome: string; status?: number;
  durationMs?: number; budgetMs?: number;
};
interface BrowserOptions {
  allowThirdParty?: boolean;
  signal?: AbortSignal;
  onServiceEvent?: (entry: ServiceEvent) => void;
  onAttempt?: (info: ChromiumAttempt) => void;
}

export async function verifyBrowser(input: BrowserInput, options: BrowserOptions = {}) {
  try {
    return await withChromium(chromium, "blogsite", async (browser, watch, { runId }) => {
      const status = await desktopStatus();
      if (status.state !== "active" || status.pid !== process.pid || status.project !== "blogsite" || status.runId !== runId) {
        throw new DesktopStop("DESKTOP_OWNER_LOST");
      }
      const started = performance.now();
      const events: Array<ServiceEvent & { elapsedMs: number }> = [];
      let count = 0;
      const onServiceEvent = (event: ServiceEvent) => {
        // Only internal stage names, resource roles, result codes and timing.
        // Never record URLs, request headers, widget messages, or response bodies.
        if (count++ < 128) events.push({ ...event, elapsedMs: Math.round(performance.now() - started) });
        options.onServiceEvent?.(event);
      };
      const warnings = new Set<string>();
      let partial = true;
      try {
        await observeBrowser(browser, input, { ...options, onServiceEvent }, watch, warnings);
        partial = false;
        return [...warnings].sort();
      } finally {
        const artifactDigest = /^[a-f0-9]{64}$/u.test(input.artifactDigest ?? "") ? input.artifactDigest : undefined;
        const summary = { runId, artifactDigest, events, truncated: count > events.length, warnings: [...warnings].sort(), partial };
        await writeFile(path.join(desktopRoot(), runId + ".services.json"), JSON.stringify(summary) + "\n",
          { mode: 0o600, flag: "wx" });
      }
    }, options.signal, { onAttempt: options.onAttempt });
  } catch (error) {
    if (error instanceof DesktopStop || error instanceof BrowserVerificationError) throw error;
    throw new DeliveryError("ONLINE_BROWSER_UNAVAILABLE");
  }
}

// A disconnect during cleanup must not turn a failed check into a
// transport failure that the supervisor could replay.
export async function runContextCheck(context: Pick<BrowserContext, "close">, check: () => Promise<void>) {
  try {
    await check();
  } catch (error) {
    try { await context.close(); } catch { /* Keep the first error. */ }
    throw error;
  }
  await context.close();
}

// Each profile has its own theme, history, renderers and request interception.
// Finish closing the first one before allocating the next in the same host.
export async function checkViewports(
  browser: Pick<Browser, "newContext">,
  checks: Record<"desktop" | "mobile", (context: BrowserContext) => Promise<void>>,
  signal?: AbortSignal,
) {
  const profiles = {
    desktop: { viewport: { width: 1440, height: 920 } },
    mobile: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true },
  };
  for (const name of ["desktop", "mobile"] as const) {
    signal?.throwIfAborted();
    const context = await browser.newContext({
      serviceWorkers: "block", colorScheme: "light", forcedColors: "none", ...profiles[name],
    });
    await runContextCheck(context, async () => {
      signal?.throwIfAborted();
      context.setDefaultTimeout(clientTimeout);
      await checks[name](context);
    });
  }
}

async function observeBrowser(browser: Browser, input: BrowserInput, options: BrowserOptions,
  watch: (context: BrowserContext) => void, warnings: Set<string>) {
  const base = new URL(input.target.baseUrl);
  const href = (route: string) => new URL(route.slice(1), base);
  let broken = false;
  const interrupted = new Set<string>();
  let active: { context: BrowserContext; topic: Discussion; confirmed: boolean; deadline: number } | undefined;
  const counterValues = new Map<string, ReturnType<typeof counterResult>>();
  const reads = new PendingReads();
  const permittedCounts = new Set(["/counter/TOTAL.json", ...input.candidate.pages
    .filter(p => p.visibility === "public").map(p => "/counter/" + encodeURIComponent(href(p.permalink).pathname) + ".json")]);
  let check = "browser-setup";
  function note(url: URL, outcome: string, status?: number, timing?: Pick<ServiceEvent, "durationMs" | "budgetMs">) {
    if (!options.onServiceEvent) return;
    const part = url.origin === analytics ? (url.pathname.endsWith("/TOTAL.json") ? "total" : "article") :
      giscusResource(url);
    options.onServiceEvent({ phase: check, part, outcome, status, ...timing });
  }
  const visible = input.candidate.pages.filter((page) => page.visibility === "public");
  const hidden = input.candidate.pages.filter((page) => page.visibility === "unlisted");
  const previous = new Map(input.previous.pages.map((page) => [page.permalink, page]));
  const changed = input.candidate.pages.filter((page) => !isDeepStrictEqual(previous.get(page.permalink), page));
  const spotlight = changed.find((page) => page.visibility === "public" && page.assets.length > 0)
    ?? changed.find((page) => page.visibility === "public")
    ?? visible.find((page) => page.assets.length > 0)
    ?? visible[0] ?? hidden[0];
  const changedUnlisted = changed.find((page) => page.visibility === "unlisted");
  const searchSample = visible.find((page) => /\p{Script=Han}/u.test(page.title)) ?? visible[0];
  const aliasPage = changed.find((page) => page.aliases.length > 0)
    ?? (input.intent !== "content" ? input.candidate.pages.find((page) => page.aliases.length > 0) : undefined);

  function noteFailure(request: Request) {
    const url = new URL(request.url());
    if (url.origin === base.origin) broken = true;
    else {
      const warning = classifyExternal(url, request);
      if (warning && options.allowThirdParty !== false) {
        note(url, "request-failed");
        warnings.add(warning);
      }
    }
  }

  async function readService(route: Route, url: URL, discussion: boolean) {
    const warning = url.origin === analytics ? "THIRD_PARTY_ANALYTICS_UNAVAILABLE" : "THIRD_PARTY_COMMENTS_UNAVAILABLE";
    const started = performance.now();
    const deadline = url.origin === comments ? active?.deadline : undefined;
    const record = (outcome: string, status?: number) => note(url, outcome, status, {
      durationMs: Math.round(performance.now() - started),
      budgetMs: deadline === undefined ? 5000 : Math.max(0, Math.ceil(deadline - started)),
    });
    try {
      const headers = await route.request().allHeaders();
      if (discussion && (headers.cookie || headers.authorization || headers["proxy-authorization"])) {
        record("credentials-blocked");
        warnings.add(warning);
        return route.abort("aborted");
      }
      delete headers.cookie;
      delete headers.authorization;
      delete headers["proxy-authorization"];
      const timeout = deadline === undefined ? 5000 : commentBudget(deadline);
      const response = await route.fetch({ headers, maxRedirects: 0, timeout });
      const status = response.status();
      try {
        if (discussion) {
          const result = discussionResult(status, await response.json().catch(() => null));
          record(result, status);
          if (result !== "unavailable" && active) {
            await route.fulfill({ response });
            active.confirmed = true;
            return;
          }
        } else if (url.origin === analytics) {
          const result = counterResult(status, await response.json().catch(() => null), url.pathname === "/counter/TOTAL.json");
          record(result.kind, status);
          // The frozen DOM stores the stable counter address, not a build-time date.
          counterValues.set(url.origin + url.pathname, result);
          if (result.kind !== "unavailable") {
            await route.fulfill({ response });
            return;
          }
        } else {
          record("http", status);
          if (response.ok()) {
            await route.fulfill({ response });
            return;
          }
        }
      } finally {
        await response.dispose();
      }
    } catch (error) {
      record(/timeout/iu.test(String(error)) ? "timeout" : "transport");
    }
    warnings.add(warning);
    await route.abort("aborted");
  }

  async function observer(context: BrowserContext) {
    watch(context);
    await context.routeWebSocket("**/*", (route) => route.close());
    await context.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const sameOrigin = url.origin === base.origin;
      if (sameOrigin && url.pathname.startsWith(base.pathname) && request.method() === "GET") return route.continue();
      if (url.origin === analytics && url.pathname === "/count") {
        // Even if a browser loses its webdriver flag, synthetic tests cannot count visits.
        return route.abort();
      }
      const api = url.origin === comments && url.pathname === "/api/discussions";
      if (url.origin === comments && active?.context !== context) return route.abort("aborted");
      const discussion = api && !!active &&
        isDiscussionRead(url, request.method(), request.resourceType(), new URL(request.frame().url()), active.topic);
      const warning = classifyExternal(url, request);
      if (warning || discussion) {
        if (options.allowThirdParty === false) {
          warnings.add("THIRD_PARTY_CHECK_SKIPPED");
          return route.abort("aborted");
        }
        if ((url.origin === analytics && !isCounterRead(url, request.method(), permittedCounts)) ||
            (isGiscusWidget(url) && (!active || !matchesWidget(url, active.topic)))) {
          warnings.add(warning ?? "THIRD_PARTY_COMMENTS_UNAVAILABLE");
          note(url, "unexpected-target");
          return route.abort("aborted");
        }
        return reads.track(readService(route, url, discussion));
      }
      if (url.origin === comments || url.origin === analytics || url.hostname === "avatars.githubusercontent.com") {
        if (url.origin === comments) note(url, "blocked");
        return route.abort();
      }
      // The iframe's fallback indicator is dispensable and must remain blocked.
      if (request.resourceType() === "image" &&
        /^https:\/\/github\.githubassets\.com\/images\/mona-loading-(?:default|dark)\.gif$/u.test(url.href) &&
        isGiscusWidget(new URL(request.frame().url()))) return route.abort();
      broken = true;
      return route.abort();
    });
    context.on("requestfailed", (request) => {
      const failure = request.failure()?.errorText ?? "";
      if (new URL(request.url()).origin === base.origin && recoverableNetworkError.test(failure)) {
        interrupted.add(request.url());
      } else if (failure !== "net::ERR_ABORTED") {
        noteFailure(request);
      }
    });
    context.on("response", (response) => {
      if (response.ok()) interrupted.delete(response.url());
      // Third-party responses, including the two expected empty states,
      // are validated in readService before they reach the page.
      if (response.status() >= 400 && new URL(response.url()).origin === base.origin) broken = true;
    });
    context.on("page", (page) => page.on("pageerror", (error) => {
      if (error.stack?.includes(comments + "/")) {
        note(new URL(comments), "page-error");
        warnings.add("THIRD_PARTY_COMMENTS_UNAVAILABLE");
      } else broken = true;
    }));
    return context.newPage();
  }

  async function visit(page: BrowserPage, route: string) {
    const location = href(route);
    counterValues.clear();
    const navigate = () => page.goto(location.href, { waitUntil: "domcontentloaded", timeout: 14_000 });
    const response = await navigate().catch(async (error: unknown) => {
      if (!(error instanceof Error) || !recoverableNetworkError.test(error.message)) throw error;
      await sleep(750);
      return navigate();
    });
    requireDelivery(
      response?.status() === 200 && new URL(page.url()).pathname === location.pathname,
      "ONLINE_BROWSER_FAILED",
    );
    await page.locator("#main-content").waitFor({ state: "visible" });
    // The saved theme is applied at module load, before Quartz dispatches the first
    // nav event. A cold browser must wait for that event to wire the controls.
    await page.waitForFunction(() =>
      document.documentElement.hasAttribute("saved-theme") &&
      typeof document.getElementById("theme")?.onclick === "function",
    );
    if (options.allowThirdParty !== false && (check === "home" || check === "desktop-article" || check === "mobile-article")) {
      const addresses = await page.locator("[data-visitor-count]").evaluateAll(nodes => nodes.map(n => n.getAttribute("data-visitor-count")!));
      if (addresses.length) {
        const deadline = performance.now() + 1000;
        while (performance.now() < deadline && addresses.some(url => !counterValues.has(url))) {
          await reads.settle();
          if (addresses.some(url => !counterValues.has(url))) await sleep(25);
        }
        await reads.settle();
        for (const [index, address] of addresses.entries()) {
          const result = counterValues.get(address);
          if (!result || result.kind === "unavailable") {
            warnings.add("THIRD_PARTY_ANALYTICS_UNAVAILABLE");
            continue;
          }
          const rendered = await page.waitForFunction(({ index, expected }) => {
            const el = document.querySelectorAll<HTMLElement>("[data-visitor-count]")[index];
            return expected === null ? el?.hidden : !!el?.getClientRects().length &&
              el.querySelector("[data-visitor-value]")?.textContent === expected;
          }, { index, expected: result.kind === "count" ? result.count : null }, { timeout: 1200, polling: 40 })
            .then(() => true, () => false);
          note(new URL(address), rendered ? "rendered" : "render-mismatch");
          if (!rendered) warnings.add("THIRD_PARTY_ANALYTICS_UNAVAILABLE");
        }
      }
    }
    const fits = await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
    requireDelivery(fits, "ONLINE_BROWSER_FAILED");
  }

  async function anchor(page: BrowserPage, selector: string) {
    const link = page.locator(selector).first();
    await link.waitFor({ state: "visible" });
    const fragment = await link.getAttribute("href");
    requireDelivery(fragment?.startsWith("#"), "ONLINE_BROWSER_FAILED");
    await link.click();
    await page.waitForFunction((expected) => location.hash === expected &&
      Boolean(document.getElementById(decodeURIComponent(expected.slice(1)))), fragment);
  }

  async function progress(page: BrowserPage) {
    const scrollable = await page.evaluate(() => document.documentElement.scrollHeight > innerHeight + 2);
    if (!scrollable) return;
    await page.evaluate(() => scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }));
    await page.waitForFunction(() => /scaleX\((?:1|0\.\d*[1-9]\d*)\)/u.test(
      document.getElementById("progress")?.style.transform ?? "",
    ));
  }

  async function sections(page: BrowserPage) {
    check = "site-sections";
    if (input.intent !== "content") {
      for (const route of ["/reading/", "/tags/", "/explore/"]) await visit(page, route);
    }
  }

  async function desktopChecks(desktop: BrowserContext) {
    const page = await observer(desktop);
    check = "home";
    await visit(page, "/");
    await page.locator("#theme").click();
    await page.waitForFunction(() => document.documentElement.getAttribute("saved-theme") === "dark");
    await visit(page, "/");
    requireDelivery(await page.locator("html").getAttribute("saved-theme") === "dark", "ONLINE_BROWSER_FAILED");

    check = "search";
    await page.locator(".graph-box .map svg").waitFor({ state: "visible" });
    await page.locator("#search").click();
    const search = page.locator("#search-dialog[open] input");
    await search.waitFor({ state: "visible" });
    if (searchSample) {
      const query = /\p{Script=Han}+/u.exec(searchSample.title)?.[0] ?? searchSample.title;
      await search.fill(query);
      await page.locator(`#results a[href="${href(searchSample.permalink).pathname}"]`).waitFor({ state: "visible" });
    } else {
      await page.waitForFunction(() => document.getElementById("results")?.textContent?.includes("没有找到"));
    }
    const hiddenPaths = hidden.map((item) => href(item.permalink).pathname);
    requireDelivery(await page.locator("#results a").evaluateAll((anchors, excluded) =>
      anchors.every((node) => !excluded.includes(new URL((node as HTMLAnchorElement).href).pathname)), hiddenPaths),
    "ONLINE_BROWSER_FAILED");
    await page.locator("#search-dialog [data-close]").click();
    await page.locator("#search-dialog").waitFor({ state: "hidden" });
    check = "graph";
    await page.locator('[data-open="graph-dialog"]').first().click();
    await page.locator("#graph-dialog[open] .map svg").waitFor({ state: "visible" });
    const graphNodes = await page.locator("#graph-dialog .map a.node").evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("href")).sort());
    requireDelivery(
      isDeepStrictEqual(graphNodes, visible.map((item) => href(item.permalink).pathname).sort()),
      "ONLINE_BROWSER_FAILED",
    );
    await page.locator("#graph-dialog [data-close]").click();
    await page.locator("#graph-dialog").waitFor({ state: "hidden" });

    if (spotlight) {
      check = "desktop-article";
      await visit(page, spotlight.permalink);
      requireDelivery(await page.locator("body").getAttribute("data-view") === "article", "ONLINE_BROWSER_FAILED");
      await page.locator("#focus").click();
      await page.locator('body.focused #focus[aria-pressed="true"]').waitFor({ state: "visible" });
      await page.locator("#focus").click();
      if (await page.locator(".desktop-toc .outline a").count()) {
        await anchor(page, ".desktop-toc .outline a");
      }
      check = "reading-progress";
      await progress(page);
      check = "article-image";
      if (spotlight.assets.length) {
        const images = page.locator("article img");
        requireDelivery(await images.count() > 0, "ONLINE_BROWSER_FAILED");
        await images.first().scrollIntoViewIfNeeded();
        await page.waitForFunction(() => {
          const image = document.querySelector("article img") as HTMLImageElement | null;
          return image?.complete && image.naturalWidth > 0;
        });
        await images.first().click();
        await page.locator("#picture[open] img").waitFor({ state: "visible" });
        check = "article-image-close";
        await page.locator("#picture [data-close]").click();
        await page.locator("#picture").waitFor({ state: "hidden" });
      }

      const commentsButton = page.locator("[data-comments-load]");
      if (input.intent !== "content" && options.allowThirdParty !== false && await commentsButton.isVisible()) {
        active = {
          context: desktop, confirmed: false, deadline: performance.now() + 15_000,
          topic: { page: href(spotlight.permalink).href, term: spotlight.originalPermalink.slice(1, -1) },
        };
        check = "comments";
        try {
          await commentsButton.click();
          check = "comments-frame";
          await page.waitForFunction(() => {
            const section = document.querySelector("[data-github-comments]");
            const frame = section?.querySelector("iframe.giscus-frame");
            return frame && !section?.hasAttribute("aria-busy") &&
              section?.querySelector("[data-comments-status]")?.hasAttribute("hidden");
          }, undefined, { timeout: commentBudget(active.deadline) });
          // A resize message can describe a spinner or an error screen.
          check = "comments-editor";
          const frame = page.frameLocator("[data-github-comments] iframe.giscus-frame");
          await frame.locator(".gsc-main textarea, .gsc-main .gsc-comment").first()
            .waitFor({ state: "visible", timeout: commentBudget(active.deadline) });
          await reads.settle();
          if (!active.confirmed) throw new Error("No verified discussion response");
          note(new URL(comments), "editor-or-thread");
        } catch {
          note(new URL(comments), check === "comments-editor" ? "editor-unavailable" : "frame-unavailable");
          warnings.add("THIRD_PARTY_COMMENTS_UNAVAILABLE");
        } finally {
          active = undefined;
        }
      }
    }

    check = "unlisted";
    if (changedUnlisted && changedUnlisted !== spotlight) {
      await visit(page, changedUnlisted.permalink);
      requireDelivery(
        await page.locator('meta[name="robots"]').getAttribute("content") === "noindex,nofollow",
        "ONLINE_BROWSER_FAILED",
      );
    }
    check = "alias";
    if (aliasPage) {
      const alias = href(aliasPage.aliases[0]);
      alias.search = "?publisher-verification=1";
      alias.hash = "#publisher-verification";
      const destination = href(aliasPage.permalink);
      destination.search = alias.search;
      destination.hash = alias.hash;
      await page.goto(alias.href, { waitUntil: "commit" }).catch(() => {});
      await page.waitForURL(destination.href);
      await page.locator("#main-content").waitFor({ state: "visible" });
    }
    await sections(page);
    await reads.settle();
    check = "desktop-resources";
    requireDelivery(!broken && interrupted.size === 0, "ONLINE_BROWSER_FAILED");
  }

  async function mobileChecks(handheld: BrowserContext) {
    check = "mobile-menu";
    const mobile = await observer(handheld);
    await visit(mobile, "/");
    await mobile.locator("#menu").click();
    await mobile.locator('body.browse #directory').waitFor({ state: "visible" });
    if (spotlight) {
      check = "mobile-article";
      await visit(mobile, spotlight.permalink);
      if (await mobile.locator("#toc-button").count()) {
        await mobile.locator("#toc-button").click();
        await anchor(mobile, "#toc-dialog[open] .outline a");
      }
    }
    await sections(mobile);
    await reads.settle();
  }

  try {
    await checkViewports(browser, { desktop: desktopChecks, mobile: mobileChecks }, options.signal);
    check = "first-party-resources";
    requireDelivery(!broken && interrupted.size === 0, "ONLINE_BROWSER_FAILED");
  } catch (error) {
    if (error instanceof BrowserVerificationError || isChromiumDisconnect(error)) throw error;
    throw new BrowserVerificationError(check);
  }
}
