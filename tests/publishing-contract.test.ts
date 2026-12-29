import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
const contractRoot = path.join(process.cwd(), "contracts", "publishing", "protocol");

test("公开交接和快照格式拒绝私人登记、任意命令和不完整更新", async () => {
  const { Ajv2020 } = await import("ajv/dist/2020.js");
  const root = path.join(contractRoot, "v1");
  const json = async (file: string) => JSON.parse(await readFile(path.join(root, file), "utf8"));
  const schema = await json("schema.json");
  const validate = new Ajv2020({ strictRequired: false, strictTypes: false }).compile(schema);
  const request = await json("examples/update/request.json");
  const [change] = request.changes;
  assert.equal(Boolean(validate(request)), true, JSON.stringify(validate.errors));
  for (const invalid of [
    { protocolVersion: 2 }, { target: {} }, { vaultPath: "/synthetic" }, { command: "copy" },
    ...[{ pageId: "private" }, { sourceVaultPath: "synthetic.md" }, { visibility: "private" },
      { operation: "sync" }, { previousPermalink: undefined }, { markdownRef: "../outside.md" },
      { markdown: "正文" }, { operation: "create" }, { permalink: "/n/../" },
    ].map((fields) => ({ changes: [{ ...change, ...fields }] })),
  ]) {
    assert.equal(validate({ ...request, ...invalid }), false, JSON.stringify(invalid));
  }
  const snapshot = new Ajv2020({ strictRequired: false, strictTypes: false })
    .addSchema(schema).getSchema(schema.$id + "#/$defs/snapshot")!;
  const baseline = await json("examples/r42/snapshot.json");
  assert.ok(snapshot(baseline), JSON.stringify(snapshot.errors));
  assert.equal(snapshot({ ...baseline, snapshotVersion: 2 }), false);
});

test("v2 不把设备凭据写入交接包，拒绝越界字段、旧协议和不可归档的确认时间", async () => {
  const { Ajv2020 } = await import("ajv/dist/2020.js");
  const json = async (name: string) =>
    JSON.parse(await readFile(path.join(contractRoot, name + ".json"), "utf8"));
  const v2 = await json("v2/schema");
  const responses = await json("v2/responses");
  const ajv = new Ajv2020({ strictRequired: false, strictTypes: false })
    .addSchema(await json("v1/schema")).addSchema(await json("v1/responses"));
  const request = ajv.compile(v2);
  const reply = ajv.compile(responses);
  const fixture = await json("v2/examples/selection/request");
  const auth = { clientId: "client-demo", token: "x".repeat(43) };
  assert.equal(request(fixture), false);
  assert.ok(request({ ...fixture, auth }), JSON.stringify(request.errors));
  for (const invalid of [{ protocolVersion: 1 }, { target: {} }, { command: "git" }, { files: [
    { ...fixture.files[0], ref: "../outside.md" },
  ] }, { changes: [{ ...fixture.changes[0], pageId: "private" }] }]) {
    assert.equal(request({ ...fixture, auth, ...invalid }), false);
  }
  const [page] = fixture.changes;
  const withPage = (values: object) => request({ ...fixture, auth, changes: [{ ...page, ...values }] });
  assert.ok(withPage({ tags: ["纸艺", "Light"], description: "只交接这一段" }));
  assert.ok(withPage({ tags: [] }));
  const { tags: _tags, ...withoutTags } = page;
  assert.ok(request({ ...fixture, auth, changes: [withoutTags] }));
  for (const extra of [{ created: "2026-01-01" }, { sourceVaultPath: "local.md" }, { privateTags: ["本地"] },
    { tags: "纸艺" }, { description: null }, { aliases: ["笔记别名"] }]) {
    assert.equal(withPage(extra), false);
  }
  const confirmation = {
    protocolVersion: 2, operation: "release", auth, siteId: "demo", requestId: "req-43",
    baseRelease: "a".repeat(40), planId: "p-" + "1".repeat(36), target: (await json("v1/examples/r42/snapshot")).target,
    artifactDigest: "a".repeat(64), inputDigest: "b".repeat(64), confirmedAt: "2026-01-05T10:00:00.123Z",
    confirmedReviewIds: [], confirmedWithdrawals: [],
  };
  assert.ok(request(confirmation), JSON.stringify(request.errors));
  assert.equal(request({ ...confirmation, confirmedAt: "2026-01-05T10:00:00.123456Z" }), false);
  assert.equal(request({ ...confirmation, confirmedWithdrawals: undefined }), false);
  assert.equal(reply({ ...confirmation, ok: true, stage: "verified" }), false);
  const paired = { protocolVersion: 2, operation: "pair", ok: true, siteId: "demo", target: confirmation.target, ...auth };
  assert.ok(reply(paired), JSON.stringify(reply.errors));
  assert.ok(reply({ ...paired, rehearsal: true }), JSON.stringify(reply.errors));
  assert.equal(reply({ ...paired, rehearsal: false }), false);
  const failure = { protocolVersion: 2, operation: "status", ok: false, code: "REQUEST_NOT_FOUND",
    message: "请对账", routes: [] };
  assert.ok(reply(failure), JSON.stringify(reply.errors));
  assert.equal(reply({ ...failure, auth }), false);
  assert.ok(reply({ ...failure, operation: "retryBackup", code: "BACKUP_DISABLED" }));
  const backup = ajv.compile(responses.$defs.backup);
  assert.ok(backup({ local: "saved", ecs: "notConfigured" }));
  assert.equal(backup({ local: "saved", ecs: "disabled" }), false);
  const { requestId, planId, inputDigest, artifactDigest } = confirmation;
  const rejection = { requestId, planId, inputDigest, artifactDigest, accepted: false };
  const denied = { ...failure, operation: "release", code: "CONFIRMATION_EXPIRED", rejection };
  assert.ok(reply(denied), JSON.stringify(reply.errors));
  for (const invalid of [{ operation: "status" }, { code: "REQUEST_NOT_FOUND" }, { code: "REQUEST_CONFLICT" },
    { rejection: { ...rejection, accepted: true } }, { rejection: { ...rejection, artifactDigest: undefined } }]) {
    assert.equal(reply({ ...denied, ...invalid }), false);
  }
});
