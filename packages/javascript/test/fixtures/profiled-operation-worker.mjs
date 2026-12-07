import { createInterface } from "node:readline";
const [mode, ...flags] = process.argv.slice(2);
const profiled = flags.includes("--profile-operations=v1");
const send = (kind, fields) => process.stdout.write(JSON.stringify({agent_worker_version: 4, kind, ...fields}) + "\n");
if (mode === "exit-before-ready") process.exit(1);
if (profiled) send("profile_ready", { profile_version: mode === "bad-ready" ? 2 : 1 });
const input = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const { value, done } = await input.next();
if (done) process.exit(1);
const start = JSON.parse(value);
if (mode.startsWith("compile-error")) {
  send("error", { error: "fixture compile error", worker_profile: {
    compile_ns: 7, vm_local_ns: null, exchange_ns: 0, exchange_count: 0, effects_accepted: 0 } });
  if (mode === "compile-error-trailing") process.stdout.write("\n");
  process.stdin.destroy();
  process.exitCode = mode === "compile-error-exit-zero" ? 0 : 1;
} else {
  send("request", { challenge: "a".repeat(64), request: { ...start.scope, transport_version: 1,
    request_id: 1, budget_ms: 1000, operation: "test.read", arguments: {} } });
  const response = await input.next();
  if (response.done) process.exit(1);
  const { reply } = JSON.parse(response.value);
  const phases = { compile_ns: 7, vm_local_ns: 3, exchange_ns: 10, exchange_count: 1, effects_accepted: 1 };
  if (mode === "bad-count") phases.exchange_count++;
  if (mode === "extra-field") phases.extra = "private";
  if (mode === "fraction") phases.compile_ns = 0.5;
  const report_json = JSON.stringify({ schema_version: 1, kind: "operation_task_run", profile: "javascript.operations",
    result: { type: "integer", value: reply.value }, effects: 1, fuel_remaining: 9994 });
  send("report", { report_json, ...(mode !== "missing" && (profiled || mode === "unnegotiated") ? { worker_profile: phases } : {}) });
  if (mode === "trailing") process.stdout.write("\n");
  if (mode === "nonzero-exit") process.exitCode = 1;
  process.stdin.destroy();
}
