import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { channel } from "node:diagnostics_channel";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate as turn, setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createNodeTaskHost } from "@leselang/bridge/node";
import { runGuardedProgram } from "../agent/guarded-submit-worker.mjs";
import { invokeByEffect } from "../agent/direct-tasks.mjs";
import { ReviewBoard } from "../agent/review-board.mjs";
import { ReviewPage } from "../agent/review-tasks.mjs";

const path = relative => fileURLToPath(new URL(relative, import.meta.url));

test("review tasks are generated from source without the current record, visit or grants", () => {
  const catalog = path("../agent/generated/review/catalog.json");
  assert.ok(existsSync(catalog), "the registered board has no generated task catalog");
  execFileSync(process.execPath, [path("../../../packages/javascript/tools/generate-interface.mjs"), "--check",
    path("../agent/review.mts"), path("../agent/generated/review/")], { timeout: 15_000 });
  const { tasks } = JSON.parse(readFileSync(catalog, "utf8"));
  assert.deepEqual(tasks.map(({ id, parameters, steps, capabilities }) => ({ id, parameters, steps, capabilities })), [
    { id: "read_review", parameters: {}, steps: ["review.inspect"], capabilities: ["review.read"] },
    { id: "complete_review", parameters: {}, steps: ["review.inspect", "review.complete", "review.confirm"],
      capabilities: ["review.read", "review.click"] },
  ]);
});

const guiSource = action => readFileSync(path("../../../fixtures/host-semantics/tauri-board-" + action + "-review.lese"), "utf8");
const { outcomes } = JSON.parse(readFileSync(path("../../../fixtures/application-operations/direct-task-outcomes.json")));
const allow = () => ["review.read", "review.click"];
const read = () => ["review.read"];

function setup(t) {
  const board = new ReviewBoard();
  const page = new ReviewPage(board);
  function open(grants, wrap = options => options) {
    const host = createNodeTaskHost(wrap(page.bind(grants)));
    t.after(() => host.close());
    return host;
  }
  return { board, page, open };
}

test("a fresh generated review verifies the selected control and record once", async t => {
  const { board, open } = setup(t);
  const { task, outcome: result } = await invokeByEffect(open(allow), "write", {});
  assert.equal(task, "complete_review");
  assert.equal(result.status, "verified", result.error);
  assert.deepEqual(result.result, { type: "string", value: "done" });
  assert.equal(result.effects, 3);
  assert.deepEqual(board.record(), { status: "done", completions: 1 });
  const [button] = board.readOnly.observe();
  assert.deepEqual([button.identifier, button.role, button.value, button.enabled, button.clicks],
    ["review", "button", "done", false, 1]);
  const probe = await runGuardedProgram(board.readOnly, guiSource("read"));
  assert.equal(probe.effects, 2);
  assert.deepEqual(probe.result, result.result);
  assert.deepEqual(probe.objects_after, board.readOnly.observe());
});

test("review verification takes independent snapshots even when the host reuses a frozen envelope", async t => {
  const { board, open } = setup(t);
  const source = Object.freeze({ control: {}, record: {}, editing: false });
  const snapshots = [];
  let grants = allow(), reads = 0;
  const host = open(() => grants, options => ({
    ...options, workerReuse: "sequential-v2",
    observe() {
      reads++;
      const current = options.observe();
      Object.assign(source.control, current.control);
      Object.assign(source.record, current.record);
      return source;
    },
    verify(evidence) {
      snapshots.push(evidence.before, evidence.after);
      return options.verify(evidence);
    },
  }));
  assert.equal((await host.invoke("read_review", {})).status, "verified");
  assert.equal((await host.invoke("complete_review", {})).status, "verified");
  grants = [];
  assert.deepEqual(await host.invoke("read_review", {}), outcomes.denied);
  assert.equal(reads, 4, "two fresh reads per authorized invocation and none after revocation");
  source.control.value = source.record.status = "changed after verification";
  assert.deepEqual(snapshots.map(({ control, record }) => [control.value, record.status, record.completions]), [
    ["pending", "pending", 0], ["pending", "pending", 0],
    ["pending", "pending", 0], ["done", "done", 1],
  ]);
  for (const rows of [snapshots, snapshots.map(s => s.control), snapshots.map(s => s.record)]) {
    assert.equal(new Set(rows).size, 4);
    assert.ok(rows.every(row => Object.isFrozen(row) && Object.getPrototypeOf(row) === null));
  }
  assert.deepEqual(board.record(), { status: "done", completions: 1 });
  assert.equal(board.readOnly.observe()[0].clicks, 1);
});

test("revoking read at the second observation prevents verification of a committed review", async t => {
  const { board, open } = setup(t);
  let grants = allow(), reads = 0, checks = 0;
  const host = open(() => grants, options => ({
    ...options, workerReuse: "sequential-v2",
    observe() {
      if (++reads === 2) grants = ["review.click"];
      return options.observe();
    },
    verify(evidence) {
      checks++;
      return options.verify(evidence);
    },
  }));
  assert.deepEqual(await host.invoke("complete_review", {}), outcomes.unverified);
  assert.deepEqual(await host.invoke("read_review", {}), outcomes.denied);
  assert.equal(reads, 2);
  assert.equal(checks, 0, "no verification with an earlier observation");
  assert.deepEqual(board.record(), { status: "done", completions: 1 });
  const fresh = await open(read).invoke("read_review", {});
  assert.equal(fresh.status, "verified");
  assert.deepEqual(fresh.result, { type: "string", value: "done" });
  assert.equal(board.readOnly.observe()[0].clicks, 1);
});

// Run explicitly with node --expose-gc. Do not force collections in ordinary
// Consumer runs or use heap size as a proxy for live application objects.
if (typeof globalThis.gc === "function") {
  test("closed review attempts release their Effect signals after the request budget", async t => {
    const { board, open } = setup(t);
    const signals = [];
    const host = open(allow, options => ({
      ...options, workerReuse: "sequential-v2",
      registry: {
        describe: options.registry.describe,
        dispatch(name, args, authority) {
          signals.push(new WeakRef(authority.signal));
          return options.registry.dispatch(name, args, authority);
        },
      },
    }));
    for (let i = 0; i < 63; i++) {
      const reply = await host.invoke("read_review", {});
      assert.equal(reply.status, "verified");
      assert.equal(reply.result.value, "pending");
    }
    assert.equal((await host.invoke("complete_review", {})).status, "verified");
    host.close();
    assert.equal(signals.length, 66);
    assert.deepEqual(board.record(), { status: "done", completions: 1 });
    // The real worker grants each request 5,000 ms. Allow timer expiry and
    // several turns for weak references and their cleanup jobs to settle.
    await delay(5100);
    for (let i = 0; i < 8; i++) {
      await turn();
      globalThis.gc();
    }
    assert.equal(signals.filter(ref => ref.deref()).length, 0);
  });
}

test("a previously completed review can be verified with read authority and no click", async t => {
  const { board, open } = setup(t);
  const click = await runGuardedProgram(board.controls, guiSource("complete"));
  assert.deepEqual(click.result, { type: "string", value: "done" });
  const before = board.record();
  const { task, outcome: result } = await invokeByEffect(open(read), "read", {});
  assert.equal(task, "read_review");
  assert.equal(result.status, "verified", result.error);
  assert.deepEqual(result.result, { type: "string", value: "done" });
  assert.equal(result.effects, 1);
  assert.deepEqual(board.record(), before);
  assert.equal(board.readOnly.observe()[0].clicks, 1);
});

// Pause the real generated registry outside its synchronous commit. A blocked
// handler reply has not yet reached the worker. A blocked verification has.
async function pauseReview(t, open, stage, grants = allow, { task = "complete_review", reuseAfterRead } = {}) {
  const paused = Promise.withResolvers(), resume = Promise.withResolvers();
  t.after(() => resume.resolve());
  const calls = [];
  async function hold(at, value) {
    if (at === stage) {
      paused.resolve({ at, value });
      await resume.promise;
    }
    return value;
  }
  const agent = open(grants, options => ({
    ...options,
    workerReuse: reuseAfterRead,
    registry: {
      describe: options.registry.describe,
      async dispatch(name, args, authority) {
        calls.push(name);
        if (name === "review.complete") await hold("before commit");
        const reply = await options.registry.dispatch(name, args, authority);
        return hold(name + " reply", reply);
      },
    },
    async verify(evidence) {
      return hold("verified", await options.verify(evidence));
    },
  }));
  if (reuseAfterRead) assert.equal((await agent.invoke("read_review", {})).status, "verified");
  const result = agent.invoke(task, {});
  const event = await Promise.race([paused.promise, result]);
  assert.equal(event.at, stage, JSON.stringify(event));
  return { agent, calls, held: event.value, release() { resume.resolve(); return result; } };
}

function roundTrip(page, board) {
  page.visit("tools");
  page.visit("inbox", board);
}

const inspect = ["review.inspect"];
const commit = [...inspect, "review.complete"];
const confirm = [...commit, "review.confirm"];

for (const [stage, expectedCalls, writes] of [
  ["review.inspect reply", inspect, 0],
  ["before commit", commit, 0],
  ["review.complete reply", commit, 1],
  ["review.confirm reply", confirm, 1],
  ["verified", confirm, 1],
]) {
  test("same item on a new visit rejects the old " + stage, async t => {
    const { page, board, open } = setup(t);
    const pending = await pauseReview(t, open, stage);
    const expected = { status: writes ? "done" : "pending", completions: writes };
    assert.deepEqual(board.record(), expected);
    if (stage === "verified") assert.equal(pending.held, true);
    roundTrip(page, board);
    const outcome = await pending.release();
    assert.deepEqual(board.record(), expected, "only the original commit may survive navigation");
    assert.equal(board.readOnly.observe()[0].clicks, writes);
    assert.deepEqual(pending.calls, expectedCalls, "a stale reply must not start the next Effect");
    assert.deepEqual(outcome, { status: "failed", possiblePartialEffects: true,
      error: stage === "verified" ? "task_delivery_withheld" : "task_execution_failed" });
  });
}

test("a draft disables the registered button and the same rule blocks the generated write", async t => {
  const { board, open } = setup(t);
  const text = " 37 N\n未提交 ";
  board.editDraft(text);
  assert.equal(board.readOnly.observe()[0].enabled, false);
  const observed = await open(read).invoke("read_review", {});
  assert.equal(observed.status, "verified");
  assert.deepEqual(observed.result, { type: "string", value: "draft_conflict" });
  const attempted = await open(allow).invoke("complete_review", {});
  assert.equal(attempted.status, "failed");
  assert.equal(attempted.result, undefined);
  assert.equal(board.draft, text);
  assert.deepEqual(board.record(), { status: "pending", completions: 0 });
});

for (const stage of ["review.inspect reply", "before commit", "review.complete reply", "verified"]) {
  test("an edit and undo still invalidate the original revision at " + stage, async t => {
    const { board, open } = setup(t);
    const pending = await pauseReview(t, open, stage);
    const original = board.record();
    const control = board.readOnly.observe();
    board.editDraft("37 N");
    board.editDraft(null);
    assert.deepEqual(board.readOnly.observe(), control);
    const outcome = await pending.release();
    assert.deepEqual(board.record(), original);
    assert.deepEqual(board.readOnly.observe(), control);
    assert.equal(outcome.status, "failed");
    assert.equal(outcome.result, undefined);
    assert.equal(pending.calls.includes("review.confirm"), stage === "verified");
  });
}

test("a draft started during the check survives without even dispatching the old write", async t => {
  const { board, open } = setup(t);
  const pending = await pauseReview(t, open, "review.inspect reply");
  assert.equal(pending.held, "pending");
  board.editDraft(" 37 N\n未提交 ");
  const result = await pending.release();
  assert.equal(result.status, "failed");
  assert.deepEqual(pending.calls, inspect);
  assert.equal(board.draft, " 37 N\n未提交 ");
  assert.deepEqual(board.record(), { status: "pending", completions: 0 });
});

for (const stage of ["before commit", "review.complete reply", "verified"]) {
  test("replacing the owner with the same ID leaves the new record alone at " + stage, async t => {
    const { board, page, open } = setup(t);
    const pending = await pauseReview(t, open, stage);
    const replacement = new ReviewBoard(board.id);
    const old = board.record();
    page.visit("inbox", replacement);
    const fresh = await open(read).invoke("read_review", {});
    assert.equal(fresh.status, "verified");
    assert.deepEqual(fresh.result, { type: "string", value: "pending" });
    const outcome = await pending.release();
    assert.equal(outcome.status, "failed");
    assert.equal(outcome.result, undefined);
    assert.deepEqual(board.record(), old);
    assert.deepEqual(replacement.record(), { status: "pending", completions: 0 });
    assert.equal(replacement.readOnly.observe()[0].clicks, 0);
  });
}

test("a new visit requires fresh grants and can read a committed change before the old reply drains", async t => {
  const { page, board, open } = setup(t);
  const pending = await pauseReview(t, open, "review.complete reply");
  assert.equal(pending.held, board.id);
  roundTrip(page, board);
  const denied = { status: "failed", error: "task_execution_failed", possiblePartialEffects: false };
  assert.deepEqual(await open().invoke("read_review", {}), denied);
  const fresh = open(read);
  assert.deepEqual(await fresh.invoke("complete_review", {}), denied);
  const outcome = await fresh.invoke("read_review", {});
  assert.equal(outcome.status, "verified");
  assert.deepEqual(outcome.result, { type: "string", value: "done" });
  assert.equal(outcome.effects, 1);
  const stale = await pending.release();
  assert.equal(stale.status, "failed");
  assert.equal(stale.result, undefined);
  assert.deepEqual(await pending.agent.invoke("read_review", {}), denied);
  assert.deepEqual(pending.calls, commit);
  assert.deepEqual(board.record(), { status: "done", completions: 1 });
});

test("a reused review worker cannot deliver a committed click to a replacement visit", async t => {
  const { page, board, open } = setup(t);
  const children = channel("child_process"), launched = [];
  const capture = ({ process }) => process.once("spawn", () => launched.push(process.spawnargs.at(-1)));
  children.subscribe(capture);
  t.after(() => children.unsubscribe(capture));

  const workerReuse = "sequential-v2";
  const pending = await pauseReview(t, open, "review.complete reply", allow, { reuseAfterRead: workerReuse });
  assert.equal(pending.held, board.id);
  assert.deepEqual(launched, ["--serve-operations=v2"]);
  roundTrip(page, board);
  assert.deepEqual(await pending.release(), outcomes.failed);
  assert.deepEqual(await pending.agent.invoke("read_review", {}), outcomes.denied);
  assert.deepEqual(pending.calls, [...inspect, ...commit]);

  const fresh = open(read, options => ({ ...options, workerReuse }));
  assert.deepEqual(await fresh.invoke("complete_review", {}), outcomes.denied);
  const result = await fresh.invoke("read_review", {});
  assert.equal(result.status, "verified");
  assert.deepEqual(result.result, { type: "string", value: "done" });
  assert.deepEqual(launched, ["--serve-operations=v2", "--serve-operations=v2"]);
  assert.deepEqual(board.record(), { status: "done", completions: 1 });
  assert.equal(board.readOnly.observe()[0].clicks, 1);
});

test("a read-only verification started in a previous visit cannot update the new view", async t => {
  const { page, board, open } = setup(t);
  const pending = await pauseReview(t, open, "verified", read, { task: "read_review" });
  assert.equal(pending.held, true);
  roundTrip(page, board);
  board.editDraft("input on the return visit");
  const outcome = await pending.release();
  assert.equal(outcome.error, "task_delivery_withheld");
  assert.equal(outcome.result, undefined);
  assert.equal(board.draft, "input on the return visit");
  assert.deepEqual(board.record(), { status: "pending", completions: 0 });
});

test("the same edit and undo retire a pending registered GUI click", async t => {
  const { board } = setup(t);
  let reply;
  const result = await runGuardedProgram(board.controls, guiSource("complete"), {
    beforeRequest(request) {
      if (request.operation === "gui.click") {
        board.editDraft("37 N");
        board.editDraft(null);
      }
    },
    beforeReply(request, response) {
      if (request.operation === "gui.click") reply = response;
    },
  });
  assert.deepEqual(board.record(), { status: "pending", completions: 0 });
  assert.equal(reply.error, "stale_revision");
  assert.equal(result.status, "failed");
});

test("a stale button cannot verify a real write, and the task does not replay it", async t => {
  const { board, open } = setup(t);
  const unchanged = board.button();
  const pending = await pauseReview(t, open, "review.complete reply");
  board.button = () => unchanged;
  const outcome = await pending.release();
  assert.equal(outcome.error, "application_verification_failed");
  assert.equal(outcome.result, undefined);
  assert.deepEqual(pending.calls, confirm);
  assert.equal(board.readOnly.observe()[0].value, "pending");
  assert.deepEqual(board.record(), { status: "done", completions: 1 });
});

test("leaving between discovery and invoke cannot authorize an old selection on re-entry", async t => {
  const { board, page, open } = setup(t);
  const agent = open(allow);
  const selected = invokeByEffect(agent, "write", {});
  roundTrip(page, board);
  const { outcome } = await selected;
  assert.deepEqual(outcome, { status: "failed", possiblePartialEffects: false, error: "task_execution_failed" });
  assert.deepEqual(board.record(), { status: "pending", completions: 0 });
  const fresh = await invokeByEffect(open(allow), "write", {});
  assert.equal(fresh.outcome.status, "verified");
  assert.deepEqual(board.record(), { status: "done", completions: 1 });
});

for (const change of ["disable", "new visit", "revoke click", "cancel"]) {
  test("the last button read can still stop the write on " + change, async t => {
    const { board, page, open } = setup(t);
    let allowed = allow();
    const pending = await pauseReview(t, open, "before commit", () => allowed);
    const button = board.button.bind(board);
    board.button = () => {
      board.button = button;
      if (change === "disable") return { ...button(), enabled: false };
      if (change === "new visit") roundTrip(page, board);
      if (change === "revoke click") allowed = read();
      if (change === "cancel") pending.agent.cancel();
      return button();
    };
    const outcome = await pending.release();
    assert.deepEqual(board.record(), { status: "pending", completions: 0 });
    assert.deepEqual(pending.calls, commit);
    assert.equal(outcome.status, change === "cancel" ? "cancelled" : "failed");
    assert.equal(outcome.result, undefined);
  });
}

for (const change of ["new visit", "read revocation"]) {
  test("no control observation after preflight followed by " + change, async t => {
    const { board, page, open } = setup(t);
    let samples = 0;
    const button = board.button.bind(board);
    board.button = () => { samples++; return button(); };
    let allowed = allow();
    const agent = open(() => {
      queueMicrotask(() => {
        if (change === "new visit") roundTrip(page, board);
        else allowed = ["review.click"];
      });
      return allowed;
    });
    const outcome = await agent.invoke("complete_review", {});
    assert.equal(outcome.status, "failed");
    assert.equal(samples, 0);
    assert.deepEqual(board.record(), { status: "pending", completions: 0 });
  });
}
