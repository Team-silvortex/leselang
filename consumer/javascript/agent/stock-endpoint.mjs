// Trusted conformance driver. Only discover and invoke belong to the caller.
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { createNodeTaskHost } from "@leselang/bridge/node";
import { bindOperations, descriptor } from "./generated/bindings.mjs";
import { verifyStockTask } from "./stock-tasks.mjs";
import { Stock } from "./stock.mts";
import { worker } from "./worker.mjs";

const suffix = process.platform === "win32" ? ".exe" : "";
const relay = fileURLToPath(new URL("../../../target/lean/examples/lost_reply_relay" + suffix, import.meta.url));
const attempts = [], events = [];
let agent, grants, fault, diagnostics = "";

function interrupt(stage) {
  if (fault === "revoke_" + stage) grants = grants.filter(cap => cap !== "stock.write");
  else if (fault !== "cancel_" + stage || !agent.cancel()) return;
  events.push(fault);
}

const stock = new class extends Stock {
  reserve(item) {
    const ticket = super.reserve(item);
    interrupt("after_commit");
    return ticket;
  }
  remaining(ticket) {
    const balance = super.remaining(ticket);
    if (fault !== "wrong_balance") return balance;
    events.push(fault);
    return balance + 1n;
  }
}();
const generated = bindOperations(stock);
const registry = {
  describe: () => generated.describe(),
  async dispatch(name, args, authority) {
    attempts.push(name);
    if (name !== "stock.reserve") return generated.dispatch(name, args, authority);
    let checks = 0;
    try {
      return await generated.dispatch(name, args, {
        signal: authority.signal,
        allows(capability) {
          // The registry checks once on entry, then again inside context.commit.
          if (++checks === 2) interrupt("before_commit");
          return authority.allows(capability);
        },
      });
    } catch (error) {
      // The method returned a real ticket. The registry must refuse it on exit.
      if ((fault === "cancel_after_commit" && error.message === "operation_scope_closed") ||
          (fault === "revoke_after_commit" && error.message === "operation_permission_denied")) {
        events.push("late_reply_rejected");
      }
      throw error;
    }
  },
};

function open(allowed, injection) {
  grants = allowed;
  fault = injection;
  agent = createNodeTaskHost({
    descriptor, registry, grants: () => grants,
    executable: fault === "lost_reply" ? relay : worker + suffix,
    onStderr(chunk) { diagnostics += chunk; },
    observe: () => stock.observe(),
    receiptOperations: ["stock.reserve"],
    verify(evidence) {
      if (!verifyStockTask(evidence)) return false;
      interrupt("during_verify");
      return true;
    },
  });
  return { ready: true };
}

async function command(request) {
  if (!agent && request.op === "setup") return open(request.grants, request.fault);
  if (!agent) throw new Error("missing setup");
  switch (request.op) {
    case "discover": return agent.discover();
    case "invoke": {
      // Only the current worker's relay marker can prove this cut.
      diagnostics = "";
      let result;
      try {
        result = await agent.invoke(request.task, request.arguments);
      } catch (error) {
        if (!["invalid_operation_interface: unknown task", "invalid_agent_record",
          "invalid_plan_arguments", "invalid_plan_text"].includes(error.message)) throw error;
        return { status: "rejected", possiblePartialEffects: false, error: "invalid_task" };
      }
      if (fault === "lost_reply") {
        if (!diagnostics.split(/\r?\n/u).includes("lese-test-cut stock-reply-lost")) {
          throw new Error("relay did not intercept the successful reservation reply");
        }
        events.push(fault);
      }
      return result;
    }
    case "inspect": {
      const { available, reservations } = stock.snapshot();
      return { attempts, events, grants, available: available.toString(),
        reservations: reservations.map(([ticket, item]) => [ticket.toString(), item]) };
    }
    case "reauthorize":
      agent.close();
      return open(["stock.read"], "none");
    default: throw new Error("unexpected inventory command");
  }
}

try {
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    console.log(JSON.stringify(await command(JSON.parse(line))));
  }
} finally {
  agent?.close();
}
