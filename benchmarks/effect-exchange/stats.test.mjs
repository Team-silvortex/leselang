import assert from "node:assert/strict";
import test from "node:test";

function effect(request = 1) {
  return { start: 1, request, exchange_ns: 1000, encode_ns: 20, decode_ns: 30,
    outbound_ns: 100, transit_ns: 700, inbound_ns: 50, node_ns: 400, node_decode_ns: 50,
    node_encode_ns: 50, handler_ns: 250, application_ns: 20 };
}

test("each nanosecond belongs to one phase, including the nested application callback", async () => {
  const { phases } = await import("./stats.mjs");
  assert.deepEqual(phases(effect()), {
    json_ns: 150, ipc_ns: 450, handler_ns: 250, other_ns: 150,
    worker_encode_ns: 20, worker_decode_ns: 30, node_decode_ns: 50, node_encode_ns: 50,
    outbound_ns: 100, inbound_ns: 50, pipe_ns: 300,
    application_ns: 20, dispatch_ns: 230, worker_other_ns: 100, node_other_ns: 50,
    exchange_ns: 1000,
  });
  for (const change of [
    { exchange_ns: 899 }, { node_ns: 701 }, { handler_ns: 301 }, { application_ns: 251 },
    { decode_ns: -1 }, { encode_ns: 0.1 }, { request: 0 }, { start: 65 },
    { transit_ns: null }, { node_decode_ns: undefined }, { source: "unexpected" },
  ]) assert.throws(() => phases({ ...effect(), ...change }));
});

function fixture() {
  const raw = { v1: {}, v2: {} };
  for (const [v, version] of Object.keys(raw).entries()) {
    for (const [t, task] of ["read_stock", "reserve_stock"].entries()) {
      raw[version][task] = Array.from({ length: 64 }, (_, i) => ({
        first: (v + t + i) % 2 ? "probe" : "plain", spawn: i === 0,
        compilation: v ? i ? "reused" : "compiled" : null,
        plain_ns: 4000, probe_ns: 4200,
        effects: Array.from({ length: t + 1 }, (_, j) => ({ ...effect(j + 1), start: i + 1 })),
      }));
    }
  }
  // One long pipe stall changes the accumulated share while leaving the median intact.
  Object.assign(raw.v2.reserve_stock[0].effects[1], { exchange_ns: 2000, transit_ns: 1700 });
  return raw;
}

const configuration = { pairs: 64, warmup: 0, reverse: false };
test("sum both exchanges per task and weight shares by elapsed time", async () => {
  const { summarize } = await import("./stats.mjs");
  const { v2: { reserve_stock: result } } = summarize(fixture(), configuration);
  assert.equal(result.pairs, 64);
  assert.equal(result.launches, 1);
  assert.equal(result.paired_change_pct, 5);
  assert.equal(result.exchange.exchange_ns.p50, 2000);
  assert.equal(result.exchange.ipc_ns.share_pct, 100 * 58600 / 129000);
  assert.equal(result.by_operation["stock.remaining"].exchange_ns.total_ns, 65000);
  for (const change of [
    rows => rows.pop(), rows => rows[1].effects.reverse(), rows => rows[2].effects.pop(),
    rows => rows[2].effects[0].start--, rows => rows[2].probe_ns = 1999,
    rows => rows[3].compilation = "compiled", rows => rows[3].first = "plain",
    rows => rows[4].payload = "unexpected",
  ]) {
    const raw = fixture();
    change(raw.v2.reserve_stock);
    assert.throws(() => summarize(raw, configuration));
  }
});

test("offline verification recomputes phase shares and checks both digests", async () => {
  const { archive, verify } = await import("./run.mjs");
  const raw = fixture();
  const { summary, compressed } = archive(raw, { configuration });
  assert.equal(summary.suite, "effect-exchange");
  assert.deepEqual(verify(summary, compressed), raw);
  for (const key of ["samples_sha256", "archive_sha256"]) {
    assert.throws(() => verify({ ...summary, [key]: "invalid" }, compressed));
  }
  summary.results.v1.read_stock.exchange.json_ns.share_pct++;
  assert.throws(() => verify(summary, compressed));
});

function invocation() {
  return { probe_ns: 4200, wire_ns: 3900, effects: [effect(), effect(2)],
    task: { start: 1, start_decode_ns: 200, start_handoff_ns: 150, local_ns: 3100, report_handoff_ns: 50 } };
}

test("invocation accounts for both Effect transits, four handoff boundaries and work outside the wire", async () => {
  const { invocationPhases } = await import("./stats.mjs");
  const row = invocation();
  const parts = invocationPhases(row);
  assert.deepEqual(parts, { start_handoff_ns: 150, outbound_ns: 200, inbound_ns: 100, report_handoff_ns: 50,
    envelope_pipe_ns: 400, effect_pipe_ns: 600, start_decode_ns: 200, local_work_ns: 1100,
    effect_work_ns: 1100, outside_wire_ns: 300 });
  assert.equal(Object.values(parts).reduce((a, b) => a + b), row.probe_ns);
  for (const mutate of [
    r => r.wire_ns = 4201, r => r.wire_ns = 3499, r => r.task.local_ns = 1999,
    r => r.task.start_handoff_ns = -1, r => r.task.report_handoff_ns = 0.5,
    r => r.task.start++, r => r.task.report = "unexpected", r => delete r.task.start_decode_ns,
  ]) {
    const changed = invocation();
    mutate(changed);
    assert.throws(() => invocationPhases(changed));
  }
});

test("warm tail analysis ranks full calls and keeps the same rows for each phase", async () => {
  const { warmTail } = await import("./stats.mjs");
  const rows = Array.from({length: 100}, (_, i) => ({ ...invocation(), probe_ns: 4200 + i }));
  rows.unshift({ ...invocation(), spawn: true, probe_ns: 1_000_000 });
  // No unrelated upper-tail spike may enter the 94–96% band.
  rows[100].wire_ns += 100;
  rows.reverse();
  const stats = warmTail(rows);
  assert.equal(stats.calls, 100);
  assert.deepEqual(stats.durations.total_ns, { p50: 4249.5, p95: 4294 });
  assert.deepEqual(stats.durations.handoff_ns, { p50: 500, p95: 500 });
  assert.deepEqual(stats.durations.pipe_ns, { p50: 1000, p95: 1000 });
  assert.equal(stats.middle.total_ns, 4249.5);
  assert.equal(stats.tail.total_ns, 4294.5);
  assert.equal(stats.tail.envelope_pipe_ns, 400);
  assert.equal(stats.tail.outside_wire_ns - stats.middle.outside_wire_ns, 45);
});

function invocationFixture() {
  const raw = fixture();
  for (const version of Object.values(raw)) {
    for (const rows of Object.values(version)) {
      for (const [i, row] of rows.entries()) {
        row.task = { ...invocation().task, start: i + 1 };
        row.wire_ns = 3900;
      }
    }
  }
  return raw;
}

test("invocation archives check all starts including launches and recompute the warm bands", async () => {
  const { archive, verify } = await import("./run.mjs");
  const raw = invocationFixture();
  const metadata = { configuration: { ...configuration, invocations: true } };
  const { summary, compressed } = archive(raw, metadata);
  assert.deepEqual(verify(summary, compressed), raw);
  assert.equal(summary.results.v2.reserve_stock.warm.calls, 63);
  summary.results.v1.read_stock.warm.tail.start_handoff_ns++;
  assert.throws(() => verify(summary, compressed));
  for (const change of [r => r.wire_ns = 100, r => r.task.start++, r => r.raw = "unexpected"]) {
    const copy = structuredClone(raw);
    change(copy.v1.read_stock[0]);
    assert.throws(() => archive(copy, metadata));
  }
  assert.throws(() => archive(raw, { configuration }));
});

test("Node timings split both sides of the wire on the same ranked calls and reject mixed archives", async () => {
  const { archive, verify } = await import("./run.mjs");
  const { invocationPhases, warmTail, summarize } = await import("./stats.mjs");
  const raw = invocationFixture();
  for (const version of Object.values(raw)) {
    for (const rows of Object.values(version)) {
      for (const [i, row] of rows.entries()) {
        row.node = { plan_ns: 40, start_ns: 80 + i, report_ns: 110, verify_ns: 70 + i };
        row.probe_ns += i * 2;
      }
    }
  }
  const metadata = { configuration: { ...configuration, invocations: true, nodePhases: true } };
  const { summary, compressed } = archive(raw, metadata);
  assert.deepEqual(verify(summary, compressed), raw);
  const { middle, tail } = summary.results.v2.read_stock.warm;
  assert.equal(middle.pre_start_ns, 151.5);
  assert.equal(middle.post_report_ns, 211.5);
  assert.equal(tail.pre_start_ns, 180);
  assert.equal(tail.post_report_ns, 240);
  const rows = raw.v1.read_stock;
  const parts = invocationPhases(rows[0]);
  assert.equal(parts.plan_ns, 40);
  assert.equal(Object.values(parts).reduce((a, b) => a + b), rows[0].probe_ns);
  assert.throws(() => warmTail([...rows, invocation()]));
  assert.throws(() => warmTail([invocation(), ...rows]));
  assert.throws(() => summarize(raw, { ...configuration, invocations: true }));
  assert.throws(() => summarize(invocationFixture(), metadata.configuration));
  assert.throws(() => summarize(fixture(), { ...configuration, nodePhases: true }));
  for (const mutate of [
    r => r.node.start_ns++, r => r.node = null, r => r.node.raw = "secret",
    r => { r.node.plan_ns = -1; r.node.start_ns += 41; },
    r => { r.node.verify_ns -= 0.5; r.node.report_ns += 0.5; },
    r => { delete r.node.verify_ns; r.node.other_ns = 70; },
  ]) {
    const copy = structuredClone(raw);
    mutate(copy.v2.reserve_stock[0]);
    assert.throws(() => summarize(copy, metadata.configuration));
  }
});

test("report phases partition admission once and cannot be mixed with older Node rows", async () => {
  const { invocationPhases, summarize, warmTail } = await import("./stats.mjs");
  const { archive, verify } = await import("./run.mjs");
  const config = { ...configuration, invocations: true, nodePhases: true, reportPhases: true };
  const raw = invocationFixture();
  for (const version of Object.values(raw)) {
    for (const rows of Object.values(version)) {
      for (const [i, row] of rows.entries()) {
        row.node = { plan_ns: 40, start_ns: 80, report_ns: 110 + i, verify_ns: 70 };
        row.report = { frame_ns: 1, envelope_decode_ns: 12, envelope_check_ns: 4, detach_ns: 3,
          retire_ns: 40 + i, park_ns: 5, resume_ns: 10, report_decode_ns: 20, report_check_ns: 5, verification_setup_ns: 10 };
        row.probe_ns += i;
      }
    }
  }
  const { summary, compressed } = archive(raw, { configuration: config });
  assert.deepEqual(verify(summary, compressed), raw);
  const { middle, tail } = summary.results.v1.read_stock.warm;
  assert.equal(middle.report_ns, 141.5);
  assert.equal(tail.retire_ns, 100);
  assert.equal(tail.post_report_ns, 240);
  const rows = raw.v2.reserve_stock;
  const parts = invocationPhases(rows[0]);
  assert.equal(parts.report_decode_ns, 20);
  assert.equal(Object.values(parts).reduce((a, b) => a + b), rows[0].probe_ns);
  const { report, ...prior } = rows[0];
  assert.throws(() => warmTail([prior, ...rows]));
  assert.throws(() => warmTail([...rows, prior]));
  assert.throws(() => summarize(raw, { ...config, reportPhases: false }));
  assert.throws(() => summarize(invocationFixture(), { ...config, nodePhases: false }));
  for (const mutate of [
    r => delete r.report, r => r.report.retire_ns++, r => r.report.raw = "payload",
    r => { r.report.frame_ns = -1; r.report.retire_ns += 2; },
    r => { r.report.resume_ns -= 0.5; r.report.park_ns += 0.5; },
    r => { delete r.report.report_check_ns; r.report.unknown = 5; },
    r => { r.node.report_ns++; r.node.verify_ns--; },
  ]) {
    const copy = structuredClone(raw);
    mutate(copy.v2.reserve_stock[0]);
    assert.throws(() => summarize(copy, config));
  }
});

test("invocation clock is opt-in and cannot mix with exchange-only replay", async () => {
  const { spawnSync } = await import("node:child_process");
  const run = (...args) => spawnSync(process.execPath, ["benchmarks/effect-exchange/run.mjs", ...args],
    { encoding: "utf8" });
  assert.match(run("--invocations", "--verify").stderr, /--invocations.*--reverse/);
});
