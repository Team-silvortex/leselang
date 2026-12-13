import assert from "node:assert/strict";
import test from "node:test";
import * as bridge from "../dist/node/index.js";
import { createOperationRegistry } from "../dist/operations/index.js";

const source = '// 雪\nfn main() = example.missing()';
const operation = "example.missing";
const start = Buffer.from(source).indexOf(operation);
const diagnostic = { phase: "compile", code: "unknown_operation", operation, span: { start, end: start + operation.length } };
const message = "catalog expression operation signature rejected";

const peer = `
  import { createInterface } from "node:readline";
  const [mode, detail] = process.argv.slice(1);
  const lines = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
  const start = JSON.parse((await lines.next()).value);
  const emit = (kind, fields) => process.stdout.write(JSON.stringify({ agent_worker_version: 4, kind, ...fields }) + "\\n");
  if (mode === "after_dispatch") {
    emit("request", { challenge: "a".repeat(64), request: {
      ...start.scope, transport_version: 1, request_id: 1, budget_ms: 5000, operation: "example.touch", arguments: {} } });
    await lines.next();
  }
  emit("error", { error: ${JSON.stringify(message)}, ...(mode === "unsolicited" || start.compile_diagnostics === "v1" || start.compile_diagnostics === "v2"
    ? { diagnostic: JSON.parse(detail) } : {}) });
  process.stdin.destroy();
`;

function fixture(t, compileDiagnostics, mode = "requested", detail = diagnostic) {
  let writes = 0;
  const host = bridge.createNodeOperationHost({ executable: process.execPath,
    args: ["--input-type=module", "-e", peer, "--", mode, JSON.stringify(detail)], compileDiagnostics,
    registry: createOperationRegistry([{ name: "example.touch", parameters: {}, result: "none", capability: "example.write",
      handle(_, context) { return context.commit(() => { writes++; return null; }); } }]),
    grants: () => ["example.write"], verify: () => false });
  t.after(() => host.close());
  return { run: (program = source) => host.execute({ summary: "Check operation", source: program, arguments: {} }, new AbortController().signal),
    writes: () => writes };
}

test("scalar compile diagnostics preserve the ordinary error text and a typed source location on opt-in", async t => {
  for (const option of ["v1", "v2", undefined]) {
    const f = fixture(t, option);
    await assert.rejects(f.run(), error => {
      assert.equal(error.message, "node_worker_failed: " + message);
      if (option) {
        assert.deepEqual(error.diagnostic, diagnostic);
        assert.ok(error instanceof bridge.NodeOperationCompileError);
        assert.ok(Object.isFrozen(error.diagnostic) && Object.isFrozen(error.diagnostic.span));
      } else assert.equal(error.diagnostic, undefined);
      return true;
    });
    assert.equal(f.writes(), 0);
  }
  assert.throws(() => fixture(t, "unsupported"), /invalid_host_options/);
});

test("v2 accepts reason-only compile failures before dispatch without inventing a call location", async t => {
  for (const reason of [
    { phase: "compile", code: "syntax_call_depth_exceeded" },
    ...["call_limit", "node_limit", "depth_limit"].map(reason => ({ phase: "compile", code: "control_source_rejected", reason })),
  ]) {
    const f = fixture(t, "v2", "requested", reason);
    await assert.rejects(f.run(), error => {
      assert.equal(error.message, "node_worker_failed: " + message);
      assert.ok(error instanceof bridge.NodeOperationCompileReasonError);
      assert.ok(!(error instanceof bridge.NodeOperationCompileError));
      assert.deepEqual(error.diagnostic, reason);
      assert.ok(Object.isFrozen(error.diagnostic));
      return true;
    });
    assert.equal(f.writes(), 0);
  }
});

test("reason-only compile diagnostics require exact v2 fields and cannot hide a completed write", async t => {
  const reason = { phase: "compile", code: "control_source_rejected", reason: "call_limit" };
  for (const detail of [
    { ...reason, phase: "runtime" }, { ...reason, code: "unknown_reason" },
    { phase: "compile", code: reason.code }, { ...reason, reason: "private_data" },
    { ...reason, code: "syntax_call_depth_exceeded" },
    { ...reason, source }, { ...reason, operation, span: diagnostic.span },
  ]) {
    await assert.rejects(fixture(t, "v2", "requested", detail).run(), /node_worker_invalid_(diagnostic|frame)/);
  }
  for (const mode of [undefined, "v1"]) {
    await assert.rejects(fixture(t, mode, "unsolicited", reason).run(), /node_worker_invalid_(diagnostic|frame)/);
  }
  const late = fixture(t, "v2", "after_dispatch", reason);
  await assert.rejects(late.run(), /node_worker_invalid_diagnostic/);
  assert.equal(late.writes(), 1);
});

test("the compiler's operation span can include whitespace between qualified-name segments", async t => {
  const spaced = source.replace("example.missing", "example . missing");
  const expected = { ...diagnostic, span: { start, end: start + "example . missing".length } };
  await assert.rejects(fixture(t, "v1", "requested", expected).run(spaced), error => {
    assert.deepEqual(error.diagnostic, expected);
    return true;
  });
});

test("diagnostic admission checks the schema, source byte boundaries and the pre-dispatch phase", async t => {
  for (const detail of [
    { ...diagnostic, phase: "runtime" }, { ...diagnostic, code: "other" },
    { ...diagnostic, operation: "bad name" }, { ...diagnostic, privateData: "omit" },
    { ...diagnostic, span: { start: 4, end: 6 } }, { ...diagnostic, span: { start: 0, end: 2000 } },
    { ...diagnostic, span: { start: 0, end: 0 } }, { ...diagnostic, code: "argument_type_mismatch" },
    { ...diagnostic, code: "argument_type_mismatch", expected: "integer", actual: "decimal", parameter: "x" },
  ]) {
    const f = fixture(t, "v1", "requested", detail);
    await assert.rejects(f.run(), /node_worker_invalid_(diagnostic|frame)/);
    assert.equal(f.writes(), 0);
  }
  const unsolicited = fixture(t, undefined, "unsolicited");
  await assert.rejects(unsolicited.run(), /node_worker_invalid_frame/);
  const late = fixture(t, "v1", "after_dispatch");
  await assert.rejects(late.run(), /node_worker_invalid_(diagnostic|frame)/);
  assert.equal(late.writes(), 1);
});
