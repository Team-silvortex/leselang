import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";

const suffix = process.platform === "win32" ? ".exe" : "";
const worker = process.env.LESE_WORKER ?? fileURLToPath(
  new URL(`../../../target/lean/leselang-agent-worker${suffix}`, import.meta.url));
const bounded = { timeout: 10_000, killSignal: "SIGKILL", maxBuffer: 128 * 1024, encoding: "utf8" };

function runEcho(start) {
  return new Promise((resolve, reject) => {
    const frames = [];
    const child = execFile(worker, ["--serve"], bounded, (error) => {
      if (error && (error.killed || !Number.isInteger(error.code))) return reject(error);
      resolve({ frames, code: error?.code ?? 0 });
    });
    child.stdin.on("error", reject);
    const send = (record) => child.stdin.write(JSON.stringify(record) + "\n");
    createInterface({ input: child.stdout, crlfDelay: Infinity }).on("line", (line) => {
      try {
        const frame = JSON.parse(line);
        frames.push(frame);
        if (frame.kind === "request") {
          const { request, challenge } = frame;
          assert.equal(request.operation, start.operations.at(-1).name);
          assert.deepEqual(request.arguments, start.arguments);
          send({ agent_worker_version: start.agent_worker_version, kind: "reply", challenge,
            reply: { transport_version: 1, ...start.scope, request_id: request.request_id,
              status: "ok", error: null, value: request.arguments.fragment } });
        }
      } catch (failure) { child.kill("SIGKILL"); reject(failure); }
    });
    send(start);
  });
}

test("an installed worker identifies its package before either protocol is selected", () => {
  function inspect(option) {
    const result = spawnSync(worker, [option], { ...bounded, stdio: ["ignore", "pipe", "pipe"] });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    return result.stdout;
  }

  assert.match(inspect("--version"), /^leselang-agent-worker \d+\.\d+\.\d+(?:[-+][\w.+-]+)?\n$/);
  const help = inspect("--help");
  assert.match(help, /--describe\b(?!-)/);
  assert.match(help, /--describe-operations\b/);
  assert.equal(JSON.parse(inspect("--describe")).profile, "javascript.registered");
  assert.equal(JSON.parse(inspect("--describe-operations")).kind, "scalar_worker_capabilities");
});

test("scalar worker discovery describes the executable catalog limit and named entry", async () => {
  const caps = JSON.parse(execFileSync(worker, ["--describe-operations"], { ...bounded, stdio: ["ignore", "pipe", "pipe"] }));
  assert.equal(caps.agent_worker_version, 4);
  assert.deepEqual([...caps.profiles].sort(), ["javascript.operations", "lese.operations"]);
  assert.equal(caps.default_profile, "javascript.operations");
  assert.equal(caps.entry.name, "main");
  assert.equal(caps.entry.arguments, "named_strings");
  assert.equal(caps.catalog.min_operations, 1);
  assert.equal(caps.catalog.max_operations, 32);

  const operations = Array.from({ length: caps.catalog.max_operations }, (_, id) => ({
    name: `echo.op${id}`, parameters: { fragment: "string" }, result: "string", capability: "echo.read",
  }));
  const start = {
    agent_worker_version: caps.agent_worker_version, kind: "start", operations, grants: ["echo.read"],
    scope: { window: "discovery", epoch: randomUUID(), session: randomUUID() },
    source: `fn ${caps.entry.name}(fragment: string) = ${operations.at(-1).name}(fragment: fragment)`,
    arguments: { fragment: "  にほんご = 你好 ✓ " },
  };
  const { frames, code } = await runEcho(start);
  assert.equal(code, 0);
  assert.deepEqual(frames.map((frame) => frame.kind), ["request", "report"]);
  const report = JSON.parse(frames[1].report_json);
  assert.equal(report.profile, caps.default_profile);
  assert.equal(report.effects, 1);
  assert.deepEqual(report.result, { type: "string", value: start.arguments.fragment });

  for (const override of [
    { operations: [...operations, { ...operations[0], name: "echo.extra" }] },
    { entry: caps.entry.name },
  ]) {
    const rejected = await runEcho({ ...start, ...override });
    assert.notEqual(rejected.code, 0);
    assert.deepEqual(rejected.frames.map((frame) => frame.kind), ["error"]);
  }
});
