import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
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
async function pauseReview(t, open, stage, grants = allow, task = "complete_review") {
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

test("a read-only verification started in a previous visit cannot update the new view", async t => {
  const { page, board, open } = setup(t);
  const pending = await pauseReview(t, open, "verified", read, "read_review");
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
