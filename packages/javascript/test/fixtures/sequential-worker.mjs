// A controllable peer. Fall back to ordinary v4 when the caller selects --serve.
import { createInterface } from "node:readline";

const [mode, ...flags] = process.argv.slice(2);
const flag = flags.at(-1);
const reuse = flag === "--serve-operations=v2" ? 2 : flag === "--serve-operations=v1" ? 1 : 0;
if (mode === "v2" && reuse !== 2) process.exit(1);
const line = (kind, fields) => JSON.stringify({ agent_worker_version: 4, kind, ...fields }) + "\n";
const token = n => n.toString(16).padStart(64, "0");
let runs = 0, firstScope;
if (reuse && mode !== "legacy") {
  const version = mode === "future" ? reuse + 1 : mode === "previous" ? reuse - 1 : reuse;
  process.stdout.write(line("operations_ready", { reuse_version: version, challenge: token(0) }));
}
if (reuse && mode === "legacy") process.exit(1);

const input = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
for await (const data of input) {
  const start = JSON.parse(data);
  if (reuse && start.start_challenge !== token(runs)) process.exit(2);
  firstScope ??= start.scope;
  runs++;
  if (reuse && start.source === "stall") continue;
  if (reuse && start.source === "drop") {
    process.stdout.write(line("request", { challenge: "f".repeat(64), request: {
      ...start.scope, transport_version: 1, request_id: 1, budget_ms: 1000, operation: "app.write", arguments: {},
    } }));
    await input.next();
    process.exit(3);
  }
  const report = { schema_version: 1, kind: "operation_task_run", profile: start.profile, effects: 0,
    fuel_remaining: 9999, result: { type: "integer", value: String(runs) } };
  const fields = { report_json: JSON.stringify(report) };
  if (reuse) {
    if (reuse === 2) fields.compilation = runs === 1 ? "compiled" : "reused";
    if (start.source === "missing-compilation") delete fields.compilation;
    if (start.source === "invalid-compilation") fields.compilation = "unknown";
    if (start.source === "extra-compilation") fields.compilation = "compiled";
    if (start.source === "cold-reuse") fields.compilation = "reused";
    fields.scope = start.source === "stale" ? firstScope : start.scope;
    fields.next_challenge = token(start.source === "replay" ? 0 : runs);
    if (start.source === "malformed") fields.report_json = "{}";
    if (start.source === "unscoped") delete fields.scope;
  }
  process.stdout.write(line("report", fields) + (reuse && start.source === "trailing" ? "x" : ""));
  if (!reuse) { process.stdin.destroy(); break; }
}
