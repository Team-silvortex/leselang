import { readHandoff } from "@leselang/bridge";
import { createTicketWorkflow } from "../workflow/ticket-workflow.mjs";

// Pair only these explicitly granted documents. The normal workflow router
// still verifies the source step before resolving the draft's title binding.
export function createTicketTransfer(queue, draft) {
  let handoff, offerId;
  const session = createTicketWorkflow([{
    ...queue,
    async execute(plan, signal) {
      const { port1, port2 } = new MessageChannel();
      try {
        const offer = await draft.reserveHandoff(queue.visit, port1, signal);
        offerId = offer.id;
        if (offer.target.visit !== draft.visit) throw new Error("handoff_stale");
        return await queue.executeHandoff(plan, signal, offer, port2);
      } finally {
        // Close any end that did not transfer, including on cancellation.
        port1.close();
        port2.close();
      }
    },
    async verifyDetailed(report, plan, signal) {
      const { handoff: evidence, ...verification } = await queue.verifyDetailed(report, plan, signal);
      if (verification.verified) {
        const candidate = readHandoff(evidence);
        if (candidate.id !== offerId || candidate.source.visit !== queue.visit || candidate.target.visit !== draft.visit) {
          throw new Error("handoff_stale");
        }
        handoff = candidate;
      }
      return verification;
    },
  }, {
    ...draft,
    execute(plan, signal) {
      if (!handoff || handoff.value !== plan.arguments.title) throw new Error("handoff_mismatch");
      return draft.executeHandoff(plan, signal, JSON.stringify(handoff));
    },
  }]);
  return {
    cancel: () => session.cancel(),
    async submit(message) {
      if (session.busy) throw new Error("agent_task_pending");
      try {
        const result = await session.submit(message);
        return handoff && result.steps[0]?.status === "verified" ? { ...result, handoff } : result;
      } finally {
        // Verification can fail between the reservation and dispatch.
        if (offerId) {
          draft.discardHandoff(offerId);
          queue.discardHandoff(offerId);
        }
        handoff = offerId = undefined;
      }
    },
  };
}
