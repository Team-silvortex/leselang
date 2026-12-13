import assert from "node:assert/strict";
import { execFile, execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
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
  assert.deepEqual(caps.compile_diagnostics, ["v1", "v2"]);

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

test("v4 reports source diagnostics only when requested and before any host call", async () => {
  const fixture = JSON.parse(await readFile(new URL("../../../fixtures/application-operations/compile-diagnostics-v1.json", import.meta.url), "utf8"));
  const start = { agent_worker_version: 4, kind: "start", profile: fixture.profile, operations: fixture.operations,
    grants: fixture.grants, arguments: {}, scope: { window: "editor", epoch: "buffer", session: "admission" } };
  for (const { source, diagnostic } of fixture.cases) {
    const legacy = await runEcho({ ...start, source });
    assert.notEqual(legacy.code, 0);
    assert.equal(legacy.frames.length, 1);
    const { error } = legacy.frames[0];
    assert.equal(typeof error, "string");
    assert.deepEqual(legacy.frames[0], { agent_worker_version: 4, kind: "error", error });
    for (const version of ["v1", "v2"]) {
      const detailed = await runEcho({ ...start, source, compile_diagnostics: version });
      assert.notEqual(detailed.code, 0);
      assert.deepEqual(detailed.frames, [{ ...legacy.frames[0], diagnostic }]);
    }
  }
  const valid = { ...start, source: "fn main() = 42" };
  const ordinary = await runEcho(valid);
  assert.equal(ordinary.code, 0);
  assert.deepEqual(await runEcho({ ...valid, compile_diagnostics: "v1" }), ordinary);
  const denied = { ...start, grants: [], source: "fn main() = catalog.page(offset: 0)" };
  const noGrant = await runEcho(denied);
  assert.notEqual(noGrant.code, 0);
  assert.deepEqual(await runEcho({ ...denied, compile_diagnostics: "v1" }), noGrant);
  assert.deepEqual(await runEcho({ ...denied, compile_diagnostics: "v2" }), noGrant);
  for (const source of ["fn main() = @", "fn main() = choose(when: 1, then: 1, otherwise: 2)"]) {
    const plain = await runEcho({ ...start, source });
    assert.notEqual(plain.code, 0);
    assert.deepEqual(await runEcho({ ...start, source, compile_diagnostics: "v2" }), plain);
  }
  for (const marker of [null, "v3", true]) {
    const rejected = await runEcho({ ...valid, compile_diagnostics: marker });
    assert.notEqual(rejected.code, 0);
    assert.deepEqual(rejected.frames.map(frame => Object.keys(frame).sort()), [["agent_worker_version", "error", "kind"]]);
  }
});

test("v2 distinguishes lowered control depth from source nesting in the default profile", async () => {
  const tower = tail => "choose(when: true, then: ".repeat(11) + tail + ", otherwise: 0)".repeat(11);
  const source = `fn a() = ${tower("0")}\nfn b() = ${tower("a()")}\nfn main() = ${tower("b()")}`;
  const { frames, code } = await runEcho({ agent_worker_version: 4, kind: "start", compile_diagnostics: "v2",
    scope: { window: "editor", epoch: "buffer", session: "depth" }, source, arguments: {}, grants: [],
    operations: [{ name: "meter.read", parameters: {}, result: "integer", capability: "meter.read" }] });
  assert.notEqual(code, 0);
  assert.deepEqual(frames.map(frame => frame.diagnostic),
    [{ phase: "compile", code: "control_source_rejected", reason: "depth_limit" }]);
});
