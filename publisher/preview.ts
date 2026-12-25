import { lstat } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import path from "node:path";
import { decode, file, inventory, json, missingAs, stage, write, writeJson } from "./files";
import { media } from "./content";
import { digest, ensure, sha256 } from "./protocol";
import { generate } from "./quartz";
import { builderDigest, reopen } from "./workspace";

type Manifest = Awaited<ReturnType<typeof generate>>;

async function exists(name: string) {
  return lstat(name).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
}

export async function buildPreview(state: string, id: string, input: string) {
  const { plan, bundle, dir } = await reopen(state, id, input);
  const build = path.join(dir, "build");
  const output = path.join(build, "public");
  // Keep a pin outside the output directory. A partial restore or missing build must not
  // turn a previously previewed plan into a fresh build under the same identifier.
  const stored = await exists(build);
  const pin = await exists(path.join(dir, "build.sha256"));
  ensure(Boolean(stored) === Boolean(pin), "SOURCE_CHANGED");
  if (!stored) {
    const checksum = await stage(dir, "build", async (tmp) => {
      const manifest = { ...(await generate(bundle, path.join(tmp, "public"))), inputDigest: input };
      ensure((await builderDigest()) === plan.builderDigest, "SOURCE_CHANGED");
      await writeJson(tmp, "manifest.json", manifest);
      return digest(manifest);
    });
    await write(dir, "build.sha256", checksum);
  }
  ensure((await lstat(build)).isDirectory(), "UNSAFE_INPUT");
  const manifest = json(await file(build, "manifest.json").catch(missingAs("SOURCE_CHANGED"))) as Manifest & {
    inputDigest: string;
  };
  const { artifactDigest, hashes, checks } = manifest;
  ensure(
    digest(manifest) === decode(await file(dir, "build.sha256", 64)) &&
      manifest.inputDigest === input &&
      digest(hashes) === artifactDigest &&
      (await inventory(output).catch(missingAs("SOURCE_CHANGED"))).artifactDigest === artifactDigest,
    "SOURCE_CHANGED",
  );
  await reopen(state, id, input);
  return { output, hashes, result: { ...plan, artifactDigest, checks } };
}

const mime: Record<string, string> = {
  ...media,
  html: "text/html; charset=utf-8",
  css: "text/css",
  js: "text/javascript",
  json: "application/json",
  xml: "application/xml",
  woff: "font/woff",
  woff2: "font/woff2",
  ttf: "font/ttf",
};

export async function serve(preview: Awaited<ReturnType<typeof buildPreview>>, port = 0) {
  const { hashes, output, result } = preview;
  const prefix = new URL(result.target.baseUrl).pathname;
  const deadline = Date.parse(result.expiresAt);
  ensure(deadline > Date.now(), "PLAN_EXPIRED");
  let origin = "";
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; object-src 'none'; form-action 'none'",
    );
    const reject = (status: number) => res.writeHead(status).end();
    if (Date.now() >= deadline) return reject(410);
    if (req.method !== "GET" && req.method !== "HEAD") return reject(405);
    if (
      "http://" + req.headers.host !== origin ||
      (req.headers.origin && req.headers.origin !== origin) ||
      (req.headers["sec-fetch-site"] === "cross-site" && req.headers["sec-fetch-mode"] !== "navigate")
    )
      return reject(403);
    try {
      const url = new URL(req.url ?? "", origin);
      if (url.origin !== origin || !url.pathname.startsWith(prefix)) return reject(404);
      const name = url.pathname.slice(prefix.length) + (url.pathname.endsWith("/") ? "index.html" : "");
      if (!Object.hasOwn(hashes, name) || name.startsWith(".")) return reject(404);
      const bytes = await file(output, name, 64 * 1024 * 1024);
      if (sha256(bytes) !== hashes[name]) return reject(409);
      res.writeHead(200, {
        "Content-Type": mime[path.extname(name).slice(1)] ?? "application/octet-stream",
        "Content-Length": bytes.length,
      });
      res.end(req.method === "HEAD" ? undefined : bytes);
    } catch {
      reject(404);
    }
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  ensure(address && typeof address !== "string", "IO_ERROR");
  origin = `http://127.0.0.1:${address.port}`;
  const timer = setTimeout(() => server.close(), deadline - Date.now());
  server.once("close", () => clearTimeout(timer));
  return { server, response: { ...result, previewUrl: origin + prefix } };
}
