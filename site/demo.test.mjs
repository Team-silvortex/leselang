import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { ReviewBoard } from "../consumer/javascript/agent/review-board.mjs";

const wasm = new URL("../target/wasm32-unknown-unknown/release/leselang_registered_wasm.wasm", import.meta.url);
const module = await WebAssembly.compile(await readFile(wasm));
const open = () => import("./demo.mjs");

for (const [mode, receipt, writes, state, verified] of [
  ["read", "rejected", 0, "pending", false],
  ["grant", "ok", 1, "done", true],
  ["lost", "uncertain", 1, "done", false],
]) {
  test(`homepage ${mode} checks an independent read of the real application`, async () => {
    const { runReview } = await open();
    const board = new ReviewBoard("item-7", mode === "lost");
    const result = await runReview(module, mode, new AbortController().signal, board);
    assert.deepEqual(board.record(), { status: state, completions: writes });
    assert.equal(result.receipt, receipt);
    assert.equal(result.writes, writes);
    assert.equal(result.observed, state);
    assert.equal(result.verified, verified);
    assert.match(result.action.source, /gui\.click\(/);
    assert.match(result.read.source, /gui\.observe\(/);
    assert.doesNotMatch(result.read.source, /gui\.click\(/);
    // The registered host takes its own snapshots around the program Effects.
    const snapshot = ["gui.list", "gui.find", "gui.observe"];
    assert.deepEqual(result.action.exchanges.map(e => e.operation),
      [...snapshot, "gui.find", "gui.observe", "gui.click", ...(verified ? ["gui.observe", "gui.observe"] : [])]);
    assert.deepEqual(result.read.exchanges.map(e => e.operation), [...snapshot, "gui.find", "gui.observe", "gui.observe"]);
    assert.equal(result.action.exchanges.filter(e => e.operation === "gui.click" && e.status === receipt).length, 1);
    assert.equal(result.read.effects, 2);
    if (verified) assert.equal(result.action.effects, 4);
    assert.equal(result.read.verified, true);
  });
}

test("unknown modes and retired sessions cannot write", async () => {
  const { runReview } = await open();
  const board = new ReviewBoard();
  await assert.rejects(runReview(module, "other", new AbortController().signal, board), /scenario/);
  await assert.rejects(runReview(module, "grant", AbortSignal.abort(), board), { name: "AbortError" });
  assert.deepEqual(board.record(), { status: "pending", completions: 0 });
});

test("a second click on the same completed record earns no new receipt", async () => {
  const { runReview } = await open();
  const board = new ReviewBoard();
  const signal = new AbortController().signal;
  assert.equal((await runReview(module, "grant", signal, board)).verified, true);
  const result = await runReview(module, "grant", signal, board);
  assert.equal(result.receipt, null);
  assert.equal(result.observed, "done");
  assert.equal(result.verified, false);
  assert.deepEqual(board.record(), { status: "done", completions: 1 });
});
