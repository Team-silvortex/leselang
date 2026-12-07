import assert from "node:assert/strict";

export function parseGuiReport(raw, { readOnly = false } = {}) {
  const validFuel = new WeakSet();
  const invalidHeader = new WeakSet(), invalidClicks = new WeakSet();
  const report = JSON.parse(raw, function (key, value, context) {
    // Check wire tokens before JSON numbers can round to a plausible count.
    if (key === "effects" || key === "clicks" || key === "schema_version") {
      if (!Number.isSafeInteger(value) || value < 0 || context.source !== String(value)) {
        (key === "clicks" ? invalidClicks : invalidHeader).add(this);
      }
    }
    if (key === "fuel_remaining" && Number.isSafeInteger(value) && value >= 0 && value <= 10_000
      && context.source === String(value)) validFuel.add(this);
    return value;
  });
  assert.ok(!invalidHeader.has(report), "invalid integer in GUI report header");
  assert.equal(report?.schema_version, 1);
  assert.equal(report.kind, "javascript_task_run");
  assert.equal(report.profile, "javascript.registered");
  if (Object.hasOwn(report, "status") || Object.hasOwn(report, "execution_failure")) {
    assert.ok(!readOnly, "readback requires a successful GUI execution");
    assert.ok(report.status === "failed" || report.status === "cancelled", "invalid GUI execution failure status");
  } else {
    assert.ok(validFuel.has(report), "invalid remaining Fuel in GUI report");
    for (const rows of [report.objects_before, report.objects_after]) {
      if (Array.isArray(rows)) assert.ok(!rows.some(row => invalidClicks.has(row)), "invalid clicks integer in GUI report");
    }
  }
  return report;
}
