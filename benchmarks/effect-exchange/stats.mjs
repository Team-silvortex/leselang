import assert from "node:assert/strict";
import { distribution } from "../registered-gui-stats.mjs";

const fields = ["start", "request", "exchange_ns", "encode_ns", "decode_ns", "outbound_ns", "transit_ns",
  "inbound_ns", "node_ns", "node_decode_ns", "node_encode_ns", "handler_ns", "application_ns"];

// Ordered intervals from the last stdout chunk to the second application observation.
export const reportFields = ["frame_ns", "envelope_decode_ns", "envelope_check_ns", "detach_ns",
  "retire_ns", "park_ns", "resume_ns", "report_decode_ns", "report_check_ns", "verification_setup_ns"];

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

function exchanges(task, rows) {
  return rows.map(row => {
    assert.equal(row.effects.length, tasks[task].length);
    const effects = row.effects.map((effect, i) => {
      assert.equal(effect.request, i + 1);
      assert.equal(effect.start, row.effects[0].start);
      return phases(effect);
    });
    assert.ok(sum(effects, "exchange_ns") <= row.probe_ns);
    return effects;
  });
}

// Keep old archives intact. Rank each operation independently, even when
// two requests belong to the same invocation.
export function effectTail(task, rows) {
  const matrix = exchanges(task, rows).filter((_, i) => ordinaryStart(rows[i].effects[0].start));
  return Object.fromEntries(tasks[task].map((name, i) => {
    const calls = matrix.map(row => {
      const { exchange_ns, outbound_ns, inbound_ns, pipe_ns, json_ns, handler_ns, other_ns } = row[i];
      const handoff_ns = outbound_ns + inbound_ns;
      assert.equal(handoff_ns + pipe_ns + json_ns + handler_ns + other_ns, exchange_ns);
      return { exchange_ns, handoff_ns, outbound_ns, inbound_ns, pipe_ns, json_ns, handler_ns, other_ns };
    });
    return [name, rankedBands(calls, "exchange_ns")];
  }));
}

// Combine the exchanges from each invocation before taking percentiles.
export function summarizeTask(task, rows) {
  const operations = tasks[task];
  const matrix = exchanges(task, rows);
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

// Non-overlapping detail inside park_ns. Keep it out of the additive
// invocation breakdown. Call 62 has the same arm order as call 64.
export function rotationStats(rows) {
  assert.ok(rows.length > 0 && rows.length % 64 === 0);
  const fields = ["before_end_ns", "stdin_end_ns", "after_end_ns"];
  const samples = [];
  for (let i = 63; i < rows.length; i += 64) {
    const { rotation, report, first } = rows[i];
    const reference = rows[i - 2];
    assert.equal(first, reference.first);
    assert.deepEqual(Object.keys(rotation), fields);
    assert.ok(fields.every(k => Number.isSafeInteger(rotation[k]) && rotation[k] >= 0));
    assert.equal(fields.reduce((n, key) => n + rotation[key], 0), report.park_ns, "incomplete rotation timing");
    samples.push({ ...rotation, park_ns: report.park_ns, extra_park_ns: report.park_ns - reference.report.park_ns });
  }
  return { calls: samples.length, ...Object.fromEntries(Object.keys(samples[0]).map(key =>
    [key, distribution(samples.map(s => s[key]))])) };
}

export function summarize(raw, { pairs, warmup, reverse, invocations = false, nodePhases = false,
  reportPhases = false, rotationPhases = false, hostPhases = false, loopPhases = false }) {
  assert.equal(typeof invocations, "boolean");
  assert.ok(typeof nodePhases === "boolean" && (!nodePhases || invocations));
  assert.ok(typeof reportPhases === "boolean" && (!reportPhases || nodePhases));
  assert.ok(typeof rotationPhases === "boolean" && (!rotationPhases || reportPhases));
  assert.ok(typeof hostPhases === "boolean" && (!hostPhases || reportPhases));
  assert.ok(typeof loopPhases === "boolean" && (!loopPhases || hostPhases));
  const fieldCount = (invocations ? 8 : 6) + Number(nodePhases) + Number(reportPhases) + Number(hostPhases)
    + Number(loopPhases);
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
        const rotating = rotationPhases && i % 64 === 63;
        assert.equal(Object.hasOwn(row, "rotation"), rotating);
        assert.equal(Object.keys(row).length, fieldCount + Number(rotating));
        assert.equal(row.node !== undefined, nodePhases);
        assert.equal(row.report !== undefined, reportPhases);
        assert.equal(Object.hasOwn(row, "host"), hostPhases);
        assert.equal(Object.hasOwn(row, "loop"), loopPhases);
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
      if (invocations) results[version][task].warm = warmTail(rows);
      if (rotationPhases) results[version][task].rotation = rotationStats(rows);
      if (hostPhases) results[version][task].steady = steadyTail(rows);
      if (loopPhases) results[version][task].loop = loopTail(task, rows);
    }
  }
  return results;
}

// Both process clocks supply elapsed intervals only. The outer envelope
// encloses all Effects, so subtract them once before attributing local work.
export function invocationPhases({ probe_ns, wire_ns, task, effects, node, report }) {
  const { start, start_decode_ns, start_handoff_ns, local_ns, report_handoff_ns } = task;
  assert.equal(Object.keys(task).length, 5);
  assert.ok([probe_ns, wire_ns, start_decode_ns, start_handoff_ns, local_ns, report_handoff_ns]
    .every(ns => Number.isSafeInteger(ns) && ns >= 0));
  assert.ok(effects.length > 0 && effects.every((e, i) => e.start === start && e.request === i + 1));
  const values = effects.map(phases);
  const outbound_ns = sum(values, "outbound_ns"), inbound_ns = sum(values, "inbound_ns");
  const effect_pipe_ns = sum(values, "pipe_ns"), exchange = sum(values, "exchange_ns");
  const parts = { start_handoff_ns, outbound_ns, inbound_ns, report_handoff_ns,
    envelope_pipe_ns: wire_ns - start_decode_ns - start_handoff_ns - local_ns - report_handoff_ns,
    effect_pipe_ns, start_decode_ns, local_work_ns: local_ns - exchange,
    effect_work_ns: exchange - outbound_ns - inbound_ns - effect_pipe_ns };
  if (node === undefined) {
    assert.equal(report, undefined);
    // Earlier archives captured only the combined duration outside the wire.
    parts.outside_wire_ns = probe_ns - wire_ns;
  } else {
    assert.equal(Object.keys(node).length, 4);
    for (const key of ["plan_ns", "start_ns", "verify_ns"]) parts[key] = node[key];
    if (report === undefined) parts.report_ns = node.report_ns;
    else {
      assert.equal(Object.keys(report).length, reportFields.length);
      for (const key of reportFields) parts[key] = report[key];
      assert.equal(reportFields.reduce((sum, key) => sum + report[key], 0), node.report_ns,
        "incomplete report timing");
    }
  }
  const intervals = Object.values(parts);
  assert.ok(intervals.every(ns => Number.isSafeInteger(ns) && ns >= 0), "overlapping invocation clocks");
  assert.equal(intervals.reduce((a, b) => a + b), probe_ns, "incomplete invocation timing");
  return parts;
}

export function warmTail(rows) {
  const split = rows[0]?.node !== undefined;
  const detailed = rows[0]?.report !== undefined;
  const ordered = rows.map(row => {
    assert.equal(row.node !== undefined, split, "mixed invocation samples");
    assert.equal(row.report !== undefined, detailed, "mixed report samples");
    const p = invocationPhases(row);
    if (detailed) p.report_ns = row.node.report_ns;
    if (split) {
      p.pre_start_ns = p.plan_ns + p.start_ns;
      p.post_report_ns = p.report_ns + p.verify_ns;
    }
    return { ...p, total_ns: row.probe_ns, pipe_ns: p.effect_pipe_ns + p.envelope_pipe_ns,
      handoff_ns: p.start_handoff_ns + p.outbound_ns + p.inbound_ns + p.report_handoff_ns };
  }).filter((_, i) => !rows[i].spawn);
  return rankedBands(ordered);
}

function ordinaryStart(start) {
  return start >= 3 && start < 64;
}

// Derived at replay time so the report clocks in older archives still work.
export function reportTail(rows) {
  const calls = rows.filter(row => ordinaryStart(row.task.start)).map(row => {
    const { envelope_decode_ns, report_decode_ns, envelope_check_ns, report_check_ns,
      verification_setup_ns } = invocationPhases(row);
    const strict_decode_ns = envelope_decode_ns + report_decode_ns;
    const report_checks_ns = envelope_check_ns + report_check_ns;
    const { report_ns } = row.node;
    const report_other_ns = report_ns - strict_decode_ns - report_checks_ns - verification_setup_ns;
    assert.ok(report_other_ns >= 0, "missing or overlapping report clocks");
    return { total_ns: row.probe_ns, report_ns, envelope_decode_ns, report_decode_ns, strict_decode_ns,
      report_checks_ns, verification_setup_ns, report_other_ns };
  });
  return rankedBands(calls);
}

// Validate every row, including launches and rotations. The Node idle
// counter overlaps worker work and transit and never enters the sum.
export function steadyTail(rows) {
  const calls = rows.map(row => {
    const { host, node, wire_ns, probe_ns } = row;
    const p = invocationPhases(row);
    const { observe_before_ns, capture_before_ns, prepare_ns, observe_after_ns,
      capture_after_ns, verifier_ns, deliver_ns, loop_idle_ns } = host;
    assert.equal(Object.keys(host).length, 8);
    assert.ok([observe_before_ns, capture_before_ns, prepare_ns, observe_after_ns,
      capture_after_ns, verifier_ns, deliver_ns, loop_idle_ns].every(n => Number.isSafeInteger(n) && n >= 0));
    assert.equal(observe_before_ns + capture_before_ns + prepare_ns, node.start_ns);
    assert.equal(observe_after_ns + capture_after_ns + verifier_ns + deliver_ns, node.verify_ns);
    assert.ok(loop_idle_ns <= wire_ns);
    const node_ns = probe_ns - wire_ns;
    const handoff_ns = p.start_handoff_ns + p.outbound_ns + p.inbound_ns + p.report_handoff_ns;
    const pipe_ns = p.envelope_pipe_ns + p.effect_pipe_ns;
    const { start_decode_ns, local_work_ns, effect_work_ns } = p;
    assert.equal(node_ns + start_decode_ns + local_work_ns + effect_work_ns + handoff_ns + pipe_ns, probe_ns);
    return { total_ns: probe_ns, node_ns, start_decode_ns, local_work_ns, effect_work_ns, handoff_ns, pipe_ns,
      plan_ns: node.plan_ns, report_ns: node.report_ns, ...host };
  }).filter((_, i) => ordinaryStart(rows[i].task.start));
  return rankedBands(calls);
}

// Node's main thread sees alternating write-to-data and data-to-reply
// windows. These overlap worker time, so rank them separately.
export function loopTail(task, rows) {
  const labels = [];
  let previous = "start";
  for (const operation of tasks[task]) {
    labels.push(previous + " → " + operation, operation);
    previous = operation;
  }
  labels.push(previous + " → report");
  const windows = labels.map(() => []);
  for (const { loop, effects, host, wire_ns, task: call } of rows) {
    assert.ok(Array.isArray(loop) && loop.length === labels.length);
    for (const [i, point] of loop.entries()) {
      const { wall_ns, idle_ns, cpu_us } = point;
      assert.equal(Object.keys(point).length, 3);
      assert.ok([wall_ns, idle_ns, cpu_us].every(n => Number.isSafeInteger(n) && n >= 0));
      assert.ok(idle_ns <= wall_ns && Number.isSafeInteger(cpu_us * 1000));
      if (i % 2) assert.ok(wall_ns >= effects[(i - 1) / 2].node_ns);
      // CPU has microsecond granularity. Retain negative differences.
      const cpu_ns = cpu_us * 1000;
      const residual_ns = wall_ns - idle_ns - cpu_ns;
      if (ordinaryStart(call.start)) windows[i].push({ wall_ns, idle_ns, cpu_ns, residual_ns });
    }
    assert.equal(sum(loop, "wall_ns"), wire_ns);
    assert.equal(sum(loop, "idle_ns"), host.loop_idle_ns);
  }
  return Object.fromEntries(labels.map((name, i) => [name, rankedBands(windows[i], "wall_ns")]));
}

function rankedBands(ordered, rank = "total_ns") {
  ordered.sort((a, b) => a[rank] - b[rank]);
  const n = ordered.length;
  assert.ok(n >= 50);
  const columns = fn => Object.fromEntries(Object.keys(ordered[0]).map(key => [key, fn(key)]));
  // Average the same calls in every column. Summing marginal p95s would
  // combine delays that may never have happened during the same invocation.
  const band = q => {
    const sample = ordered.slice(Math.floor(n * (q - 1) / 100), Math.floor(n * (q + 1) / 100));
    return columns(key => sum(sample, key) / sample.length);
  };
  return { calls: n, durations: columns(key => distribution(ordered.map(row => row[key]))),
    middle: band(50), tail: band(95) };
}
