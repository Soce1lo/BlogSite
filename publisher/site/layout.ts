import { observatory } from "./observatory";
import about from "../../src/data/about.json" with { type: "json" };
import { groupProjects } from "../../src/data/project-groups";
import { siteProfile } from "../../src/data/site-profile";
import { tagId } from "../../src/lib/tags";
import { type Page } from "../protocol";
import { collections, key, listed, navigable } from "../snapshot";
import { modified, type Catalog } from "./catalog";
import { trialTarget } from "./engagement";

export const escape = (text: string) =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
export type Heading = { id: string; depth: number; title: string };

function constellation(index: number) {
  const groups = [
    [
      [5, 25],
      [15, 8],
      [29, 22],
      [43, 13],
      [36, 36],
      [16, 39],
    ],
    [
      [7, 19],
      [20, 11],
      [28, 31],
      [15, 41],
      [38, 37],
      [42, 7],
    ],
    [
      [6, 36],
      [13, 17],
      [25, 29],
      [41, 18],
      [34, 6],
      [13, 17],
    ],
  ];
  const points = groups[index % groups.length];
  return `<svg class="constellation c${index % 3}" viewBox="0 0 48 48" aria-hidden="true">
    <polyline points="${points.map((p) => p.join(",")).join(" ")}"/>
    ${points.map(([x, y], i) => `<circle cx="${x}" cy="${y}" r="${i % 3 === 1 ? 3.1 : 1.9}"/>`).join("")}
  </svg>`;
}

const glyphs = {
  locate: "M12 2v4m0 12v4M2 12h4m12 0h4M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z",
  plus: "M5 12h14M12 5v14",
  minus: "M5 12h14",
  reset: "M3 9V3m0 6h6M3 9a9 9 0 1 1 1 8",
  orbit: "M18 9a7 7 0 1 1-12 0 7 7 0 0 1 12 0ZM5 12c-7 8 3 7 10 2s9-9 3-8",
  calendar: "M4 5h16a1 1 0 0 1 1 1v14H3V6a1 1 0 0 1 1-1ZM7 3v4m10-4v4M3 10h18m-13 5h.1m4 0h.1m4 0h.1",
  feather: "M3 21 15 9M6 18l1-7 7-7a4.2 4.2 0 0 1 6 6l-3 3h-4l2 2-3 3Z",
  notes: "M5 4h15v16H5zM3 8h4m-4 4h4m-4 4h4m4-8h5m-5 4h4",
  projects: "M3 7l9-5 9 5v10l-9 5-9-5Zm0 0 9 5 9-5m-9 5v10M7.5 4.5l9 5",
  branch: "M6 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 1 0 0 5ZM6 8v9m12-9a2.5 2.5 0 1 0 0-5 2.5 2.5 0 1 0 0 5ZM6 22a2.5 2.5 0 1 0 0-5 2.5 2.5 0 1 0 0 5Zm12-14c0 8-12 1-12 9",
  sparkle: "M10 3Q11 11 19 12Q11 13 10 21Q9 13 1 12Q9 11 10 3ZM19 2v6m-3-3h6",
  chevron: "m9 6 6 6-6 6",
  menu: "M3 5h18M3 12h18M3 19h18",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6",
  mode: "M21 14a9 9 0 0 1-11-11 9 9 0 1 0 11 11Z",
  sun: "M17 12a5 5 0 1 1-10 0 5 5 0 1 1 10 0ZM12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5",
  shuffle: "M3 5h3c5 0 6 14 12 14h3m-3-3 3 3-3 3M3 19h3c2 0 3-2 4-4m4-6c1-2 2-4 4-4h3m-3-3 3 3-3 3",
  expand: "M14 3h7v7m0-7-8 8M10 21H3v-7m0 7 8-8",
  close: "M5 5l14 14M5 19 19 5",
  list: "M3 5h1m4 0h13M3 12h1m4 0h13M3 19h1m4 0h13",
  book: "M12 6C9 4 5 4 2 5v14c3-1 7-1 10 1 3-2 7-2 10-1V5c-3-1-7-1-10 1v14",
  link: "M10 13a5 5 0 0 0 7 .2l3-3a5 5 0 0 0-7-7l-1.6 1.6M14 11a5 5 0 0 0-7-.2l-3 3a5 5 0 0 0 7 7l1.6-1.6",
  tag: "M3 4h9l9 9-8 8-10-10V4Zm5 4h.1",
  compass: "M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM16 8l-2.5 5.5L8 16l2.5-5.5Z",
  person: "M16 8a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM4 21a8 7 0 0 1 16 0",
  bars: "M5 19v-7m7 7V4m7 15V9",
  arrow: "M4 12h16m-6-6 6 6-6 6",
  rss: "M4 5a15 15 0 0 1 15 15M4 12a8 8 0 0 1 8 8M5 19h.1",
};
function icon(id: keyof typeof glyphs) {
  return `<svg viewBox="0 0 24 24" class="icon" aria-hidden="true"><path d="${glyphs[id]}"/></svg>`;
}

const collectionIcon = { blog: "feather", notes: "notes", projects: "projects" } as const;

function collectionMark(p: Page) {
  const key = p.collection ?? "notes";
  return `<span class="kind" data-kind="${key}">${icon(collectionIcon[key])}${collections[key]}</span>`;
}

const close = `<button type="button" data-close aria-label="关闭">${icon("close")}</button>`;
const local = (target: string, label: string, extra = "") =>
  `<a class="internal" href="${escape(target)}" ${extra}>${escape(label)}</a>`;

export function layout(site: Catalog, route: string, headings: Heading[]) {
  const trial = site.target.baseUrl === trialTarget.baseUrl;
  const { href, current, routes, visible, threads, children, leaves, dir } = site;
  const page = current.get(route);
  const directory = site.directories.find((d) => d.permalink === route);
  const trail = directory?.path ?? (page && navigable(page) ? page.directory : []);
  const link = (path: string, label: string) => local(href(path), label, 'data-no-popover="true"');
  function portal(path: string, label: string, glyph: keyof typeof glyphs) {
    return `<a class="internal" href="${escape(href(path))}" data-no-popover="true"${route === path ? ' aria-current="page"' : ""}>${icon(glyph)}${label}</a>`;
  }
  const note = (p: Page) =>
    local(href(p.permalink), p.title, p.permalink === route ? 'aria-current="page"' : "");
  const previous = page && listed(page) ? site.reading(page) : undefined;
  const fresh = [...visible].sort((a, b) => modified(b).localeCompare(modified(a))).slice(0, 5);
  const direct = (items: Page[]) => items.map((p) => `<li>${note(p)}</li>`).join("");
  const tag = (t: string) => link(`/tags/#${tagId(t)}`, "#" + t);
  const logo = `<a href="${href("/")}" class="logo" data-no-popover="true">
      <img src="${href("/static/icon.png")}" alt="" width="32" height="32">Soce1lo <span>${trial ? "发布试验站" : "个人实验室"}</span></a>`;

  function tree(parts: string[]): string {
    return (
      children(parts)
        .map((d) => {
          const active = key(trail.slice(0, d.path.length)) === key(d.path);
          const label = d.path.at(-1)!;
          return `<div class="branch" data-active="${active}">
        <div><button aria-label="展开或收起 ${escape(label)}" aria-controls="dir-${d.permalink.split("/")[2]}" aria-expanded="${active}">${icon("chevron")}</button>
        ${local(href(d.permalink), label, 'data-no-popover="true"' + (d.permalink === route ? ' aria-current="page"' : ""))}</div>
        <div id="dir-${d.permalink.split("/")[2]}" class="children" ${active ? "" : "hidden"}>
          <div>${tree(d.path)}</div>
        </div></div>`;
        })
        .join("") +
      leaves(parts)
        .map((p) => `<div class="leaf">${note(p)}</div>`)
        .join("")
    );
  }
  const tocButton = headings.length
    ? `<button id="toc-button" data-open="toc-dialog" aria-label="打开正文目录" aria-haspopup="dialog">${icon("list")}</button>`
    : "";
  const left = `<div class="rail-top">
    <button type="button" id="menu" aria-label="知识目录" aria-expanded="false" aria-controls="directory">${icon("menu")}${icon("close")}</button>
    ${logo}
    <div class="tools"><button id="search" aria-label="搜索" aria-haspopup="dialog">${icon("search")}<span>搜索</span><kbd>⌘ K</kbd></button>
    <button id="theme" aria-label="切换明暗主题">${icon("mode")}${icon("sun")}</button>${tocButton}</div></div>
    <nav id="directory" aria-label="知识库">
    <button type="button" data-directory-current hidden aria-label="定位当前页面" title="定位当前页面">${icon("locate")}</button>
    <details data-directory-group="domains" open><summary>星域</summary><div class="directory-group-content">${tree([]) || "<small>暂无公开目录</small>"}</div></details>
    <details data-directory-group="portals" open><summary>星垣</summary>
      <div class="directory-group-content"><div class="portals">${portal("/reading/", "视界", "book")}${portal("/tags/", "流光", "tag")}${portal("/explore/", "专题", "compass")}${portal("/about/", "关于", "person")}</div></div>
    </details>
    <details id="output-heading" data-directory-group="recent" open><summary>流新</summary><div class="directory-group-content"><ul class="latest">${fresh
      .map((p) => `<li>${icon(collectionIcon[p.collection ?? "notes"])}${note(p)}<time datetime="${modified(p)}" title="${modified(p)}">${modified(p).slice(5).replace("-", ".")}</time></li>`)
      .join("")}</ul></div></details>
    </nav>`;

  const toc = headings.length
    ? `<nav class="outline" aria-label="正文目录">${headings
        .map((h) => `<a href="#${encodeURIComponent(h.id)}" data-depth="${h.depth}">${escape(h.title)}</a>`)
        .join("")}</nav>`
    : "";
  const graph = `<section class="graph-box"><header>${icon("orbit")}星轨图<button data-open="graph-dialog" aria-label="打开全站星轨图">${icon("expand")}</button></header>
    <div class="map" aria-label="知识关系"></div></section>`;
  const right =
    ["/", "/reading/", "/tags/", "/explore/"].includes(route)
      ? `${graph}
    <section class="encounter"><header>${icon("sparkle")}拾遗<button id="shuffle" aria-label="换一批内容">${icon("shuffle")}</button></header>
      <ul id="picks">${direct(visible.slice(-3))}</ul></section>
    <section><header id="archive-heading">${icon("compass")}寻径</header><div class="portals">${Object.entries(collections)
      .map(([id, label]) => portal("/" + id + "/", label, collectionIcon[id as keyof typeof collections]))
      .join("")}
      <a href="https://github.com/Soce1lo" rel="noreferrer">${icon("branch")}GitHub ↗</a>
      <a href="${href("/rss.xml")}" data-router-ignore>${icon("rss")}RSS 订阅</a></div></section>`
      : `${toc ? `<section class="desktop-toc"><header>${icon("list")}目录</header>${toc}</section>` : ""}
      ${page && listed(page) ? graph : ""}
      ${previous?.backlinks.length ? `<section><header>${icon("link")}反链</header><ul>${direct(previous.backlinks)}</ul></section>` : ""}`;

  const bread = [link("/", "首页"), ...trail.map((part, i) => link(dir(trail.slice(0, i + 1)), part))];
  const title = escape(routes.get(route)!);
  const crumbs = `<nav class="crumbs" aria-label="当前位置">${bread.slice(0, directory ? -1 : undefined).join("<span> / </span>")}</nav>`;
  const before = !page
    ? ""
    : `${crumbs}<h1>${title}</h1>
    <div class="meta"><time datetime="${page.firstPublished}">发布于 ${page.firstPublished}</time>
    ${modified(page) !== page.firstPublished ? `<time datetime="${modified(page)}">更新于 ${modified(page)}</time>` : ""}
    <button id="focus" aria-pressed="false">${icon("book")}<span>专注阅读</span></button>
    <button id="copy">${icon("link")}<span aria-live="polite">复制链接</span></button></div>
    ${listed(page) ? `<div class="chips">${(page.tags ?? []).map(tag).join("")}</div>` : ""}`;
  const after = previous
    ? `${
        page?.series
          ? `<h3>${escape(page.series)}</h3><div class="pager">
    ${previous.previous ? "← " + note(previous.previous) : ""}
    ${previous.next ? note(previous.next) + " →" : ""}</div>`
          : ""
      }
    ${previous.related.length ? `<h2 id="related-reading-title">延伸阅读</h2><ul>${direct(previous.related)}</ul>` : ""}`
    : "";

  const dialogs = `<div id="reader-tools">
    <dialog id="search-dialog" aria-label="搜索"><header>${icon("search")}<input type="search" placeholder="搜索些什么" aria-label="搜索些什么" autocomplete="off">${close}</header>
      <div class="search-body"><div id="results"></div><div id="excerpt"></div></div></dialog>
    <dialog id="graph-dialog" aria-label="全站星轨图"><header><span>${icon("orbit")}星轨图</span>
      <input type="search" placeholder="定位篇章或标签" aria-label="定位节点">
      <label><input type="checkbox" checked> 标签</label>${close}</header>
      <div class="graph-stage"><div class="map"></div>
        <div class="graph-tools" role="group" aria-label="图谱视图">
          <button data-graph-action="zoom-in" aria-label="放大星轨图" title="放大（+）">${icon("plus")}</button>
          <button data-graph-action="zoom-out" aria-label="缩小星轨图" title="缩小（−）">${icon("minus")}</button>
          <button data-graph-action="reset" aria-label="复位星轨图" title="复位（0）">${icon("reset")}</button>
        </div>
      </div>
      <div class="graph-footer"><div class="graph-legend"><span>篇章</span><span>标签</span></div>
        <span class="graph-status" role="status"></span></div>
    </dialog>
    <dialog id="picture" aria-label="查看图片">${close}<img alt=""></dialog>
    ${
      toc
        ? `<dialog id="toc-dialog"><header>目录${close}</header>${toc}</dialog>`
        : ""
    }
    <div id="progress"></div></div>`;

  const list = (items: Page[], browse = false) =>
    `<ol class="records">${items
      .map(
        (p) =>
          `<li data-date="${p.firstPublished}" data-updated="${modified(p)}" data-topic="${escape(p.topic ?? "")}" data-collection="${p.collection ?? "notes"}">
      ${browse ? collectionMark(p) : ""}<time datetime="${p.firstPublished}">${p.firstPublished}</time>
      ${note(p)}<p>${escape(p.description ?? "")}</p>
      ${browse ? `<div class="story-foot"><small>${escape(p.topic || p.series || "")}</small>${icon("arrow")}</div>` : ""}</li>`,
      )
      .join("")}</ol>`;
  const topicLinks = threads
    .map(
      (
        t,
      ) => `<a class="internal" id="thread-${t.id}" href="${href(`/explore/${t.id}/`)}" data-no-popover="true">
      <span id="lab-panel-${t.id}"><span id="lab-panel-heading-${t.id}">${escape(t.label)}</span></span><sup>${t.entries.length}</sup></a>`,
    )
    .join("");
  const featured = site.featured.length ? site.featured : fresh.slice(0, 3);

  // 公开集合按首发日期倒序。用实际发文月份，保持同一份快照在不同日期构建一致。
  function calendar() {
    const months = new Map<string, Page[]>();
    for (const item of visible) {
      const key = item.firstPublished.slice(0, 7);
      if (!months.has(key)) {
        if (months.size === 6) break;
        months.set(key, []);
      }
      months.get(key)!.push(item);
    }
    if (!months.size) return "";
    const rows = [...months].map(([month, pages]) => {
      const days = new Array<number>(31).fill(0);
      for (const item of pages) days[Number(item.firstPublished.slice(-2)) - 1]++;
      const end = new Date(month + "-01T00:00:00Z");
      end.setUTCMonth(end.getUTCMonth() + 1, 0);
      const sky = days.slice(0, end.getUTCDate()).map((n, i) =>
        n ? `<i class="day-${Math.min(3, n)}" title="${month}-${String(i + 1).padStart(2, "0")} · ${n} 篇"></i>` : "<i></i>").join("");
      return `<details><summary><time datetime="${month}">${month.replace("-", ".")}</time>
        <span class="days" aria-hidden="true">${sky}</span><span>${pages.length} 篇</span></summary>
        <ul>${pages.map(item => `<li><time datetime="${item.firstPublished}">${item.firstPublished.slice(5).replace("-", ".")}</time>${note(item)}</li>`).join("")}</ul>
      </details>`;
    });
    return `<section class="calendar"><div class="section-title"><h2>${icon("calendar")}发布星历</h2>
      <small>按首发日期</small></div>${rows.join("")}</section>`;
  }

  function home() {
    const roots = children([]);
    const distribution = roots.map((d) => ({
      ...d,
      count: visible.filter((p) => navigable(p) && p.directory[0] === d.path[0]).length,
    }));
    return `<div class="home">
      <div class="lab-cover">
        ${observatory()}
        <div class="profile" id="notebook-heading">${icon("sparkle")}<strong>Soce1lo</strong><span>${trial ? "虚构内容" : "软件工程师"}</span></div>
        <h1>${trial ? "BlogSite 发布试验站" : escape(siteProfile.title).replace("变成", "变成<wbr>")}</h1>
        <nav aria-label="站点概览"><a href="${href("/reading/")}" data-no-popover="true"><b>${visible.length}</b> 篇章</a><a href="${href("/tags/")}" data-no-popover="true"><b>${site.tags.length}</b> 标签</a><a data-router-ignore href="${href("/rss.xml")}">${icon("rss")}RSS</a></nav>
      </div>
      <div class="intro">
        <h2 id="lab-map-heading">${icon("compass")}当前关注</h2><p>${trial ? "本站只用虚构文章演练公开交付、迁址、撤稿和恢复。" : escape(siteProfile.now.text)}</p>
      </div>
      <div id="threads-heading" class="chips">${topicLinks || link("/explore/", "浏览全部")}</div>
      <section><div class="section-title"><h2>${icon("orbit")}星域</h2><button data-open="distribution" aria-label="查看星域内容分布">${icon("bars")}内容分布</button></div>
        <div class="domains">${distribution
          .map(
            (d, i) => `<a href="${href(d.permalink)}" data-no-popover="true">
          ${constellation(i)}<strong>${escape(d.path[0])}</strong><small>${d.count} 篇记录</small>${icon("arrow")}</a>`,
          )
          .join("")}
          ${leaves([]).map(note).join("")}</div></section>
      <dialog id="distribution"><header>星域 · 内容分布${close}</header>${distribution
        .map(
          (d, i) =>
            `<div class="c${i % 3}">${link(d.permalink, d.path[0])}<meter aria-label="${escape(d.path[0])}的篇章占比" value="${d.count}" max="${Math.max(1, visible.length)}"></meter>${d.count}</div>`,
        )
        .join("")}</dialog>
      <section><div class="section-title"><h2 id="selected-heading">${icon("book")}推荐阅读</h2>
        <a href="${href("/reading/")}" data-no-popover="true">全部篇章${icon("arrow")}</a></div>${list(featured)}</section>
      ${calendar()}</div>`;
  }

  function section() {
    if (page) return;
    if (route === "/") return home();
    const heading = `${crumbs}<h1>${title}</h1>`;
    const indexHeading = (count: number, unit: string) =>
      `<div class="index-head">${crumbs}<h1>${title}</h1><span>${count} ${unit}</span></div>`;
    const searchField = (id: string, label: string) =>
      `<label class="filter-search">${icon("search")}<input type="search" id="${id}" placeholder="${label}" aria-label="${label}"></label>`;
    if (directory) {
      const rows = children(trail).map(
        (d) =>
          `<tr data-folder><td>目录</td><td>${link(d.permalink, d.path.at(-1)!)}</td><td></td><td></td></tr>`,
      );
      rows.push(
        ...leaves(trail).map(
          (p) =>
            `<tr><td>篇章</td><td>${note(p)}</td><td>${(p.tags ?? []).map(tag).join(" ")}</td><td>${modified(p)}</td></tr>`,
        ),
      );
      return `${heading}<table class="folder"><thead><tr><th>类型</th><th><button data-sort="1">名称 ↕</button></th><th>标签</th>
        <th><button data-sort="3">更新时间 ↕</button></th></tr></thead><tbody>${rows.join("")}</tbody></table>`;
    }
    if (route === "/about/" && trial)
      return `${heading}<p>这里是独立的 BlogSite 发布试验站。示例文章仅用于验证站点发布和恢复。</p>`;
    if (route === "/about/")
      return `${heading}<h2>${escape(about.intro)}</h2>
      ${[about.lead, ...about.paragraphs].map((p) => `<p>${escape(p)}</p>`).join("")}
      ${[about.trace, about.writing]
        .map(
          (group) =>
            `<h2${group === about.trace ? ' id="about-trace-heading"' : ""}>${escape(group.title)}</h2>${group.steps
              .map((s) => `<p><b>${escape(s.title)}</b>　${escape(s.description)}</p>`)
              .join("")}`,
        )
        .join("")}
      <h2>${escape(about.boundaries.title)}</h2>
      ${[about.boundaries.public, about.boundaries.private]
        .map(
          (group) =>
            `<h3>${escape(group.title)}</h3><ul>${group.items.map((i) => `<li>${escape(i)}</li>`).join("")}</ul>`,
        )
        .join("")}
      <h2>${escape(about.start.title)}</h2><p>${about.start.parts
        .map((p) =>
          typeof p === "string"
            ? escape(p)
            : link(p.link === "rss" ? "/rss.xml" : "/" + p.link + "/", p.label),
        )
        .join("")}</p>`;
    if (route === "/tags/") {
      const grouped = new Map<string, Page[]>();
      for (const p of visible) {
        for (const id of new Set((p.tags ?? []).map(tagId))) {
          if (!grouped.has(id)) grouped.set(id, []);
          grouped.get(id)!.push(p);
        }
      }
      const groups = site.tags.map(name => ({ name, id: tagId(name), entries: grouped.get(tagId(name)) ?? [] }));
      return `${indexHeading(groups.length, "个标签")}
        <div class="filters">${searchField("tags-filter", "查找标签")}
          <button id="tags-switch" aria-controls="tags-sky" aria-expanded="true">列表视图</button></div>
        <div id="tags-sky" class="nebula">${groups.map(({ name, id, entries }, i) =>
          `<a class="c${i % 3}" data-count="${entries.length}" href="#${id}" data-no-popover="true" data-router-ignore><span>${escape(name)}</span><sup>${entries.length}</sup></a>`,
        ).join("")}</div>
        <p id="tags-empty" role="status" hidden>没有匹配的标签，试试其他关键词。</p>
        <div class="tag-index">${groups.map(({ id, name, entries }) =>
          `<section id="${id}" class="tag-group">${id !== decodeURIComponent(id) ? `<span id="${escape(decodeURIComponent(id))}"></span>` : ""}
            <h2>${escape(name)}</h2><ul>${direct(entries)}</ul></section>`,
        ).join("")}</div>`;
    }
    if (route === "/explore/" || route === "/reading/") {
      const months = [...new Set(visible.map((p) => p.firstPublished.slice(0, 7)))];
      return `${indexHeading(visible.length, "篇记录")}<div class="chips threads">${topicLinks}</div>
        <div class="filters">${searchField("filter", "筛选篇章")}
          <select id="collection" aria-label="内容类型"><option value="">全部类型</option>
          ${Object.entries(collections)
            .map(([k, n]) => `<option value="${k}">${n}</option>`)
            .join("")}</select>
          <select id="topic" aria-label="专题"><option value="">全部主题</option>
          ${[...new Set(visible.map((p) => p.topic).filter(Boolean))].map((t) => `<option>${escape(t!)}</option>`).join("")}</select>
          <select id="year" aria-label="年份"><option value="">全部年份</option>
          ${[...new Set(months.map((month) => month.slice(0, 4)))].map((year) => `<option>${year}</option>`).join("")}</select>
          <select id="sort" aria-label="排序"><option value="newest">最近发布</option><option value="oldest">最早发布</option><option value="updated">最近修订</option></select>
        </div><div id="timeline"><nav aria-label="年月">${months
          .map((m) => `<button data-month="${m}">${m}</button>`)
          .join("")}</nav><div>${list(visible, true)}<p hidden id="empty" role="status">没有匹配的篇章，试试调整筛选条件。</p></div></div>`;
    }
    const thread = threads.find((t) => route === `/explore/${t.id}/`);
    if (thread)
      return `${heading}<p>${escape(thread.description)}</p>
      ${
        thread.readingOrder.length
          ? `<h2 id="thread-reading-heading">初读顺序</h2><ol>${thread.readingOrder
              .map(({ label, page }) => `<li>${escape(label)} · ${note(page)}</li>`)
              .join("")}</ol><h2 id="thread-entries-heading">全部文章</h2>`
          : '<h2 id="thread-entries-heading">全部文章</h2>'
      }${list(thread.entries)}`;
    if (route === "/projects/") {
      const projects = visible.filter((p) => p.collection === "projects");
      return (
        heading +
        groupProjects(projects, (p) => p.topic)
          .map(
            (group) =>
              `<section><h2 id="project-group-${group.id}">${escape(group.label)}</h2>${list(group.entries)}</section>`,
          )
          .join("")
      );
    }
    return heading + list(visible.filter((p) => `/${p.collection ?? "notes"}/` === route));
  }
  return { left, right, before, after, dialogs, section: section() };
}
