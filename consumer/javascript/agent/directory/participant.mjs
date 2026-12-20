// Registered GUI declarations shared by the process and browser Consumers.
// Each application admits its own catalog and verifies its own evidence.
import { createRegisteredAgentHost, defineRegisteredTask, prepareSemanticCatalog } from "@leselang/bridge";
import { draftSemantics } from "../../browser/catalog.mjs";

const objects = new Map([["catalog", "selection"], ["service", "status"], ["editor", "title"]]);

function inspect(control) {
  const path = phase => [
    { kind: "field", name: phase }, { kind: "match", field: "identifier", value: control },
    { kind: "field", name: "value" },
  ];
  return defineRegisteredTask({
    id: "inspect", summary: "Read the current " + control + " value.",
    inputs: [], execution: "no_text", failure: { kind: "string", value: "" },
    steps: [{ kind: "read_control", control, binding: "observed" }],
    result: { kind: "field", binding: "observed", name: "value" },
    verification: {
      kind: "javascript_task_run", max_fuel: 10_000, require_verified: false,
      result: { kind: "observed", scalar_type: "string", path: path("objects_after") },
      predicates: [{
        id: "unchanged", relation: { kind: "equal" },
        left: { kind: "path", path: path("objects_before") },
        right: { kind: "path", path: path("objects_after") },
      }],
    },
  });
}

export async function openGui(name, application, makeTransport) {
  const object = objects.get(name);
  if (!object) throw new Error("unknown_application");
  const semantics = name === "editor"
    ? { ...draftSemantics, tasks: [inspect("save"), ...draftSemantics.tasks] }
    : { version: 2, tasks: [inspect(object)], operations: draftSemantics.operations
      .filter(op => ["gui.find", "gui.observe"].includes(op.operation)) };
  const epoch = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
  return createRegisteredAgentHost({
    window: name, epoch, application, transport: await makeTransport(semantics),
    executionReports: "v1", observations: { before: "objects_before", after: "objects_after" },
  });
}

export async function openParticipant(name, application, makeTransport) {
  return bindParticipant(name, await openGui(name, application, makeTransport));
}

export async function bindParticipant(name, host) {
  const object = objects.get(name);
  try {
    const catalog = prepareSemanticCatalog(await host.describe(new AbortController().signal), { executionReports: "v1" });
    const tasks = catalog.tasks.map(({ id, inputName }) => ({
      id, inputs: inputName ? [inputName] : [], effect: id === "inspect" ? "read" : "write",
    }));
    return {
      manifest: { host: name, objects: [{ object, tasks }] },
      async execute(request, signal, log) {
        if (request.reference.host !== name || request.reference.object !== object) throw new Error("wrong_object");
        const task = catalog.prepare(request.task, request.arguments);
        const report = await host.execute(task.plan, signal, log);
        const verification = await host.verifyDetailed(report, task.plan, signal);
        signal.throwIfAborted();
        if (!verification.verified || !task.verify(report)) throw new Error("unverified");
        const { result, effects } = JSON.parse(report);
        return { status: "verified", possiblePartialEffects: false, result, effects };
      },
      close: () => host.close(),
    };
  } catch (error) { host.close(); throw error; }
}
