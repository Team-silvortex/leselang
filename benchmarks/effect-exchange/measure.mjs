import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { performance } from "node:perf_hooks";
import { hrtime } from "node:process";
import { exchangeProbe } from "../../packages/javascript/dist/node/transport.js";
import { inventoryHost } from "../worker-reuse/measure.mjs";
import { reportFields } from "./stats.mjs";
import { resumeClock } from "./resume.mjs";

const children = channel("child_process");
const now = hrtime.bigint;

// For the generated stock binding, grants() runs once on the synchronous
// result and again when the operation host resumes. Ignore admission,
// commit and final verification outside [method return, reply encoding).
function returnClock(marks, callbacks) {
  function pending() {
    const i = callbacks.length - 1;
    return i >= 0 && marks[i].encode === 0n ? callbacks[i] : undefined;
  }
  return {
    grant() {
      const c = pending();
      if (!c) return;
      if (c.resultGrant === undefined) c.resultGrant = now();
      else if (c.replyGrant === undefined) c.replyGrant = now();
      else throw new Error("unexpected extra grant check during stock return");
    },
    data() {
      const c = pending();
      if (c) c.stream = now();
      return c;
    },
    parts() {
      return callbacks.map(({ end, resultGrant, stream, replyGrant }, i) => {
        const { encode } = marks[i];
        assert.ok(end <= resultGrant && resultGrant <= stream && stream <= replyGrant && replyGrant <= encode,
          "expected two live grant checks around the end of the request listener");
        return { to_result_grant_ns: Number(resultGrant - end), grant_to_stream_ns: Number(stream - resultGrant),
          stream_to_grant_ns: Number(replyGrant - stream), grant_to_encode_ns: Number(encode - replyGrant) };
      });
    },
  };
}

function instrument(sdk, marks, callbacks, flag, observations, host, returns) {
  return {
    ...sdk,
    createNodeTaskHost: options => sdk.createNodeTaskHost({
      ...options, args: [flag], [exchangeProbe]: marks,
      ...(observations && { observe() {
        observations.push(now());
        const value = options.observe();
        if (host) {
          if (observations.length === 1) host.beforeEnd = now();
          else host.afterEnd = now();
        }
        return value;
      } }),
      ...(returns && { grants() { returns.grant(); return options.grants(); } }),
      ...(host && {
        grants() {
          // Observe the existing admission call without requesting extra grants.
          if (observations.length === 1 && !host.admit) host.admit = now();
          return options.grants();
        },
        verify(evidence) {
          host.verify = now();
          const valid = options.verify(evidence);
          host.verified = now();
          return valid;
        },
      }),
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

function counters(at, idle = performance.nodeTiming.idleTime) {
  const { user, system } = process.threadCpuUsage();
  return { at, idle: Math.round(idle * 1e6), cpu: user + system };
}

// The first stdin write is the challenged start, followed by one reply
// per Effect. Capture entry to write, independent of asynchronous completion.
// The latest chunk before invoke resolves completes the report, even if
// the frame spans multiple chunks. No payload enters the timing sample.
function wireClock(child, rotationPhases, host) {
  const writes = [];
  const ends = [];
  const points = host?.loopPhases ? [] : undefined;
  const arrivals = host?.deliveryPhases ? [] : undefined;
  let received;
  const write = child.stdin.write;
  child.stdin.write = function (...args) {
    writes.push(now());
    // The current reply follows the chunk that completed its request.
    if (arrivals && writes.length > 1) arrivals.push(received);
    if (host && writes.length === 1) host.idleStart = performance.nodeTiming.idleTime;
    if (points) points[2 * writes.length - 2] = counters(writes.at(-1), writes.length === 1 ? host.idleStart : undefined);
    return write.apply(this, args);
  };
  // Observe only this probe's input. Capture the synchronous call, not
  // eventual stream finish, child exit or the next worker's launch.
  if (rotationPhases) {
    const end = child.stdin.end;
    child.stdin.end = function (...args) {
      const start = now();
      const result = end.apply(this, args);
      ends.push(start, now());
      return result;
    };
  }
  child.stdout.prependListener("data", () => {
    received = now();
    if (host) host.idleEnd = performance.nodeTiming.idleTime;
    // Ignore ready. A later chunk replaces the mark for this frame.
    if (points && writes.length) points[2 * writes.length - 1] = counters(received, host.idleEnd);
  });
  return (marks, { start, end }, observations, last) => {
    assert.equal(writes.length, marks.length + 1, "expected one start and one reply per Effect");
    for (const [i, mark] of marks.entries()) {
      assert.ok(writes[i] <= mark.decode && mark.write <= writes[i + 1], "misordered worker writes");
      const at = points ? points[2 * i + 1].at : arrivals?.[i];
      if (points || arrivals) assert.ok(writes[i] <= at && at <= mark.decode, "request must precede decode");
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
    if (host) {
      const { beforeEnd, admit, afterEnd, verify, verified, idleStart, idleEnd } = host;
      assert.ok(before <= beforeEnd && beforeEnd <= admit && admit <= writes[0]);
      assert.ok(after <= afterEnd && afterEnd <= verify && verify <= verified && verified <= end);
      timing.host = {
        observe_before_ns: Number(beforeEnd - before), capture_before_ns: Number(admit - beforeEnd),
        prepare_ns: Number(writes[0] - admit),
        observe_after_ns: Number(afterEnd - after), capture_after_ns: Number(verify - afterEnd),
        verifier_ns: Number(verified - verify), deliver_ns: Number(end - verified),
        loop_idle_ns: points ? points.at(-1).idle - points[0].idle : Math.round((idleEnd - idleStart) * 1e6),
      };
      host.admit = undefined;
    }
    if (arrivals) {
      assert.equal(arrivals.length, marks.length);
      timing.request_ns = arrivals.map((at, i) => Number(writes[i + 1] - at));
      arrivals.length = 0;
    }
    if (points) {
      assert.equal(points.length, 2 * writes.length);
      timing.loop = points.slice(1).map((p, i) => ({
        wall_ns: Number(p.at - points[i].at), idle_ns: p.idle - points[i].idle, cpu_us: p.cpu - points[i].cpu,
      }));
      points.length = 0;
    }
    if (rotationPhases) {
      assert.equal(ends.length, last ? 2 : 0, "expected one stdin end at rotation");
      if (last) {
        const park = reportFields.indexOf("park_ns");
        assert.ok(stamps[park] <= ends[0] && ends[0] <= ends[1] && ends[1] <= stamps[park + 1]);
        timing.rotation = {
          before_end_ns: Number(ends[0] - stamps[park]),
          stdin_end_ns: Number(ends[1] - ends[0]),
          after_end_ns: Number(stamps[park + 1] - ends[1]),
        };
      }
    }
    writes.length = 0;
    observations.length = 0;
    received = undefined;
    return timing;
  };
}

// Capture both arms' output. Wait for child close even when the SDK has
// already retired the process at its 64th report. The Rust sample array is
// emitted only after the final report.
function observe(child, rotationPhases, host, returns, resume) {
  const stdout = [], stderr = [];
  const peer = { child, stdout, stderr, closed: once(child, "close") };
  child.once("spawn", () => {
    if (child.spawnargs.includes("--bench-invocation")) peer.wire = wireClock(child, rotationPhases, host);
    // Observe the same chunk just after the worker's listener returns.
    const record = chunk => stdout.push(chunk);
    if (returns && child.spawnargs.includes("--bench-exchange")) {
      child.stdout.on("data", chunk => {
        const callback = returns.data();
        record(chunk);
        if (resume && callback) resume.record(callback);
      });
    } else child.stdout.on("data", record);
    child.stderr.on("data", chunk => stderr.push(chunk));
  });
  return peer;
}

async function batch(executable, id, version, reverse, clocks) {
  const { invocations, rotationPhases, hostPhases, loopPhases, deliveryPhases } = clocks;
  const flag = invocations ? "--bench-invocation" : "--bench-exchange";
  const methods = id === "read" ? ["available"] : ["reserve", "remaining"];
  const rows = [], marks = [], callbacks = [], peers = {};
  if (invocations) marks.report = [];
  const observations = invocations ? [] : undefined;
  const host = hostPhases ? { loopPhases, deliveryPhases } : undefined;
  const bounds = invocations ? {} : undefined;
  const returns = clocks.returnPhases ? returnClock(marks, callbacks) : undefined;
  const hosts = {
    plain: inventoryHost(executable, id, version),
    probe: inventoryHost(executable, id, version, sdk => instrument(sdk, marks, callbacks, flag, observations, host, returns)),
  };
  const spawned = [];
  const capture = ({ process }) => spawned.push(observe(process, rotationPhases, host, returns, clocks.resume));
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
          if (clocks.dispatchPhases) {
            // Reuse the ordered stamps. No extra clock or hook on the dispatch path.
            row.before_callback_ns = callbacks.map(({ begin }, j) => Number(begin - marks[j].dispatch));
          }
          if (returns) row.return_ns = returns.parts();
          if (clocks.resume) row.resume_ns = callbacks.map(clocks.resume.parts);
          if (invocations) {
            Object.assign(row, peers.probe.wire(marks, bounds, observations, i === 63));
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

async function collect(executable, configuration, invocations) {
  const { resumePhases = false, returnPhases = false } = configuration;
  assert.ok(typeof resumePhases === "boolean" && (!resumePhases || (returnPhases && !invocations)));
  const resume = resumePhases ? resumeClock() : undefined;
  try { return await trials(executable, configuration, invocations, resume); }
  finally { resume?.close(); }
}

async function trials(executable, { pairs, warmup, reverse, rotationPhases = false, hostPhases = false,
  loopPhases = false, deliveryPhases = false, dispatchPhases = false, returnPhases = false }, invocations, resume) {
  assert.ok(typeof returnPhases === "boolean" && (!returnPhases || (dispatchPhases && !invocations)));
  assert.equal(typeof dispatchPhases, "boolean");
  assert.ok(typeof rotationPhases === "boolean" && (!rotationPhases || invocations));
  assert.ok(typeof hostPhases === "boolean" && (!hostPhases || invocations));
  assert.ok(typeof loopPhases === "boolean" && (!loopPhases || hostPhases));
  assert.ok(typeof deliveryPhases === "boolean" && (!deliveryPhases || (hostPhases && !loopPhases)));
  if (loopPhases) process.threadCpuUsage(); // Check support before launching either arm.
  assert.ok([pairs, warmup].every(n => Number.isSafeInteger(n) && n >= 0 && n % 64 === 0) && pairs > 0);
  const clocks = { invocations, rotationPhases, hostPhases, loopPhases, deliveryPhases, dispatchPhases, returnPhases, resume };
  const result = { v1: {}, v2: {} };
  // Interleave full child lifetimes so both versions see the same workload.
  for (const [index, id] of ["read", "reserve"].entries()) {
    for (let n = -warmup; n < pairs; n += 64) {
      const order = (n / 64 + index + Number(reverse)) % 2 ? ["v2", "v1"] : ["v1", "v2"];
      for (const version of order) {
        const initialOrder = index + Number(reverse) + Number(version === "v2");
        const rows = await batch(executable, id, version, initialOrder, clocks);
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
