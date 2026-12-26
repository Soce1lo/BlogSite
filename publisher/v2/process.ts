import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { setInterval } from "node:timers";
import { serve } from "../preview";
import { ensure } from "../protocol";
import { readPrivateFile, writePrivateFile, deletePrivateFile } from "./private-store";
import { preview, lookup } from "./plans";
import { Fault, requireState, safeCode } from "./journal";
import { runJob, type Runtime } from "./jobs";

export type Work =
  | { action: "preview"; planId: string; clientId: string; inputDigest: string }
  | { action: "release"; requestId: string };

// No credential or payload is placed on the command line. The child can
// outlive the caller after the acknowledgement closes its only IPC channel.
export async function startChild(directory: string, work: Work) {
  return new Promise<Record<string, unknown>>((resolve, reject) => {
    const child = spawn(process.execPath, [
      ...process.execArgv, process.argv[1], "_publisher-task", "--home", directory,
    ], { detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    const timeout = setTimeout(() => {
      if (child.connected) child.disconnect();
      child.unref();
      reject(new Fault("WORKER_INTERRUPTED"));
    }, work.action === "preview" ? 120000 : 15000);
    function failed() {
      clearTimeout(timeout);
      reject(new Fault("WORKER_INTERRUPTED"));
    }
    child.once("error", failed);
    child.once("exit", failed);
    child.once("message", (reply: { code?: string; result?: Record<string, unknown> }) => {
      clearTimeout(timeout);
      child.unref();
      if (reply.result) resolve(reply.result);
      else reject(new Fault(reply.code || "WORKER_INTERRUPTED"));
    });
    child.send(work, error => { if (error) failed(); });
  });
}

function leasePath(directory: string, id: string) {
  ensure(/^p-[a-f0-9-]{36}$/u.test(id), "INVALID_REQUEST");
  return path.join(directory, "preview-" + id);
}
export function stopPreview(directory: string, id: string) {
  return deletePrivateFile(leasePath(directory, id));
}

export async function worker(env: Runtime, work: Work) {
  function ack(value: object) {
    if (process.connected && process.send) process.send(value, () => process.disconnect?.());
  }
  try {
    if (work.action === "release") {
      // Claim synchronously in runJob before allowing the parent to disconnect.
      const task = runJob(env, work.requestId, "release");
      ack({ result: {} });
      const view = await task;
      if (view.onlineVerified) await stopPreview(env.directory, view.planId);
      return;
    }
    requireState(work.action === "preview", "INVALID_REQUEST");
    const draft = lookup(env, work.clientId, work.planId, work.inputDigest);
    const { built, result } = await preview(env, draft);
    const lease = leasePath(env.directory, work.planId);
    const nonce = randomUUID();
    await writePrivateFile(lease, nonce);
    const { server, response } = await serve(built, 0);
    const timer = setInterval(async () => {
      if (await readPrivateFile(lease).catch(() => null) !== nonce) {
        server.close();
        server.closeAllConnections();
      }
    }, 600);
    server.once("close", () => clearInterval(timer));
    ack({ result: { ...result, previewUrl: response.previewUrl } });
  } catch (error) {
    ack({ code: safeCode(error) });
    process.exitCode = 1;
  }
}
