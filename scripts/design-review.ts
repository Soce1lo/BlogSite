import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { chromium, type Page } from "playwright-core";
import { buildPreview, serve } from "../publisher/preview";
import { root } from "../publisher/protocol";
import { initialize, plan } from "../publisher/workspace";
import { withChromium } from "../publisher/v2/desktop-guard.mjs";
import { desktopStatus, DesktopStop, requireIdleDesktop } from "../publisher/v2/desktop-state.mjs";
import { boundaries, layoutIssues, reviewPath, screens } from "./utils/design-checks";
import { reviewInteractions } from "./utils/interaction-review";
import { frozenSitePreview } from "./frozen-design-preview";

async function measure(page: Page) {
  return page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    await new Promise(requestAnimationFrame);
    const grid = getComputedStyle(document.querySelector("#quartz-body")!);
    const main = document.querySelector(".center")!.getBoundingClientRect();
    const article = document.querySelector<HTMLElement>('[data-view="article"] .center article');
    const collisions: string[] = [], clipped: string[] = [], targets: string[] = [];
    for (const group of [".rail-top", ".tools", ".lab-cover nav", ".intro", ".section-title", ".domains", ".filters", ".meta", ".records li", "dialog[open] header"]) {
      for (const element of document.querySelectorAll(group)) {
        const boxes = [...element.children].map(child => child.getBoundingClientRect()).filter(box => box.width && box.height);
        if (boxes.some((box, i) => boxes.slice(i + 1).some(other =>
          Math.min(box.right, other.right) - Math.max(box.left, other.left) > 1 &&
          Math.min(box.bottom, other.bottom) - Math.max(box.top, other.top) > 1))) {
          collisions.push(group);
          break;
        }
      }
    }
    for (const selector of [".center", ".rail-top", ".lab-cover h1", ".intro", ".profile", ".filters", ".meta", ".records", "#directory", ".outline", "dialog[open]"]) {
      if ([...document.querySelectorAll(selector)].some(el => el.clientWidth && el.scrollWidth > el.clientWidth + 1)) {
        clipped.push(selector);
      }
    }
    for (const selector of ["#search", "#menu", "#theme", "#toc-button", "dialog[open] [data-close]"]) {
      const box = document.querySelector(selector)?.getBoundingClientRect();
      if (box?.width && Math.min(box.height, box.width) < 43.9) targets.push(selector);
    }
    const sky = document.querySelector(".nebula");
    const tagBoxes = [...document.querySelectorAll(".nebula > a:not([hidden])")]
      .map(label => label.getBoundingClientRect()).filter(box => box.width && box.height);
    const area = sky?.getBoundingClientRect();
    if (area && tagBoxes.some((box, i) => {
      if (box.left < area.left - 1 || box.right > area.right + 1 || box.top < area.top - 1 || box.bottom > area.bottom + 1) return true;
      return tagBoxes.slice(i + 1).some(other => box.left < other.right - 1 && box.right > other.left + 1 &&
        box.top < other.bottom - 1 && box.bottom > other.top + 1);
    })) collisions.push("标签星团");
    const titles = [...document.querySelectorAll(".center h1")].filter(h => h.getClientRects().length);
    const intro = document.querySelector(".home .intro");
    const domains = document.querySelector(".home .domains");
    const toc = document.querySelector("#toc-button");
    const tocBox = toc?.getBoundingClientRect();
    const contentBox = article?.getBoundingClientRect();
    if (tocBox?.width && contentBox && tocBox.right > contentBox.left && tocBox.left < contentBox.right &&
        tocBox.bottom > contentBox.top && tocBox.top < contentBox.bottom) collisions.push("#toc-button");
    const toolbar = document.querySelector(".rail-top")?.getBoundingClientRect();
    if (toolbar?.width && Math.min(toolbar.left, innerWidth - toolbar.right) < 8) clipped.push(".rail-top");
    const map = document.querySelector("#graph-dialog[open] .map");
    if (map) {
      const view = map.getBoundingClientRect();
      const controls = document.querySelector("#graph-dialog .graph-tools")!.getBoundingClientRect();
      const labels = [...map.querySelectorAll("text.shown")].map(label => label.getBoundingClientRect());
      if (labels.some(b => b.left < view.left || b.right > view.right || b.top < view.top || b.bottom > view.bottom)) {
        clipped.push("星轨图名称");
      }
      if (labels.some((a, i) => [controls, ...labels.slice(i + 1)].some(b =>
        a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top))) {
        collisions.push("星轨图名称或工具栏");
      }
      if (map.querySelector("a.found")) {
        for (const el of map.querySelectorAll("a.is-related circle")) {
          const b = el.getBoundingClientRect();
          if (b.left < view.left + 6 || b.right > view.right - 6 || b.top < view.top + 6 || b.bottom > view.bottom - 6) {
            clipped.push("星轨图搜索关联节点");
          }
          if (b.left < controls.right && b.right > controls.left && b.top < controls.bottom && b.bottom > controls.top) {
            collisions.push("星轨图搜索节点与工具栏");
          }
        }
      }
    }
    const preview = document.getElementById("article-preview")?.getBoundingClientRect();
    if (preview && (preview.left < 0 || preview.top < 0 || preview.right > innerWidth || preview.bottom > innerHeight)) {
      clipped.push("#article-preview");
    }
    const field = [...document.querySelectorAll('input[type="search"][placeholder]')].find(el => el.getClientRects().length);
    const hint = field && getComputedStyle(field, "::placeholder");
    const months = document.querySelector("#timeline nav");
    return {
      tagLayout: sky ? { clustered: sky.classList.contains("nebula-laid-out"), count: tagBoxes.length } : undefined,
      monthStrip: months ? {
        visible: months.querySelectorAll("[data-month]:not([hidden])").length,
        overflow: months.scrollWidth - months.clientWidth,
      } : undefined,
      placeholder: field && hint ? { text: hint.color, surface: getComputedStyle(field).backgroundColor,
        opacity: Number(hint.opacity) } : undefined,
      scrollY,
      width: innerWidth, overflow: document.documentElement.scrollWidth - innerWidth,
      columns: grid.display === "grid" ? grid.gridTemplateColumns.split(" ").length : 1,
      menu: !!document.querySelector("#menu")?.getClientRects().length,
      focused: document.body.classList.contains("focused"),
      home: document.body.dataset.view === "home" ? {
        intro: intro ? getComputedStyle(intro).gridTemplateColumns.split(" ").length : 0,
        domains: domains ? getComputedStyle(domains).gridTemplateColumns.split(" ").length : 0,
        domainCount: domains?.childElementCount ?? 0,
        subtitle: !!document.querySelector(".logo span")?.getClientRects().length,
      } : undefined,
      outline: document.querySelector("#toc-dialog") ? !!toc?.getClientRects().length : undefined,
      headings: titles.length, collisions, clipped, targets,
      titleSize: titles.length ? parseFloat(getComputedStyle(titles[0]).fontSize) : 0,
      textSize: parseFloat(getComputedStyle(article ?? document.body).fontSize),
      readingWidth: article?.getBoundingClientRect().width ?? 0,
      inset: Math.min(main.left, innerWidth - main.right),
    };
  });
}

async function review(preview: Awaited<ReturnType<typeof buildPreview>>, extra?: string) {
  const base = preview.result.target.baseUrl;
  const prefix = new URL(base).pathname;
  const sitemap = await readFile(path.join(preview.output, "sitemap.xml"), "utf8");
  const index = JSON.parse(await readFile(path.join(preview.output, "static/contentIndex.json"), "utf8"));
  const cases = new Map([["home", "/"], ["reading", "/reading/"]]);
  // Prefer a listed article with headings so the outline dialog is exercised.
  for (const { href } of Object.values(index) as { href: string }[]) {
    if (!href.startsWith(prefix)) continue;
    const route = "/" + href.slice(prefix.length);
    reviewPath(route, base, sitemap);
    const html = await readFile(path.join(preview.output, route, "index.html"), "utf8");
    if (!cases.has("article")) cases.set("article", route);
    if (html.includes('id="toc-button"')) {
      cases.set("article", route);
      break;
    }
  }
  if (!cases.has("article")) throw new Error("没有可验收的公开文章");
  if (extra && ![...cases.values()].includes(extra)) cases.set("extra", extra);
  const routes = [...cases].map(([name, route]) => ({ name, pathname: reviewPath(route, base, sitemap) }));
  const parent = path.join(root, "output/playwright");
  await mkdir(parent, { recursive: true });
  let folder = await mkdtemp(path.join(parent, "design-"));
  const { server, response } = await serve(preview);
  const origin = new URL(response.previewUrl).origin;
  const samples: Array<{ name: string; pathname: string; screenshot?: string; issues: string[];
    geometry: Awaited<ReturnType<typeof measure>> }> = [];
  const failures = new Set<string>();
  const interactions: { name: string; passed: boolean }[] = [];
  const checkpoints: { stage: string; at: string }[] = [];
  const mark = (name: string) => {
    stage = name;
    checkpoints.push({ stage, at: new Date().toISOString() });
  };
  let runId = "", stage = "启动", completed = false;
  const report = async (passed: boolean) => {
    const data = { runId, completed, automatedChecksPassed: passed, artifactDigest: preview.result.artifactDigest,
      screens, failures: [...failures], samples, interactions, checkpoints };
    await writeFile(path.join(folder, "report.json"), JSON.stringify(data, null, 2) + "\n");
  };
  try {
    await withChromium(chromium, "blogsite", async (browser, watch, info) => {
      const status = await desktopStatus();
      if (status.state !== "active" || status.pid !== process.pid || status.runId !== info.runId) {
        throw new DesktopStop("DESKTOP_OWNER_LOST");
      }
      if (runId) {
        // Keep the first screenshots and any failed checks. A fresh attempt
        // must not silently replace a bad layout or append to a partial set.
        for (const item of interactions) if (!item.passed) failures.add(item.name);
        await report(false);
        folder = await mkdtemp(path.join(parent, "design-"));
        samples.length = interactions.length = checkpoints.length = 0;
      }
      runId = info.runId;
      console.log("视觉验收", runId, path.relative(root, folder));
      const context = await browser.newContext({
        serviceWorkers: "block", colorScheme: "light", reducedMotion: "reduce", deviceScaleFactor: 1,
      });
      watch(context);
      context.setDefaultTimeout(5000);
      await context.route("**/*", route => {
        const url = new URL(route.request().url());
        if (url.origin === origin && url.pathname.startsWith(prefix)) return route.continue();
        failures.add("拦截了预览范围外请求");
        return route.abort();
      });
      const page = await context.newPage();
      page.on("pageerror", () => failures.add("页面脚本异常 " + stage));
      page.on("response", res => {
        if (res.status() >= 400) failures.add(`资源响应 ${res.status()} · ${stage}`);
      });
      const sample = async (id: string, capture = true) => {
        const geometry = await measure(page);
        const issues = layoutIssues(geometry);
        const entry: (typeof samples)[number] = { name: id, pathname: new URL(page.url()).pathname, geometry, issues };
        samples.push(entry);
        if (issues.length) failures.add(id + " 布局检查失败");
        if (capture || issues.length) {
          await page.screenshot({ path: path.join(folder, id + ".png"), animations: "disabled" });
          entry.screenshot = id + ".png";
        }
      };
      for (const { name, pathname } of routes) {
        stage = name;
        const response = await page.goto(origin + pathname);
        if (response?.status() !== 200 || page.url() !== origin + pathname) throw new Error("页面不可用");
        await page.waitForFunction(() => typeof document.getElementById("search")?.onclick === "function");
        for (const { name: device, width, height } of screens) {
          stage = name + "-" + device;
          await page.setViewportSize({ width, height });
          await page.mouse.move(0, 0);
          await sample(stage);
          await page.locator("#theme").click();
          await page.locator('html[saved-theme="dark"]').waitFor();
          await page.mouse.move(0, 0);
          await sample(stage + "-dark");
          await page.locator("#theme").click();
          await page.locator('html[saved-theme="light"]').waitFor();
          if (stage === "home-desktop") {
            const node = page.locator(".graph-box .map a.node").first();
            if (await node.count()) {
              await page.keyboard.press("Tab");
              await node.focus();
              if (!await node.evaluate(el => el.classList.contains("is-active"))) failures.add("星轨图焦点缺少高亮");
              await sample(stage + "-graph");
              await node.blur();
            }
          }
          if (stage === "reading-desktop") {
            const months = page.locator("#timeline [data-month]:visible");
            if (await months.count() > 1) {
              const month = months.nth(1);
              await month.click();
              await sample(stage + "-month");
              if (await month.getAttribute("aria-current") !== "true") failures.add("跳转后的月份高亮不一致");
              await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
            }
            const filter = page.locator("#filter");
            await filter.fill("___design_empty_result___");
            await sample(stage + "-empty");
            if (!await page.locator("#empty").isVisible()) failures.add("视界筛选空态未出现");
            await filter.fill("");
          }
          if (name === "extra" && device === "desktop" && await page.locator("#tags-switch").count()) {
            const filter = page.locator("#tags-filter");
            const query = await page.locator(".nebula > a span").evaluateAll(labels => labels[0]?.textContent);
            if (query) {
              await filter.fill(query);
              await sample(stage + "-filter");
              if (!await page.locator(".tag-group:visible").count()) failures.add("流光筛选结果缺失");
              await filter.fill("");
            }
            await page.locator("#tags-switch").click();
            await sample(stage + "-list");
            await page.locator("#tags-switch").click();
            const link = page.locator(".nebula a").filter({ hasText: /\p{Script=Han}/u }).first();
            if (await link.count()) {
              const hash = await link.getAttribute("href");
              await link.click();
              await sample(stage + "-anchor");
              const revealed = await page.evaluate(expected => {
                const target = document.getElementById(location.hash.slice(1));
                const heading = target?.querySelector("h2")?.getBoundingClientRect();
                return location.hash === expected && target?.matches(".tag-group[data-current]") &&
                  !!heading && heading.top >= 0 && heading.bottom <= innerHeight;
              }, hash);
              if (!revealed) {
                failures.add("中文标签未跳转到对应分组");
              }
              await page.goto(origin + pathname);
              await page.waitForFunction(() => typeof document.getElementById("search")?.onclick === "function");
            }
          }
          if (stage === "home-mobile") {
            await page.locator('[data-open="distribution"]').click();
            await page.locator("#distribution[open]").waitFor();
            await sample(stage + "-distribution");
            await page.keyboard.press("Escape");
            await page.locator("#distribution").waitFor({ state: "hidden" });
          }
          if (stage === "home-desktop" || stage === "home-mobile") {
            const mobile = device === "mobile";
            await page.locator(mobile ? "#menu" : "#search").click();
            await page.locator(mobile ? ".browse #directory" : "#search-dialog[open]").waitFor();
            await sample(stage + (mobile ? "-drawer" : "-search"));
            await page.keyboard.press("Escape");
            await page.locator(mobile ? "#directory" : "#search-dialog").waitFor({ state: "hidden" });
            const month = page.locator(".calendar summary").first();
            await month.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
            await month.click();
            await sample(stage + "-calendar");
            if (!await page.locator(".calendar details[open] li a").first().isVisible()) failures.add("发布星历未展开篇章");
            await month.click();
            await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
          }
          if (name === "article" && device !== "desktop" && await page.locator("#toc-button").isVisible()) {
            await page.locator("#toc-button").click();
            await page.locator("#toc-dialog[open]").waitFor();
            await sample(stage + "-outline");
            await page.keyboard.press("Escape");
            await page.locator("#toc-dialog").waitFor({ state: "hidden" });
            await page.locator("#focus").click();
            await page.locator("body.focused").waitFor();
            await sample(stage + "-focused");
            await page.locator("#focus").click();
            await page.locator("body.focused").waitFor({ state: "detached" });
          }
        }
        for (const width of boundaries) {
          stage = name + "-" + width;
          await page.setViewportSize({ width, height: 844 });
          const checkNarrow = (name === "home" || name === "reading") && width === 320;
          await sample(stage, checkNarrow);
        }
      }
      mark("连续交互");
      await reviewInteractions(page, origin + prefix, async id => {
        mark(id);
        await sample(id);
        mark(id + " · 已截图");
      }, interactions, mark);
      for (const check of interactions) if (!check.passed) failures.add(check.name);
      mark("关闭验收上下文");
      await context.close();
    });
    completed = true;
  } catch (error) {
    if (error instanceof DesktopStop) {
      runId ||= error.runId ?? "";
      failures.add(error.code);
    } else {
      // Keep only the operation and stage. Playwright errors can contain real
      // page text, file paths and the local preview address.
      const op = error instanceof Error && /^[a-z]+\.[a-zA-Z]+:/u.exec(error.message)?.[0].slice(0, -1);
      failures.add("未完成 " + stage + (op ? " · " + op : ""));
    }
    throw error;
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
    const passed = completed && !failures.size && samples.every(item => !item.issues.length);
    await report(passed);
    console.log(path.relative(root, folder) + "/report.json", samples.length, "项检查");
    console.log("连续交互", interactions.filter(check => check.passed).length, "/", interactions.length);
    for (const item of samples) if (item.issues.length) console.error(item.name, ...item.issues);
    for (const failure of failures) console.error(failure);
    if (!passed) process.exitCode = 1;
  }
}

async function main() {
  await requireIdleDesktop();
  if (process.argv[2] === "--frozen") {
    if (process.argv.length !== 6 && process.argv.length !== 7) throw new Error("请指定基准提交、计划和产物摘要");
    const [, , , base, id, digest, route] = process.argv;
    return review(await frozenSitePreview(base, id, digest), route);
  }
  if (process.argv.length > 3) throw new Error("仅支持一个附加路径");
  const work = await mkdtemp(path.join(tmpdir(), "blogsite-design-"));
  try {
    const state = path.join(work, "state");
    await initialize(state);
    const { planId, inputDigest } = await plan(state);
    await review(await buildPreview(state, planId, inputDigest), process.argv[2]);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}

main().catch(error => {
  if (error instanceof DesktopStop) console.error(error.message, "本次视觉验收未通过，运行记录见 docs/desktop-acceptance.md。");
  else console.error("视觉验收未完成，请检查 Quartz 环境、站点地图路径及本轮报告。");
  process.exitCode = 1;
});
