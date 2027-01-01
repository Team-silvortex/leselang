import { isDeepStrictEqual } from "node:util";
import { createNodeTaskHost } from "@leselang/bridge/node";
import { verifyReservation, worker } from "./operations.mjs";
import { Stock } from "./stock.mts";
import { bindOperations, descriptor } from "./generated/bindings.mjs";

export function verifyStockTask({ before, after, plan, report, receipts }) {
  if (plan.task === "read_stock") {
    return isDeepStrictEqual(before, after) && report.result.value === after.available;
  }
  return plan.task === "reserve_stock" && receipts.length === 1 && receipts[0].value === after.lastTicket
    && verifyReservation(before, after, report, plan.arguments.item);
}

export function createStockTasks({ stock = new Stock(), grants = () => [], workerReuse,
  executable = process.platform === "win32" ? worker + ".exe" : worker } = {}) {
  const agent = createNodeTaskHost({
    descriptor, executable, workerReuse, registry: bindOperations(stock), grants,
    observe: () => stock.observe(),
    receiptOperations: ["stock.reserve"],
    verify: verifyStockTask,
  });
  return { agent, snapshot: () => stock.snapshot() };
}

if (import.meta.main) {
  const { agent } = createStockTasks({ grants: () => ["stock.read", "stock.write"] });
  try {
    const catalog = agent.discover();
    const task = catalog.tasks.find(entry => entry.id === "reserve_stock");
    const outcome = await agent.invoke(task.id, { item: "Spare parts" });
    console.log(JSON.stringify({ catalog, outcome }, null, 2));
    if (outcome.status !== "verified") process.exitCode = 1;
  } finally { agent.close(); }
}
