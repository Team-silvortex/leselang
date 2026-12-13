import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { hrtime } from "node:process";
import { exchangeProbe } from "../../packages/javascript/dist/node/transport.js";
import { inventoryHost } from "../worker-reuse/measure.mjs";
import { reportFields } from "./stats.mjs";

const children = channel("child_process");
const now = hrtime.bigint;

function instrument(sdk, marks, callbacks, flag, observations) {
  return {
    ...sdk,
    createNodeTaskHost: options => sdk.createNodeTaskHost({
      ...options, args: [flag], [exchangeProbe]: marks,
      ...(observations && { observe() {
        observations.push(now());
        return options.observe();
      } }),
    }),
    bindOperations(target) {
      // Measure just the synchronous stock method within the generated handler.
      function wrap(method) {
        return (...args) => {
          const begin = now();
          const value = target[method](...args);
          const end = now();
          callbacks.push({ method, begin, end });
          return value;
        };
      }
      return sdk.bindOperations({ available: wrap("available"), reserve: wrap("reserve"), remaining: wrap("remaining") });
    },
  };
}

function nodeTimes(marks, callback, expected) {
  assert.equal(callback.method, expected);
  const { decode, decoded, dispatch, encode, encoded, write } = marks;
  const stamps = [decode, decoded, dispatch, callback.begin, callback.end, encode, encoded, write];
  assert.ok(stamps.every((at, i) => at > 0n && (!i || at >= stamps[i - 1])), "invalid Node interval");
  return {
    node_ns: Number(write - decode), node_decode_ns: Number(decoded - decode),
    node_encode_ns: Number(encoded - encode), handler_ns: Number(encode - dispatch),
    application_ns: Number(callback.end - callback.begin),
  };
}

// The first stdin write is the challenged start, followed by one reply
// per Effect. Capture entry to write, independent of asynchronous completion.
// The latest chunk before invoke resolves completes the report, even if
// the frame spans multiple chunks. No payload enters the timing sample.
function wireClock(child) {
  const writes = [];
  let received;
  const write = child.stdin.write;
  child.stdin.write = function (...args) {
    writes.push(now());
    return write.apply(this, args);
  };
  child.stdout.prependListener("data", () => { received = now(); });
  return (marks, { start, end }, observations) => {
    assert.equal(writes.length, marks.length + 1, "expected one start and one reply per Effect");
    for (const [i, mark] of marks.entries()) {
      assert.ok(writes[i] <= mark.decode && mark.write <= writes[i + 1], "misordered worker writes");
    }
    assert.ok(writes.at(-1) <= received, "report must follow the final reply");
    assert.equal(observations.length, 2);
    const [before, after] = observations;
    assert.ok(start <= before && before <= writes[0] && received <= after && after <= end,
      "observations must bracket the worker exchange");
    const stamps = [received, ...marks.report, after];
    assert.equal(stamps.length, reportFields.length + 1);
    assert.ok(stamps.every((at, i) => !i || at >= stamps[i - 1]), "misordered report clocks");
    const timing = {
      wire_ns: Number(received - writes[0]),
      report: Object.fromEntries(reportFields.map((key, i) => [key, Number(stamps[i + 1] - stamps[i])])),
      node: { plan_ns: Number(before - start), start_ns: Number(writes[0] - before),
        report_ns: Number(after - received), verify_ns: Number(end - after) },
    };
    writes.length = 0;
    observations.length = 0;
    received = undefined;
    return timing;
  };
}

// Capture both arms' output. Wait for child close even when the SDK has
// already retired the process at its 64th report. The Rust sample array is
// emitted only after the final report.
function observe(child) {
  const stdout = [], stderr = [];
  const peer = { child, stdout, stderr, closed: once(child, "close") };
  child.once("spawn", () => {
    if (child.spawnargs.includes("--bench-invocation")) peer.wire = wireClock(child);
    child.stdout.on("data", chunk => stdout.push(chunk));
    child.stderr.on("data", chunk => stderr.push(chunk));
  });
  return peer;
}

async function batch(executable, id, version, reverse, invocations) {
  const flag = invocations ? "--bench-invocation" : "--bench-exchange";
  const methods = id === "read" ? ["available"] : ["reserve", "remaining"];
  const rows = [], marks = [], callbacks = [], peers = {};
  if (invocations) marks.report = [];
  const observations = invocations ? [] : undefined;
  const bounds = invocations ? {} : undefined;
  const hosts = {
    plain: inventoryHost(executable, id, version),
    probe: inventoryHost(executable, id, version, sdk => instrument(sdk, marks, callbacks, flag, observations)),
  };
  const spawned = [];
  const capture = ({ process }) => spawned.push(observe(process));
  children.subscribe(capture);
  try {
    for (let i = 0; i < 64; i++) {
      const order = (i + reverse) % 2 ? ["probe", "plain"] : ["plain", "probe"];
      const row = { first: order[0], spawn: i === 0, compilation: null };
      for (const arm of order) {
        callbacks.length = 0;
        row[arm + "_ns"] = await hosts[arm].invoke(arm === "probe" ? bounds : undefined);
        assert.equal(spawned.length, Number(i === 0), "unexpected worker launch count");
        if (!i) peers[arm] = spawned.pop();
        const { child, stdout } = peers[arm];
        if (!i) assert.deepEqual(child.spawnargs, [executable, ...(arm === "probe" ? [flag] : []),
          "--serve-operations=" + version]);
        const terminal = JSON.parse(Buffer.concat(stdout).toString("utf8").split("\n").at(-2));
        stdout.length = 0;
        assert.equal(terminal.kind, "report");
        assert.equal(terminal.compilation, version === "v2" ? i ? "reused" : "compiled" : undefined);
        row.compilation = terminal.compilation ?? null;
        if (arm === "probe") {
          assert.equal(marks.length, methods.length);
          assert.equal(callbacks.length, methods.length);
          row.effects = methods.map((method, j) => nodeTimes(marks[j], callbacks[j], method));
          if (invocations) {
            Object.assign(row, peers.probe.wire(marks, bounds, observations));
            assert.ok(row.wire_ns > 0 && row.wire_ns <= row.probe_ns, "wire time outside invocation");
          }
        }
      }
      rows.push(row);
    }
  } finally {
    children.unsubscribe(capture);
    hosts.plain.close();
    hosts.probe.close();
    for (const peer of [...Object.values(peers), ...spawned]) assert.deepEqual(await peer.closed, [0, null]);
  }
  assert.equal(peers.plain.stderr.length, 0);
  const line = Buffer.concat(peers.probe.stderr).toString("utf8");
  assert.match(line, invocations ? /^LESE_INVOCATION \{.*\}\r?\n$/ : /^LESE_EXCHANGE \[.*\]\r?\n$/);
  const payload = JSON.parse(line.slice(line.indexOf(" ") + 1));
  const samples = invocations ? payload.effects : payload;
  if (invocations) assert.equal(payload.tasks.length, rows.length);
  assert.equal(samples.length, rows.length * methods.length);
  for (const [i, row] of rows.entries()) {
    if (invocations) {
      row.task = payload.tasks[i];
      assert.equal(row.task.start, i + 1);
    }
    for (const [j, effect] of row.effects.entries()) {
      const sample = samples[i * methods.length + j];
      assert.equal(sample.start, i + 1);
      assert.equal(sample.request, j + 1);
      Object.assign(effect, sample);
    }
  }
  return rows;
}

async function collect(executable, { pairs, warmup, reverse }, invocations) {
  assert.ok([pairs, warmup].every(n => Number.isSafeInteger(n) && n >= 0 && n % 64 === 0) && pairs > 0);
  const result = { v1: {}, v2: {} };
  // Interleave full child lifetimes so both versions see the same workload.
  for (const [index, id] of ["read", "reserve"].entries()) {
    for (let n = -warmup; n < pairs; n += 64) {
      const order = (n / 64 + index + Number(reverse)) % 2 ? ["v2", "v1"] : ["v1", "v2"];
      for (const version of order) {
        const rows = await batch(executable, id, version, index + Number(reverse) + Number(version === "v2"), invocations);
        if (n >= 0) (result[version][id + "_stock"] ??= []).push(...rows);
      }
    }
  }
  return result;
}

export async function measure(executable, configuration) {
  return collect(executable, configuration, false);
}

export async function measureInvocations(executable, configuration) {
  return collect(executable, configuration, true);
}
