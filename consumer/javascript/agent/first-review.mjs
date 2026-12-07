import { readFile } from "node:fs/promises";
import { createRegisteredApplication } from "@leselang/bridge";
import { runGuardedProgram } from "./guarded-submit-worker.mjs";

function hasResult(report, type) {
  return report?.schema_version === 1 && report.kind === "javascript_task_run" && report.profile === "javascript.registered"
    && report.status === undefined && report.execution_failure === undefined && report.result?.type === type;
}

function readButton(report) {
  if (!hasResult(report, "string") || !Array.isArray(report.objects_after) || report.objects_after.length !== 1) return null;
  const [button] = report.objects_after;
  if (button?.identifier !== "review" || button.role !== "button" || typeof button.value !== "string" || button.value !== report.result.value
      || !Number.isSafeInteger(button.clicks) || button.clicks < 0) return null;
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

  // Both sessions see the same application model. Only the first can have a click handler.
  const probe = await runStage("readback", readOnly, readReview);
  const readback = readButton(probe);
  const readbackMatchesApplication = readback && readback.value === application.status && readback.clicks === application.completions;
  const execution = hasResult(report, "string") ? "reported" : report?.status === "failed" ? "failed" : "unavailable";
  const verified = control?.identifier === "review" && control.value === "pending" && clickReply?.status === "ok"
    && execution === "reported" && report.result.value === "done" && readbackMatchesApplication === true
    && readback.value === "done" && readback.clicks === 1;
  return { control, grant: allowReview ? "review.click" : null, click: clickReply, execution,
    verified, readback, readbackMatchesApplication, application, errors };
}
