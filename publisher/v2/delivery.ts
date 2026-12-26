import { productionTarget } from "../site/engagement";
import type { Target } from "../protocol";
import { requireIdleDesktop } from "./desktop-state.mjs";
import { verifyBrowser } from "./browser";
import {
  artifactEntries, assertDeliveryInput, DeliveryError, githubTarget, requireDelivery,
} from "./delivery-artifact";
import {
  deliveryDirectory, GitDelivery, productionRemote, rehearsalRemote,
} from "./delivery-git";
import { GitHubPages } from "./pages";
import { verifyOnline } from "./pages-online";
import type { Delivery, Evidence } from "./ports";

export { DeliveryError } from "./delivery-artifact";

export async function createPublicReader(config: { directory: string; target: Target }): Promise<Delivery> {
  const target = githubTarget(config.target);
  const git = new GitDelivery(await deliveryDirectory(config.directory), {
    url: "https://github.com/" + target.repository + ".git", repository: target.repository + ".git",
    protocol: "https", readOnly: true,
  });
  return createGitHubDeliveryPort(target, git, new GitHubPages(target, undefined, { fetch: globalThis.fetch }), true);
}

export async function createDelivery({ directory, target, token }: {
  directory: string;
  target: Target;
  token: string;
}): Promise<Delivery> {
  const trusted = githubTarget(target);
  const remote = productionRemote(trusted, token);
  const git = new GitDelivery(await deliveryDirectory(directory), remote);
  return createGitHubDeliveryPort(trusted, git, new GitHubPages(trusted, token));
}

const visitorChecks = { idle: requireIdleDesktop, online: verifyOnline, browser: verifyBrowser };

export function createGitHubDeliveryPort(
  trusted: Target, git: GitDelivery, pages: GitHubPages, readOnly = false, checks = visitorChecks,
): Delivery {
  return {
    head: () => git.head(),
    async checkWriter(expectedHead) {
      requireDelivery(!readOnly, "LIVE_ACCEPTANCE_READ_ONLY");
      await checks.idle();
      await pages.checkWriter();
      await git.checkWriter(expectedHead);
    },
    async prepare(input) {
      requireDelivery(!readOnly, "LIVE_ACCEPTANCE_READ_ONLY");
      assertDeliveryInput(input, trusted);
      await checks.idle();
      await pages.verifyConfiguration();
      return git.prepare(input);
    },
    async push(commit, expectedHead, onAttempt) {
      requireDelivery(!readOnly, "LIVE_ACCEPTANCE_READ_ONLY");
      await checks.idle();
      await pages.verifyConfiguration();
      await git.push(commit, expectedHead, onAttempt);
    },
    async verify(commit, input, onVerifying) {
      assertDeliveryInput(input, trusted);
      const limit = 20 * 60_000;
      const deadline = Date.now() + limit;
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new DeliveryError("PAGES_DEPLOYMENT_TIMEOUT"));
        }, limit);
      });
      const checkDeadline = () => requireDelivery(!controller.signal.aborted && Date.now() < deadline,
        "PAGES_DEPLOYMENT_TIMEOUT");
      async function bounded<T>(start: () => Promise<T>) {
        checkDeadline();
        const result = await Promise.race([start(), timeout]);
        checkDeadline();
        return result;
      }
      try {
        await bounded(() => checks.idle());
        const removed = await bounded(() => git.verify(commit, input));
        const deployment = await bounded(() => pages.deployment(commit));
        onVerifying();
        requireDelivery(await bounded(() => git.head()) === commit, "DELIVERY_HEAD_CHANGED");
        const online = await bounded(() => checks.online(input, removed));
        // Network reads may expire independently. The browser owner must
        // acknowledge cancellation and finish cleanup before retiring this job.
        const warnings = await checks.browser(input, { signal: controller.signal });
        requireDelivery(await bounded(() => git.head()) === commit, "DELIVERY_HEAD_CHANGED");
        await bounded(() => pages.verifyConfiguration());
        return { deployment, online, warnings };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export async function createRehearsalDelivery({ directory, target, remote }: {
  directory: string;
  target: Target;
  remote: string;
}): Promise<Delivery> {
  // Keep synthetic destinations visibly distinct from live GitHub targets, including
  // when the rehearsal is invoked from a trusted maintenance command.
  requireDelivery(
    /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9-]*$/iu.test(target.repository) &&
    target.repository.toLowerCase() !== productionTarget.repository.toLowerCase() &&
    target.branch === "gh-pages" && /^https:\/\/(?:[a-z0-9-]+\.)*example\.test\/[a-z0-9/_-]*$/iu.test(target.baseUrl) &&
    target.baseUrl.endsWith("/"),
    "REHEARSAL_TARGET_INVALID",
  );
  const trusted = { ...target };
  const localRemote = await rehearsalRemote(remote);
  const location = await deliveryDirectory(directory);
  requireDelivery(
    location !== localRemote.url && !location.startsWith(localRemote.url + "/") &&
    !localRemote.url.startsWith(location + "/"),
    "REHEARSAL_REMOTE_INVALID",
  );
  const git = new GitDelivery(location, localRemote);
  return {
    head: () => git.head(),
    prepare(input) {
      assertDeliveryInput(input, trusted);
      return git.prepare(input);
    },
    push: (commit, expectedHead, onAttempt) => git.push(commit, expectedHead, onAttempt),
    async verify(commit, input, onVerifying): Promise<Evidence> {
      assertDeliveryInput(input, trusted);
      await git.verify(commit, input);
      onVerifying();
      return {
        deployment: { id: 0, runId: 0, commit, status: "success" },
        online: artifactEntries(input).filter(([file]) => file !== ".nojekyll")
          .map(([file, sha256]) => ({
            route: file === "index.html" || file.endsWith("/index.html")
              ? "/" + file.slice(0, -"index.html".length) : "/" + file,
            status: 200, sha256,
          })),
        warnings: ["REHEARSAL_ONLY"],
      };
    },
  };
}
