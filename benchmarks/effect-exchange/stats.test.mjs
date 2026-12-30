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
test("rank each Effect by its own round trip and separate handoffs from pipe time", async () => {
  const { effectTail } = await import("./stats.mjs");
  const rows = fixture().v1.reserve_stock;
  for (const { effects: [reserve, remaining] } of rows) {
    const i = reserve.start - 3;
    if (i < 0 || i > 60) {
      // Launch, first reuse and retirement must not shift ordinary ranks.
      for (const sample of [reserve, remaining]) {
        sample.exchange_ns += 500;
        sample.transit_ns += 500;
      }
      continue;
    }
    // The two exchanges have opposite ranks and a constant total.
    reserve.exchange_ns += i;
    reserve.transit_ns += i;
    if (i < 7) {
      reserve.transit_ns -= 100;
      reserve.outbound_ns += 100;
    }
    remaining.exchange_ns += 60 - i;
    remaining.inbound_ns += 60 - i;
  }
  const result = effectTail("reserve_stock", rows);
  const first = result["stock.reserve"], second = result["stock.remaining"];
  for (const { calls, durations, middle, tail } of [first, second]) {
    assert.equal(calls, 61);
    assert.deepEqual(durations.exchange_ns, { p50: 1030, p95: 1057 });
    for (const band of [middle, tail]) {
      assert.equal(band.handoff_ns, band.outbound_ns + band.inbound_ns);
      assert.equal(band.exchange_ns, band.handoff_ns + band.pipe_ns + band.json_ns + band.handler_ns + band.other_ns);
    }
  }
  assert.equal(first.durations.outbound_ns.p95, 200);
  assert.equal(first.tail.outbound_ns, 100);
  assert.equal(first.tail.pipe_ns, 357);
  assert.equal(second.tail.pipe_ns, 300);
  assert.equal(second.tail.inbound_ns, 107);
  rows[1].effects.reverse();
  assert.throws(() => effectTail("reserve_stock", rows));
});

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

function reportFixture() {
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
  return raw;
}

function addHostClocks(raw) {
  for (const tasks of Object.values(raw)) {
    for (const rows of Object.values(tasks)) {
      for (const row of rows) {
        row.host = { observe_before_ns: 5, capture_before_ns: 30, prepare_ns: 45,
          observe_after_ns: 6, capture_after_ns: 20, verifier_ns: 10, deliver_ns: 34,
          loop_idle_ns: 1700 };
      }
    }
  }
}

function addLoopClocks(raw) {
  for (const tasks of Object.values(raw)) {
    for (const rows of Object.values(tasks)) {
      for (const [i, row] of rows.entries()) {
        const point = (wall_ns, idle_ns, cpu_us = 0) => ({ wall_ns, idle_ns, cpu_us });
        row.loop = [point(1000 + i, 700 + i), point(500, 0, 1)];
        if (row.effects.length === 2) row.loop.push(point(900, 500), point(500, 0));
        row.loop.push(point(row.effects.length === 2 ? 1000 - i : 2400 - i,
          row.effects.length === 2 ? 500 - i : 1000 - i));
      }
    }
  }
}

test("Node windows partition the wire and retain signed CPU rounding on each stage's own ranks", async () => {
  const { summarize } = await import("./stats.mjs");
  const raw = reportFixture();
  addHostClocks(raw);
  addLoopClocks(raw);
  const config = { ...configuration, invocations: true, nodePhases: true, reportPhases: true,
    hostPhases: true, loopPhases: true };
  const result = summarize(raw, config);
  assert.deepEqual(Object.keys(result.v1.read_stock.loop),
    ["start → stock.available", "stock.available", "stock.available → report"]);
  const windows = result.v2.reserve_stock.loop;
  assert.deepEqual(Object.keys(windows), ["start → stock.reserve", "stock.reserve",
    "stock.reserve → stock.remaining", "stock.remaining", "stock.remaining → report"]);
  const first = windows["start → stock.reserve"];
  assert.equal(first.calls, 61);
  assert.equal(first.durations.wall_ns.p95, 1059);
  assert.equal(first.tail.idle_ns - first.middle.idle_ns, first.tail.wall_ns - first.middle.wall_ns);
  assert.equal(windows["stock.remaining → report"].durations.wall_ns.p95, 995);
  assert.deepEqual(windows["stock.reserve"].middle, { wall_ns: 500, idle_ns: 0, cpu_ns: 1000, residual_ns: -500 });
  assert.throws(() => summarize(raw, { ...config, loopPhases: false }));
  assert.throws(() => summarize(raw, { ...config, hostPhases: false }));
  for (const breakSample of [
    row => delete row.loop, row => row.loop.pop(), row => ++row.loop[0].wall_ns,
    row => ++row.loop[0].idle_ns, row => row.loop[0].cpu_us = -1, row => row.loop[0].cpu_us = 0.5,
    row => row.loop[0].cpu_us = Number.MAX_SAFE_INTEGER, row => row.loop[0].text = "unexpected",
    row => { row.loop[1].wall_ns -= 101; row.loop[0].wall_ns += 101; },
    row => { row.loop[0].idle_ns += 400; row.loop[2].idle_ns -= 400; },
  ]) {
    const bad = structuredClone(raw);
    breakSample(bad.v1.reserve_stock[63]); // Check even excluded calls.
    assert.throws(() => summarize(bad, config));
  }
});

test("steady report costs group both strict decodes per call before ranking", async () => {
  const { reportTail } = await import("./stats.mjs");
  const rows = reportFixture().v1.read_stock;
  for (const [i, { report }] of rows.entries()) {
    // Complementary durations expose accidental addition of marginal p95s.
    report.envelope_decode_ns += i % 2 ? 8 : -8;
    report.report_decode_ns += i % 2 ? -8 : 8;
  }
  const { calls, durations, middle, tail } = reportTail(rows);
  assert.equal(calls, 61);
  assert.deepEqual(durations.strict_decode_ns, { p50: 32, p95: 32 });
  assert.equal(durations.envelope_decode_ns.p95 + durations.report_decode_ns.p95, 48);
  assert.deepEqual(durations.report_ns, { p50: 142, p95: 169 });
  for (const band of [middle, tail]) {
    assert.equal(band.report_ns, band.strict_decode_ns + band.report_checks_ns
      + band.verification_setup_ns + band.report_other_ns);
    assert.equal(band.report_checks_ns, 9);
    assert.equal(band.verification_setup_ns, 10);
  }
  rows[3].report.report_decode_ns++;
  assert.throws(() => reportTail(rows), /incomplete report timing/);
});

test("per-call bands exclude launch, first reuse and rotation and never add idle to transit", async () => {
  const { archive, verify } = await import("./run.mjs");
  const { summarize } = await import("./stats.mjs");
  const raw = reportFixture();
  const config = { ...configuration, invocations: true, nodePhases: true, reportPhases: true };
  const prior = archive(raw, { configuration: config });
  addHostClocks(raw);
  const metadata = { configuration: { ...config, hostPhases: true } };
  const { summary, compressed } = archive(raw, metadata);
  assert.deepEqual(verify(summary, compressed), raw);
  const { warm, steady } = summary.results.v1.reserve_stock;
  assert.deepEqual(warm, prior.summary.results.v1.reserve_stock.warm);
  assert.equal(steady.calls, 61);
  assert.deepEqual(steady.durations.total_ns, { p50: 4232, p95: 4259 });
  for (const band of [steady.middle, steady.tail]) {
    assert.equal(band.node_ns, band.plan_ns + band.observe_before_ns + band.capture_before_ns + band.prepare_ns
      + band.report_ns + band.observe_after_ns + band.capture_after_ns + band.verifier_ns + band.deliver_ns);
    assert.equal(band.node_ns + band.start_decode_ns + band.local_work_ns + band.effect_work_ns
      + band.handoff_ns + band.pipe_ns, band.total_ns);
    assert.equal(band.handoff_ns, 500);
    assert.equal(band.pipe_ns, 1000);
    assert.equal(band.loop_idle_ns, 1700);
  }
  steady.middle.node_ns++;
  assert.throws(() => verify(summary, compressed));
  assert.throws(() => summarize(raw, config));
  assert.throws(() => summarize(raw, { ...metadata.configuration, reportPhases: false }));
  for (const change of [
    r => delete r.host, r => r.host.raw = "unexpected", r => r.host.prepare_ns++, r => r.host.verifier_ns--,
    r => { r.host.deliver_ns = -1; r.host.verifier_ns += 35; },
    r => { r.host.observe_before_ns += 0.1; r.host.prepare_ns -= 0.1; },
    r => r.host.loop_idle_ns = -1, r => r.host.loop_idle_ns = r.wire_ns + 1,
    r => { delete r.host.loop_idle_ns; r.host.other_ns = 1; },
  ]) {
    const copy = structuredClone(raw);
    change(copy.v2.read_stock[0]);
    assert.throws(() => summarize(copy, metadata.configuration));
  }
});

test("rotation clocks verify only full lifetimes without counting park twice", async () => {
  const { archive, verify } = await import("./run.mjs");
  const config = { ...configuration, invocations: true, nodePhases: true, reportPhases: true };
  const raw = reportFixture();
  // Only call 62 is the same-order reference. Keep negative deltas too.
  for (const [task, change] of [["read_stock", -2], ["reserve_stock", 3]]) {
    const { report } = raw.v1[task][61];
    report.park_ns += change;
    report.retire_ns -= change;
  }
  const prior = archive(raw, { configuration: config });
  const metadata = { configuration: { ...config, rotationPhases: true } };
  for (const version of Object.values(raw)) {
    for (const rows of Object.values(version)) {
      rows[63].rotation = { before_end_ns: 1, stdin_end_ns: 3, after_end_ns: 1 };
    }
  }
  const { summary, compressed } = archive(raw, metadata);
  assert.deepEqual(verify(summary, compressed), raw);
  const result = summary.results.v1.read_stock;
  assert.deepEqual(result.warm, prior.summary.results.v1.read_stock.warm);
  assert.deepEqual(result.rotation, {
    calls: 1, before_end_ns: { p50: 1, p95: null }, stdin_end_ns: { p50: 3, p95: null },
    after_end_ns: { p50: 1, p95: null }, park_ns: { p50: 5, p95: null }, extra_park_ns: { p50: 2, p95: null },
  });
  assert.equal(summary.results.v1.reserve_stock.rotation.extra_park_ns.p50, -3);
  result.rotation.stdin_end_ns.p50++;
  assert.throws(() => verify(summary, compressed));
  assert.throws(() => archive(raw, { configuration: config }));
  assert.throws(() => archive(raw, { configuration: { ...metadata.configuration, reportPhases: false } }));
  for (const change of [
    rows => delete rows[63].rotation,
    rows => rows[62].rotation = rows[63].rotation,
    rows => rows[63].rotation.stdin_end_ns++,
    rows => rows[63].rotation.raw = "payload",
    rows => { rows[63].rotation.before_end_ns -= 2; rows[63].rotation.after_end_ns += 2; },
    rows => { rows[63].rotation.before_end_ns -= 0.5; rows[63].rotation.after_end_ns += 0.5; },
  ]) {
    const copy = structuredClone(raw);
    change(copy.v2.reserve_stock);
    assert.throws(() => archive(copy, metadata));
  }
});

test("report phases partition admission once and cannot be mixed with older Node rows", async () => {
  const { invocationPhases, summarize, warmTail } = await import("./stats.mjs");
  const { archive, verify } = await import("./run.mjs");
  const config = { ...configuration, invocations: true, nodePhases: true, reportPhases: true };
  const raw = reportFixture();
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

test("offline replay prints ordinary calls separately and rejects mixed host clocks", async t => {
  const { spawnSync } = await import("node:child_process");
  const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { archive } = await import("./run.mjs");
  const root = mkdtempSync(join(tmpdir(), "lese-host-clocks-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const raw = reportFixture();
  function save(name, hostPhases, loopPhases) {
    const dir = join(root, name);
    const config = { ...configuration, invocations: true, nodePhases: true, reportPhases: true, hostPhases, loopPhases };
    const { summary, compressed } = archive(raw, { configuration: config });
    mkdirSync(dir);
    writeFileSync(join(dir, "summary.json"), JSON.stringify(summary));
    writeFileSync(join(dir, "samples.json.br"), compressed);
    return dir;
  }
  const old = save("old");
  const effectsOnly = join(root, "effects");
  const { summary, compressed } = archive(fixture(), { configuration });
  mkdirSync(effectsOnly);
  writeFileSync(join(effectsOnly, "summary.json"), JSON.stringify(summary));
  writeFileSync(join(effectsOnly, "samples.json.br"), compressed);
  addHostClocks(raw);
  const current = save("current", true);
  const replay = (...dirs) => spawnSync(process.execPath, ["benchmarks/effect-exchange/run.mjs", "--verify", ...dirs],
    { encoding: "utf8" });
  const result = replay(current);
  assert.equal(result.status, 0, result.stderr);
  assert.ok(result.stdout.includes("loop_idle_ns"), "missing ordinary-call breakdown");
  for (const output of [result.stdout, replay(old).stdout]) {
    assert.ok(output.includes("strict_decode_ns"), "missing combined report decoding");
    assert.ok(output.includes("report_checks_ns"), "missing separate report validation");
  }
  for (const output of [result.stdout, replay(effectsOnly).stdout]) {
    for (const op of ["stock.available", "stock.reserve", "stock.remaining"]) {
      assert.ok(output.includes(op), "missing per-Effect timing for " + op);
    }
    for (const interval of ["outbound_ns", "inbound_ns", "handoff_ns", "pipe_ns"]) {
      assert.ok(output.includes(interval), "missing exchange interval " + interval);
    }
  }
  assert.match(replay(old, current).stderr, /mixed host timing modes/);
  addLoopClocks(raw);
  const loop = save("loop", true, true);
  const extra = replay(loop);
  assert.equal(extra.status, 0, extra.stderr);
  assert.match(extra.stdout, /stock.reserve → stock.remaining/, "missing inter-Effect window");
  assert.match(extra.stdout, /residual_ns/);
  assert.ok(!result.stdout.includes("residual_ns"));
  assert.match(replay(current, loop).stderr, /mixed loop timing modes/);
});
