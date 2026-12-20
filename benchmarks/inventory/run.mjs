import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { root } from "../../scripts/consumer-observations.mjs";
import { inventoryMetadata, sampleArchive, sha } from "../worker-reuse/archive.mjs";
import { summarize, summarizeStartup } from "./stats.mjs";

export const { archive, verify } = sampleArchive("inventory-bindings", (raw, config) => summarize(raw, config.pairs));
const startupSuite = "inventory-worker-startup";
export const startup = sampleArchive(startupSuite, (raw, config) => summarizeStartup(raw, config.pairs));

function save({ summary, compressed }) {
  const parent = join(root, "target/benchmarks");
  mkdirSync(parent, { recursive: true });
  const dir = mkdtempSync(join(parent, summary.suite + "."));
  writeFileSync(join(dir, "samples.json.br"), compressed);
  writeFileSync(join(dir, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  verifyDirectory(dir);
  return summary.results;
}

function verifyDirectory(dir) {
  const summary = JSON.parse(readFileSync(join(dir, "summary.json"), "utf8"));
  const replay = summary.suite === startupSuite ? startup.verify : verify;
  replay(summary, readFileSync(join(dir, "samples.json.br")));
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
  const metadata = inventoryMetadata(worker, configuration, undefined, "benchmarks/inventory");
  metadata.machine.typescript = JSON.parse(read("packages/javascript/node_modules/typescript/package.json")).version;
  Object.assign(metadata.sha256, {
    rust: sha(readFileSync(rust)), rust_driver: tree("consumer/examples/inventory_bindings", ".rs"),
    macro_tests: sha(read("packages/rust/macros/src/tests.rs")),
  });
  const raw = {
    generation: await measureBuild(pairs, warmup),
    rust: JSON.parse(exec(rust, String(pairs), String(warmup), String(rust_batch))),
    typescript: await measureTypeScript(worker, pairs, warmup, registry_batch),
  };
  const results = save(archive(raw, metadata));
  for (const host of ["rust", "typescript"]) {
    for (const task of ["read_stock", "reserve_stock"]) {
      console.log(host, task, "invoke_ns", results[host][task].invoke_ns);
    }
  }
}

async function compareWorkers(before, after) {
  const workers = { before: resolve(before), after: resolve(after) };
  const configuration = { pairs: 256, warmup: 32 };
  const metadata = inventoryMetadata(workers.before, configuration, undefined, "benchmarks/inventory");
  const { worker: before_worker, ...shared } = metadata.sha256;
  metadata.sha256 = { before_worker, after_worker: sha(readFileSync(workers.after)), ...shared,
    archive: sha(read("benchmarks/worker-reuse/archive.mjs")) };
  const { measureStartup } = await import("./typescript.mjs");
  const raw = await measureStartup(workers, configuration.pairs, configuration.warmup);
  const results = save(startup.archive(raw, metadata));
  for (const [task, stats] of Object.entries(results)) {
    for (const field of ["invoke_ns", "spawn_call_ns", "ready_wait_ns", "exchange_ns", "shutdown_ns"]) {
      console.log(task, field, stats[field]);
    }
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (!args.length) await run();
  else if (args.length === 2 && args[0] === "--verify") verifyDirectory(args[1]);
  else if (args.length === 3 && args[0] === "--compare-workers") await compareWorkers(args[1], args[2]);
  else throw new Error("Usage: node benchmarks/inventory/run.mjs [--verify DIRECTORY | --compare-workers BEFORE AFTER]");
}
