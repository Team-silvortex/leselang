import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = new URL("../../", import.meta.url);
const stock = file => readFileSync(new URL("consumer/javascript/agent/" + file, root), "utf8");

export function readExpansion(stdout, pairs) {
  const rows = [...stdout.matchAll(/^INVENTORY_BUILD (.*)$/gm)];
  assert.equal(rows.length, 1, "expected one Rust inventory expansion report");
  const { samples, docs } = JSON.parse(rows[0][1]);
  assert.equal(samples.length, pairs);
  assert.ok(samples.every(ns => Number.isSafeInteger(ns) && ns > 0));
  assert.deepEqual(docs.INTERFACE_JSON, JSON.parse(stock("generated/interface.json")));
  assert.deepEqual(docs.CATALOG_JSON, JSON.parse(stock("generated/catalog.json")));
  return samples;
}

// Time each mapper in-process. Exclude compiler/process startup, file I/O
// and the independent comparisons with the shipped stock artifacts.
export async function measureBuild(pairs, warmup) {
  assert.ok(Number.isSafeInteger(pairs) && pairs > 0 && Number.isSafeInteger(warmup) && warmup >= 0);
  const stdout = execFileSync("cargo", ["test", "--release", "--offline", "--locked", "--target-dir", "target",
    "--manifest-path", "packages/rust/macros/Cargo.toml", "--lib", "--", "tests::measure_inventory_expansion",
    "--exact", "--ignored", "--nocapture"], {
    cwd: root, encoding: "utf8",
    env: { ...process.env, LESE_BENCH_PAIRS: String(pairs), LESE_BENCH_WARMUP: String(warmup),
      LESE_BENCH_SOURCE: fileURLToPath(new URL("consumer/examples/mapped_inventory/stock.rs", root)) },
  });
  const rust = readExpansion(stdout, pairs);
  const { generateInterface } = await import("../../packages/javascript/tools/generate-interface.mjs");
  const source = stock("stock.mts");
  const expected = Object.fromEntries(["bindings.mjs", "interface.json", "catalog.json"]
    .map(file => [file, stock("generated/" + file)]));
  const typescript = [];
  for (let i = -warmup; i < pairs; i++) {
    const start = process.hrtime.bigint();
    const artifacts = generateInterface(source);
    const elapsed = Number(process.hrtime.bigint() - start);
    assert.deepEqual(artifacts, expected);
    if (i >= 0) typescript.push(elapsed);
  }
  return { rust, typescript };
}
