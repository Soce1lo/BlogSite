import { setTimeout as sleep } from "node:timers/promises";
import type { Target } from "../protocol";
import { commitPattern, DeliveryError, githubTarget, requireDelivery } from "./delivery-artifact";
import type { Evidence } from "./ports";

type Json = Record<string, unknown>;
const object = (value: unknown): Json => value && typeof value === "object" && !Array.isArray(value)
  ? value as Json
  : {};
const id = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value > 0;

class PagesRetry extends Error {
  constructor(readonly notBefore: number, readonly limited: boolean) {
    super("PAGES_RETRY");
  }
}

interface PagesOptions {
  fetch?: typeof fetch;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

const dynamicWorkflow = "dynamic/pages/pages-build-deployment";
const pendingRun = new Set(["queued", "in_progress", "requested", "waiting", "pending"]);

async function safeJson(response: Response) {
  const maxBytes = 2 * 1024 * 1024;
  const reader = response.body?.getReader();
  if (!reader) return null;
  let size = 0;
  const chunks: Buffer[] = [];
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      requireDelivery(size <= maxBytes, "PAGES_API_FAILED");
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

function sameBase(value: unknown, base: string) {
  return typeof value === "string" && (value === base || value + "/" === base);
}

function rateDelay(response: Response, now: number, secondary: boolean) {
  let delay = secondary ? 60_000 : 1_000;
  const retry = response.headers.get("retry-after");
  const reset = response.headers.get("x-ratelimit-reset");
  if (retry && /^\d+$/u.test(retry)) delay = Number(retry) * 1000;
  else if (retry && Number.isFinite(Date.parse(retry))) delay = Date.parse(retry) - now;
  if (response.headers.get("x-ratelimit-remaining") === "0" && reset && /^\d+$/u.test(reset)) {
    delay = Math.max(delay, Number(reset) * 1000 - now);
  }
  return Math.max(1_000, delay);
}

export class GitHubPages {
  private readonly target: Target;
  private readonly token: string | undefined;
  private readonly fetcher: typeof fetch;
  private readonly now: () => number;
  private readonly wait: (ms: number) => Promise<void>;
  private readonly timeoutMs: number;
  private nextRequestAt = 0;

  constructor(target: Target, token: string | undefined, options: PagesOptions = {}) {
    requireDelivery(token || options.fetch, "DELIVERY_AUTH_REQUIRED");
    this.target = githubTarget(target);
    this.token = token;
    this.fetcher = options.fetch ?? globalThis.fetch;
    this.now = options.now ?? Date.now;
    this.wait = options.wait ?? sleep;
    this.timeoutMs = options.timeoutMs ?? 14 * 60_000;
  }

  private async get(endpoint: string, deadline: number, optional = false) {
    const now = this.now();
    if (this.nextRequestAt > now) throw new PagesRetry(this.nextRequestAt, true);
    requireDelivery(now < deadline, "PAGES_DEPLOYMENT_TIMEOUT");
    try {
      const response = await this.fetcher(
        `https://api.github.com/repos/${this.target.repository}${endpoint ? "/" + endpoint : ""}`,
        {
          headers: {
            Accept: "application/vnd.github+json",
            ...(this.token && { Authorization: "Bearer " + this.token }),
            "User-Agent": "BlogSite Publisher",
            "X-GitHub-Api-Version": "2022-11-28",
          },
          method: "GET",
          redirect: "error",
          credentials: "omit",
          signal: AbortSignal.timeout(Math.min(15_000, deadline - now)),
        },
      );
      if (response.ok) {
        if (response.headers.get("x-ratelimit-remaining") === "0") {
          this.nextRequestAt = this.now() + rateDelay(response, this.now(), false);
        }
        return await safeJson(response);
      }
      const secondary = response.status === 429 || (response.status === 403 &&
        /rate limit|abuse detection/iu.test(String(object(await safeJson(response).catch(() => null)).message ?? "")));
      if (secondary || (response.status === 403 && response.headers.get("x-ratelimit-remaining") === "0") ||
          response.headers.has("retry-after")) {
        const clock = this.now();
        this.nextRequestAt = clock + rateDelay(response, clock, secondary);
        await response.body?.cancel().catch(() => {});
        throw new PagesRetry(this.nextRequestAt, true);
      }
      await response.body?.cancel().catch(() => {});
      if (optional && response.status === 404) return null;
      if (response.status >= 500) throw new PagesRetry(this.now() + 5_000, false);
      if (response.status === 401 || response.status === 403) throw new DeliveryError("DELIVERY_AUTH_REQUIRED");
      throw new DeliveryError("PAGES_API_FAILED");
    } catch (error) {
      if (error instanceof PagesRetry || error instanceof DeliveryError) throw error;
      if (error instanceof SyntaxError) throw new DeliveryError("PAGES_API_FAILED");
      throw new PagesRetry(this.now() + 5_000, false);
    }
  }

  private async config(deadline: number) {
    const pages = object(await this.get("pages", deadline, true));
    const source = object(pages.source);
    requireDelivery(
      pages.build_type === "legacy" && source.branch === this.target.branch && source.path === "/" &&
      pages.public !== false && !pages.cname && sameBase(pages.html_url, this.target.baseUrl),
      "PAGES_CONFIG_MISMATCH",
    );
  }

  async verifyConfiguration() {
    const deadline = this.now() + Math.min(this.timeoutMs, 20_000);
    await this.poll(deadline, async () => {
      await this.config(deadline);
      return true;
    });
  }

  async checkWriter() {
    const meta = object(await this.get("", this.now() + 15_000));
    requireDelivery(meta.full_name === this.target.repository && object(meta.permissions).push === true &&
      !meta.archived && !meta.disabled, "DELIVERY_AUTH_REQUIRED");
    await this.verifyConfiguration();
  }

  private async poll<T>(deadline: number, check: () => Promise<T | null>) {
    let delay = 5_000;
    while (this.now() < deadline) {
      let next = this.now() + delay;
      try {
        const result = await check();
        if (result !== null) return result;
      } catch (error) {
        if (!(error instanceof PagesRetry)) throw error;
        if (error.notBefore >= deadline && error.limited) throw new DeliveryError("PAGES_RATE_LIMIT");
        next = Math.max(this.now() + delay, error.notBefore);
      }
      const remaining = Math.min(deadline, next) - this.now();
      if (remaining > 0) await this.wait(remaining);
      delay = Math.min(delay * 2, 30_000);
    }
    throw new DeliveryError("PAGES_DEPLOYMENT_TIMEOUT");
  }

  async deployment(commit: string): Promise<Evidence["deployment"]> {
    requireDelivery(commitPattern.test(commit), "DELIVERY_INPUT_INVALID");
    const deadline = this.now() + this.timeoutMs;
    await this.poll(deadline, async () => {
      await this.config(deadline);
      return true;
    });
    return this.poll(deadline, async () => {
      const workflowParams = new URLSearchParams({
        branch: this.target.branch, event: "dynamic", head_sha: commit, per_page: "100",
      });
      const workflowResponse = object(await this.get("actions/runs?" + workflowParams, deadline));
      requireDelivery(Array.isArray(workflowResponse.workflow_runs), "PAGES_API_FAILED");
      const run = workflowResponse.workflow_runs.map(object)
        .filter((entry) => this.isPagesWorkflow(entry, commit))
        .sort((left, right) => Number(right.id) - Number(left.id))[0];
      if (!run || pendingRun.has(String(run.status))) return null;
      requireDelivery(run.status === "completed" && run.conclusion === "success", "PAGES_DEPLOYMENT_FAILED");

      const deploymentParams = new URLSearchParams({ environment: "github-pages", sha: commit, per_page: "100" });
      const deployments = await this.get("deployments?" + deploymentParams, deadline);
      requireDelivery(Array.isArray(deployments), "PAGES_API_FAILED");
      const deployment = deployments.map(object).filter((entry) =>
        id(entry.id) && entry.sha === commit && entry.environment === "github-pages" &&
        [this.target.branch, "refs/heads/" + this.target.branch, commit].includes(String(entry.ref)),
      ).sort((left, right) => Number(right.id) - Number(left.id))[0];
      if (!deployment) return null;
      const statuses = await this.get(`deployments/${deployment.id}/statuses?per_page=100`, deadline);
      requireDelivery(Array.isArray(statuses), "PAGES_API_FAILED");
      const status = statuses.map(object).filter((entry) => id(entry.id))
        .sort((left, right) => Number(right.id) - Number(left.id))[0];
      if (!status || ["queued", "pending", "in_progress"].includes(String(status.state))) return null;
      requireDelivery(
        status.state === "success" && (!status.environment || status.environment === "github-pages") &&
        sameBase(status.environment_url, this.target.baseUrl),
        "PAGES_DEPLOYMENT_FAILED",
      );
      const runLink = `https://github.com/${this.target.repository}/actions/runs/${run.id}`.toLowerCase();
      const actionUrls = [status.log_url, status.target_url].filter((value): value is string =>
        typeof value === "string" && /^https:\/\/github\.com\/[^/]+\/[^/]+\/actions\/runs\//iu.test(value),
      );
      requireDelivery(actionUrls.length > 0 && actionUrls.every((url) =>
        url.toLowerCase() === runLink || url.toLowerCase().startsWith(runLink + "/"),
      ), "PAGES_DEPLOYMENT_FAILED");

      return { id: Number(deployment.id), runId: Number(run.id), commit, status: "success" };
    });
  }

  private isPagesWorkflow(run: Json, commit: string) {
    return id(run.id) && run.head_sha === commit && run.head_branch === this.target.branch &&
      run.event === "dynamic" &&
      (run.path === dynamicWorkflow || run.path === dynamicWorkflow + "@refs/heads/" + this.target.branch) &&
      String(object(run.repository).full_name).toLowerCase() === this.target.repository.toLowerCase();
  }
}
