import { spawn } from "node:child_process";
import path from "node:path";
import { DesktopStop } from "./desktop-state.mjs";

export const browserExecutable = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const shutdownId = 2147483647;
const messageLimit = 16 * 1024 * 1024;

// Playwright's ConnectOverCDPTransport takes objects. The private, inherited
// Chrome pipe carries UTF-8 JSON frames terminated with a single zero byte.
// Diagnostics are separate and no control socket or URL is exposed.
export function browserPipe(outgoing, incoming, lost) {
  let closed = false, stopping = false;
  let pieces = [], length = 0;
  const finish = () => {
    if (closed) return;
    closed = true;
    outgoing.destroy();
    incoming.destroy();
    pieces = [];
    lost();
    transport.onclose?.();
  };
  /** @type {import("playwright-core").ConnectOverCDPTransport} */
  const transport = {
    send(message) {
      if (closed || !outgoing.writable) return finish();
      if (message.id === shutdownId && message.method === "Browser.close") stopping = true;
      const bytes = Buffer.from(JSON.stringify(message) + "\0");
      if (outgoing.writableLength + bytes.length > messageLimit) return finish();
      outgoing.write(bytes);
    },
    close: finish,
  };
  for (const stream of [incoming, outgoing]) {
    stream.once("error", finish);
    stream.once("close", finish);
  }
  incoming.once("end", finish);
  incoming.on("data", chunk => {
    for (let start = 0; !closed && start < chunk.length;) {
      const end = chunk.indexOf(0, start);
      const part = chunk.subarray(start, end < 0 ? chunk.length : end);
      length += part.length;
      if (length > messageLimit) return finish();
      pieces.push(part);
      if (end < 0) break;
      try {
        const message = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(pieces, length)));
        if (!message || typeof message !== "object" || Array.isArray(message)) return finish();
        // This response belongs to our graceful close, not the client's
        // pending call map. The process exit remains the source of truth.
        if (!stopping || message.id !== shutdownId) {
          if (!transport.onmessage) return finish();
          transport.onmessage(message);
        }
      } catch {
        return finish();
      }
      pieces = [];
      length = 0;
      start = end + 1;
    }
  });
  return transport;
}

// Spawn directly so stderr and the process handle are ours from the first
// tick. The automation library only controls our two inherited pipe handles.
export function launchChrome(chromium, home, events, start = spawn) {
  const child = start(browserExecutable, [
    "--headless", "--remote-debugging-pipe", "--enable-automation",
    "--user-data-dir=" + path.join(home, "profile"), "--no-first-run", "--no-default-browser-check",
    "--disable-extensions", "--disable-sync", "--disable-component-update", "--disable-background-networking",
    // Chrome runs an independent updater scheduler ~19s after launch on macOS.
    // Only suppress registration in this disposable acceptance instance.
    "--disable-updater-scheduler",
    "--disable-breakpad", "--disable-crash-reporter", "--use-mock-keychain", "--password-store=basic", "about:blank",
  ], {
    cwd: home, shell: false, detached: true, stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
    env: { PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8", HOME: home, TMPDIR: home },
  });
  child.once("error", () => events.stop("DESKTOP_START_FAILED"));
  child.once("exit", events.exit);
  child.stderr?.on("data", events.diagnostic);
  child.stderr?.on("error", () => events.stop("DESKTOP_MONITOR_FAILED"));
  if (!child.pid) throw new DesktopStop("DESKTOP_START_FAILED");
  const write = child.stdio[3], read = child.stdio[4];
  const onClosed = stream => new Promise(resolve => stream.once("close", () => resolve(true)));
  const ended = onClosed(child);
  const released = Promise.all([ended, onClosed(read), onClosed(write)]);
  const transport = browserPipe(write, read, events.disconnected);
  let closing = false;
  return {
    pid: child.pid,
    async connect(ms) {
      const browser = await chromium.connectOverCDP(transport, { timeout: ms, isLocal: true });
      if (closing) throw new DesktopStop("DESKTOP_INTERRUPTED");
      return browser;
    },
    async close() {
      closing = true;
      if (child.exitCode !== null || child.signalCode !== null) {
        events.stop("DESKTOP_EARLY_EXIT");
      } else if (!write.writable) {
        events.stop("DESKTOP_CONNECTION_LOST");
      } else {
        // No process group signal. If graceful shutdown stalls, the owner
        // checks each PID again before escalating.
        transport.send({ id: shutdownId, method: "Browser.close" });
      }
      await ended;
    },
    async controlReleased() {
      transport.close();
      await released;
      return child.exitCode !== null || child.signalCode !== null;
    },
  };
}
