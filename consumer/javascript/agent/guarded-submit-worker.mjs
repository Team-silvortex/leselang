import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import { Bridge } from "@leselang/bridge";
import { createNodeAgentTransport } from "@leselang/bridge/node";
import { parseGuiReport } from "./gui-report.mjs";

const workerName = process.platform === "win32" ? "leselang-agent-worker.exe" : "leselang-agent-worker";
const defaultWorker = fileURLToPath(new URL(`../../../target/lean/${workerName}`, import.meta.url));

/** Bind a fresh GUI execution. A test can pause between host observation and reply delivery. */
export async function runGuardedProgram(application, source, { executable = defaultWorker, beforeRequest, beforeReply } = {}) {
  const scope = { window: "guarded-submit", epoch: randomUUID(), session: randomUUID() };
  const bridge = new Bridge(scope);
  const transport = createNodeAgentTransport({ executable, catalog: base => base, executionReports: "v1" });
  try {
    application.attach(bridge);
    const raw = await transport.execute({ scope, source, arguments: {}, async onRequest(request) {
      if (beforeRequest) await beforeRequest(request);
      const reply = await bridge.handle(request);
      if (beforeReply) await beforeReply(request, reply);
      await transport.reply(reply);
    } }, new AbortController().signal);
    return parseGuiReport(raw);
  } finally {
    application.detach(bridge);
    transport.close(scope);
  }
}
