import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import path from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { file, json, outsideLibrary } from "../publisher/files";
import { digest, validateSnapshot } from "../publisher/protocol";
import { productionTarget } from "../publisher/site/engagement";
import { verifyBrowser } from "../publisher/v2/browser";
import { analytics, comments, isDiscussionRead, isGiscusWidget, isPublicGiscusRead,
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
async function samplePages() {
  const response = await fetch(new URL("static/contentIndex.json", site), {
    credentials: "omit", redirect: "error", signal: AbortSignal.timeout(12000),
  });
  if (!response.ok) throw new Error();
  const paths = Object.values(await response.json() as Record<string, { href: string }>).map(item => item.href);
  return examples.flatMap(([kind, preferred, width, height]) => {
    const prefix = site.pathname + kind + "/";
    const target = prefix + preferred + "/";
    const route = paths.includes(target) ? target : paths.find(p => p.startsWith(prefix) && /^\/[\w/-]+\/$/u.test(p));
    return route ? [{ kind, url: new URL(route, site), width, height }] : [];
  });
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
    onServiceEvent: event => events.push(event),
  });
  console.log(JSON.stringify({ warnings, events }));
  if (warnings.length) process.exitCode = 1;
}

async function checkArticle(context: BrowserContext, page: Page,
  sample: Awaited<ReturnType<typeof samplePages>>[number], output: string, block: boolean) {
  const { kind, url, width, height } = sample;
  const key = block ? "blocked" : kind;
  let filter = block;
  const events: string[] = [];
  let topic: { term: string; page: string } | undefined;
  const counters = new Set(["/counter/TOTAL.json", "/counter/" + encodeURIComponent(url.pathname) + ".json"]);
  await context.route("**/*", async route => {
    const req = route.request();
    const remote = new URL(req.url());
    if (req.method() !== "GET" || remote.username || remote.password) return route.abort("aborted");
    if (remote.origin === site.origin && remote.pathname.startsWith(site.pathname)) return route.continue();
    const counter = remote.origin === analytics && counters.has(remote.pathname) && !remote.search;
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
    return route.continue();
  });
  page.on("response", res => {
    const u = new URL(res.url());
    if (u.origin === analytics) events.push((u.pathname.endsWith("TOTAL.json") ? "total:" : "count:") + res.status());
    if (u.origin === comments && u.pathname === "/api/discussions") events.push("discussion:" + res.status());
  });
  await page.setViewportSize({ width, height });
  await page.goto(url.href, { waitUntil: "commit", timeout: 14000 });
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
  await load.click();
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
  const ok = ready && !shown && frames === 1 && theme && (!block || singleError === true) && !events.includes("premature") &&
    counts.length === 2 && counts[1].numeric && counts[1].visible &&
    (counts[0].numeric && counts[0].visible || !counts[0].visible && events.includes("count:404"));
  return { key, width, ok, ready, retryShown, singleError, statusShown: shown, frames, theme, counts, seen, events };
}

async function main() {
  await requireIdleDesktop();
  if (process.argv[2] === "--publisher" && process.argv.length === 4) return publisher(process.argv[3]);
  if (process.argv.length !== 2) throw new Error();
  const samples = await samplePages();
  if (!samples.length) throw new Error();
  if (samples.length !== examples.length) console.log("仅核验当前有公开篇章的集合");
  await mkdir("output/playwright", { recursive: true });
  const output = await mkdtemp("output/playwright/design-engagement-");
  const results: Awaited<ReturnType<typeof checkArticle>>[] = [];
  let runId = "", stage = "start";
  try {
    await withChromium(chromium, "blogsite", async (browser, watch) => {
      const status = await desktopStatus();
      if (status.state !== "active" || status.pid !== process.pid) throw new DesktopStop("DESKTOP_OWNER_LOST");
      runId = status.runId;
      console.log(runId, output);
      for (const [i, sample] of [...samples, samples[0]].entries()) {
        stage = i === samples.length ? "blocked" : sample.kind;
        const context = await browser.newContext({
          viewport: { width: sample.width, height: sample.height }, serviceWorkers: "block",
          isMobile: sample.width < 800, hasTouch: sample.width < 1000, colorScheme: sample.width < 800 ? "dark" : "light",
        });
        watch(context);
        context.setDefaultTimeout(5000);
        try {
          await context.routeWebSocket("**/*", socket => socket.close());
          const result = await checkArticle(context, await context.newPage(), sample, output, i === samples.length);
          results.push(result);
          console.log(JSON.stringify(result));
          if (!result.ok) process.exitCode = 1;
        } finally {
          await context.close();
        }
      }
      stage = "completed";
    });
  } finally {
    await writeFile(path.join(output, "report.json"), JSON.stringify({ runId, stage, results }, null, 2) + "\n");
  }
}
main().catch(error => {
  const op = error instanceof Error && error.message.match(/^[a-zA-Z]+\.[a-zA-Z]+:/u)?.[0];
  console.error(error instanceof DesktopStop ? error.message : "互动服务检查未完成 " + (op || ""));
  process.exitCode = 1;
});
