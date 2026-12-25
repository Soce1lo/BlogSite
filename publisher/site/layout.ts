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
  menu: "M3 5h18M3 12h18M3 19h18",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6 6",
  mode: "M21 14a9 9 0 0 1-11-11 9 9 0 1 0 11 11Z",
  shuffle: "M3 5h3c5 0 6 14 12 14h3m-3-3 3 3-3 3M3 19h3c2 0 3-2 4-4m4-6c1-2 2-4 4-4h3m-3-3 3 3-3 3",
  expand: "M14 3h7v7m0-7-8 8M10 21H3v-7m0 7 8-8",
  close: "M5 5l14 14M5 19 19 5",
  list: "M3 5h1m4 0h13M3 12h1m4 0h13M3 19h1m4 0h13",
};
function icon(id: keyof typeof glyphs) {
  return `<svg viewBox="0 0 24 24" class="icon" aria-hidden="true"><path d="${glyphs[id]}"/></svg>`;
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
        <div><button aria-label="展开或收起 ${escape(label)}" aria-controls="dir-${d.permalink.split("/")[2]}" aria-expanded="${active}">›</button>
        ${link(d.permalink, label)}</div>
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
  const left = `<div class="rail-top">
    <button type="button" id="menu" aria-label="知识目录" aria-expanded="false" aria-controls="directory">${icon("menu")}</button>
    ${logo}
    <div class="tools"><button id="search" aria-label="搜索" aria-haspopup="dialog">${icon("search")}<span>搜索</span><kbd>⌘ K</kbd></button>
    <button id="theme" aria-label="切换明暗主题">${icon("mode")}</button></div></div>
    <nav id="directory" aria-label="知识库">
    <details open><summary>星域</summary>${tree([]) || "<small>暂无公开目录</small>"}</details>
    <details open><summary>星垣</summary>
      <div class="portals">${link("/reading/", "视界")}${link("/tags/", "流光")}${link("/explore/", "专题")}${link("/about/", "关于")}</div>
    </details>
    <details id="output-heading" open><summary>流新</summary><ul class="latest">${fresh
      .map((p) => `<li>${note(p)}<time>${modified(p)}</time></li>`)
      .join("")}</ul></details>
    </nav>`;

  const toc = headings.length
    ? `<nav class="outline" aria-label="正文目录">${headings
        .map((h) => `<a href="#${encodeURIComponent(h.id)}" data-depth="${h.depth}">${escape(h.title)}</a>`)
        .join("")}</nav>`
    : "";
  const graph = `<section class="graph-box"><header>星轨图<button data-open="graph-dialog" aria-label="打开全站星轨图">${icon("expand")}</button></header>
    <div class="map" aria-label="知识关系"></div></section>`;
  const right =
    route === "/"
      ? `${graph}
    <section class="encounter"><header>拾遗<button id="shuffle" aria-label="换一批内容">${icon("shuffle")}</button></header>
      <ul id="picks">${direct(visible.slice(-3))}</ul></section>
    <section><header id="archive-heading">寻径</header><div class="portals">${Object.entries(collections)
      .map(([id, label]) => link("/" + id + "/", label))
      .join("")}
      <a href="https://github.com/Soce1lo" rel="noreferrer">GitHub ↗</a>
      <a href="${href("/rss.xml")}" data-router-ignore>RSS 订阅</a></div></section>`
      : `${page && listed(page) ? graph : ""}
      ${toc ? `<section class="desktop-toc"><header>目录</header>${toc}</section>` : ""}
      ${previous?.backlinks.length ? `<section><header>反链</header><ul>${direct(previous.backlinks)}</ul></section>` : ""}`;

  const bread = [link("/", "首页"), ...trail.map((part, i) => link(dir(trail.slice(0, i + 1)), part))];
  const title = escape(routes.get(route)!);
  const crumbs = `<nav class="crumbs" aria-label="当前位置">${bread.slice(0, directory ? -1 : undefined).join("<span> / </span>")}</nav>`;
  const before = !page
    ? ""
    : `${crumbs}<h1>${title}</h1>
    <div class="meta"><time datetime="${page.firstPublished}">发布于 ${page.firstPublished}</time>
    ${modified(page) !== page.firstPublished ? `<time datetime="${modified(page)}">更新于 ${modified(page)}</time>` : ""}
    <button id="focus" aria-pressed="false">专注阅读</button><button id="copy">复制链接</button></div>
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
    <dialog id="graph-dialog" aria-label="全站星轨图"><header>星轨图
      <input type="search" placeholder="定位节点" aria-label="定位节点">
      <label><input type="checkbox" checked> 标签</label>${close}</header><div class="map"></div></dialog>
    <dialog id="picture" aria-label="查看图片">${close}<img alt=""></dialog>
    ${
      toc
        ? `<button id="toc-button" data-open="toc-dialog" aria-label="打开正文目录">${icon("list")}</button>
      <dialog id="toc-dialog"><header>目录${close}</header>${toc}</dialog>`
        : ""
    }
    <div id="progress"></div></div>`;

  const list = (items: Page[]) =>
    `<ol class="records">${items
      .map(
        (p) =>
          `<li data-date="${p.firstPublished}" data-updated="${modified(p)}" data-topic="${escape(p.topic ?? "")}" data-collection="${p.collection ?? "notes"}">
      <time>${p.firstPublished}</time>${note(p)}<p>${escape(p.description ?? "")}</p></li>`,
      )
      .join("")}</ol>`;
  const topicLinks = threads
    .map(
      (
        t,
      ) => `<a class="internal" id="thread-${t.id}" href="${href(`/explore/${t.id}/`)}" data-no-popover="true">
      <span id="lab-panel-${t.id}"><span id="lab-panel-heading-${t.id}">${escape(t.label)}</span></span></a>`,
    )
    .join("");
  const featured = site.featured.length ? site.featured : fresh.slice(0, 3);

  function home() {
    const roots = children([]);
    const distribution = roots.map((d) => ({
      ...d,
      count: visible.filter((p) => navigable(p) && p.directory[0] === d.path[0]).length,
    }));
    return `<div class="home"><h1>${trial ? "BlogSite 发布试验站" : escape(siteProfile.title)}</h1>
      <div class="intro">
        <div class="profile" id="notebook-heading"><img src="${href("/static/icon.png")}" width="68" height="68" alt="Soce1lo">
          <strong>Soce1lo</strong><span>${trial ? "虚构内容" : "软件工程师"}</span>
          <div>${link("/reading/", visible.length + " 篇章")}${link("/tags/", site.tags.length + " 标签")}<a data-router-ignore href="${href("/rss.xml")}">RSS</a></div>
        </div>
        <section class="compass"><h2 id="lab-map-heading">当前关注</h2><p>${trial ? "本站只用虚构文章演练公开交付、迁址、撤稿和恢复。" : escape(siteProfile.now.text)}</p>
          <div id="threads-heading" class="chips">${topicLinks || link("/explore/", "浏览全部")}</div>
        </section>
      </div>
      <section><h2><button data-open="distribution" aria-label="查看星域内容分布">星域 <span>↗</span></button></h2>
        <div class="domains">${distribution
          .map(
            (d, i) => `<a href="${href(d.permalink)}" data-no-popover="true">
          ${constellation(i)}<strong>${escape(d.path[0])}</strong><small>${d.count} 篇记录</small></a>`,
          )
          .join("")}
          ${leaves([]).map(note).join("")}</div></section>
      <dialog id="distribution"><header>星域 · 内容分布${close}</header>${distribution
        .map(
          (d) =>
            `<div>${link(d.permalink, d.path[0])}<meter value="${d.count}" max="${visible.length}"></meter>${d.count}</div>`,
        )
        .join("")}</dialog>
      <section><h2 id="selected-heading">推荐阅读</h2>${list(featured)}</section></div>`;
  }

  function section() {
    if (page) return;
    if (route === "/") return home();
    const heading = `${crumbs}<h1>${title}</h1>`;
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
    if (route === "/tags/")
      return `${heading}<div class="filters"><input type="search" id="tag-filter" placeholder="查找标签" aria-label="查找标签">
      <button id="tag-switch">列表视图</button></div>
      <div class="nebula">${site.tags.map((t, i) => `<a class="c${i % 3}" href="#${tagId(t)}" data-no-popover="true">${escape(t)}</a>`).join("")}</div>
      ${site.tags.map((t) => `<section id="${tagId(t)}" class="tag-group">${tagId(t) !== decodeURIComponent(tagId(t)) ? `<span id="${escape(decodeURIComponent(tagId(t)))}"></span>` : ""}<h2>${escape(t)}</h2><ul>${direct(visible.filter((p) => p.tags?.some((v) => tagId(v) === tagId(t))))}</ul></section>`).join("")}`;
    if (route === "/explore/" || route === "/reading/") {
      const months = [...new Set(visible.map((p) => p.firstPublished.slice(0, 7)))];
      return `${heading}<div class="chips">${topicLinks}</div>
        <div class="filters"><input id="filter" type="search" placeholder="筛选篇章" aria-label="筛选篇章">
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
          .join("")}</nav><div>${list(visible)}<p hidden id="empty">没有匹配的篇章</p></div></div>`;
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
