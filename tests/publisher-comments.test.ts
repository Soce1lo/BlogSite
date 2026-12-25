import assert from "node:assert/strict";
import test from "node:test";
import { isPublicGiscusRead } from "../publisher/v2/browser";

const origin = "https://giscus.app";

test("评论浏览器放行 giscus 小组件的公共静态 GET 资源", () => {
  const resources = [
    ["/client.js", "script"],
    ["/zh-CN/widget?theme=noborder_light", "document"],
    ["/default.css", "stylesheet"],
    ["/_next/static/css/1ba63f4f1b975b30.css", "stylesheet"],
    ["/_next/static/chunks/webpack-6b2584c51f2fda40.js", "script"],
    ["/_next/static/chunks/1907.6b4720d15826e514.js", "script"],
    ["/_next/static/chunks/pages/widget-20a96669d847c90c.js", "script"],
    ["/_next/static/GqWWgLl6veNV_vhow6sKY/_buildManifest.js", "script"],
    ["/_next/static/GqWWgLl6veNV_vhow6sKY/_ssgManifest.js", "script"],
    ["/themes/noborder_light.css", "stylesheet"],
    ["/themes/noborder_dark.css", "stylesheet"],
  ];
  for (const [path, type] of resources) {
    assert.equal(isPublicGiscusRead(new URL(path, origin), "GET", type), true, path);
    for (const method of ["POST", "PUT", "DELETE"]) {
      assert.equal(isPublicGiscusRead(new URL(path, origin), method, type), false, `${method} ${path}`);
    }
  }
});

test("评论浏览器拦截 API、登录、域名伪装及错误资源类型", () => {
  const resources = [
    ["/api/discussions", "fetch"],
    ["/api/oauth", "document"],
    ["/client.js?arbitrary=1", "script"],
    ["/client.js", "fetch"],
    ["/zh-CN/widget", "script"],
    ["/_next/static/chunks/widget.js", "document"],
    ["/_next/static/private.js", "script"],
    ["/_next/static/css/theme.css", "script"],
    ["/unrelated.css", "stylesheet"],
    ["https://github.githubassets.com/images/mona-loading-default.gif", "image"],
    ["https://giscus.app.example.com/_next/static/chunks/widget.js", "script"],
    ["https://visitor:placeholder@giscus.app/client.js", "script"],
  ];
  for (const [path, type] of resources) {
    assert.equal(isPublicGiscusRead(new URL(path, origin), "GET", type), false, path);
  }
});
