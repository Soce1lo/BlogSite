import { access, mkdtemp, realpath, rm } from "node:fs/promises";
import { browserExecutable, launchChrome } from "./desktop-pipe.mjs";
import { tmpdir } from "node:os";
import path from "node:path";
import { claimDesktop, DesktopStop } from "./desktop-state.mjs";
import { processTree } from "./desktop-processes.mjs";

const defaults = { startupMs: 18000, connectMs: 7000, runMs: 100000,
  closeMs: 3500, pollMs: 1000, maxRssKiB: 2 * 1024 * 1024, maxCpu: 300, maxProcesses: 32 };

function timed(operation, duration, code) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new DesktopStop(code)), duration);
  });
  return Promise.race([operation, timeout]).finally(() => clearTimeout(timer));
}

// Interpret signals only. Raw host output can contain payloads, ports or paths.
export function hostDiagnostics(stop) {
  let tail = "", crashes = 0;
  return chunk => {
    const value = tail + String(chunk);
    if (/\bFATAL\b|GPU process isn.t usable|\bSIG(?:ABRT|TRAP|SEGV|BUS|ILL|FPE|KILL)\b|\bReceived signal (?:4|5|6|7|8|9|10|11)\b/iu.test(value)) {
      stop("DESKTOP_FATAL");
    }
    if (/sandbox initialization failed|failed to initialize sandbox|sandbox_apply:/iu.test(value)) {
      stop("DESKTOP_SANDBOX_FAILED");
    }
    if (/AuthorizationCopyRights|system authorization (?:prompt|blocked)|keychain (?:prompt|locked)/iu.test(value)) {
      stop("DESKTOP_AUTH_WAIT");
    }
    const lines = value.split(/[\n\r]+/u);
    tail = lines.pop().slice(-256);
    for (const line of lines) {
      if (/(?:helper|gpu process).*(?:crashed|aborted|exited unexpectedly)/iu.test(line) && ++crashes >= 2) {
        stop("DESKTOP_HELPER_CRASH");
      }
    }
  };
}

// An injected driver is used only by isolated Node tests, never from an RPC
// request. There is one launch attempt, owned until the exit check completes.
export async function supervise(project, driver, exercise, options = {}) {
  const cfg = { ...defaults, ...options };
  if (options.signal?.aborted) throw new DesktopStop("DESKTOP_TIMEOUT");
  const lease = await claimDesktop(project, options.testRoot);
  let host, tree, timer, monitoring, failure, functionalError, result;
  let closing = false, closeRequested = false, cleaned = false, highCpu = 0;
  let treeExited = false, controlReleased = false;
  let cancel, written;
  let sealed = false;
  let phase = "startup";
  const abort = new Promise(resolve => { cancel = resolve; });
  const stop = reason => {
    if (!sealed && !failure) {
      failure = new DesktopStop(reason, lease.runId);
      // Publish the first failure before cleanup. A crash in the cleanup
      // path must not erase the original incident or permit a second launch.
      written = lease.stopped(reason, phase).catch(() => {});
      cancel();
    }
  };
  const interrupted = () => stop("DESKTOP_INTERRUPTED");
  const expired = () => stop("DESKTOP_TIMEOUT");
  const diagnostic = hostDiagnostics(stop);
  const events = {
    stop, diagnostic, cancelled: () => closing || Boolean(failure),
    exit(code, signal) {
      if (!closeRequested || signal || code !== 0) stop("DESKTOP_EARLY_EXIT");
    },
    disconnected() {
      if (!closeRequested) stop("DESKTOP_CONNECTION_LOST");
    },
  };
  const observe = context => {
    const watch = page => page.once("crash", () => stop("DESKTOP_RENDERER_CRASH"));
    context.on("page", watch);
    for (const page of context.pages()) watch(page);
  };
  const lifecycle = options.lifecycle ?? process;
  const signals = ["SIGINT", "SIGTERM", "SIGHUP"];
  const monitor = async () => {
    const { live, count, rss, cpu, uncertain } = await tree.sample();
    if (!live.has(host.pid)) tree.missingRoot();
    if (uncertain || !live.has(host.pid)) return stop("DESKTOP_OWNER_LOST");
    highCpu = cpu > cfg.maxCpu ? highCpu + 1 : 0;
    if (rss > cfg.maxRssKiB || highCpu >= 3 || count > cfg.maxProcesses) stop("DESKTOP_RESOURCE_LIMIT");
  };
  for (const signal of signals) lifecycle.on(signal, interrupted);
  options.signal?.addEventListener("abort", expired, { once: true });
  try {
    if (options.signal?.aborted) throw new DesktopStop("DESKTOP_TIMEOUT");
    const launching = Promise.resolve().then(() => driver.launch(events));
    launching.then(late => {
      if (closing) void late.close().catch(() => {});
    }, () => {});
    try {
      host = await timed(launching, cfg.startupMs, "DESKTOP_START_TIMEOUT");
    } catch (error) {
      diagnostic(error?.message ?? "");
      throw error;
    }
    phase = "connecting";
    host.onExit?.(events.exit);
    host.onDiagnostic?.(diagnostic);
    tree = processTree(host.pid, driver.snapshot, driver.signal);
    await monitor();
    await lease.launched(tree.stats().processes);
    if (failure) throw failure;
    timer = setInterval(() => {
      if (monitoring || closing) return;
      monitoring = monitor().catch(() => stop("DESKTOP_MONITOR_FAILED")).finally(() => { monitoring = undefined; });
    }, cfg.pollMs);
    const work = async () => {
      const client = await timed(host.connect(cfg.connectMs), cfg.connectMs, "DESKTOP_CONNECT_TIMEOUT");
      if (failure || closing) return;
      try {
        phase = "checking";
        client.once?.("disconnected", events.disconnected);
        result = await exercise(client, observe);
      } catch (error) {
        if (error instanceof DesktopStop) throw error;
        diagnostic(error?.message ?? "");
        if (/browser has been closed|target closed|page crashed|browser disconnected/iu.test(error?.message ?? "")) {
          stop("DESKTOP_CONNECTION_LOST");
        }
        functionalError = error;
      }
    };
    await timed(Promise.race([work(), abort]), cfg.runMs, "DESKTOP_TIMEOUT");
  } catch (error) {
    stop(error instanceof DesktopStop ? error.code : "DESKTOP_START_FAILED");
  } finally {
    closing = true;
    phase = "cleanup";
    clearInterval(timer);
    await monitoring;
    if (host) {
      // Sample one last time before the root exits and children are reparented.
      try { if (tree) await monitor(); } catch { stop("DESKTOP_MONITOR_FAILED"); }
      closeRequested = true;
      try { await timed(host.close(), cfg.closeMs, "DESKTOP_CLOSE_TIMEOUT"); }
      catch { stop("DESKTOP_CLOSE_FAILED"); }
      try {
        treeExited = Boolean(await tree?.reap(cfg.closeMs));
        controlReleased = await timed(host.controlReleased(), cfg.closeMs, "DESKTOP_CONTROL_BUSY");
        cleaned = treeExited && controlReleased;
        if (!controlReleased) stop("DESKTOP_CONTROL_BUSY");
      } catch { stop("DESKTOP_CLEANUP_UNVERIFIED"); }
    }
    if (!cleaned) stop("DESKTOP_CLEANUP_UNVERIFIED");
    if (cleaned && !failure && driver.dispose) {
      try { await driver.dispose(); }
      catch { stop("DESKTOP_PROFILE_CLEANUP_FAILED"); }
    }
    // All observation channels have either closed or produced a sticky
    // failure. Do not allow late stream callbacks to race the final record.
    sealed = true;
    options.signal?.removeEventListener("abort", expired);
    for (const signal of signals) lifecycle.off(signal, interrupted);
    await written;
    const reason = failure?.code ?? (functionalError ? "DESKTOP_CHECK_FAILED" : "DESKTOP_OK");
    await lease.finish({ reason, cleaned, treeExited, controlReleased, ...tree?.stats() });
  }
  if (failure) throw failure;
  if (functionalError) throw functionalError;
  return result;
}

export async function withChromium(chromium, project, exercise, signal) {
  if (chromium.name() !== "chromium" || !["blogsite", "plugin-fixture"].includes(project)) {
    throw new DesktopStop("DESKTOP_HOST_PROHIBITED");
  }
  if (process.platform !== "darwin" || await realpath(browserExecutable).catch(() => "") !== browserExecutable) {
    throw new DesktopStop("DESKTOP_BROWSER_UNAVAILABLE");
  }
  await access(browserExecutable);
  let home;
  return supervise(project, {
    async launch(events) {
      home = await mkdtemp(path.join(tmpdir(), "blogsite-browser-"));
      if (events.cancelled()) throw new DesktopStop("DESKTOP_INTERRUPTED");
      return launchChrome(chromium, home, events);
    },
    dispose: () => rm(home, { recursive: true, force: true }),
  }, exercise, { signal });
}
