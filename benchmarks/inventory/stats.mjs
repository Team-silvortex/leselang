import assert from "node:assert/strict";
import { distribution } from "../registered-gui-stats.mjs";

const shared = ["setup_ns", "discover_ns", "invoke_ns", "verify_ns", "compile_ns"];
const fields = {
  rust: shared,
  typescript: [...shared, "registry_ns", "registry_batch_ns", "worker_ns", "startup_ns", "spawn_call_ns", "shutdown_ns",
    "vm_local_ns", "exchange_ns", "handler_ns", "dispatch_ns", "probe_verify_ns"],
};

function check(host, times, keys = fields[host]) {
  for (const key of keys) {
    assert.ok(Number.isFinite(times[key]) && times[key] >= 0, host + ": invalid " + key);
  }
  assert.ok(times.setup_ns > 0 && times.invoke_ns > 0 && times.verify_ns <= times.invoke_ns);
  if (host === "typescript") {
    assert.ok(times.registry_ns <= times.setup_ns);
    assert.ok(times.spawn_call_ns <= times.startup_ns);
    const active = times.worker_ns - times.startup_ns - times.shutdown_ns;
    assert.ok(times.compile_ns + times.vm_local_ns + times.exchange_ns <= active);
    assert.ok(times.dispatch_ns <= times.handler_ns && times.handler_ns <= times.exchange_ns);
  }
}

function compare(rows, key, a = "manual", b = "generated") {
  const left = rows.map(r => r[a][key]);
  const right = rows.map(r => r[b][key]);
  const delta = right.map((ns, i) => ns - left[i]);
  return {
    [a]: distribution(left), [b]: distribution(right),
    paired_delta_ns: distribution(delta).p50,
    paired_change_pct: left.every(n => n > 0) ? distribution(delta.map((d, i) => 100 * d / left[i])).p50 : null,
    faster_pairs: delta.filter(d => d < 0).length,
  };
}

export function summarizeStartup(raw, pairs) {
  assert.ok(Number.isSafeInteger(pairs) && pairs >= 20 && pairs % 2 === 0);
  assert.equal(raw.length, 2 * pairs);
  const keys = fields.typescript.filter(key => key !== "registry_batch_ns");
  function timing(sample) {
    check("typescript", sample, keys);
    assert.ok(keys.every(k => Number.isSafeInteger(sample[k])));
    assert.ok(sample.spawn_call_ns > 0 && sample.worker_ns > 0);
    return { ...sample, ready_wait_ns: sample.startup_ns - sample.spawn_call_ns };
  }
  const result = {};
  for (const [index, task] of ["read_stock", "reserve_stock"].entries()) {
    const rows = Array.from({ length: pairs }, (_, i) => {
      const row = raw[2 * i + index];
      assert.equal(row.task, task);
      assert.equal(row.pair, i);
      assert.equal(row.first, (i + index) % 2 ? "after" : "before");
      return { before: timing(row.before), after: timing(row.after) };
    });
    result[task] = Object.fromEntries([...keys, "ready_wait_ns"].map(key => [key, compare(rows, key, "before", "after")]));
  }
  return result;
}

export function summarize(raw, pairs) {
  assert.ok(Number.isSafeInteger(pairs) && pairs >= 20 && pairs % 2 === 0);
  const result = {};
  for (const [host, keys] of Object.entries(fields)) {
    const build = raw.generation[host];
    assert.equal(build.length, pairs);
    assert.ok(build.every(n => Number.isSafeInteger(n) && n > 0));
    result[host] = { generation_ns: distribution(build) };
    assert.equal(raw[host].length, 2 * pairs);
    for (const [index, task] of ["read_stock", "reserve_stock"].entries()) {
      const rows = raw[host].filter(row => row.task === task);
      assert.equal(rows.length, pairs);
      for (const [i, row] of rows.entries()) {
        assert.equal(row.pair, i);
        assert.equal(row.first, (i + index) % 2 ? "generated" : "manual");
        check(host, row.manual);
        check(host, row.generated);
      }
      result[host][task] = Object.fromEntries(keys.map(key => [key, compare(rows, key)]));
    }
  }
  return result;
}
