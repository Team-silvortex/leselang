import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hrtime } from "node:process";
import { root, runtimePaths } from "../../scripts/consumer-observations.mjs";
import { distribution } from "../registered-gui-stats.mjs";
import { inventoryMetadata, sampleArchive } from "./archive.mjs";

const tasks = ["read_stock", "reserve_stock"];
const columns = ["native_ns", "reason_ns", "propagation_ns", "split_ns",
  "listened_reason_ns", "listened_propagation_ns", "listened_ns"];

function summarize(raw, { calls, warmup, reverse }) {
  assert.ok(Number.isSafeInteger(calls) && calls > 0 && calls % 64 === 0);
  assert.ok(Number.isSafeInteger(warmup) && warmup >= 0 && warmup % 64 === 0);
  assert.equal(typeof reverse, "boolean");
  const results = { v1: {}, v2: {} };
  assert.deepEqual(Object.keys(raw), Object.keys(results));
  for (const version of Object.keys(results)) {
    assert.deepEqual(Object.keys(raw[version]), tasks);
    for (const [i, task] of tasks.entries()) {
      const rows = raw[version][task];
      assert.equal(rows.length, calls);
      for (const [j, row] of rows.entries()) {
        assert.equal(Object.keys(row).length, columns.length + 4);
        assert.equal(row.first, (j + Number(reverse)) % 3);
        assert.equal(row.launches, j % 64 ? 0 : 3);
        assert.equal(row.effects, i + 1);
        assert.equal(row.notifications, row.effects);
        assert.ok(columns.every(k => Number.isSafeInteger(row[k]) && row[k] >= 0));
        assert.equal(row.split_ns, row.reason_ns + row.propagation_ns);
        assert.equal(row.listened_ns, row.listened_reason_ns + row.listened_propagation_ns);
      }
      const warm = rows.filter(row => !row.launches);
      results[version][task] = { warm: warm.length,
        ...Object.fromEntries(columns.map(k => [k, distribution(warm.map(r => r[k]))])),
        listener_delta_ns: distribution(warm.map(r => r.listened_propagation_ns - r.propagation_ns)) };
    }
  }
  return results;
}

export const { archive, verify } = sampleArchive("abort-costs", summarize);

// Only the standalone benchmark process instruments abort(). The ordinary SDK,
// the installed package comparison and offline replay never install this hook.
async function measure(worker, { calls, warmup, reverse }) {
  const { inventoryHost } = await import("./measure.mjs");
  const raw = { v1: {}, v2: {} };
  const native = AbortController.prototype.abort;
  const now = hrtime.bigint;
  let active;
  function timed(...args) {
    // Recreate the historical retirement variants on the real signal graph.
    // The ordinary SDK now prepares a fresh AbortError before dispatch.
    if (!active || (args.length && !(args.length === 1 && args[0] instanceof DOMException
      && args[0].name === "AbortError" && args[0].message === "This operation was aborted"))) {
      return native.apply(this, args);
    }
    const sample = active;
    const start = now();
    let created;
    if (sample.arm === 0) {
      native.call(this);
    } else {
      const reason = new DOMException("This operation was aborted", "AbortError");
      created = now();
      native.call(this, reason);
    }
    const end = now();
    assert.equal(sample.reason, undefined, "more than one controller retired");
    sample.reason = this.signal.reason;
    sample.elapsed = Number(end - start);
    if (created !== undefined) {
      sample.creation = Number(created - start);
      sample.propagation = Number(end - created);
    }
  }
  function instrument(sdk) {
    return { ...sdk, bindOperations(target) {
      const registry = sdk.bindOperations(target);
      // A custom registry gets the actual action signal, even with generated methods.
      return { describe: registry.describe, dispatch(name, args, authority) {
        const sample = active;
        sample.signals.push(authority.signal);
        if (sample.arm === 2) authority.signal.addEventListener("abort", () => sample.notifications++, { once: true });
        return registry.dispatch(name, args, authority);
      } };
    } };
  }
  const children = channel("child_process");
  const launched = [];
  const capture = ({ process }) => launched.push(process);
  children.subscribe(capture);
  AbortController.prototype.abort = timed;
  try {
    for (const version of Object.keys(raw)) {
      for (const [index, id] of ["read", "reserve"].entries()) {
        const hosts = Array.from({ length: 3 }, () => inventoryHost(worker, id, version, instrument));
        const rows = raw[version][tasks[index]] = [];
        try {
          for (let j = -warmup; j < calls; j++) {
            const first = (j % 3 + 3 + Number(reverse)) % 3;
            const samples = [];
            for (let k = 0; k < 3; k++) {
              const arm = (first + (reverse ? 3 - k : k)) % 3;
              const sample = active = { arm, signals: [], notifications: 0 };
              await hosts[arm].invoke();
              active = undefined;
              assert.equal(launched.length, j % 64 ? 0 : k + 1);
              if (launched.length) assert.deepEqual(launched[k].spawnargs, [worker, "--serve-operations=" + version]);
              assert.equal(sample.signals.length, index + 1);
              assert.equal(sample.notifications, arm === 2 ? index + 1 : 0);
              assert.ok(sample.reason instanceof DOMException && sample.reason.name === "AbortError");
              assert.equal(sample.reason.message, "This operation was aborted");
              assert.ok(sample.signals.every(s => s.aborted && s.reason === sample.reason));
              samples[arm] = sample;
            }
            const [normal, split, listened] = samples;
            if (j >= 0) rows.push({ first, launches: launched.length, effects: split.signals.length, notifications: listened.notifications,
              native_ns: normal.elapsed, reason_ns: split.creation, propagation_ns: split.propagation,
              split_ns: split.elapsed, listened_reason_ns: listened.creation,
              listened_propagation_ns: listened.propagation, listened_ns: listened.elapsed });
            launched.length = 0;
          }
        } finally {
          active = undefined;
          for (const host of hosts) host.close();
        }
      }
    }
  } finally {
    AbortController.prototype.abort = native;
    children.unsubscribe(capture);
  }
  return raw;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  let dir;
  if (args.length === 2 && args[0] === "--verify") dir = args[1];
  else {
    assert.ok(!args.length || (args.length === 1 && args[0] === "--reverse"), "expected --reverse or --verify DIR");
    const { worker } = runtimePaths(true);
    const config = { calls: 1024, warmup: 128, reverse: args.length === 1 };
    const metadata = inventoryMetadata(worker, config);
    const { summary, compressed } = archive(await measure(worker, config), metadata);
    const parent = join(root, "target/benchmarks");
    mkdirSync(parent, { recursive: true });
    dir = mkdtempSync(join(parent, "abort-costs."));
    writeFileSync(join(dir, "samples.json.br"), compressed);
    writeFileSync(join(dir, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  }
  const summary = JSON.parse(readFileSync(join(dir, "summary.json")));
  verify(summary, readFileSync(join(dir, "samples.json.br")));
  console.log("Verified", dir);
  for (const [version, group] of Object.entries(summary.results)) {
    for (const [task, { warm, ...times }] of Object.entries(group)) {
      console.log(version, task, warm, "warm calls, p50 ns", Object.fromEntries(Object.entries(times).map(([k, d]) => [k, d.p50])));
    }
  }
}
