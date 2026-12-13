import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import { createRegisteredApplication, prepareSemanticCatalog } from "@leselang/bridge";
import { runGuardedProgram } from "./guarded-submit-worker.mjs";

/** The read-only connection and the action handler share the caller's original intent. */
export async function reviewWithReadback(actionHost, readHost, signal, isCurrent = () => true) {
  let receipt = "not_requested";
  const stale = () => ({ reason: "stale_intent", receipt, readback: null, observed: null, atTarget: null });
  if (isCurrent() !== true) return stale();
  const catalog = prepareSemanticCatalog(await readHost.describe(signal));
  if (isCurrent() !== true) return stale();
  const readPlan = catalog.prepare("read_review", {}).plan;
  async function observeReview() {
    try {
      const { verification, report } = await readHost.executeVerified(readPlan, signal);
      const observed = verification.verified ? JSON.parse(report).result.value : null;
      return { readback: verification, observed, atTarget: observed === null ? null : observed === "done" };
    } catch (error) {
      if (signal.aborted) throw error;
      return { readback: null, observed: null, atTarget: null };
    }
  }

  const initial = await observeReview();
  if (isCurrent() !== true) return stale();
  if (initial.observed !== "pending") return { receipt, ...initial };
  const actions = prepareSemanticCatalog(await actionHost.describe(signal));
  if (isCurrent() !== true) return stale();
  const plan = actions.prepare("complete_review", {}).plan;
  receipt = "unconfirmed";
  try {
    const result = await actionHost.executeVerified(plan, signal);
    if (result.verification.verified) receipt = "verified";
  } catch (error) {
    if (signal.aborted) throw error;
    // The write may have committed. The only remaining program is read-only.
  }
  if (isCurrent() !== true) return stale();
  const final = await observeReview();
  return isCurrent() === true ? { receipt, ...final } : stale();
}

function hasReviewButton(rows) {
  const button = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  return button?.identifier === "review" && button.role === "button" && typeof button.title === "string"
    && typeof button.enabled === "boolean" && typeof button.editable === "boolean" && typeof button.value === "string"
    && Number.isSafeInteger(button.clicks) && button.clicks >= 0 && button.clicks <= 0xffffffff;
}

function hasResult(report) {
  return report?.schema_version === 1 && report.kind === "javascript_task_run" && report.profile === "javascript.registered"
    && !Object.hasOwn(report, "status") && !Object.hasOwn(report, "execution_failure")
    && report.result?.type === "string" && typeof report.result.value === "string"
    && Number.isSafeInteger(report.fuel_remaining) && report.fuel_remaining >= 0 && report.fuel_remaining <= 10_000
    && Number.isSafeInteger(report.effects) && report.effects >= 0
    && hasReviewButton(report.objects_before) && hasReviewButton(report.objects_after);
}

function readButton(report) {
  if (!hasResult(report) || report.effects !== 2) return null;
  const [button] = report.objects_after;
  if (button.value !== report.result.value) return null;
  return { value: button.value, clicks: button.clicks };
}

export async function firstReview({ allowReview, failAfterCommit }, run = runGuardedProgram) {
  const programs = new URL("../../../fixtures/host-semantics/", import.meta.url);
  const [completeReview, readReview] = await Promise.all(
    ["tauri-board-complete-review.lese", "tauri-board-read-review.lese"].map(
      name => readFile(new URL(name, programs), "utf8")));

  const application = { status: "pending", completions: 0 };
  function read() {
    return { role: "button", title: "核对示例报告", value: application.status,
      enabled: application.status === "pending", editable: false, clicks: application.completions };
  }
  function click(context) {
    context.commit(() => {
      application.status = "done";
      application.completions++;
    });
    if (failAfterCommit) throw new Error("Review acknowledgement failed");
  }

  const readOnly = createRegisteredApplication({ review: { read } });
  const primary = allowReview ? createRegisteredApplication({ review: { read, click } }) : readOnly;
  const errors = {};
  async function runStage(stage, connection, source, options) {
    try {
      return await run(connection, source, options);
    } catch (error) {
      errors[stage] = error instanceof Error ? error.message : "Worker run failed";
      return null;
    }
  }

  const before = primary.observe();
  let control = null, clickReply = null;
  const report = await runStage("execution", primary, completeReview, {
    beforeReply(request, reply) {
      if (request.operation === "gui.observe" && reply.status === "ok" && !control) {
        const { identifier, role, value } = reply.value;
        control = { identifier, role, value };
      }
      if (request.operation === "gui.click") clickReply = { status: reply.status, error: reply.error };
    },
  });
  const after = primary.observe();

  // Both sessions see the same application model. Only the first can have a click handler.
  let observed = null;
  const probe = await runStage("readback", readOnly, readReview, {
    beforeReply(request, reply) {
      if (request.operation === "gui.observe" && reply.status === "ok") observed = reply.value;
    },
  });
  const readback = observed?.identifier === "review" ? readButton(probe) : null;
  const readbackMatchesApplication = readback && isDeepStrictEqual(probe.objects_after, readOnly.observe());
  const execution = hasResult(report) ? "reported" : report?.status === "failed" ? "failed" : "unavailable";
  const actionConfirmed = control?.identifier === "review" && control.value === "pending" && clickReply?.status === "ok"
    && execution === "reported" && report.effects === 4 && report.result.value === "done"
    && isDeepStrictEqual(report.objects_before, before) && isDeepStrictEqual(report.objects_after, after);
  const verified = actionConfirmed && readbackMatchesApplication === true
    && isDeepStrictEqual(probe.objects_before, probe.objects_after) && observed.value === readback.value
    && observed.clicks === readback.clicks && readback.value === "done" && readback.clicks === 1;
  return { control, grant: allowReview ? "review.click" : null, click: clickReply, execution,
    verified, readback, readbackMatchesApplication, application, errors };
}
