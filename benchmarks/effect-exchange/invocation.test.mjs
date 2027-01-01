import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { hrtime } from "node:process";
import test from "node:test";
import { worker } from "./run.mjs";

const configuration = { pairs: 64, warmup: 0, reverse: true };

test("host clocks bracket both stock observations and keep loop idle inside the wire", async t => {
  const { measureInvocations } = await import("./measure.mjs");
  const { Stock } = await import("../../consumer/javascript/agent/stock.mts");
  const durations = [], observe = Stock.prototype.observe;
  t.mock.method(Stock.prototype, "observe", function () {
    const start = hrtime.bigint();
    const value = observe.call(this);
    durations.push(Number(hrtime.bigint() - start));
    return value;
  });
  const result = await measureInvocations(worker, { ...configuration, hostPhases: true });
  // Reverse order starts v2 on reads, v1 on reservations. Both arms observe twice.
  for (const rows of [result.v2.read_stock, result.v1.read_stock, result.v1.reserve_stock, result.v2.reserve_stock]) {
    for (const { host, node, first, wire_ns, loop } of rows) {
      assert.equal(loop, undefined);
      const samples = durations.splice(0, 4);
      const index = first === "probe" ? 0 : 2;
      assert.ok(host, "missing per-call host timing");
      assert.ok(host.observe_before_ns >= samples[index] && host.observe_after_ns >= samples[index + 1]);
      assert.equal(host.observe_before_ns + host.capture_before_ns + host.prepare_ns, node.start_ns);
      assert.equal(host.observe_after_ns + host.capture_after_ns + host.verifier_ns + host.deliver_ns, node.verify_ns);
      assert.ok(Number.isSafeInteger(host.loop_idle_ns) && host.loop_idle_ns >= 0 && host.loop_idle_ns <= wire_ns);
    }
  }
  assert.equal(durations.length, 0);
});

test("delivery timing reuses the last chunk and reply write without reading thread CPU", async t => {
  const { measureInvocations } = await import("./measure.mjs");
  const { effectTail, summarize } = await import("./stats.mjs");
  const cpu = t.mock.method(process, "threadCpuUsage", () => assert.fail("unexpected CPU counter"));
  const probes = splitFrames(t);
  const config = { ...configuration, invocations: true, nodePhases: true, reportPhases: true,
    hostPhases: true, deliveryPhases: true };
  const data = await measureInvocations(worker, config);
  for (const [version, tasks] of Object.entries(data)) {
    for (const [task, rows] of Object.entries(tasks)) {
      const { writes, lines } = probes[version][task === "read_stock" ? 0 : 1];
      for (const [index, row] of rows.entries()) {
        assert.ok(!row.loop);
        assert.equal(row.request_ns?.length, row.effects.length);
        for (const [i, effect] of row.effects.entries()) {
          const reply = index * (row.effects.length + 1) + i + 1;
          assert.ok(row.request_ns[i] >= effect.node_ns && row.request_ns[i] <= effect.transit_ns);
          assert.ok(row.request_ns[i] <= Number(writes[reply] - lines[reply]));
        }
      }
      for (const { tail } of Object.values(effectTail(task, rows))) {
        assert.ok(Math.abs(tail.pipe_ns - tail.node_gap_ns - tail.delivery_ns) < 1e-6);
      }
    }
  }
  summarize(data, config);
  await assert.rejects(measureInvocations(worker, { ...config, loopPhases: true }));
  assert.equal(cpu.mock.callCount(), 0);
});

test("only call 64 partitions park around the worker's synchronous stdin end", async t => {
  const { measureInvocations } = await import("./measure.mjs");
  const children = channel("child_process");
  const probes = { v1: [], v2: [] };
  const capture = ({ process: child }) => child.once("spawn", () => {
    if (!child.spawnargs.includes("--bench-invocation")) return;
    const ends = [];
    probes[child.spawnargs.at(-1).split("=")[1]].push(ends);
    const end = child.stdin.end;
    child.stdin.end = function (...args) {
      const before = hrtime.bigint();
      const result = end.apply(this, args);
      ends.push(Number(hrtime.bigint() - before));
      return result;
    };
  });
  children.subscribe(capture);
  t.after(() => children.unsubscribe(capture));
  const result = await measureInvocations(worker, { ...configuration, rotationPhases: true });
  for (const [version, tasks] of Object.entries(result)) {
    for (const [index, rows] of Object.values(tasks).entries()) {
      assert.ok(rows.slice(0, 63).every(row => !Object.hasOwn(row, "rotation")));
      const { report, rotation } = rows[63];
      assert.ok(rotation, "missing rotation timing");
      assert.deepEqual(Object.keys(rotation), ["before_end_ns", "stdin_end_ns", "after_end_ns"]);
      assert.equal(Object.values(rotation).reduce((a, b) => a + b), report.park_ns);
      assert.equal(probes[version][index].length, 1);
      assert.ok(rotation.stdin_end_ns >= probes[version][index][0]);
    }
  }
});

function splitFrames(t) {
  const children = channel("child_process");
  const probes = { v1: [], v2: [] };
  const capture = ({ process: child }) => child.once("spawn", () => {
    if (!child.spawnargs.includes("--bench-invocation")) return;
    const writes = [], lines = [];
    probes[child.spawnargs.at(-1).split("=")[1]].push({ writes, lines });
    // The test subscribes before the benchmark. The inner write and the
    // event just before the final LF give an independent lower bound.
    const write = child.stdin.write;
    child.stdin.write = function (...args) {
      writes.push(hrtime.bigint());
      return write.apply(this, args);
    };
    const emit = child.stdout.emit;
    child.stdout.emit = function (event, ...args) {
      const [chunk] = args;
      if (event !== "data" || chunk.at(-1) !== 10) return emit.call(this, event, ...args);
      if (chunk.length > 1) emit.call(this, event, chunk.subarray(0, -1));
      lines.push(hrtime.bigint());
      return emit.call(this, event, chunk.subarray(-1));
    };
  });
  children.subscribe(capture);
  t.after(() => children.unsubscribe(capture));
  return probes;
}

test("invocation timing covers the start through the final report chunk for all 64 calls", async t => {
  const { measureInvocations } = await import("./measure.mjs");
  const probes = splitFrames(t);
  const result = await measureInvocations(worker, { ...configuration, hostPhases: true, loopPhases: true });
  for (const [v, version] of ["v1", "v2"].entries()) {
    assert.equal(probes[version].length, 2);
    for (const [index, task] of ["read_stock", "reserve_stock"].entries()) {
      const rows = result[version][task];
      const { writes, lines } = probes[version][index];
      const frames = index + 2;
      assert.equal(rows.length, 64);
      assert.equal(writes.length, 64 * frames);
      assert.equal(lines.length, 1 + 64 * frames); // The worker also sends ready once.
      for (const [i, row] of rows.entries()) {
        assert.equal(row.first, (i + index + v) % 2 ? "plain" : "probe");
        assert.equal(row.spawn, i === 0);
        assert.ok(!Object.hasOwn(row, "rotation"));
        assert.equal(row.compilation, v ? i ? "reused" : "compiled" : null);
        assert.equal(row.task.start, i + 1);
        assert.equal(row.effects.length, index + 1);
        assert.ok(row.effects.every((effect, j) => effect.start === i + 1 && effect.request === j + 1));
        const { start_decode_ns, start_handoff_ns, local_ns, report_handoff_ns } = row.task;
        assert.ok(row.effects.reduce((sum, effect) => sum + effect.exchange_ns, 0) <= local_ns);
        assert.ok(start_decode_ns + start_handoff_ns + local_ns + report_handoff_ns <= row.wire_ns);
        assert.ok(Number(lines[(i + 1) * frames] - writes[i * frames]) <= row.wire_ns);
        assert.ok(row.loop, "missing per-frame Node counters");
        assert.equal(row.loop.length, 2 * frames - 1);
        assert.equal(row.loop.reduce((n, point) => n + point.wall_ns, 0), row.wire_ns);
        assert.equal(row.loop.reduce((n, point) => n + point.idle_ns, 0), row.host.loop_idle_ns);
        for (let j = 0; j < frames; ++j) {
          const k = i * frames + j;
          const gap = row.loop[2 * j];
          // Ready is outside the clock. Each gap ends on the chunk containing the LF.
          assert.ok(Number(lines[k + 1] - writes[k]) <= gap.wall_ns);
          if (j < frames - 1) {
            const service = row.loop[2 * j + 1];
            assert.ok(service.wall_ns >= row.effects[j].node_ns);
            assert.ok(service.wall_ns <= Number(writes[k + 1] - lines[k + 1]));
          }
        }
        assert.ok(row.loop.every(p => Number.isSafeInteger(p.cpu_us) && p.cpu_us >= 0));
        assert.ok(row.wire_ns <= row.probe_ns);
        assert.deepEqual(Object.keys(row.node ?? {}), ["plan_ns", "start_ns", "report_ns", "verify_ns"]);
        const intervals = Object.values(row.node);
        assert.ok(intervals.every(ns => Number.isSafeInteger(ns) && ns >= 0));
        assert.equal(row.wire_ns + intervals.reduce((a, b) => a + b), row.probe_ns);
        assert.deepEqual(Object.keys(row.report ?? {}), ["frame_ns", "envelope_decode_ns", "envelope_check_ns",
          "detach_ns", "retire_ns", "park_ns", "resume_ns", "report_decode_ns", "report_check_ns", "verification_setup_ns"]);
        const report = Object.values(row.report);
        assert.ok(report.every(ns => Number.isSafeInteger(ns) && ns >= 0));
        assert.equal(report.reduce((a, b) => a + b), row.node.report_ns);
      }
    }
  }
});

test("exchange-only timing preserves the original six-field rows", async () => {
  const { measure } = await import("./measure.mjs");
  const { summarize } = await import("./stats.mjs");
  const result = summarize(await measure(worker, configuration), configuration);
  assert.equal(result.v1.read_stock.pairs, 64);
  assert.equal(result.v2.reserve_stock.pairs, 64);
});
