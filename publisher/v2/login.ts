import { execFile } from "node:child_process";
import type { Target } from "../protocol";
import { createGitHubDeliveryPort } from "./delivery";
import { DeliveryError, requireDelivery } from "./delivery-artifact";
import {
  deliveryDirectory, GitDelivery, maintenanceCliEnv, maintenanceRemote,
} from "./delivery-git";
import { GitHubPages } from "./pages";
import type { Delivery } from "./ports";

function ghGet(cli: string, cwd: string, url: URL, signal?: AbortSignal | null) {
  return new Promise<string>((resolve, reject) => {
    execFile(cli, [
      "api", "--hostname", "github.com", "--method", "GET", "--include",
      "-H", "Accept: application/vnd.github+json",
      "-H", "X-GitHub-Api-Version: 2022-11-28",
      // An absolute URL keeps gh's optional host override from changing the API destination.
      url.href,
    ], { cwd, env: maintenanceCliEnv(), maxBuffer: 2 * 1024 * 1024, signal: signal ?? undefined }, (error, stdout) => {
      // gh exits nonzero for an HTTP error. Preserve the status/limits headers for the
      // Pages verifier, and discard all stderr and transport diagnostics.
      if (stdout.startsWith("HTTP/") && (!error || typeof error.code === "number")) resolve(stdout);
      else reject(new DeliveryError("GITHUB_CLI_API_UNAVAILABLE"));
    });
  });
}

function responseOf(output: string) {
  const separator = /\r?\n\r?\n/u.exec(output);
  requireDelivery(separator, "GITHUB_CLI_API_INVALID");
  const headerList = output.slice(0, separator.index).split(/\r?\n/u);
  const code = Number(/^HTTP\/[\d.]+ (\d{3})(?:\s|$)/u.exec(headerList.shift() ?? "")?.[1]);
  requireDelivery(Number.isInteger(code) && code >= 200 && code <= 599, "GITHUB_CLI_API_INVALID");
  const headers = new Headers();
  for (const header of headerList) {
    const match = /^(retry-after|x-ratelimit-remaining|x-ratelimit-reset):\s*(.*)$/iu.exec(header);
    if (match) headers.append(match[1], match[2]);
  }
  const body = [204, 205, 304].includes(code) ? null : output.slice(separator.index + separator[0].length);
  return new Response(body, { status: code, headers });
}

// Only selected by an explicit, local owner decision. RPC frames cannot
// opt into a host login, choose a CLI path or set a repository.
export async function createLoginDelivery(
  config: { directory: string; target: Target }, permission: "readOnly" | "trialPush" | "approvedProduction",
): Promise<Delivery> {
  const requested = { ...config.target };
  const remote = await maintenanceRemote(requested, permission);
  const directory = await deliveryDirectory(config.directory);
  const apiRoot = "/repos/" + requested.repository + "/";
  const fetcher: typeof fetch = async (input, options) => {
    const url = new URL(String(input));
    const repoInfo = url.pathname === apiRoot.slice(0, -1) && !url.search;
    const path = url.pathname.slice(apiRoot.length);
    requireDelivery(
      url.origin === "https://api.github.com" && !url.username && !url.password && !url.hash &&
      (repoInfo || (url.pathname.startsWith(apiRoot) &&
      /^(?:pages|actions\/runs|deployments(?:\/[1-9]\d*\/statuses)?)$/u.test(path))) &&
      options?.method === "GET" && !new Headers(options.headers).has("Authorization"),
      "GITHUB_CLI_API_INVALID",
    );
    return responseOf(await ghGet(remote.cli, directory, url, options.signal));
  };
  return createGitHubDeliveryPort(
    requested, new GitDelivery(directory, remote), new GitHubPages(requested, undefined, { fetch: fetcher }), remote.readOnly,
  );
}
