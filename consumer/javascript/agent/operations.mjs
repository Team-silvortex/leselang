import { worker } from "./worker.mjs";
import { AgentSession } from "@leselang/bridge";
import { createNodeOperationHost } from "@leselang/bridge/node";
import { Stock } from "./stock.mts";
import { bindOperations } from "./generated/bindings.mjs";

export { worker };

// Offline command: select two unary operations, then supply the first one's
// string argument on the next line. Operation and parameter names in the Lese
// source come from the discovered signatures. The input stays ordinary data.
export const pipelineProvider = {
  async plan({ message, catalog }) {
    const command = /^([^\s]+) \|> ([^\s]+)\n([\s\S]*)$/u.exec(message);
    if (!command) throw new Error("Expected FIRST |> SECOND followed by a newline and input text");
    const [first, second] = command.slice(1, 3).map((name) => {
      const schema = catalog.operations.find((op) => op.name === name);
      if (!schema || Object.keys(schema.parameters).length !== 1) {
        throw new Error("The catalog must declare each selected operation with exactly one argument");
      }
      const [[parameter, type]] = Object.entries(schema.parameters);
      return { name: schema.name, parameter, type, result: schema.result };
    });
    if (first.type !== "string" || first.result !== second.type) {
      throw new Error("Operation types do not compose");
    }
    return {
      summary: `Call ${first.name}, then pass its result to ${second.name}`,
      source: `fn main(input: string) = bind(previous: ${first.name}(${first.parameter}: input), body: ${second.name}(${second.parameter}: previous))`,
      arguments: { input: command[3] },
    };
  },
};

export function verifyReservation(before, after, report, item) {
  return report.effects === 2 && report.result.type === "integer" &&
    report.result.value === after.available && after.count === before.count + 1 &&
    BigInt(after.available) === BigInt(before.available) - 1n && after.lastItem === item;
}

export function createStockAgent(executable = worker) {
  const stock = new Stock();
  const host = createNodeOperationHost({
    executable, registry: bindOperations(stock), grants: () => ["stock.read", "stock.write"],
    observe: () => stock.observe(),
    verify({ before, after, plan, report }) {
      return verifyReservation(before, after, report, plan.arguments.input);
    },
  });
  return { session: new AgentSession({ host, provider: pipelineProvider }), close: () => host.close(),
    snapshot: () => stock.snapshot() };
}

if (import.meta.main) {
  const agent = createStockAgent();
  try {
    const outcome = await agent.session.submit("stock.reserve |> stock.remaining\nSpare parts");
    console.log(JSON.stringify(outcome));
    if (outcome.status !== "verified") process.exitCode = 1;
  } finally { agent.close(); }
}
