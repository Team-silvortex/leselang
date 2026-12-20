// Exercise an external application using only the Rust source SDK and the packed Node SDK.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { root, runtimePaths } from "../consumer-observations.mjs";

const trial = mkdtempSync(join(tmpdir(), "lese-inventory-"));
const local = path => join(trial, path);
const source = path => join(root, path);
const digest = path => createHash("sha256").update(readFileSync(path)).digest("hex");
const suffix = process.platform === "win32" ? ".exe" : "";
const agent = "consumer/javascript/agent/";
const tests = ["consumer/javascript/tests/direct-task-parity.test.mjs", "consumer/javascript/tests/worker-reuse.test.mjs"];
const generator = source("packages/javascript/tools/generate-interface.mjs");

function run(cmd, args, cwd = trial, status = 0) {
  const result = spawnSync(cmd, args, { cwd, encoding: "utf8", timeout: 180_000 });
  assert.ifError(result.error);
  assert.equal(result.status, status, [cmd, ...args, result.stdout, result.stderr].join("\n"));
  return result;
}

function installNode() {
  const options = ["--offline", "--ignore-scripts", "--cache", local("npm-cache")];
  const [packed] = JSON.parse(run("npm", ["pack", "--pack-destination", trial, "--json", ...options],
    source("packages/javascript")).stdout);
  const tarball = local(packed.filename);
  writeFileSync(local("package.json"), JSON.stringify({ private: true, type: "module" }));
  run("npm", ["install", tarball, "--no-fund", "--no-audit", ...options]);
  assert.deepEqual(JSON.parse(readFileSync(local("node_modules/@leselang/bridge/package.json"))).dependencies ?? {}, {});
  console.log("Bridge SHA-256", digest(tarball));

  for (const file of ["direct-tasks.mjs", "stock-endpoint.mjs",
    "stock-tasks.mjs", "stock.mts", "operations.mjs", "worker.mjs"]) {
    cpSync(source(agent + file), local(agent + file));
  }
  mkdirSync(local("consumer/javascript/tests"));
  for (const file of tests) cpSync(source(file), local(file));
  run(process.execPath, [generator, "stock.mts", "generated"], local(agent));
  run(process.execPath, [generator, "--check", "stock.mts", "generated"], local(agent));
  checkShippedBytes();
}

function checkShippedBytes() {
  for (const file of ["interface.json", "catalog.json", "bindings.mjs"]) {
    const path = agent + "generated/" + file;
    assert.equal(digest(local(path)), digest(source(path)), "artifact drift: " + path);
  }
}

function cargo(action, args, status) {
  // Use the repository's pinned toolchain and shared compiler cache.
  return run("cargo", [action, "--manifest-path", local("consumer/Cargo.toml"), "--locked", "--offline",
    "--profile", "lean", "--target-dir", source("target"), ...args], root, status);
}

function installRust() {
  // Relocate only dependency paths. Keep application code and the dependency lock intact.
  for (const path of ["consumer/Cargo.lock", "consumer/examples", "consumer/tests"]) {
    cpSync(source(path), local(path), { recursive: true });
  }
  const manifest = readFileSync(source("consumer/Cargo.toml"), "utf8");
  writeFileSync(local("consumer/Cargo.toml"), manifest.replace(/path = "\.\.\/([^"]+)"/g,
    (_, path) => "path = " + JSON.stringify(source(path))));
  cargo("build", ["--example", "inventory_endpoint", "--example", "mapped_inventory", "--example", "lost_reply_relay"]);
  for (const name of ["inventory_endpoint", "lost_reply_relay"]) {
    const path = "target/lean/examples/" + name + suffix;
    cpSync(source(path), local(path));
    console.log(name, "SHA-256", digest(local(path)));
  }
  // The relay locates the worker relative to its own executable.
  const worker = local("target/lean/leselang-agent-worker" + suffix);
  cpSync(runtimePaths(true).worker, worker);
  console.log("Worker SHA-256", digest(worker));
  const mapped = source("target/lean/examples/mapped_inventory" + suffix);
  for (const name of ["interface", "catalog"]) {
    assert.deepEqual(JSON.parse(run(mapped, ["--" + name]).stdout),
      JSON.parse(readFileSync(local(agent + "generated/" + name + ".json"))));
  }
  assert.deepEqual(JSON.parse(run(mapped, []).stdout),
    JSON.parse(run(process.execPath, [agent + "stock-tasks.mjs"]).stdout));
}

function renameInput(path) {
  const original = readFileSync(path, "utf8");
  const changed = original.replace("item: ", "part: ").replace("(ticket, item)", "(ticket, part)");
  assert.notEqual(original, changed);
  writeFileSync(path, changed);
}

function checkDrift() {
  renameInput(local(agent + "stock.mts"));
  const stale = run(process.execPath, [generator, "--check", "stock.mts", "generated"], local(agent), 1);
  assert.match(stale.stderr, /stale generated file: .*interface\.json/);
  checkShippedBytes();

  const check = ["--test", "interface_mapping", "--", "--exact", "inventory_is_mapped_without_constructing_the_application"];
  assert.match(cargo("test", check).stdout, /1 passed/);
  renameInput(local("consumer/examples/mapped_inventory/stock.rs"));
  const failed = cargo("test", check, 101);
  assert.match(failed.stdout, /inventory_is_mapped_without_constructing_the_application \.\.\. FAILED/);
  assert.match(failed.stdout, /"part": String\("string"\)/);
  console.log("Both mappers detected the changed reservation argument.");
}

try {
  for (const path of ["fixtures/application-operations", "fixtures/host-semantics"]) {
    cpSync(source(path), local(path), { recursive: true });
  }
  mkdirSync(local(agent), { recursive: true });
  installNode();
  installRust();
  const results = run(process.execPath, ["--test", "--test-reporter=tap", ...tests]).stdout;
  assert.match(results, /^# skipped 0$/m);
  assert.equal(results.match(/^ok \d+ - paired inventory: /gm)?.length, 14);
  console.log(results);
  checkDrift();
} finally {
  rmSync(trial, { recursive: true, force: true });
}
