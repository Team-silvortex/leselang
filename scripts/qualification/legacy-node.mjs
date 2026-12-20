// Run a pinned application and its fixtures against both SDKs and both workers.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { root, verifiedTapObservations } from "../consumer-observations.mjs";

const args = process.argv.slice(2);
const from = args[0] === "--from" ? args.splice(0, 2)[1] : "0.4.0";
assert.ok(["0.4.0", "0.4.9"].includes(from) && args.length === 4,
  "usage: node legacy-node.mjs [--from 0.4.0|0.4.9] OLD_BRIDGE OLD_WORKER NEW_BRIDGE NEW_WORKER");
const interruptions = from === "0.4.9";
const revision = interruptions ? "a092a96d5fd98584084910be2a4ae3273cbe2aa4" : "ec683971b77043b3c7cce6278f6706634a27108d";
const [oldSdk, oldWorker, newSdk, newWorker] = args.map(path => resolve(path));
const candidate = JSON.parse(readFileSync(join(root, "packages/javascript/package.json"))).version;
const pairs = [["legacy", oldSdk, oldWorker, from], ["candidate", newSdk, newWorker, candidate]];
for (const [role, sdk, worker, version] of pairs) {
  assert.equal(execFileSync(worker, ["--version"], { encoding: "utf8" }).trim(), `leselang-agent-worker ${version}`,
    `expected ${role} worker ${version}`);
  const { artifacts } = JSON.parse(execFileSync(process.execPath,
    ["scripts/build-manifest.mjs", "create", "--bridge", sdk, "--worker", worker], { cwd: root }));
  assert.equal(artifacts.bridge.version, version, `expected ${role} bridge ${version}`);
  console.log(role, artifacts);
}

const suites = interruptions ? [
  "direct-task-parity", "worker-reuse", "context-bound-tasks", "delegation-account", "operation-evidence",
  "operations-conformance", "lost-reply", "guarded-submit", "first-gui", "worker-capabilities",
] : [
  "package", "operations-wire", "operations", "operations-conformance",
  "operation-receipts", "operation-evidence", "receipt-jobs", "first-gui", "registered-gui",
  "node-execution-reports", "multi-input",
];
function run(cwd, worker, names, sdk) {
  const env = { ...process.env, LESE_WORKER: worker };
  delete env.LESE_OPERATIONS_FIXTURE;
  if (sdk) Object.assign(env, { LESE_COMPAT_BRIDGE: sdk, LESE_COMPAT_WORKER: worker });
  // Both pinned callers keep their original test layout.
  const directory = cwd === root ? "tests" : "agent";
  const files = names.map(name => `consumer/javascript/${directory}/${name}.test.mjs`);
  const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", ...files],
    { cwd, env, encoding: "utf8", timeout: 120_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const summary = result.stdout.slice(result.stdout.lastIndexOf("# tests "));
  console.log(summary.trim());
  const count = interruptions ? 176 : 84;
  assert.match(summary, sdk ? new RegExp("^# pass " + count + "$", "m") : /^# pass [1-9]\d*$/m);
  assert.match(summary, /^# skipped 0$/m);
  return result.stdout;
}

function checkEvidence(dir, tap) {
  const check = (name, key, prefix, count) => {
    const fixture = JSON.parse(readFileSync(join(dir, "fixtures/application-operations", name + ".json")));
    const expected = new Map(fixture[key].map(row => [row.id, row.expected]));
    assert.equal(expected.size, count);
    verifiedTapObservations(tap, expected, name, prefix);
  };
  check("lost-reply", "interruptions", "LESE_INTERRUPTION ", 4);
  check("operation-evidence", "cases", "LESE_OPERATION_EVIDENCE ", 6);
}

const parent = join(root, "target/verification");
mkdirSync(parent, { recursive: true });
const dir = mkdtempSync(join(parent, "legacy-node."));
try {
  const extra = interruptions ? ["fixtures/discovery", "packages/javascript/tools"] : [];
  execFileSync("git", ["archive", "--output", join(dir, "caller.tar"), revision, "consumer/javascript",
    "fixtures/application-operations", "fixtures/registered-gui", "fixtures/host-semantics", ...extra], { cwd: root });
  // Capability probes know the versions their worker implements. The 0.4.0 probe
  // rejects opt-in compiler diagnostics v2, which became available in 0.4.1.
  execFileSync("tar", ["-xf", join(dir, "caller.tar")], { cwd: dir });
  for (const [cwd, worker] of [[dir, oldWorker], [root, newWorker]]) {
    console.log("Capability probes", worker);
    run(cwd, worker, ["worker-capabilities"]);
  }
  const suffix = process.platform === "win32" ? ".exe" : "";
  for (const [, sdk, , version] of pairs) {
    const cwd = mkdtempSync(join(dir, "installed."));
    execFileSync("tar", ["-xf", join(dir, "caller.tar")], { cwd });
    // Keep the pinned sources and generator. Use the checkout's TypeScript compiler.
    mkdirSync(join(cwd, "packages/javascript/node_modules"), { recursive: true });
    symlinkSync(join(root, "packages/javascript/node_modules/typescript"), join(cwd, "packages/javascript/node_modules/typescript"));
    writeFileSync(join(cwd, "package.json"), '{"private":true}');
    execFileSync("npm", ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund",
      "--cache", join(cwd, "cache"), sdk], { cwd });
    const installed = JSON.parse(readFileSync(join(cwd, "node_modules/@leselang/bridge/package.json")));
    assert.equal(installed.version, version, "wrong installed bridge version");
    const lean = join(cwd, "target/lean");
    mkdirSync(join(lean, "examples"), { recursive: true });
    if (interruptions) {
      for (const file of ["examples/inventory_endpoint", "examples/lost_reply_relay", "leselang-job-authority"]) {
        copyFileSync(join(root, "target/lean", file + suffix), join(lean, file + suffix));
      }
    }
    for (const worker of [oldWorker, newWorker]) {
      // The lost-reply relay resolves the worker relative to its own executable.
      const executable = join(lean, "leselang-agent-worker" + suffix);
      copyFileSync(worker, executable);
      console.log(`Caller ${revision} SDK ${sdk} worker ${worker}`);
      const tap = run(cwd, executable, suites, sdk);
      if (interruptions) checkEvidence(dir, tap);
      rmSync(executable);
    }
  }
  if (interruptions) console.log("Matched 10 interruption and operation records across all four pairings.");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
