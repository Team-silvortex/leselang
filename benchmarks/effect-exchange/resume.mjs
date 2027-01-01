import assert from "node:assert/strict";
import { createHook, executionAsyncId, executionAsyncResource } from "node:async_hooks";
import { hrtime } from "node:process";

const now = hrtime.bigint;

// The benchmark drives one synchronous stock request at a time. Observe
// existing callbacks without putting another job in the microtask queue.
export function resumeClock() {
  const ticks = new WeakSet();
  let current, owner, tick, started;
  const hook = createHook({
    init(_id, type, _trigger, resource) {
      if (type === "TickObject") ticks.add(resource);
    },
    after(id) {
      if (!current) return;
      if (id === owner) current.exited = now();
      else if (id === tick) {
        current.tick += now() - started;
        tick = undefined;
      }
    },
    before(id) {
      if (current?.exited === undefined) return;
      const at = now();
      const resource = executionAsyncResource();
      if (tick !== undefined) current.unexpected = true;
      if (resource instanceof Promise) {
        current.job = at;
        current = undefined;
      } else if (ticks.has(resource)) {
        tick = id;
        started = at;
      } else current.unexpected = true;
    },
  }).enable();
  return {
    record(callback) {
      callback.recorded = now();
      callback.tick = 0n;
      owner = executionAsyncId();
      current = callback;
    },
    parts({ stream, recorded, exited, tick, job, replyGrant, unexpected }) {
      // Never throw from a hook. Validate after the verified call.
      assert.ok(!unexpected && stream <= recorded && recorded <= exited && exited <= job
        && job <= replyGrant && tick <= job - exited, "unexpected stock callback sequence");
      return { record_ns: Number(recorded - stream), stream_exit_ns: Number(exited - recorded),
        tick_ns: Number(tick), between_ns: Number(job - exited - tick), job_to_grant_ns: Number(replyGrant - job) };
    },
    close() { hook.disable(); },
  };
}
