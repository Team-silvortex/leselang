import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { hrtime } from "node:process";
import test from "node:test";
import { worker } from "./run.mjs";

const configuration = { pairs: 64, warmup: 0, reverse: true };

test("invocation timing covers the start through the final report chunk for all 64 calls", async t => {
  const { measureInvocations } = await import("./measure.mjs");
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
  const result = await measureInvocations(worker, configuration);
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
        assert.equal(row.compilation, v ? i ? "reused" : "compiled" : null);
        assert.equal(row.task.start, i + 1);
        assert.equal(row.effects.length, index + 1);
        assert.ok(row.effects.every((effect, j) => effect.start === i + 1 && effect.request === j + 1));
        const { start_decode_ns, start_handoff_ns, local_ns, report_handoff_ns } = row.task;
        assert.ok(row.effects.reduce((sum, effect) => sum + effect.exchange_ns, 0) <= local_ns);
        assert.ok(start_decode_ns + start_handoff_ns + local_ns + report_handoff_ns <= row.wire_ns);
        assert.ok(Number(lines[(i + 1) * frames] - writes[i * frames]) <= row.wire_ns);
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
