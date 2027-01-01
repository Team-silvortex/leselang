import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";

test("the real worker returns the ordered inventory exchanges on retirement", async () => {
  const { measure } = await import("./measure.mjs");
  const executable = process.env.LESE_EXCHANGE_WORKER ? resolve(process.env.LESE_EXCHANGE_WORKER) : (await import("./run.mjs")).worker;
  const samples = await measure(executable, { pairs: 64, warmup: 0, reverse: false, dispatchPhases: true });
  for (const [i, version] of ["v1", "v2"].entries()) {
    for (const [j, task] of ["read_stock", "reserve_stock"].entries()) {
      const pairs = samples[version][task];
      assert.equal(pairs.length, 64);
      for (const [index, pair] of pairs.entries()) {
        assert.equal(pair.first, (index + i + j) % 2 ? "probe" : "plain");
        assert.equal(pair.spawn, index === 0);
        assert.equal(pair.compilation, version === "v1" ? null : index === 0 ? "compiled" : "reused");
        assert.ok(pair.plain_ns > 0 && pair.probe_ns > 0);
        assert.equal(pair.effects.length, j + 1);
        assert.equal(pair.before_callback_ns?.length, pair.effects.length);
        assert.ok(!Object.hasOwn(pair, "return_ns"));
        for (const [k, effect] of pair.effects.entries()) {
          assert.equal(effect.start, index + 1);
          assert.equal(effect.request, k + 1);
          assert.ok(effect.exchange_ns >= effect.transit_ns && effect.transit_ns >= effect.node_ns);
          const before = pair.before_callback_ns[k];
          assert.ok(Number.isSafeInteger(before) && before >= 0);
          assert.ok(effect.handler_ns >= before + effect.application_ns);
        }
      }
    }
  }
});

test("resume marks split every stream interval on a real worker through slot 64", async () => {
  const { measure, measureInvocations } = await import("./measure.mjs");
  const executable = process.env.LESE_EXCHANGE_WORKER ? resolve(process.env.LESE_EXCHANGE_WORKER) : (await import("./run.mjs")).worker;
  const config = { pairs: 64, warmup: 0, reverse: false, dispatchPhases: true, returnPhases: true, resumePhases: true };
  const raw = await measure(executable, config);
  for (const rows of Object.values(raw).flatMap(t => Object.values(t))) {
    assert.equal(rows.length, 64);
    for (const row of rows) {
      assert.equal(row.resume_ns?.length, row.effects.length);
      for (const [i, parts] of row.resume_ns.entries()) {
        assert.deepEqual(Object.keys(parts), ["record_ns", "stream_exit_ns", "tick_ns", "between_ns", "job_to_grant_ns"]);
        assert.ok(Object.values(parts).every(n => Number.isSafeInteger(n) && n >= 0));
        assert.equal(Object.values(parts).reduce((a, b) => a + b), row.return_ns[i].stream_to_grant_ns);
      }
    }
  }
  await assert.rejects(measure(executable, { ...config, returnPhases: false }));
  await assert.rejects(measureInvocations(executable, config));
});

test("return clocks partition every stock reply up to encoding, including slot 64", async () => {
  const { measure, measureInvocations } = await import("./measure.mjs");
  const executable = process.env.LESE_EXCHANGE_WORKER ? resolve(process.env.LESE_EXCHANGE_WORKER) : (await import("./run.mjs")).worker;
  const config = { pairs: 64, warmup: 0, reverse: true, dispatchPhases: true, returnPhases: true };
  const raw = await measure(executable, config);
  for (const tasks of Object.values(raw)) {
    for (const rows of Object.values(tasks)) {
      assert.equal(rows.length, 64);
      for (const row of rows) {
        assert.equal(row.return_ns?.length, row.effects.length);
        assert.ok(!Object.hasOwn(row, "resume_ns"));
        for (const [i, sample] of row.effects.entries()) {
          const parts = row.return_ns[i];
          assert.deepEqual(Object.keys(parts),
            ["to_result_grant_ns", "grant_to_stream_ns", "stream_to_grant_ns", "grant_to_encode_ns"]);
          assert.ok(Object.values(parts).every(n => Number.isSafeInteger(n) && n >= 0));
          assert.equal(Object.values(parts).reduce((x, y) => x + y),
            sample.handler_ns - sample.application_ns - row.before_callback_ns[i]);
        }
      }
    }
  }
  await assert.rejects(measure(executable, { ...config, dispatchPhases: false }));
  await assert.rejects(measureInvocations(executable, config));
});
