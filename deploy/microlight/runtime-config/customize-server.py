"""Apply this installation's Go defaults to the pinned MicroLight source copy."""

import json
from pathlib import Path


def replace(file, previous, current, count=1):
    path = Path(file)
    content = path.read_text(encoding="utf-8")
    if content.count(previous) != count:
        raise SystemExit(f"Unexpected pinned source in {file}: {previous}")
    path.write_text(content.replace(previous, current), encoding="utf-8")


runtime = "internal/application/runtime.go"
replace(runtime, 'Site: "GoblinCwl 的微光集"', 'Site: os.Getenv("ARTALK_SITE_NAME")')
replace(runtime, 'env("REPO_OWNER", "GoblinCwl")', 'os.Getenv("REPO_OWNER")')
replace(runtime, 'env("BILIBILI_MID", "13536815")', 'os.Getenv("BILIBILI_MID")')
replace(
    runtime,
    '\tr.periodic("service-journal", 10*time.Second, func(ctx context.Context) error {\n'
    '\t\treturn (journal.Store{DB: r.app.DB}).ServiceFile(ctx, filepath.Join(filepath.Dir(r.options.ArticleSnapshot), "observer-state.json"))\n'
    '\t})',
    '\tif os.Getenv("QUARTZ_SERVICE_OBSERVER") == "1" {\n'
    '\t\tr.periodic("service-journal", 10*time.Second, func(ctx context.Context) error {\n'
    '\t\t\treturn (journal.Store{DB: r.app.DB}).ServiceFile(ctx, filepath.Join(filepath.Dir(r.options.ArticleSnapshot), "observer-state.json"))\n'
    '\t\t})\n'
    '\t}',
)
replace(
    "internal/observer/observer.go",
    'var Services = map[string]Definition{\n',
    'var Services = map[string]Definition{\n'
    '\t"mysql": {"MySQL", 0, ""}, "nginx": {"Nginx", 0, ""},\n',
)
replace(
    "internal/config/config.go",
    'value("SITE_ORIGIN", "https://goblincwl.site")',
    'get("SITE_ORIGIN")',
)
replace(
    "internal/buildcontrol/client.go",
    'settings map[string]any) (map[string]any, error) {\n'
    '\traw, err := json.Marshal(map[string]any{"ignorePatterns": settings["content.ignorePatterns"], "unlistedPatterns": settings["content.unlistedPatterns"], "directoryHiddenPatterns": settings["content.directoryHiddenPatterns"]})',
    '_ map[string]any) (map[string]any, error) {\n'
    '\t// The export owns the visibility policy. A rebuild must retain it.\n'
    '\traw, err := os.ReadFile(filepath.Join(c.Directory, "content-policy.json"))',
)
replace(
    "internal/video/sync.go",
    "if c.running || c.closed || c.ctx.Err()",
    "if c.Store.MID == \"\" || c.running || c.closed || c.ctx.Err()",
)
replace(
    "internal/adapters/qq.go",
    'setting(values, "profile.qq", "2395025802")',
    'text(values["profile.qq"])',
)
replace(
    "internal/jellyfin/service.go",
    'base = "https://media.goblincwl.site"',
    'return "", errors.New("请配置 Jellyfin 的公网地址")',
    count=2,
)
replace(
    "internal/auth/rebind.go",
    'url.PathEscape("微光集:GoblinCwl")',
    'url.PathEscape("Soce1lo 个人实验室:Soce1lo")',
)
replace("internal/auth/rebind.go", 'url.QueryEscape("微光集")', 'url.QueryEscape("Soce1lo 个人实验室")')
replace(
    "internal/repo/dispatch.go",
    'if name == "陈威龙" {\n\t\treturn "GoblinCwl"\n\t}\n\treturn name',
    "return name",
)
replace(
    "internal/repo/catalog.go",
    "func (a *Adapter) Catalog(ctx context.Context) (map[string]any, error) {",
    'func (a *Adapter) Catalog(ctx context.Context) (map[string]any, error) {\n'
    '\tif a.Owner == "" {\n'
    '\t\treturn map[string]any{"repositories": []map[string]any{}}, nil\n'
    '\t}',
)
replace(
    "internal/repo/catalog.go",
    "func (a *Adapter) Content(ctx context.Context) ([]content.Item, error) {",
    'func (a *Adapter) Content(ctx context.Context) ([]content.Item, error) {\n'
    '\tif a.Owner == "" {\n'
    '\t\treturn []content.Item{}, nil\n'
    '\t}',
)
replace(
    "internal/friendmail/mail.go",
    '\tdata := fmt.Sprintf("From:',
    '\t_, senderDomain, _ := strings.Cut(from.Address, "@")\n\tdata := fmt.Sprintf("From:',
)
replace("internal/friendmail/mail.go", "%s@goblincwl.site", "%s@%s")
replace("internal/friendmail/mail.go", "m.ID, encodeBody(body)", "m.ID, senderDomain, encodeBody(body)")
for template, count in [("result", 4), ("feedback", 2)]:
    file = f"internal/friendmail/{template}.html"
    replace(file, "https://goblincwl.site/static/mail/", "{{.SiteURL}}/static/mail/", count=count)
    replace(file, "GoblinCwl 的微光集", "Soce1lo 个人实验室")
for module in ["beszel", "services"]:
    replace(f"internal/monitoring/{module}.go", '"Cwl-Server"', '"Soce1lo-Server"')

schema_file = Path("internal/settings/schema.json")
schema = json.loads(schema_file.read_text(encoding="utf-8"))
policy_drafts = {
    "content.ignorePatterns",
    "content.unlistedPatterns",
    "content.directoryHiddenPatterns",
}
if not policy_drafts <= {field["key"] for field in schema}:
    raise SystemExit("Unexpected settings schema for the pinned build policy")
schema = [field for field in schema if field["key"] not in policy_drafts]
defaults = {
    "api.activitywatch.categorySet": "",
    "api.jellyfin.publicUrl": "",
    "api.openlist.publicUrl": "",
    "external.favicons": "",
    "friends.items": "[]",
    "icp.items": "[]",
    "navigation.items": json.dumps([
        {"label": "文章", "href": "/blog/", "icon": "", "order": 10},
        {"label": "笔记", "href": "/notes/", "icon": "", "order": 20},
        {"label": "项目", "href": "/projects/", "icon": "", "order": 30},
        {"label": "RSS 订阅", "href": "/index.xml", "icon": "rss", "order": 60},
    ], ensure_ascii=False),
    "openlist.username": "",
    "profile.avatar": "/static/site-mark.png",
    "profile.email": "",
    "profile.name": "Soce1lo",
    "profile.qq": "",
    "profile.qqLink": "",
    "site.description": "从具体的问题出发，追问事物背后的原理，在实践中检验自己的判断。这里记录我的学习、实践与思考。",
}
for field in schema:
    if field["key"] in defaults:
        field["default"] = defaults.pop(field["key"])
if defaults:
    raise SystemExit(f"Unexpected pinned settings keys: {', '.join(defaults)}")
schema_file.write_text(json.dumps(schema, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
