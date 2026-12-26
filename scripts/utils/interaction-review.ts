import type { Locator, Page } from "playwright-core";
import { screens } from "./design-checks";

type Check = { name: string; passed: boolean };
type Capture = (name: string) => Promise<void>;
type Mark = (stage: string) => void;

async function openPath(page: Page, branch: Locator) {
  // Locating the article temporarily reveals it, but leaving it restores the
  // reader's previous choices. Open the actual ancestors as a reader would.
  const group = page.locator('[data-directory-group="domains"] > summary');
  if (await group.getAttribute("aria-expanded") === "false") {
    await group.click();
    await settleReader(page);
  }
  const parents = await branch.evaluate(button => {
    const ids: string[] = [];
    for (let node = button.parentElement; node; node = node.parentElement) {
      if (node.matches(".children[inert]")) ids.unshift(node.id);
    }
    return ids;
  });
  for (const id of parents) {
    await page.locator(`button[aria-controls="${id}"]`).click();
    await settleReader(page);
  }
}

// Use the current supervised page's private transport for a multi-contact
// gesture. There is no separate Chrome launch, target connection or network port.
async function gesture(page: Page, frames: { x: number; y: number }[][]) {
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 2 });
    for (const [i, frame] of frames.entries()) {
      await session.send("Input.dispatchTouchEvent", {
        type: i ? "touchMove" : "touchStart",
        touchPoints: frame.map(({ x, y }, id) => ({ x, y, id })),
      });
    }
    await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } finally {
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: false });
    await session.detach();
  }
}

// A page can contain paused animations and infinite decorative effects. Wait
// only for the subtree under test, using Playwright's bounded numeric polling.
export async function settleReader(page: Page) {
  await page.waitForFunction(() => {
    if (document.documentElement.matches("[data-navigating], [data-arriving]")) return false;
    const nav = document.getElementById("directory");
    return !!nav && !nav.getAnimations({ subtree: true }).some(animation =>
      (animation.pending || animation.playState === "running") &&
      Number.isFinite(animation.effect?.getComputedTiming().endTime));
  }, undefined, { polling: 40, timeout: 2000 });
}

export async function returnToHome(page: Page, home: string, mark: Mark) {
  mark("返回首页 · 发起历史回退");
  await page.goBack({ waitUntil: "commit", timeout: 4000 });
  mark("返回首页 · 等待 Quartz 完成导航");
  await page.waitForFunction(url => location.href === url && document.body.dataset.view === "home" &&
    !!document.querySelector("#directory[data-motion-ready]") &&
    typeof document.getElementById("search")?.onclick === "function" &&
    !document.documentElement.matches("[data-navigating], [data-arriving]"),
  home, { polling: 40, timeout: 4000 });
  mark("返回首页 · 核对滚动位置");
  return page.locator("body").evaluate(() => scrollY, undefined, { timeout: 1500 });
}

// Runs inside the single managed browser and the same loopback-only context.
// Measure intermediate frames before a screenshot can finish a CSS animation.
export async function reviewInteractions(page: Page, home: string, capture: Capture, checks: Check[], mark: Mark) {
  const check = (name: string, passed: boolean) => checks.push({ name, passed });
  const waitForReader = async () => page.waitForFunction(() =>
    typeof document.getElementById("search")?.onclick === "function" && !!document.querySelector("#directory[data-motion-ready]"),
  undefined, { polling: 40, timeout: 4000 });
  mark("目录分支与预览");
  await page.setViewportSize({ width: 1440, height: 920 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(home);
  await waitForReader();
  const panel = page.locator("#article-preview");
  const href = (target: Locator) => target.evaluate(link => (link as HTMLAnchorElement).href);
  const branch = page.locator('.branch:has(> .children > div > .leaf) > div:first-child > button').first();
  const settle = () => settleReader(page);
  if (await branch.count()) {
    await openPath(page, branch);
    await settle();
    const height = () => branch.evaluate(button =>
      document.getElementById(button.getAttribute("aria-controls")!)!.getBoundingClientRect().height);
    const from = await height();
    await branch.click();
    await page.waitForTimeout(70);
    const partial = await height();
    await settle();
    check("目录分支经过中间帧展开", from === 0 && partial > 0 && partial < await height());
    await branch.press("ArrowLeft");
    await branch.press("ArrowRight");
    await settle();
    check("反向操作恢复分支与可访问状态", await branch.evaluate(button => {
      const content = document.getElementById(button.getAttribute("aria-controls")!)!;
      return button.getAttribute("aria-expanded") === "true" && !content.inert && content.clientHeight > 0;
    }));
    const leaf = page.locator('.leaf a:not([inert] *):visible').first();
    if (await leaf.count()) {
      await leaf.hover();
      await panel.waitFor({ state: "visible" });
      check("目录与篇章预览指向相同", await href(panel.locator("a")) === await href(leaf));
      await capture("home-desktop-preview");
      await panel.hover();
      await page.waitForTimeout(380);
      check("指针跨入预览后保持可读", await panel.isVisible());
      await page.keyboard.press("Escape");
      check("Escape 收起预览", !await panel.count());
      const links = page.locator('.leaf a[data-article-preview]:not([inert] *):visible');
      if (await links.count() > 1) {
        await leaf.hover();
        await panel.waitFor({ state: "visible" });
        await page.mouse.move(0, 0);
        await page.waitForTimeout(180);
        await links.nth(1).hover();
        await page.waitForTimeout(300);
        check("离开旧预览后跨间隙切换，保留新链接意图", await panel.isVisible() &&
          await href(panel.locator("a")) === await href(links.nth(1)));
        await page.keyboard.press("Escape");
      }
    }
    const group = page.locator('[data-directory-group="domains"] > summary');
    await group.click();
    await settle();
    check("目录组折叠完成", await group.getAttribute("aria-expanded") === "false");
    await group.click();
    await settle();
    await branch.press("ArrowLeft");
    await settle();
  }
  await page.locator("#shuffle").click();
  const pick = page.locator("#picks a").first();
  await pick.hover();
  await panel.waitFor({ state: "visible" });
  check("换一批后的动态链接可预览", await href(panel.locator("a")) === await href(pick));
  await capture("home-desktop-pick");
  await page.mouse.move(0, 0);
  await panel.waitFor({ state: "detached" });

  mark("进入推荐篇章");
  const article = page.locator(".home .records a").first();
  await page.keyboard.press("Tab");
  await article.evaluate(link => link.scrollIntoView({ block: "center", behavior: "instant" }));
  await settle();
  await article.focus();
  await panel.waitFor({ state: "visible" });
  const before = await page.evaluate(() => ({ top: scrollY, origin: performance.timeOrigin }));
  check("键盘聚焦可预览篇章", await panel.isVisible());
  const trace = await page.evaluateHandle(() => {
    const result = { before: false, arrival: false };
    document.addEventListener("prenav", () => { result.before = true; }, { once: true });
    document.addEventListener("nav", () => {
      result.arrival = !!document.querySelector("#main-content")?.getAnimations().length;
    }, { once: true });
    return result;
  });
  await article.press("Enter");
  await page.locator('body[data-view="article"]').waitFor();
  await waitForReader();
  const motion = await trace.jsonValue();
  await trace.dispose();
  check("Quartz 跨页保留文档并播放正文入场", motion.before && motion.arrival &&
    await page.evaluate(() => performance.timeOrigin) === before.origin);
  check("跨页不遗留预览或重复图标", !await panel.count() && await page.locator('link[rel="icon"]').count() === 1);
  await settle();
  const locate = page.locator("[data-directory-current]");
  if (await locate.isVisible()) {
    await page.locator('[data-directory-group="domains"] summary').click();
    await settle();
    await locate.click();
    check("定位当前页展开目录并移动焦点", await page.locator('#directory a[aria-current="page"]:focus').count() === 1);
    await capture("article-desktop-current");
  }
  const returnedTop = await returnToHome(page, home, mark);
  check("返回恢复阅读位置", Math.abs(returnedTop - before.top) <= 2);
  mark("全站图谱 · 打开与搜索");
  await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
  await page.mouse.move(0, 0);

  const dialog = page.locator("#graph-dialog");
  await page.locator('[data-open="graph-dialog"]').click();
  const svg = dialog.locator(".map svg");
  const layer = svg.locator(":scope > g");
  const point = svg.locator("a.node").first();
  await point.waitFor();
  await capture("home-desktop-map");
  const original = await layer.getAttribute("transform");
  const name = await point.getAttribute("aria-label");
  const search = dialog.locator('input[type="search"]');
  await search.fill(name!);
  await page.waitForFunction(() => {
    const stage = document.querySelector("#graph-dialog .map svg")?.getBoundingClientRect();
    const hit = document.querySelector("#graph-dialog a.found circle")?.getBoundingClientRect();
    return stage && hit && Math.abs(hit.left + hit.width / 2 - stage.left - stage.width / 2) < .2 &&
      Math.abs(hit.top + hit.height / 2 - stage.top - stage.height / 2) < .2;
  }, undefined, { polling: 40, timeout: 2000 });
  check("星轨图搜索命中并定位", await svg.locator("a.found").count() === 1);
  await capture("home-desktop-locate");
  mark("全站图谱 · 复位与拖动");
  await dialog.locator('[data-graph-action="reset"]').click();
  await page.waitForFunction(value => document.querySelector("#graph-dialog .map svg > g")?.getAttribute("transform") === value, original);
  check("复位同步清空查询", await search.inputValue() === "" && !await svg.locator(".found").count());
  const node = point.locator("circle");
  const rect = await node.boundingBox();
  if (!rect) throw new Error("图谱节点不可见");
  const originalNode = await point.getAttribute("transform");
  const x = rect.x + rect.width / 2, y = rect.y + rect.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 50, y + 30, { steps: 6 });
  const moved = await point.getAttribute("transform");
  await page.mouse.up();
  await page.waitForTimeout(420);
  check("节点拖动、回弹且不误跳转", moved !== originalNode && await point.getAttribute("transform") === originalNode &&
    await dialog.isVisible() && page.url() === home);
  await dialog.locator("input[type=checkbox]").uncheck();
  check("隐藏标签保留文章节点", !await svg.locator("a.tag").count() && await svg.locator("a.node").count() > 0);
  await dialog.locator("input[type=checkbox]").check();
  await svg.focus();
  await page.keyboard.press("+");
  await page.waitForTimeout(210);
  check("键盘缩放星图", await layer.getAttribute("transform") !== original);
  await page.keyboard.press("Home");
  await page.waitForTimeout(290);
  check("Home 键复位星图", await layer.getAttribute("transform") === original);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.locator("#theme").click();
  await page.keyboard.press("Control+g");
  await svg.waitFor();
  await page.mouse.move(0, 0);
  await capture("home-desktop-map-dark");
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.locator("#theme").click();

  mark("窄屏抽屉 · 核对跨页折叠状态");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator("#menu").waitFor({ state: "visible" });
  await page.locator("#menu").click();
  await page.locator("body.browse #directory").waitFor();
  if (await branch.count()) {
    check("目录分组恢复折叠偏好，当前页定位不改写偏好",
      await page.locator('[data-directory-group="domains"] > summary').getAttribute("aria-expanded") === "false");
    await openPath(page, branch);
    mark("窄屏抽屉 · 减弱动效");
    if (await branch.getAttribute("aria-expanded") === "true") await branch.click();
    await branch.click();
    check("减少动态效果时目录即时展开", await branch.evaluate(button => {
      const content = document.getElementById(button.getAttribute("aria-controls")!)!;
      return !content.inert && content.clientHeight > 0 && content.getAnimations().length === 0;
    }));
    await capture("home-mobile-tree");
    await branch.click();
  }
  await page.keyboard.press("Escape");
  check("关闭抽屉回到菜单", await page.locator("#menu:focus").count() === 1);
  mark("窄屏全站星轨图");
  await page.keyboard.press("Control+g");
  await svg.waitFor();
  await dialog.locator('[data-graph-action="zoom-in"]').click();
  check("减少动态效果时星图立即缩放", await layer.getAttribute("transform") !== original);
  await capture("home-mobile-map");
  await page.keyboard.press("Escape");

  await page.emulateMedia({ reducedMotion: "no-preference" });
  for (const { name: device, width, height } of screens.slice(1)) {
    const mobile = device === "mobile";
    const label = mobile ? "手机" : "平板";
    mark(label + " · 展开目录");
    await page.setViewportSize({ width, height });
    await page.mouse.move(0, 0);
    await settle();
    if (mobile) {
      await page.locator("#menu").click();
      await settle();
      await gesture(page, [252, 215, 160, 94].map(x => [{ x, y: 131 }]));
      await settle();
      check("手机左滑收起抽屉并解除正文锁定", await page.locator("#menu").getAttribute("aria-expanded") === "false" &&
        !await page.locator("#main-content[inert]").count());
      if (!await page.locator("body.browse").count()) await page.locator("#menu").click();
      await settle();
    }
    if (await branch.count()) {
      await openPath(page, branch);
      if (await branch.getAttribute("aria-expanded") === "true") {
        await branch.click();
        await settle();
      }
      await branch.click();
      await settle();
      const leaf = page.locator('.leaf a[data-article-preview]:not([inert] *):visible').first();
      check(label + "分支展开可阅读", await leaf.isVisible());
      await leaf.hover();
      await page.waitForTimeout(320);
      check(label + "预览符合设备布局", mobile ? !await panel.count() :
        await panel.isVisible() && await href(panel.locator("a")) === await href(leaf));
      await capture("home-" + device + (mobile ? "-expanded" : "-preview"));
      mark(label + " · 阅读与历史返回");
      const origin = await page.evaluate(() => performance.timeOrigin);
      const target = await href(leaf);
      if (mobile) {
        const rect = await leaf.boundingBox();
        if (!rect) throw new Error("目录链接不可见");
        await gesture(page, [[{ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }]]);
      } else await leaf.click();
      await page.locator('body[data-view="article"]').waitFor();
      await waitForReader();
      await settle();
      check(label + "目录链接直达对应篇章，关闭浮层", page.url() === target && !await panel.count() &&
        !await page.locator("body.browse").count() && await page.evaluate(() => performance.timeOrigin) === origin);
      await returnToHome(page, home, mark);
      check(label + "返回后保留已展开的分支", await branch.getAttribute("aria-expanded") === "true");
    }
    mark(label + " · 星图触控");
    await page.keyboard.press("Control+g");
    await svg.waitFor();
    await capture("home-" + device + "-overview");
    const rect = await svg.boundingBox();
    if (!rect) throw new Error("图谱不可见");
    const cx = rect.x + rect.width / 2, cy = rect.y + rect.height / 2;
    await gesture(page, [35, 45, 60, 80].map(dx => [{ x: cx - dx, y: cy }, { x: cx + dx, y: cy }]));
    check(label + "双指缩放改变星图且不误导航", await layer.getAttribute("transform") !== original &&
      await dialog.isVisible() && page.url() === home);
    await dialog.locator('[data-graph-action="reset"]').click();
    await page.waitForTimeout(330);
    check(label + "复位回到原始视野", await layer.getAttribute("transform") === original);
    await search.fill(name!);
    await page.waitForTimeout(380);
    check(label + "搜索定位并揭示关联名称", await svg.locator("a.found").count() === 1 &&
      await svg.locator("a.is-related text.shown").count() > 0);
    await capture("home-" + device + "-locate");
    mark(label + " · 搜索框有文字时一次 Escape 关闭星图");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    check(label + "搜索定位后单次 Escape 即可退出", !await dialog.isVisible());
  }
}
