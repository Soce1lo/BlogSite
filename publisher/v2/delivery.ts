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

export function createGitHubDeliveryPort(trusted: Target, git: GitDelivery, pages: GitHubPages, readOnly = false): Delivery {
  return {
    head: () => git.head(),
    async checkWriter(expectedHead) {
      requireDelivery(!readOnly, "LIVE_ACCEPTANCE_READ_ONLY");
      await pages.checkWriter();
      await git.checkWriter(expectedHead);
    },
    async prepare(input) {
      requireDelivery(!readOnly, "LIVE_ACCEPTANCE_READ_ONLY");
      assertDeliveryInput(input, trusted);
      await pages.verifyConfiguration();
      return git.prepare(input);
    },
    async push(commit, expectedHead, onAttempt) {
      requireDelivery(!readOnly, "LIVE_ACCEPTANCE_READ_ONLY");
      await requireIdleDesktop();
      await pages.verifyConfiguration();
      await git.push(commit, expectedHead, onAttempt);
    },
    async verify(commit, input, onVerifying) {
      assertDeliveryInput(input, trusted);
      const deadline = Date.now() + 20 * 60_000;
      const checkDeadline = () => requireDelivery(Date.now() < deadline, "PAGES_DEPLOYMENT_TIMEOUT");
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new DeliveryError("PAGES_DEPLOYMENT_TIMEOUT")), 20 * 60_000);
      });
      try {
        return await Promise.race([timeout, (async () => {
          const removed = await git.verify(commit, input);
          checkDeadline();
          const deployment = await pages.deployment(commit);
          checkDeadline();
          onVerifying();
          requireDelivery(await git.head() === commit, "DELIVERY_HEAD_CHANGED");
          checkDeadline();
          const online = await verifyOnline(input, removed);
          checkDeadline();
          const warnings = await verifyBrowser(input);
          checkDeadline();
          requireDelivery(await git.head() === commit, "DELIVERY_HEAD_CHANGED");
          await pages.verifyConfiguration();
          return { deployment, online, warnings };
        })()]);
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
