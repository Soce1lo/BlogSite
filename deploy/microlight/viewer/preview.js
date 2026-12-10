"use strict";

const params = new URLSearchParams(location.search);
const channel = params.get("channel");
const embedded = window.parent !== window;
const connected = embedded && params.get("embed") === "1" && /^[a-z0-9-]{1,80}$/i.test(channel ?? "");
const status = document.querySelector("#status");
const target = document.querySelector("#viewer");
const fullscreen = document.querySelector("#fullscreen");
const request = new AbortController();
const requestOptions = {
  credentials: "omit",
  redirect: "error",
  referrerPolicy: "no-referrer",
  signal: request.signal,
};
const maxBytes = 64 * 1024 * 1024;
const types = new Map([
  ["pdf", "pdf"], ["docx", "docx"], ["xlsx", "xlsx"], ["pptx", "pptx"],
  ["csv", "csv"], ["tsv", "csv"], ["ofd", "ofd"],
]);
let viewer;
let finished = false;
let expanded = false;

function send(type, details = {}) {
  if (connected) window.parent.postMessage({ type, channel, ...details }, location.origin);
}

function setTheme(theme) {
  if (theme !== "dark" && theme !== "light") return;
  document.documentElement.dataset.theme = theme;
  viewer?.setTheme(theme);
}

function setFullscreen(active) {
  if (expanded === active) return;
  expanded = active;
  fullscreen.textContent = active ? "退出网页全屏" : "网页全屏";
  fullscreen.setAttribute("aria-pressed", String(active));
  send("fullscreenWeb", { active });
}

window.addEventListener("message", (event) => {
  if (!connected || event.source !== window.parent || event.origin !== location.origin || event.data?.channel !== channel) return;
  if (event.data.type === "theme") setTheme(event.data.theme);
  if (event.data.type === "exitFullscreenWeb") setFullscreen(false);
});
fullscreen.addEventListener("click", () => setFullscreen(!expanded));
window.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && expanded) {
    event.preventDefault();
    setFullscreen(false);
  }
});
window.addEventListener("pagehide", () => {
  clearTimeout(timeout);
  request.abort();
  viewer?.destroy();
}, { once: true });

function fail(message) {
  if (finished) return;
  finished = true;
  clearTimeout(timeout);
  request.abort();
  status.setAttribute("role", "alert");
  status.textContent = message;
  send("error", { message });
}

function ready() {
  if (finished) return;
  finished = true;
  clearTimeout(timeout);
  status.hidden = true;
  fullscreen.hidden = !connected;
  send("ready");
}

async function isOpenListFile(file) {
  try {
    const response = await fetch("/api/site/settings", { ...requestOptions, cache: "no-store" });
    if (!response.ok) return false;
    const values = (await response.json()).values;
    const configured = values?.["api.openlist.publicUrl"];
    if (typeof configured !== "string" || !configured.trim()) return false;
    const base = new URL(configured);
    if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash || file.origin !== base.origin) return false;
    const prefix = base.pathname.replace(/\/+$/, "");
    return ["d", "p"].some((route) => file.pathname.startsWith(`${prefix}/${route}/`));
  } catch {
    return false;
  }
}

function extension(name) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

async function readSource() {
  const raw = params.get("file");
  if (!raw) throw new Error("未指定预览文件。");
  const file = new URL(raw, location.origin);
  if (!["http:", "https:"].includes(file.protocol) || file.username || file.password || file.hash ||
      /%2f|%5c|%25/i.test(file.pathname)) {
    throw new Error("预览文件地址无效。");
  }
  const path = decodeURIComponent(file.pathname);
  const pathName = path.split("/").pop();
  const name = params.get("name") || pathName;
  const type = types.get(extension(name));
  if (!type || extension(pathName) !== extension(name) || name.length > 255 || /[\u0000-\u001f\u007f/\\]/.test(name)) {
    throw new Error("此文件格式不支持在线预览。");
  }
  const localFile = file.origin === location.origin && !file.search &&
    !/^\/(?:api|artalk|health|internal|mcp|jit-viewer|Share|_drive_page_shell)(?:\/|$)/i.test(path);
  if (!localFile && !(await isOpenListFile(file))) {
    throw new Error("文件须来自本站公开目录或站主配置的公开 OpenList。");
  }
  return { file, name, type };
}

async function download(url, name) {
  const expected = Number(params.get("size"));
  if (expected > maxBytes) throw new Error("文件超过 64 MiB 在线预览上限。");
  const response = await fetch(url, { ...requestOptions, mode: "cors" });
  if (!response.ok || !response.body) throw new Error("无法读取此公开文件。");
  const mime = response.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() ?? "";
  if (mime === "text/html" || mime === "application/xhtml+xml") {
    throw new Error("文件地址返回了网页，无法预览。");
  }
  const length = Number(response.headers.get("Content-Length"));
  if (length > maxBytes) throw new Error("文件超过 64 MiB 在线预览上限。");
  const total = length || (Number.isSafeInteger(expected) && expected > 0 ? expected : 0);
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  let reported = 0;
  send("downloadProgress", { progress: 0 });
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    received += value.byteLength;
    if (received > maxBytes) throw new Error("文件超过 64 MiB 在线预览上限。");
    chunks.push(value);
    const progress = total ? Math.min(0.99, received / total) : 0;
    if (progress - reported >= 0.01) {
      send("downloadProgress", { progress });
      reported = progress;
    }
  }
  if (!received) throw new Error("文件为空，无法预览。");
  send("downloadProgress", { progress: 1 });
  return new File(chunks, name, { type: mime });
}

function loadSdk() {
  const base = "/jit-viewer/dist/1.5.0";
  const script = Object.assign(document.createElement("script"), { src: `${base}/jit-viewer.min.js` });
  const style = Object.assign(document.createElement("link"), { rel: "stylesheet", href: `${base}/jit-viewer.min.css` });
  return Promise.all([script, style].map((asset) => new Promise((resolve, reject) => {
    asset.addEventListener("load", resolve, { once: true });
    asset.addEventListener("error", () => reject(new Error("JitViewer 组件加载失败。")), { once: true });
    document.head.append(asset);
  })));
}

async function start() {
  if (embedded && !connected) throw new Error("预览窗口参数无效。");
  const { file, name, type } = await readSource();
  const [content] = await Promise.all([download(file, name), loadSdk()]);
  if (request.signal.aborted) return;
  viewer = window.JitViewer.createViewer({
    target,
    file: content,
    filename: name,
    type,
    pdfRender: "inset",
    theme: document.documentElement.dataset.theme,
    locale: "zh-CN",
    height: "100%",
    onLoad: ready,
    onError: () => fail("JitViewer 无法渲染此文件。"),
  });
  await viewer.mount();
}

const timeout = setTimeout(() => fail("预览加载超时。"), 40000);
setTheme(params.get("theme"));
void start().catch((error) => {
  fail(error instanceof TypeError || error instanceof URIError
    ? "文件地址无效，或浏览器无法读取此公开文件。"
    : error.message);
});
