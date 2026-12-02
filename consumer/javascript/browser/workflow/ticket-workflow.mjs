import { AgentWorkflowSession, createRoutedWorkflowHost, prepareSemanticWorkflow } from "@leselang/bridge";

// Both launchers run the same declared workflow. Each page executes and
// verifies its own step before the session resolves the result binding.
export function createTicketWorkflow(pages) {
  return new AgentWorkflowSession({
    host: createRoutedWorkflowHost(pages),
    provider: {
      async plan(context, signal) {
        signal.throwIfAborted();
        return prepareSemanticWorkflow(context.catalog, [
          { task: "call_ticket", arguments: {} },
          { task: "save_draft", arguments: { title: { fromStep: 0, format: "string" } } },
        ]);
      },
    },
  });
}

export function ticketOutcomeText(result) {
  if (result.status === "verified") return `已验证并保存 ${result.steps[1].plan.arguments.title}`;
  const step = result.stoppedStep === 0 ? "叫号" : result.stoppedStep === 1 ? "保存" : "工作流";
  const reason = result.verificationFailure?.predicate ?? result.error ?? result.status;
  return `${step}未完成 · ${reason}`;
}
