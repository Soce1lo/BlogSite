import { isGiscusMessage } from "../lib/engagement";

export function initializeComments(signal?: AbortSignal): void {
  if (signal?.aborted) return;
  const section = document.querySelector<HTMLElement>("[data-github-comments]");
  const button = section?.querySelector<HTMLButtonElement>("[data-comments-load]");
  const status = section?.querySelector<HTMLElement>("[data-comments-status]");
  const container = section?.querySelector<HTMLElement>("[data-comments-container]");
  if (!section || !button || !status || !container || section.dataset.initialized) return;
  section.dataset.initialized = "true";
  button.hidden = false;

  const media = window.matchMedia("(prefers-color-scheme: dark)");
  let state: "idle" | "loading" | "ready" | "failed" = "idle";
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let client: HTMLScriptElement | undefined;
  let sentTheme = "";
  const theme = () => {
    const preference = document.documentElement.getAttribute("saved-theme") ?? document.documentElement.dataset.theme;
    const dark = preference === "dark" || (preference !== "light" && media.matches);
    const fallback = dark ? "noborder_dark" : "noborder_light";
    // Local HTTP previews cannot rely on the custom stylesheet being deployed yet.
    if (window.location.protocol !== "https:") return fallback;
    return (dark ? section.dataset.themeDark : section.dataset.themeLight)
      ?? fallback;
  };
  const updateTheme = () => {
    const frame = container.querySelector<HTMLIFrameElement>("iframe.giscus-frame");
    const nextTheme = theme();
    if (state !== "ready" || !frame?.contentWindow || sentTheme === nextTheme) return;
    frame.contentWindow.postMessage({ giscus: { setConfig: { theme: nextTheme } } }, "https://giscus.app");
    sentTheme = nextTheme;
  };
  const fail = () => {
    clearTimeout(timeout);
    if (state === "failed" || signal?.aborted) return;
    state = "failed";
    section.removeAttribute("aria-busy");
    // The failed frame can show a second, untranslated error at its default
    // height. Preserve the frame until an explicit retry, and never collapse
    // it while the reader is interacting with it.
    if (!container.contains(document.activeElement)) container.hidden = true;
    button.disabled = false;
    button.hidden = false;
    button.textContent = "重试加载";
    status.textContent = "评论暂时无法加载，可稍后重试，或通过上方链接前往 GitHub。";
    status.hidden = false;
  };

  window.addEventListener("message", (event) => {
    const frame = container.querySelector<HTMLIFrameElement>("iframe.giscus-frame");
    if (!isGiscusMessage(event, frame?.contentWindow ?? null)) return;
    const { error, resizeHeight } = event.data.giscus;
    // The first height can describe the spinner. Network failure can arrive
    // later, followed by another resize. Keep retry visible until a fresh load.
    // Empty threads and account messages belong to the widget itself.
    if (typeof error === "string" && /failed to fetch|networkerror|network error|load failed|fetch failed/iu.test(error)) {
      fail();
      return;
    }
    if (state === "failed" || !Number.isFinite(resizeHeight) || resizeHeight <= 0) return;
    clearTimeout(timeout);
    state = "ready";
    section.removeAttribute("aria-busy");
    button.hidden = true;
    status.hidden = true;
    updateTheme();
  }, { signal });

  button.addEventListener("click", () => {
    if (state === "loading") return;
    state = "loading";
    sentTheme = "";
    button.textContent = "加载评论";
    button.disabled = true;
    status.hidden = false;
    status.textContent = "正在加载评论…";
    section.setAttribute("aria-busy", "true");
    client?.remove();
    container.replaceChildren();
    container.hidden = false;
    // giscus reports its frame height when visible. Reveal the reserved area on the
    // reader's click, before the async script arrives, never on a late network event.
    container.scrollIntoView({ block: "nearest", behavior: "instant" });
    client = document.createElement("script");
    client.src = "https://giscus.app/client.js";
    client.async = true;
    client.crossOrigin = "anonymous";
    client.referrerPolicy = "no-referrer";
    Object.assign(client.dataset, {
      repo: section.dataset.repo,
      repoId: section.dataset.repoId,
      category: section.dataset.category,
      categoryId: section.dataset.categoryId,
      mapping: "specific",
      term: section.dataset.term,
      strict: "1",
      reactionsEnabled: "0",
      emitMetadata: "0",
      inputPosition: "top",
      theme: theme(),
      lang: "zh-CN",
      loading: "eager",
    });
    client.addEventListener("error", (event) => {
      if (event.currentTarget === client) fail();
    }, { once: true, signal });
    timeout = setTimeout(fail, 15000);
    // Keep the script outside .giscus: the official client replaces that container's contents.
    section.append(client);
  }, { signal });

  const observer = new MutationObserver(updateTheme);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "saved-theme"],
  });
  media.addEventListener("change", updateTheme, { signal });
  signal?.addEventListener("abort", () => {
    clearTimeout(timeout);
    observer.disconnect();
    client?.remove();
    container.replaceChildren();
    container.hidden = false;
    section.removeAttribute("data-initialized");
  }, { once: true });
}
