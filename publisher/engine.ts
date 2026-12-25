import { execFile } from "node:child_process";
import { cp, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { rewriteMarkdownDestinations } from "../scripts/utils/markdown-destinations";
import { write } from "./files";
import { ensure, PublishingError, root, type Bundle } from "./protocol";
import { bodyOf, listed } from "./snapshot";
import { slug, type Catalog } from "./site/catalog";
import pin from "./quartz-version.json" with { type: "json" };

export const engine = path.join(root, "node_modules/.cache/blogsite-quartz-" + pin.version);

export async function renderQuartz(bundle: Bundle, site: Catalog, output: string) {
  const marker = await readFile(path.join(engine, ".installed"), "utf8").catch(() => "");
  ensure(marker === pin.archiveSha256, "QUARTZ_MISSING");
  // Upstream compiles its own runner below cwd. Keep that cache, input and output isolated per job.
  const cwd = await mkdtemp(path.join(tmpdir(), "blogsite-render-"));
  try {
    for (const ref of ["quartz", "quartz.ts", "package.json", "tsconfig.json"]) {
      await cp(path.join(engine, ref), path.join(cwd, ref), { recursive: true });
    }
    await symlink(path.join(engine, "node_modules"), path.join(cwd, "node_modules"), "dir");
    const config = await readFile(path.join(root, "publisher/site/quartz.config.yaml"), "utf8");
    const base = new URL(bundle.snapshot.target.baseUrl);
    await write(
      cwd,
      "quartz.config.yaml",
      config.replace("__SITE__", base.host + base.pathname.slice(0, -1)),
    );

    for (const [route, title] of site.routes) {
      const page = site.current.get(route);
      const meta = {
        title,
        unlisted: !page || !listed(page),
        description: page?.description,
        created: page?.firstPublished,
        published: page?.firstPublished,
        modified: page?.updatedAt ?? page?.firstPublished,
      };
      const frontmatter = Object.entries(meta)
        .filter(([, v]) => v !== undefined)
        .map(([k, value]) => k + ": " + JSON.stringify(value))
        .join("\n");
      let markdown = "";
      if (page) {
        markdown = rewriteMarkdownDestinations(bodyOf(bundle, page), (destination) => {
          const [name] = destination.split("#");
          const target = site.byRoute.get(name);
          return target ? target.permalink + destination.slice(name.length) : destination;
        });
      }
      // A directory-style slug with only ContentPage enabled preserves the actual trailing-slash URL.
      await write(cwd, "content/" + slug(route) + ".md", `---\n${frontmatter}\n---\n${markdown}`);
    }
    try {
      const result = await promisify(execFile)(
        process.execPath,
        ["quartz/bootstrap-cli.mjs", "build", "--concurrency", "1", "-d", "content", "-o", output],
        {
          cwd,
          timeout: 180_000,
          maxBuffer: 2 * 1024 * 1024,
          env: { PATH: process.env.PATH, HOME: cwd, LANG: "en_US.UTF-8", TZ: "UTC", NO_COLOR: "1" },
        },
      );
      ensure(result.stdout.includes("Quartz v" + pin.version), "BUILD_FAILED");
    } catch {
      // Quartz diagnostics may contain an excerpt of the source or a local path.
      throw new PublishingError("BUILD_FAILED");
    }
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
