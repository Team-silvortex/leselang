import assert from "node:assert/strict";
import { distribution } from "../registered-gui-stats.mjs";

const fields = ["start", "request", "exchange_ns", "encode_ns", "decode_ns", "outbound_ns", "transit_ns",
  "inbound_ns", "node_ns", "node_decode_ns", "node_encode_ns", "handler_ns", "application_ns"];

// Subtract elapsed durations only. The two processes have unrelated clock origins.
export function phases(sample) {
  assert.equal(Object.keys(sample).length, fields.length);
  for (const key of fields) assert.ok(Number.isSafeInteger(sample[key]) && sample[key] >= 0, key);
  const { start, request, exchange_ns, encode_ns, decode_ns, outbound_ns, transit_ns, inbound_ns,
    node_ns, node_decode_ns, node_encode_ns, handler_ns, application_ns } = sample;
  assert.ok(start >= 1 && start <= 64 && request >= 1 && request <= 2 && exchange_ns > 0);
  const pipe_ns = transit_ns - node_ns;
  const dispatch_ns = handler_ns - application_ns;
  const worker_other_ns = exchange_ns - encode_ns - decode_ns - outbound_ns - transit_ns - inbound_ns;
  const node_other_ns = node_ns - node_decode_ns - node_encode_ns - handler_ns;
  assert.ok([pipe_ns, dispatch_ns, worker_other_ns, node_other_ns].every(n => n >= 0),
    "overlapping or mismatched exchange samples");
  return {
    json_ns: encode_ns + decode_ns + node_decode_ns + node_encode_ns,
    ipc_ns: outbound_ns + pipe_ns + inbound_ns, handler_ns, other_ns: worker_other_ns + node_other_ns,
    worker_encode_ns: encode_ns, worker_decode_ns: decode_ns, node_decode_ns, node_encode_ns,
    outbound_ns, inbound_ns, pipe_ns, application_ns, dispatch_ns, worker_other_ns, node_other_ns, exchange_ns,
  };
}

const tasks = { read_stock: ["stock.available"], reserve_stock: ["stock.reserve", "stock.remaining"] };
function sum(samples, key) {
  const total = samples.reduce((n, item) => n + item[key], 0);
  assert.ok(Number.isSafeInteger(total));
  return total;
}

function breakdown(samples) {
  const elapsed = sum(samples, "exchange_ns");
  return Object.fromEntries(Object.keys(samples[0]).map(key => {
    const total_ns = sum(samples, key);
    return [key, { ...distribution(samples.map(s => s[key])), total_ns, share_pct: 100 * total_ns / elapsed }];
  }));
}

// Combine the exchanges from each invocation before taking percentiles.
export function summarizeTask(task, rows) {
  const operations = tasks[task];
  const matrix = rows.map(row => {
    assert.equal(row.effects.length, operations.length);
    const effects = row.effects.map(phases);
    assert.ok(sum(effects, "exchange_ns") <= row.probe_ns);
    return effects;
  });
  const totals = matrix.map(effects =>
    Object.fromEntries(Object.keys(effects[0]).map(key => [key, sum(effects, key)])));
  return {
    pairs: rows.length, launches: rows.filter(row => row.spawn).length,
    plain_ns: distribution(rows.map(r => r.plain_ns)), probe_ns: distribution(rows.map(r => r.probe_ns)),
    paired_change_pct: distribution(rows.map(r => 100 * (r.probe_ns - r.plain_ns) / r.plain_ns)).p50,
    exchange: breakdown(totals),
    by_operation: Object.fromEntries(operations.map((name, i) => [name, breakdown(matrix.map(row => row[i]))])),
  };
}

export function summarize(raw, { pairs, warmup, reverse }) {
  assert.ok([pairs, warmup].every(n => Number.isSafeInteger(n) && n >= 0 && n % 64 === 0) && pairs > 0);
  assert.equal(typeof reverse, "boolean");
  const results = { v1: {}, v2: {} };
  assert.deepEqual(Object.keys(raw), Object.keys(results));
  for (const [v, version] of Object.keys(results).entries()) {
    assert.deepEqual(Object.keys(raw[version]), Object.keys(tasks));
    for (const [t, task] of Object.keys(tasks).entries()) {
      const rows = raw[version][task];
      assert.equal(rows.length, pairs);
      for (const [i, row] of rows.entries()) {
        assert.equal(Object.keys(row).length, 6);
        assert.equal(row.first, (i + v + t + Number(reverse)) % 2 ? "probe" : "plain");
        assert.equal(row.spawn, i % 64 === 0);
        assert.equal(row.compilation, v ? row.spawn ? "compiled" : "reused" : null);
        assert.ok([row.probe_ns, row.plain_ns].every(n => Number.isSafeInteger(n) && n > 0));
        for (const [j, sample] of row.effects.entries()) {
          assert.equal(sample.start, i % 64 + 1);
          assert.equal(sample.request, j + 1);
        }
      }
      results[version][task] = summarizeTask(task, rows);
    }
  }
  return results;
}
