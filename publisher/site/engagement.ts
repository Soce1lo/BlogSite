import { counterUrl, giscusThemes, resolveEngagementConfig } from "../../src/lib/engagement";
import { sitePath, type Page, type Target } from "../protocol";
import { listed } from "../snapshot";

// Public identifiers from the last verified Astro deployment. No credentials or source paths.
export const productionTarget: Target = {
  repository: "Soce1lo/BlogSite",
  branch: "gh-pages",
  baseUrl: "https://soce1lo.github.io/BlogSite/",
};

export const trialTarget: Target = {
  repository: "Soce1lo/blogsite-publisher-rehearsal",
  branch: "gh-pages",
  baseUrl: "https://soce1lo.github.io/blogsite-publisher-rehearsal/",
};

export const services = resolveEngagementConfig({
  PUBLIC_GOATCOUNTER_CODE: "soce1lo",
  PUBLIC_GISCUS_REPO: productionTarget.repository,
  PUBLIC_GISCUS_REPO_ID: "R_kgDOTJx1xA",
  PUBLIC_GISCUS_CATEGORY: "Announcements",
  PUBLIC_GISCUS_CATEGORY_ID: "DIC_kwDOTJx1xM4DEfsF",
});

const empty = { head: "", pageCount: "", footer: "" };

export function engagement(target: Target, route: string, page?: Page, { goatcounter, giscus } = services) {
  if (
    target.baseUrl !== productionTarget.baseUrl ||
    target.repository !== productionTarget.repository ||
    (page && !listed(page)) ||
    route === "/404/" ||
    (!goatcounter && !(page && giscus))
  )
    return empty;
  const path = sitePath(target, route);
  const base = new URL(target.baseUrl);
  const themes = giscusThemes(base, base.pathname);
  const count = (scope: string, label: string) =>
    goatcounter
      ? `<span class="visits" data-visitor-count="${counterUrl(goatcounter, scope)}" hidden>${label} <span data-visitor-value></span> 次</span>`
      : "";
  const analytics = goatcounter ? `data-visitor-analytics data-endpoint="${goatcounter.endpoint}"` : "";
  const context = `<div hidden data-site-context ${analytics} data-path="${path}"
    data-site="${target.baseUrl}" data-production="true"></div>`;
  // The original logical route is contract-validated and stays constant after a rename.
  const comments =
    page && giscus
      ? `<section class="feedback" data-github-comments hidden
    data-repo="${giscus.repo}" data-repo-id="${giscus.repoId}" data-category="${giscus.category}"
    data-category-id="${giscus.categoryId}" data-term="${page.originalPermalink.slice(1, -1)}"
    data-theme-light="${themes.light}" data-theme-dark="${themes.dark}">
    <h2 id="comments-title">留言</h2>
    <p>使用 GitHub 账号参与交流。留言公开保存在
      <a href="https://github.com/${giscus.repo}/discussions" target="_blank" rel="noopener noreferrer">GitHub Discussions</a>。</p>
    <button data-comments-load aria-controls="article-discussion" hidden>加载评论</button>
    <p data-comments-status role="status" hidden></p>
    <div class="giscus" id="article-discussion" data-comments-container></div>
  </section>`
      : "";
  return {
    head: comments ? `<meta name="giscus:backlink" content="${new URL(path, base).href}">` : "",
    pageCount: page ? count(path, "访问") : "",
    footer: comments + count("TOTAL", "本站累计访问") + context,
  };
}
