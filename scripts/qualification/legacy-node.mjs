// Run the unchanged 0.4.0 application and fixtures against both SDKs and both workers.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { root } from "../consumer-observations.mjs";

const revision = "ec683971b77043b3c7cce6278f6706634a27108d";
assert.equal(process.argv.length, 6, "usage: node legacy-node.mjs OLD_BRIDGE OLD_WORKER NEW_BRIDGE NEW_WORKER");
const [oldSdk, oldWorker, newSdk, newWorker] = process.argv.slice(2).map(path => resolve(path));
const candidate = JSON.parse(readFileSync(join(root, "packages/javascript/package.json"))).version;
const pairs = [["legacy", oldSdk, oldWorker, "0.4.0"], ["candidate", newSdk, newWorker, candidate]];
for (const [role, sdk, worker, version] of pairs) {
  assert.equal(execFileSync(worker, ["--version"], { encoding: "utf8" }).trim(), `leselang-agent-worker ${version}`,
    `expected ${role} worker ${version}`);
  const { artifacts } = JSON.parse(execFileSync(process.execPath,
    ["scripts/build-manifest.mjs", "create", "--bridge", sdk, "--worker", worker], { cwd: root }));
  assert.equal(artifacts.bridge.version, version, `expected ${role} bridge ${version}`);
  console.log(role, artifacts);
}

const suites = [
  "package", "operations-wire", "operations", "operations-conformance",
  "operation-receipts", "operation-evidence", "receipt-jobs", "first-gui", "registered-gui",
  "node-execution-reports", "multi-input",
];
function run(cwd, worker, names, sdk) {
  const env = { ...process.env, LESE_WORKER: worker };
  delete env.LESE_OPERATIONS_FIXTURE;
  if (sdk) Object.assign(env, { LESE_COMPAT_BRIDGE: sdk, LESE_COMPAT_WORKER: worker });
  const files = names.map(name => `consumer/javascript/agent/${name}.test.mjs`);
  const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", ...files],
    { cwd, env, encoding: "utf8", timeout: 120_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const summary = result.stdout.slice(result.stdout.lastIndexOf("# tests "));
  console.log(summary.trim());
  assert.match(summary, sdk ? /^# pass 84$/m : /^# pass [1-9]\d*$/m);
  assert.match(summary, /^# skipped 0$/m);
}

const parent = join(root, "target/verification");
mkdirSync(parent, { recursive: true });
const dir = mkdtempSync(join(parent, "legacy-node."));
try {
  execFileSync("git", ["archive", "--output", join(dir, "caller.tar"), revision, "consumer/javascript",
    "fixtures/application-operations", "fixtures/registered-gui", "fixtures/host-semantics"], { cwd: root });
  // Capability probes know the versions their worker implements. The 0.4.0 probe
  // rejects opt-in compiler diagnostics v2, which became available in 0.4.1.
  execFileSync("tar", ["-xf", join(dir, "caller.tar")], { cwd: dir });
  for (const [cwd, worker] of [[dir, oldWorker], [root, newWorker]]) {
    console.log("Capability probes", worker);
    run(cwd, worker, ["worker-capabilities"]);
  }
  for (const [, sdk, , version] of pairs) {
    const cwd = mkdtempSync(join(dir, "installed."));
    execFileSync("tar", ["-xf", join(dir, "caller.tar")], { cwd });
    // Keep the caller's relative paths. Only its declaration test uses the checkout's compiler.
    mkdirSync(join(cwd, "packages/javascript/node_modules"), { recursive: true });
    symlinkSync(join(root, "packages/javascript/node_modules/typescript"), join(cwd, "packages/javascript/node_modules/typescript"));
    writeFileSync(join(cwd, "package.json"), '{"private":true}');
    execFileSync("npm", ["install", "--offline", "--ignore-scripts", "--no-audit", "--no-fund",
      "--cache", join(cwd, "cache"), sdk], { cwd });
    const installed = JSON.parse(readFileSync(join(cwd, "node_modules/@leselang/bridge/package.json")));
    assert.equal(installed.version, version, "wrong installed bridge version");
    for (const worker of [oldWorker, newWorker]) {
      const executable = join(cwd, "target/lean/leselang-agent-worker");
      mkdirSync(join(cwd, "target/lean"), { recursive: true });
      symlinkSync(worker, executable);
      console.log(`Caller ${revision} SDK ${sdk} worker ${worker}`);
      run(cwd, worker, suites, sdk);
      rmSync(executable);
    }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
