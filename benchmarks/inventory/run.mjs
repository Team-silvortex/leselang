import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { cpus, release } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";
import { root } from "../../scripts/consumer-observations.mjs";
import { summarize } from "./stats.mjs";

const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const suite = "inventory-bindings";

export function archive(raw, metadata) {
  const data = Buffer.from(JSON.stringify(raw) + "\n");
  const compressed = brotliCompressSync(data);
  const summary = {
    schema_version: 1, suite, ...metadata,
    samples_sha256: sha(data), archive_sha256: sha(compressed),
    results: summarize(raw, metadata.configuration.pairs),
  };
  return { summary, compressed };
}

export function verify(summary, compressed) {
  assert.equal(summary.schema_version, 1);
  assert.equal(summary.suite, suite);
  assert.equal(sha(compressed), summary.archive_sha256);
  const bytes = brotliDecompressSync(compressed);
  assert.equal(sha(bytes), summary.samples_sha256);
  const raw = JSON.parse(bytes);
  assert.deepEqual(summarize(raw, summary.configuration.pairs), summary.results);
  return raw;
}

function verifyDirectory(dir) {
  const summary = JSON.parse(readFileSync(join(dir, "summary.json"), "utf8"));
  verify(summary, readFileSync(join(dir, "samples.json.br")));
  console.log("Verified paired timings and summary:", dir);
}

const exec = (cmd, ...args) => execFileSync(cmd, args, { cwd: root, encoding: "utf8" }).trim();
const read = path => readFileSync(join(root, path));
// Hash both file names and bytes. Omit maps and declarations that Node never loads.
function tree(dir, extension) {
  const files = readdirSync(join(root, dir), { recursive: true }).filter(p => p.endsWith(extension)).sort();
  assert.ok(files.length);
  return sha(JSON.stringify(files.map(p => [p.replaceAll("\\", "/"), sha(read(join(dir, p)))])));
}

async function run() {
  const { measureBuild } = await import("./build.mjs");
  const { measureTypeScript } = await import("./typescript.mjs");
  const configuration = { pairs: 100, warmup: 20, rust_batch: 100, registry_batch: 250 };
  const { pairs, warmup, rust_batch, registry_batch } = configuration;
  const suffix = process.platform === "win32" ? ".exe" : "";
  const rust = join(root, "target/release/examples/inventory_bindings" + suffix);
  const worker = join(root, "target/release/leselang-agent-worker" + suffix);
  const metadata = {
    measured_utc: new Date().toISOString(),
    driver_checkout: exec("git", "rev-parse", "HEAD"),
    driver_checkout_dirty: Boolean(exec("git", "status", "--porcelain")),
    machine: { cpu: cpus()[0].model, arch: process.arch, platform: process.platform, kernel: release(),
      rustc: exec("rustc", "--version"), node: process.version,
      typescript: JSON.parse(read("packages/javascript/node_modules/typescript/package.json")).version },
    configuration,
    sha256: {
      rust: sha(readFileSync(rust)), worker: sha(readFileSync(worker)), sdk_js: tree("packages/javascript/dist", ".js"),
      driver: tree("benchmarks/inventory", ".mjs"), rust_driver: tree("consumer/examples/inventory_bindings", ".rs"),
      macro_tests: sha(read("packages/rust/macros/src/tests.rs")),
      bindings: sha(read("consumer/javascript/agent/generated/bindings.mjs")),
      cases: sha(read("fixtures/application-operations/direct-task-outcomes.json")),
    },
  };
  const raw = {
    generation: await measureBuild(pairs, warmup),
    rust: JSON.parse(exec(rust, String(pairs), String(warmup), String(rust_batch))),
    typescript: await measureTypeScript(worker, pairs, warmup, registry_batch),
  };
  const { summary, compressed } = archive(raw, metadata);
  const parent = join(root, "target/benchmarks");
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, suite + "."));
  writeFileSync(join(dir, "samples.json.br"), compressed);
  writeFileSync(join(dir, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  verifyDirectory(dir);
  for (const host of ["rust", "typescript"]) {
    for (const task of ["read_stock", "reserve_stock"]) {
      console.log(host, task, "invoke_ns", summary.results[host][task].invoke_ns);
    }
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (!args.length) await run();
  else if (args.length === 2 && args[0] === "--verify") verifyDirectory(args[1]);
  else throw new Error("Usage: node benchmarks/inventory/run.mjs [--verify DIRECTORY]");
}
