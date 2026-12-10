"""Check a running migration against its exported content, without changing the site."""
import argparse
import hashlib
import json
from html.parser import HTMLParser
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote, urljoin, urlsplit
from urllib.request import ProxyHandler, Request, build_opener
from uuid import uuid4
from xml.etree import ElementTree


class PageResources(HTMLParser):
    def __init__(self):
        super().__init__()
        self.urls = set()
        self.source_revision = None
        self.entry_links = set()
        self.has_hidden_launcher = False
        self.has_search = False
        self.has_attendance = False
        self.has_visitors = False

    def handle_starttag(self, tag, attributes):
        attrs = dict(attributes)
        classes = (attrs.get("class") or "").split()
        if tag == "a" and "home-explore-item" in classes:
            self.entry_links.add(attrs.get("href"))
        if tag == "button" and "search-button" in classes:
            self.has_search = True
        if "data-home-attendance" in attrs:
            self.has_attendance = True
        if "data-home-visitors" in attrs:
            self.has_visitors = True
        if ("agent-chat-trigger" in classes or "data-drive-entry-list" in attrs
                or "data-video-nav" in attrs):
            self.has_hidden_launcher = True
        if tag == "meta" and attrs.get("name") == "blogsite-source-revision":
            self.source_revision = attrs.get("content")
            return
        if tag == "script":
            url = attrs.get("src")
        elif tag == "link" and attrs.get("rel") in ("preload", "stylesheet", "modulepreload", "icon"):
            url = attrs.get("href")
        else:
            return
        if url and not urlsplit(url).netloc and not urlsplit(url).scheme:
            self.urls.add(url)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--origin", default="http://127.0.0.1")
    parser.add_argument("--content", type=Path, default=Path("content"))
    parser.add_argument("--policy", type=Path, default=Path("runtime/chronicle/content-policy.json"))
    args = parser.parse_args()
    opener = build_opener(ProxyHandler({}))
    origin = args.origin.rstrip("/")
    failures = []
    visitor = str(uuid4())
    final_paths = {}

    def check(label, valid):
        print(("PASS " if valid else "FAIL ") + label)
        if not valid:
            failures.append(label)

    def get(path, expected=200):
        try:
            headers = {"User-Agent": "BlogSite-deployment-check"}
            if path == "/api/starbud/quota":
                headers["X-Visitor-ID"] = visitor
            req = Request(origin + path, headers=headers)
            with opener.open(req, timeout=12) as response:
                code, data = response.status, response.read()
                final_paths[path] = urlsplit(response.geturl()).path
                if urlsplit(response.geturl()).netloc != urlsplit(origin).netloc:
                    failures.append("cross-origin redirect " + path)
        except HTTPError as err:
            code, data = err.code, b""
        if code != expected:
            failures.append("HTTP {} {} (expected {})".format(code, path, expected))
        return data

    def get_json(path):
        data = get(path)
        try:
            return json.loads(data)
        except ValueError:
            failures.append("unreadable JSON " + path)
            return {}

    all_paths = {p.relative_to(args.content).as_posix()[:-3] for p in args.content.rglob("*.md")}
    # The migration exporter deliberately emits exact .md paths, not wildcard rules.
    exclusions = json.loads(args.policy.read_text())["unlistedPatterns"].splitlines()
    assert exclusions and all(s.endswith(".md") and not set(s).intersection("*?[]") for s in exclusions)
    hidden = {s[:-3] for s in exclusions}
    listed = all_paths - hidden
    check("export contains listed records and all policy entries", bool(listed) and hidden <= all_paths)
    home = get("/").decode("utf-8")
    check("personalized home", "Soce1lo" in home)
    resources = PageResources()
    resources.feed(home)
    check("home links to articles, notes and projects", {"/blog/", "/notes/", "/projects/"} <= resources.entry_links)
    check("home keeps visitor statistics and omits the attendance calendar",
          resources.has_visitors and not resources.has_attendance)
    check("home keeps search and hides file, video and chat launchers",
          resources.has_search and not resources.has_hidden_launcher
          and not resources.entry_links.intersection({"/Share/", "/Video/"}))
    all_resources = {urljoin("/", url) for url in resources.urls}
    for slug in sorted(all_paths):
        route = slug[:-len("/index")] if slug.endswith("/index") else slug
        route_path = "/" + quote(route, safe="/")
        source = (args.content / (slug + ".md")).read_bytes()
        expected_revision = hashlib.sha256(source).hexdigest()
        for path in (route_path, route_path + "/", "/BlogSite" + route_path + "/"):
            data = get(path)
            if b"<html" not in data.lower():
                failures.append("missing HTML " + path)
            page = PageResources()
            page.feed(data.decode("utf-8"))
            if page.has_hidden_launcher:
                failures.append("unexpected file, video or chat launcher " + path)
            if page.source_revision != expected_revision:
                failures.append("stale or missing source revision " + path)
            final_path = final_paths.get(path, path)
            all_resources.update(urljoin(final_path, url) for url in page.urls)
    check("all {} exported pages readable".format(len(all_paths)),
          not any("missing HTML" in f for f in failures))
    check("both URL spellings and legacy /BlogSite/ links match the exact current Markdown bytes",
          not any("source revision" in f for f in failures))
    for resource in sorted(all_resources):
        check("page resource " + urlsplit(resource).path, bool(get(resource)))
    assets = [p.relative_to(args.content).as_posix() for p in args.content.rglob("*")
              if p.is_file() and p.suffix != ".md"]
    for asset in assets:
        check("media " + asset, get("/" + quote(asset, safe="/")) == (args.content / asset).read_bytes())
    catalog = get_json("/api/site/content")
    article_routes = {urlsplit(p["href"]).path.strip("/") for p in catalog.get("pages", {}).values()
                      if p.get("type") == "article"}
    check("API lists exactly {} public articles".format(len(listed)), article_routes == listed)
    sitemap = ElementTree.fromstring(get("/sitemap.xml"))
    sitemap_paths = {urlsplit(n.text).path.strip("/") for n in sitemap.iter() if n.tag.endswith("}loc")}
    check("sitemap includes public articles and excludes hidden pages",
          listed <= sitemap_paths and not hidden.intersection(sitemap_paths))
    rss = ElementTree.fromstring(get("/index.xml"))
    rss_paths = {urlsplit(item.findtext("link", "")).path.strip("/") for item in rss.findall(".//item")}
    check("RSS has public content and excludes hidden pages", bool(rss_paths) and not rss_paths.intersection(hidden))
    search = get_json("/api/site/content/search?q=I2C")
    check("search returns a real I2C note", "i2c-protocol-basics" in json.dumps(search, ensure_ascii=False))
    for path in ["/reading/", "/Repo/", "/Video/", "/Share/", "/observatory/", "/friends/", "/jit-viewer/"]:
        check("module " + path, b"<html" in get(path).lower())
    for path in ["/api/repo/catalog", "/api/video/library", "/api/public/quartz/entries",
                 "/api/starbud/quota", "/api/visitors?days=7", "/api/attendance", "/artalk/api/v2/conf"]:
        previous_failures = len(failures)
        check("module API " + path, isinstance(get_json(path), (dict, list)) and len(failures) == previous_failures)
    for path in ["/.env", "/runtime/chronicle/articles-index.json", "/internal/share/route"]:
        get(path, expected=404)
    if failures:
        raise SystemExit("\n".join(failures))


if __name__ == "__main__":
    main()
