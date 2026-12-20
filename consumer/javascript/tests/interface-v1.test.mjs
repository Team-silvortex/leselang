import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createNodeTaskHost } from "@leselang/bridge/node";
import { worker } from "../agent/worker.mjs";

const fixtures = new URL("../../../fixtures/", import.meta.url);
const mapper = fileURLToPath(new URL("../../../packages/javascript/tools/generate-interface.mjs", import.meta.url));
const json = async path => JSON.parse(await readFile(path, "utf8"));

const executable = process.platform === "win32" ? worker + ".exe" : worker;

async function mapHost(t, id, source) {
  const cases = await json(new URL("application-operations/interface-v1.json", fixtures));
  const vector = cases.valid.find(entry => entry.id === id);
  assert.ok(vector, "missing case " + id);
  const expected = await json(new URL("host-semantics/" + vector.catalog, fixtures));

  // Keep generated imports within the independent Consumer's installed SDK scope.
  const dir = await mkdtemp(fileURLToPath(new URL("../.test-interface-", import.meta.url)));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, id + ".mts");
  await writeFile(input, source);
  execFileSync(process.execPath, [mapper, input, dir], { timeout: 15_000 });
  const application = await import(pathToFileURL(input));
  const { descriptor, bindOperations } = await import(pathToFileURL(join(dir, "bindings.mjs")));
  assert.deepEqual(JSON.parse(descriptor), vector.descriptor);
  assert.deepEqual(await json(join(dir, "catalog.json")), expected);
  return { application, descriptor, bindOperations, vector, expected };
}

test("generated label bindings preserve native positions across descriptor and caller key orders", async t => {
  const { application, descriptor, bindOperations, vector, expected } = await mapHost(t, "label", `
/** @leseHost labels
 * @leseTask format_label format Format a shelf label.
 */
export class Labels {
  calls: string[][] = [];
  /** @lese read labels.read */
  format(zone: string, code: string): string {
    this.calls.push([zone, code]);
    return zone + " / " + code;
  }
}`);
  const { task, arguments: args, result, effects } = vector.call;
  assert.deepEqual(Object.keys(vector.descriptor.operations[0].parameters), ["code", "zone"]);
  assert.deepEqual(Object.keys(JSON.parse(descriptor).operations[0].parameters), ["zone", "code"]);

  for (const definition of [descriptor, vector.descriptor]) {
    const target = new application.Labels();
    const agent = createNodeTaskHost({
      executable,
      descriptor: definition, registry: bindOperations(target), grants: () => ["labels.read"],
      verify: ({ report }) => report.result.value === result.value,
    });
    try {
      assert.deepEqual(JSON.parse(JSON.stringify(agent.discover())), expected);
      for (const data of [args, { zone: args.zone, code: args.code }]) {
        const outcome = await agent.invoke(task, data);
        assert.equal(outcome.status, "verified", outcome.error);
        assert.deepEqual(outcome.result, result);
        assert.equal(outcome.effects, effects);
      }
      assert.deepEqual(target.calls, [[args.zone, args.code], [args.zone, args.code]]);
    } finally { agent.close(); }
  }
});

test("a mapped middle write passes its exact receipt through the real VM and commits once", async t => {
  const { application, descriptor, bindOperations, vector, expected } = await mapHost(t, "review", `
/** @leseHost reviews
 * @leseTask mark_review find|mark|confirm Mark a report and check its receipt.
 */
export class Reviews {
  marked: string[] = [];
  /** @lese read reviews.view */
  find(title: string): string | null { return title === "First report" ? "doc_1" : null; }
  /** @lese write reviews.edit */
  mark(target: string | null): bigint {
    if (target !== "doc_1") throw new Error("Unknown document");
    this.marked.push(target);
    return 9007199254740993n;
  }
  /** @lese read reviews.view */
  confirm(receipt: bigint): boolean {
    return receipt === 9007199254740993n && this.marked.includes("doc_1");
  }
}`);
  const board = new application.Reviews();
  const agent = createNodeTaskHost({
    executable, descriptor, registry: bindOperations(board),
    grants: () => ["reviews.view", "reviews.edit"],
    observe: () => board.marked, receiptOperations: ["reviews.mark"],
    verify({ before, after, receipts, report }) {
      return !before.length && after.length === 1 && after[0] === "doc_1"
        && receipts.length === 1 && receipts[0].value === "9007199254740993" && report.result.value === true;
    },
  });
  t.after(() => agent.close());
  assert.deepEqual(JSON.parse(JSON.stringify(agent.discover())), expected);
  const call = vector.call;
  const outcome = await agent.invoke(call.task, call.arguments);
  assert.equal(outcome.status, "verified", outcome.error);
  assert.deepEqual(outcome.result, call.result);
  assert.equal(outcome.effects, call.effects);
  assert.deepEqual(board.marked, ["doc_1"]);
});
