import { spawn } from "node:child_process";
import { existsSync, writeSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as pause } from "node:timers/promises";

const [, script, directory, mode] = process.argv;
if (mode === "--describe") {
  writeSync(1, "{}");
} else if (mode === "--hold-pipes") {
  // Keep the direct child's output descriptors alive past its exit. The test
  // removes its directory on cleanup, including on assertion failure.
  setTimeout(() => process.exit(1), 15_000).unref();
  while (existsSync(directory)) await pause(10);
} else {
  const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
  const start = JSON.parse((await lines.next()).value);
  const version = start.agent_worker_version;
  const frame = (kind, fields) => writeSync(1, JSON.stringify({ agent_worker_version: version, kind, ...fields }) + "\n");
  if (start.source !== "fresh") {
    spawn(process.execPath, [script, directory, "--hold-pipes"], { stdio: ["ignore", "inherit", "inherit"] }).unref();
    writeSync(2, String(process.pid) + "\n");
  }
  const guiWrite = version !== 4 && start.source !== "cancel" && start.source !== "fresh";
  frame("request", { challenge: "a".repeat(64), request: {
    transport_version: 1, ...start.scope, request_id: 1, budget_ms: 5000,
    operation: version === 4 ? "test.touch" : guiWrite ? "gui.click" : "gui.list",
    arguments: guiWrite ? { target: { name: "save", generation: 1 }, expected_revision: 0 } : {},
  } });
  if (start.source === "exit" || guiWrite) {
    while (!existsSync(join(directory, "exit"))) await pause(5);
    process.exit(19);
  }
  if (start.source === "fresh") {
    await lines.next();
    frame("report", { report_json: "fresh" });
    process.exit(0);
  }
  await lines.next();
}
