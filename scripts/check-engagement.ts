import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import path from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { counterUrl, formatVisitCount } from "../src/lib/engagement";
import { file, json, outsideLibrary } from "../publisher/files";
import { digest, validateSnapshot } from "../publisher/protocol";
import { productionTarget, services } from "../publisher/site/engagement";
import { screens } from "./utils/design-checks";
import { openArticle, type NavigationAttempt } from "./engagement-navigation";
import { runContextCheck, verifyBrowser } from "../publisher/v2/browser";
import { analytics, comments, giscusResource, isCounterRead, isDiscussionRead, isGiscusWidget, isPublicGiscusRead,
  matchesWidget } from "../publisher/v2/engagement-reads";
import { withChromium } from "../publisher/v2/desktop-guard.mjs";
import { desktopStatus, DesktopStop, requireIdleDesktop } from "../publisher/v2/desktop-state.mjs";

const site = new URL(productionTarget.baseUrl);
const examples = [
  ["blog", "electric-toothbrush-value-first-buying", 1440, 920],
  ["notes", "i2c-protocol-basics", 834, 1112],
  ["projects", "qemu-machine-device-lab", 390, 844],
] as const;

// Read the public index rather than guessing which previously published routes
// are still discoverable. Never accept a user-supplied remote origin.
async function publicPaths() {
  const response = await fetch(new URL("static/contentIndex.json", site), {
    credentials: "omit", redirect: "error", signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error();
  return Object.values(await response.json() as Record<string, { href: string }>).map(item => item.href);
}

async function samplePages() {
  const paths = await publicPaths();
  return examples.flatMap(([kind, preferred, width, height]) => {
    const prefix = site.pathname + kind + "/";
    const target = prefix + preferred + "/";
    const route = paths.includes(target) ? target : paths.find(p => p.startsWith(prefix) && /^\/[\w/-]+\/$/u.test(p));
    return route ? [{ kind, url: new URL(route, site), width, height }] : [];
  });
}

// Check the real public page with analytics writes blocked at the network
// boundary. Resize the same page for all screenshots, without reloading it.
async function inspectCounter(route: string) {
  if (!/^\/(?:[\w-]+\/)+$/u.test(route) || !services.goatcounter) throw new Error("无效的站内路径");
  const target = new URL(route.slice(1), site);
  if (!(await publicPaths()).includes(target.pathname)) throw new Error("该路径未列入公开索引");
  const paths = [target.pathname, "TOTAL"].map(p => new URL(counterUrl(services.goatcounter!, p)).pathname);
  const allowed = new Set(paths);
  await mkdir("output/playwright", { recursive: true });
  let output = await mkdtemp("output/playwright/design-counter-");
  let runId = "", pixelAttempts = 0, passed = false;
  const reads: { scope: string; status: number; query: string; count: string | null; age: string | null }[] = [];
  const layouts: { name: string; value: string; visible: boolean; fits: boolean }[] = [];
  const valid = () => pixelAttempts === 0 && reads.every(r => r.count !== null && r.query) &&
    layouts.every(l => l.visible && l.fits && l.value === reads[0]?.count);
  const report = async () => {
    const data = { runId, route, reads, layouts, pixelAttempts, passed };
    await writeFile(path.join(output, "report.json"), JSON.stringify(data, null, 2) + "\n");
    console.log(JSON.stringify(data));
  };
  try {
    await withChromium(chromium, "blogsite", async (browser, watch, info) => {
      const status = await desktopStatus();
      if (status.state !== "active" || status.pid !== process.pid || status.runId !== info.runId) {
        throw new DesktopStop("DESKTOP_OWNER_LOST");
      }
      if (runId) {
        if (!valid()) process.exitCode = 1;
        await report();
        output = await mkdtemp("output/playwright/design-counter-");
        reads.length = layouts.length = pixelAttempts = 0;
      }
      runId = info.runId;
      console.log(runId, output);
      const context = await browser.newContext({ serviceWorkers: "block", reducedMotion: "reduce", colorScheme: "light" });
      watch(context);
      context.setDefaultTimeout(6000);
      await runContextCheck(context, async () => {
        await context.routeWebSocket("**/*", socket => socket.close());
        await context.route("**/*", requestRoute => {
          const request = requestRoute.request();
          const u = new URL(request.url());
          if (u.origin === analytics && u.pathname === "/count") pixelAttempts++;
          if (u.origin === site.origin && u.pathname.startsWith(site.pathname) && request.method() === "GET") {
            return requestRoute.continue();
          }
          if (isCounterRead(u, request.method(), allowed)) return requestRoute.continue();
          return requestRoute.abort("aborted");
        });
        const page = await context.newPage();
        const responses = paths.map(pathname => page.waitForResponse(response => {
          const url = new URL(response.url());
          return url.origin === analytics && url.pathname === pathname;
        }, { timeout: 20000 }).catch(() => null));
        await page.goto(target.href, { waitUntil: "domcontentloaded", timeout: 15000 });
        if (page.url() !== target.href || !await page.evaluate(() => navigator.webdriver)) throw new Error();
        for (const [i, response] of (await Promise.all(responses)).entries()) {
          if (!response) throw new Error("没有计数响应");
          const count = response.ok() ? formatVisitCount(await response.json()) : null;
          reads.push({ scope: i ? "site" : "page", status: response.status(), count,
            query: new URL(response.url()).search, age: await response.headerValue("age") });
        }
        const counter = page.locator(".meta [data-visitor-count]");
        if (reads[0].count !== null) await counter.waitFor({ state: "visible" });
        for (const { name, width, height } of screens) {
          await page.setViewportSize({ width, height });
          const result = await counter.evaluate(async el => {
            // Let the sticky navigation repaint after each viewport change,
            // as in design-review. A synchronous layout read can precede paint.
            await document.fonts.ready;
            for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
            const box = el.getBoundingClientRect();
            const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            return {
              value: el.querySelector("[data-visitor-value]")?.textContent ?? "",
              visible: !!box.width && !!box.height && box.top >= 0 && box.bottom <= innerHeight && el.contains(hit),
              fits: box.left >= 0 && box.right <= innerWidth && document.documentElement.scrollWidth <= innerWidth,
            };
          });
          layouts.push({ name, ...result });
          await page.screenshot({ path: path.join(output, name + ".png"), animations: "disabled" });
        }
      });
    });
    passed = valid() && reads.length === 2 && layouts.length === screens.length;
    if (!passed) process.exitCode = 1;
  } finally {
    await report();
  }
}

async function publisher(release: string) {
  if (!/^[0-9a-f]{40}$/u.test(release)) throw new Error();
  const dir = path.join(userInfo().homedir, "Library/Application Support/BlogSite/publisher-v2/releases", release);
  if (await realpath(dir) !== dir) throw new Error();
  await outsideLibrary(dir);
  const snapshot = json(await file(dir, "content/snapshot.json"));
  validateSnapshot(snapshot);
  if (snapshot.baseRelease !== release || digest(snapshot.target) !== digest(productionTarget)) throw new Error();
  const events: unknown[] = [];
  const warnings = await verifyBrowser({ candidate: snapshot, previous: snapshot, target: productionTarget, intent: "site" }, {
    onAttempt: () => { events.length = 0; },
    onServiceEvent: event => events.push(event),
  });
  console.log(JSON.stringify({ warnings, events }));
  if (warnings.length) process.exitCode = 1;
}

async function checkArticle(context: BrowserContext, page: Page,
  sample: Awaited<ReturnType<typeof samplePages>>[number], output: string, scenario: "normal" | "blocked" | "slow",
  navigation: NavigationAttempt[]) {
  const { kind, url, width, height } = sample;
  const key = scenario === "normal" ? kind : scenario;
  const block = scenario === "blocked";
  const gate = scenario === "slow" ? Promise.withResolvers<void>() : undefined;
  let held = false, clients = 0, widgets = 0;
  let filter = block;
  const events: string[] = [];
  let topic: { term: string; page: string } | undefined;
  const counters = new Set(["/counter/TOTAL.json", "/counter/" + encodeURIComponent(url.pathname) + ".json"]);
  await context.route("**/*", async route => {
    const req = route.request();
    const remote = new URL(req.url());
    if (req.method() !== "GET" || remote.username || remote.password) return route.abort("aborted");
    if (remote.origin === site.origin && remote.pathname.startsWith(site.pathname)) return route.continue();
    const counter = isCounterRead(remote, req.method(), counters);
    const discussion = topic && remote.origin === comments && remote.pathname === "/api/discussions" &&
      isDiscussionRead(remote, req.method(), req.resourceType(), new URL(req.frame().url()), topic);
    const widget = topic && isPublicGiscusRead(remote, req.method(), req.resourceType()) &&
      (!isGiscusWidget(remote) || matchesWidget(remote, topic));
    if (remote.origin === analytics && remote.pathname === "/count") events.push("pixel-blocked");
    if (remote.origin === comments && !topic) events.push("premature");
    if (discussion && filter) {
      events.push("simulated-disconnect");
      return route.abort("failed");
    }
    // No writes, auth flow, signed-in browser state, or real counting pixels.
    if (!counter && !widget && !discussion) return route.abort("aborted");
    const headers = await req.allHeaders();
    if (headers.cookie || headers.authorization || headers["proxy-authorization"]) return route.abort("aborted");
    if (widget) {
      const part = giscusResource(remote);
      if (part === "client") clients++;
      if (part === "widget") widgets++;
      // Delay one already permitted script locally. Do not slow the server,
      // block the whole site, replace responses, or trigger another click.
      if (gate && !held && part === "bootstrap") {
        held = true;
        await gate.promise;
      }
    }
    return route.continue();
  });
  page.on("response", res => {
    const u = new URL(res.url());
    if (u.origin === analytics) events.push((u.pathname.endsWith("TOTAL.json") ? "total:" : "count:") + res.status());
    if (u.origin === comments && u.pathname === "/api/discussions") events.push("discussion:" + res.status());
  });
  await page.setViewportSize({ width, height });
  await openArticle(page, url, key, navigation);
  const load = page.locator("[data-comments-load]");
  await load.waitFor({ timeout: 12500 });
  if (page.url() !== url.href) throw new Error();
  const section = page.locator("[data-github-comments]");
  const frame = section.frameLocator("iframe.giscus-frame");
  const editor = frame.locator(".gsc-main textarea, .gsc-main .gsc-comment").first();
  const signal = await page.evaluateHandle(() => {
    const state = { heights: 0, notFound: 0, network: 0, other: 0 };
    window.addEventListener("message", event => {
      const child = document.querySelector<HTMLIFrameElement>("iframe.giscus-frame");
      if (event.origin !== "https://giscus.app" || !child || child.contentWindow !== event.source) return;
      const data = event.data?.giscus;
      if (data?.resizeHeight) state.heights++;
      if (typeof data?.error === "string") {
        if (data.error === "Discussion not found") state.notFound++;
        else if (/fetch|network|connect|load failed/iu.test(data.error)) state.network++;
        else state.other++;
      }
    });
    return state;
  });
  const term = await section.getAttribute("data-term");
  if (!term || !/^(?:blog|notes|projects)\/[\w/-]+$/u.test(term)) throw new Error();
  topic = { term, page: url.href };
  let waiting: { elapsedMs: number; keptFrame: boolean; notice: boolean } | undefined;
  const start = performance.now();
  try {
    await load.click();
    if (gate) {
      await section.locator("[data-comments-load]:enabled:visible").waitFor({ timeout: 18_000 });
      waiting = {
        elapsedMs: Math.round(performance.now() - start),
        keptFrame: held && await section.locator("[data-comments-container]:not([hidden]) iframe.giscus-frame").count() === 1,
        notice: await section.locator("[data-comments-status]:visible").filter({ hasText: "等待" }).count() === 1,
      };
      if (held) await section.screenshot({ path: path.join(output, "waiting.png") });
    }
  } finally {
    gate?.resolve();
  }
  let retryShown: boolean | undefined;
  let singleError: boolean | undefined;
  if (block) {
    retryShown = await page.locator("[data-comments-load]:enabled:visible").waitFor({ timeout: 9000 }).then(() => true, () => false);
    if (retryShown) {
      singleError = await page.locator("[data-comments-status]").isVisible() &&
        await page.locator("[data-comments-container]").isHidden();
      await section.screenshot({ path: path.join(output, "retry.png") });
      filter = false;
      await load.click();
    }
  }
  const ready = (!block || retryShown) &&
    await editor.waitFor({ state: "visible", timeout: 14000 }).then(() => true, () => false);
  const elapsedMs = Math.round(performance.now() - start);
  const seen = await signal.jsonValue();
  await signal.dispose();
  const counts = await page.locator("[data-visitor-count]").evaluateAll(nodes => nodes.map(node => ({
    visible: !!node.getClientRects().length, numeric: /^[\d,]+$/u.test(node.querySelector("[data-visitor-value]")?.textContent ?? ""),
  })));
  const shown = await page.locator("[data-comments-status]").isVisible();
  const frames = await section.locator("iframe.giscus-frame").count();
  const theme = ready && await frame.locator('link[href*="/BlogSite/giscus/"]').count() > 0;
  if (ready && !await frame.locator(".gsc-comment").count()) {
    await section.screenshot({ path: path.join(output, key + ".png") });
  }
  const discussionRead = events.includes("discussion:200") || (events.includes("discussion:404") && seen.notFound > 0);
  const recovered = !gate || (waiting?.keptFrame === true && waiting.notice && waiting.elapsedMs >= 15_000 &&
    clients === 1 && widgets === 1 && seen.heights > 0 && !seen.network && discussionRead);
  const ok = ready && recovered && !shown && frames === 1 && theme && (!block || singleError === true) &&
    !events.includes("premature") && !events.includes("pixel-blocked") &&
    counts.length === 2 && counts[1].numeric && counts[1].visible &&
    (counts[0].numeric && counts[0].visible || !counts[0].visible && events.includes("count:404"));
  return { key, width, ok, ready, retryShown, singleError, waiting, elapsedMs, clients, widgets,
    statusShown: shown, frames, theme, counts, seen, events };
}

async function main() {
  await requireIdleDesktop();
  if (process.argv[2] === "--counter" && process.argv.length === 4) return inspectCounter(process.argv[3]);
  if (process.argv[2] === "--publisher" && process.argv.length === 4) return publisher(process.argv[3]);
  const slow = process.argv[2] === "--slow-comments" && process.argv.length === 3;
  if (!slow && process.argv.length !== 2) throw new Error();
  const samples = await samplePages();
  if (!samples.length) throw new Error();
  if (samples.length !== examples.length) console.log("仅核验当前有公开篇章的集合");
  await mkdir("output/playwright", { recursive: true });
  let output = await mkdtemp("output/playwright/design-engagement-");
  const results: Awaited<ReturnType<typeof checkArticle>>[] = [];
  const navigation: NavigationAttempt[] = [];
  let runId = "", stage = "start";
  const report = async () => {
    await writeFile(path.join(output, "report.json"), JSON.stringify({ runId, stage, navigation, results }, null, 2) + "\n");
    if (navigation.some(item => item.outcome !== "committed")) console.log(JSON.stringify({ navigation }));
  };
  try {
    await withChromium(chromium, "blogsite", async (browser, watch, info) => {
      const status = await desktopStatus();
      if (status.state !== "active" || status.pid !== process.pid || status.runId !== info.runId) {
        throw new DesktopStop("DESKTOP_OWNER_LOST");
      }
      if (runId) {
        await report();
        output = await mkdtemp("output/playwright/design-engagement-");
        navigation.length = results.length = 0;
      }
      runId = info.runId;
      console.log(runId, output);
      const cases = slow ? [samples[0]] : [...samples, samples[0]];
      for (const [i, sample] of cases.entries()) {
        const scenario = slow ? "slow" : i === samples.length ? "blocked" : "normal";
        stage = scenario === "normal" ? sample.kind : scenario;
        const context = await browser.newContext({
          viewport: { width: sample.width, height: sample.height }, serviceWorkers: "block",
          isMobile: sample.width < 800, hasTouch: sample.width < 1000, colorScheme: sample.width < 800 ? "dark" : "light",
        });
        watch(context);
        context.setDefaultTimeout(5000);
        await runContextCheck(context, async () => {
          await context.routeWebSocket("**/*", socket => socket.close());
          const result = await checkArticle(context, await context.newPage(), sample, output, scenario, navigation);
          results.push(result);
          console.log(JSON.stringify(result));
          if (!result.ok) process.exitCode = 1;
        });
      }
      stage = "completed";
    });
  } finally {
    await report();
  }
}
main().catch(error => {
  const op = error instanceof Error && error.message.match(/^[a-zA-Z]+\.[a-zA-Z]+:/u)?.[0];
  console.error(error instanceof DesktopStop ? error.message : "互动服务检查未完成 " + (op || ""));
  process.exitCode = 1;
});
