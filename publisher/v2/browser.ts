import { access } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import type { Browser, BrowserContext, Page as BrowserPage, Request } from "playwright-core";
import { chromium } from "playwright-core";
import { DeliveryError, requireDelivery } from "./delivery-artifact";
import type { DeliveryInput } from "./ports";

const chrome = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const analytics = "https://soce1lo.goatcounter.com";
const comments = "https://giscus.app";
const clientTimeout = 7_000;
const recoverableNetworkError = /net::ERR_(?:TIMED_OUT|CONNECTION_RESET|CONNECTION_CLOSED|NETWORK_CHANGED|TEMPORARILY_THROTTLED)/u;

export class BrowserVerificationError extends DeliveryError {
  constructor(readonly check: string) {
    super("ONLINE_BROWSER_FAILED");
  }
}

function isGiscusWidget(url: URL) {
  return url.origin === comments && /^\/[a-z\d-]+\/widget$/iu.test(url.pathname);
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

function classifyExternal(url: URL, request: Request) {
  if (url.origin === analytics && url.pathname.startsWith("/counter/") && /\.json$/u.test(url.pathname) && !url.search) {
    return "THIRD_PARTY_ANALYTICS_UNAVAILABLE";
  }
  if (isPublicGiscusRead(url, request.method(), request.resourceType())) {
    return "THIRD_PARTY_COMMENTS_UNAVAILABLE";
  }
  return undefined;
}

export async function verifyBrowser(
  input: DeliveryInput,
  options: { executablePath?: string; allowThirdParty?: boolean } = {},
) {
  let browser: Browser;
  try {
    const executablePath = options.executablePath ?? chrome;
    await access(executablePath);
    browser = await chromium.launch({
      executablePath,
      headless: true,
      timeout: 18_000,
      env: { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8", TMPDIR: "/tmp" },
    });
  } catch {
    throw new DeliveryError("ONLINE_BROWSER_UNAVAILABLE");
  }
  const overall = setTimeout(() => void browser.close().catch(() => {}), 100_000);
  const base = new URL(input.target.baseUrl);
  const href = (route: string) => new URL(route.slice(1), base);
  const warnings = new Set<string>();
  let broken = false;
  const interrupted = new Set<string>();
  let activeCommentsContext: BrowserContext | undefined;
  let check = "browser-setup";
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
      if (warning && options.allowThirdParty !== false) warnings.add(warning);
    }
  }

  async function observer(context: BrowserContext) {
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
      const warning = classifyExternal(url, request);
      if (warning && options.allowThirdParty === false) {
        warnings.add("THIRD_PARTY_CHECK_SKIPPED");
        return route.abort();
      }
      if (url.origin === comments && activeCommentsContext !== context) return route.abort("aborted");
      if (warning && request.method() === "GET") {
        try {
          const headers = await request.allHeaders();
          delete headers.cookie;
          delete headers.authorization;
          delete headers["proxy-authorization"];
          const response = await route.fetch({ headers, maxRedirects: 0, timeout: 5_000 });
          if (response.ok()) return route.fulfill({ response });
        } catch {
          // An optional integration cannot prevent authorization of verified first-party files.
        }
        if (url.origin !== comments || activeCommentsContext === context) warnings.add(warning);
        return route.abort();
      }
      if (url.origin === comments || url.origin === analytics || url.hostname === "avatars.githubusercontent.com") {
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
      if (response.status() >= 400) noteFailure(response.request());
    });
    context.on("page", (page) => page.on("pageerror", (error) => {
      if (error.stack?.includes(comments + "/")) warnings.add("THIRD_PARTY_COMMENTS_UNAVAILABLE");
      else broken = true;
    }));
    return context.newPage();
  }

  async function visit(page: BrowserPage, route: string) {
    const location = href(route);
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

  try {
    const contextOptions = { serviceWorkers: "block", colorScheme: "light", forcedColors: "none" } as const;
    const desktop = await browser.newContext({ ...contextOptions, viewport: { width: 1440, height: 920 } });
    const handheld = await browser.newContext({
      ...contextOptions, viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    });
    for (const context of [desktop, handheld]) context.setDefaultTimeout(clientTimeout);
    const page = await observer(desktop);
    const mobile = await observer(handheld);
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

    check = "mobile-menu";
    await visit(mobile, "/");
    await mobile.locator("#menu").click();
    await mobile.locator('body.browse #directory').waitFor({ state: "visible" });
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

      check = "mobile-article";
      await visit(mobile, spotlight.permalink);
      if (await mobile.locator("#toc-button").count()) {
        await mobile.locator("#toc-button").click();
        await anchor(mobile, "#toc-dialog[open] .outline a");
      }

      const commentsButton = page.locator("[data-comments-load]");
      if (input.intent !== "content" && options.allowThirdParty !== false && await commentsButton.isVisible()) {
        activeCommentsContext = desktop;
        try {
          await commentsButton.click();
          await page.waitForFunction(() => {
            const section = document.querySelector("[data-github-comments]");
            const frame = section?.querySelector("iframe.giscus-frame");
            return frame && !section?.hasAttribute("aria-busy") &&
              section?.querySelector("[data-comments-status]")?.hasAttribute("hidden");
          });
        } catch {
          warnings.add("THIRD_PARTY_COMMENTS_UNAVAILABLE");
        } finally {
          activeCommentsContext = undefined;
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
    check = "site-sections";
    if (input.intent !== "content") {
      for (const route of ["/reading/", "/tags/", "/explore/"]) {
        await visit(page, route);
        await visit(mobile, route);
      }
    }
    check = "first-party-resources";
    requireDelivery(!broken && interrupted.size === 0, "ONLINE_BROWSER_FAILED");
    return [...warnings].sort();
  } catch (error) {
    if (error instanceof BrowserVerificationError) throw error;
    throw new BrowserVerificationError(check);
  } finally {
    clearTimeout(overall);
    await browser.close().catch(() => {});
  }
}
