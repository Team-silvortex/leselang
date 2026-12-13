import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";

test("the real worker returns the ordered inventory exchanges on retirement", async () => {
  const { measure } = await import("./measure.mjs");
  const executable = process.env.LESE_EXCHANGE_WORKER ? resolve(process.env.LESE_EXCHANGE_WORKER) : (await import("./run.mjs")).worker;
  const samples = await measure(executable, { pairs: 64, warmup: 0, reverse: false });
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
        for (const [k, effect] of pair.effects.entries()) {
          assert.equal(effect.start, index + 1);
          assert.equal(effect.request, k + 1);
          assert.ok(effect.exchange_ns >= effect.transit_ns && effect.transit_ns >= effect.node_ns);
          assert.ok(effect.handler_ns >= effect.application_ns);
        }
      }
    }
  }
});
