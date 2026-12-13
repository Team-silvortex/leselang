import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { cpus, release } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, brotliDecompressSync } from "node:zlib";
import { root } from "../../scripts/consumer-observations.mjs";

export const sha = bytes => createHash("sha256").update(bytes).digest("hex");

const exec = (cmd, ...args) => execFileSync(cmd, args, { cwd: root, encoding: "utf8" }).trim();
const digest = path => sha(readFileSync(join(root, path)));
function tree(dir, suffix) {
  const paths = readdirSync(join(root, dir), { recursive: true }).filter(path => path.endsWith(suffix)).sort();
  assert.ok(paths.length);
  return sha(JSON.stringify(paths.map(p => [p.replaceAll("\\", "/"), digest(join(dir, p))])));
}

export function inventoryMetadata(worker, configuration, hashes, driver = "benchmarks/worker-reuse") {
  return {
    measured_utc: new Date().toISOString(),
    driver_checkout: exec("git", "rev-parse", "HEAD"),
    driver_checkout_dirty: Boolean(exec("git", "status", "--porcelain")),
    machine: { cpu: cpus()[0].model, arch: process.arch, platform: process.platform, kernel: release(),
      rustc: exec("rustc", "--version"), node: process.version },
    configuration,
    sha256: {
      worker: sha(readFileSync(worker)), ...(hashes ?? { sdk_js: tree("packages/javascript/dist", ".js") }),
      driver: tree(driver, ".mjs"), stats: digest("benchmarks/registered-gui-stats.mjs"),
      bindings: digest("consumer/javascript/agent/generated/bindings.mjs"),
      stock: digest("consumer/javascript/agent/stock.mts"), verifier: digest("consumer/javascript/agent/stock-tasks.mjs"),
      operations: digest("consumer/javascript/agent/operations.mjs"),
      cases: digest("fixtures/application-operations/direct-task-outcomes.json"),
      catalog: digest("fixtures/host-semantics/stock-tasks-v1.json"),
    },
  };
}

export function sampleArchive(suite, results) {
  function archive(raw, metadata) {
    const bytes = Buffer.from(JSON.stringify(raw) + "\n");
    const compressed = brotliCompressSync(bytes);
    const summary = {
      schema_version: 1, suite, ...metadata,
      samples_sha256: sha(bytes), archive_sha256: sha(compressed),
      results: results(raw, metadata.configuration),
    };
    return { summary, compressed };
  }

  function verify(summary, compressed) {
    assert.equal(summary.schema_version, 1);
    assert.equal(summary.suite, suite);
    assert.equal(sha(compressed), summary.archive_sha256);
    const bytes = brotliDecompressSync(compressed);
    assert.equal(sha(bytes), summary.samples_sha256);
    const raw = JSON.parse(bytes);
    assert.deepEqual(results(raw, summary.configuration), summary.results);
    return raw;
  }
  return { archive, verify };
}
