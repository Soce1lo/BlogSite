import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { Ajv2020 } from "ajv/dist/2020.js";
import input from "../../contracts/publishing/protocol/v1/schema.json" with { type: "json" };
import output from "../../contracts/publishing/protocol/v1/responses.json" with { type: "json" };
import type { Handoff } from "../../publisher/protocol";

const examples = path.resolve("contracts/publishing/protocol/v1/examples");
const validator = new Ajv2020({ strictTypes: false, strictRequired: false }).addSchema(input).compile(output);
export function conform(response: unknown) {
  assert.equal(validator(response), true, JSON.stringify(validator.errors?.slice(-3)));
}
export const hash = (bytes: string | Buffer) => createHash("sha256").update(bytes).digest("hex");
export async function fixture(t: TestContext) {
  const dir = await mkdtemp(path.join(tmpdir(), "blogsite-protocol-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const base = path.join(dir, "r42");
  const handoff = path.join(dir, "update");
  await cp(examples, dir, { recursive: true });
  const sha256 = (await readFile(path.join(dir, "r42.sha256"), "utf8")).trim();
  const request: Handoff = JSON.parse(await readFile(path.join(handoff, "request.json"), "utf8"));
  const save = () => writeFile(path.join(handoff, "request.json"), JSON.stringify(request));
  return { dir, source: { dir: base, sha256 }, handoff, request, save, state: path.join(dir, "state") };
}
