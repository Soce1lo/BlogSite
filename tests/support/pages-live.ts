// Explicitly invoked by a maintainer for live acceptance. No calls in normal tests or
// installed Publisher entry points use this adapter.
import { execFile } from "node:child_process";
import type { Target } from "../../publisher/protocol";
import { createGitHubDeliveryPort } from "../../publisher/v2/delivery";
import { DeliveryError, requireDelivery } from "../../publisher/v2/delivery-artifact";
import {
  deliveryDirectory, GitDelivery, maintenanceCliEnv, maintenanceRemote,
} from "../../publisher/v2/delivery-git";
import { GitHubPages } from "../../publisher/v2/pages";
import type { Delivery } from "../../publisher/v2/ports";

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

async function createLiveDelivery(config: { directory: string; target: Target }, allowPush: boolean): Promise<Delivery> {
  const requested = { ...config.target };
  const remote = await maintenanceRemote(requested, allowPush ? "trialPush" : "readOnly");
  const directory = await deliveryDirectory(config.directory);
  const apiRoot = "/repos/" + requested.repository + "/";
  const fetcher: typeof fetch = async (input, options) => {
    const url = new URL(String(input));
    const path = url.pathname.slice(apiRoot.length);
    requireDelivery(
      url.origin === "https://api.github.com" && !url.username && !url.password && !url.hash &&
      url.pathname.startsWith(apiRoot) &&
      /^(?:pages|actions\/runs|deployments(?:\/[1-9]\d*\/statuses)?)$/u.test(path) &&
      options?.method === "GET" && !new Headers(options.headers).has("Authorization"),
      "GITHUB_CLI_API_INVALID",
    );
    return responseOf(await ghGet(remote.cli, directory, url, options.signal));
  };
  return createGitHubDeliveryPort(
    requested, new GitDelivery(directory, remote), new GitHubPages(requested, undefined, { fetch: fetcher }), !allowPush,
  );
}

export function createLiveTrialDelivery(config: { directory: string; target: Target; allowTrialPush: true }): Promise<Delivery> {
  requireDelivery(config.allowTrialPush === true, "LIVE_ACCEPTANCE_REQUIRES_OPT_IN");
  return createLiveDelivery(config, true);
}

export function createLiveReadOnlyDelivery(config: { directory: string; target: Target }): Promise<Delivery> {
  return createLiveDelivery(config, false);
}
