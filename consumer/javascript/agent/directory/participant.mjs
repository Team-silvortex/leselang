// A paired application exposes just the tasks it offers for one object.
// Each application admits its own catalog and verifies its own evidence.
import { createRegisteredAgentHost, defineRegisteredTask, prepareSemanticCatalog } from "@leselang/bridge";
import { draftSemantics } from "../../browser/catalog.mjs";
import { record, requireShape } from "./records.mjs";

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
  return openGuiScope(name, application, makeTransport, semantics);
}

export async function openGuiScope(name, application, makeTransport, semantics) {
  const epoch = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, "0")).join("");
  return createRegisteredAgentHost({
    window: name, epoch, application, transport: await makeTransport(semantics),
    executionReports: "v1", observations: { before: "objects_before", after: "objects_after" },
  });
}

export async function openParticipant(name, application, makeTransport) {
  return bindParticipant(name, await openGui(name, application, makeTransport));
}

async function guiTasks(host) {
  const description = await host.describe(new AbortController().signal);
  const catalog = prepareSemanticCatalog(description, { executionReports: "v1" });
  // Inspect just names and labels after lossless admission. All three versions
  // declare inputs and calls together. The SDK still owns plans and evidence.
  const { semantics } = typeof description === "string" ? JSON.parse(description) : description;
  const writes = new Set(semantics.operations.filter(op => op.effect === "write").map(op => op.operation));
  const tasks = semantics.tasks.map(({ id, inputs, steps }) => {
    const write = steps.some(step => step.kind === "call" && writes.has(step.operation));
    return { id, inputs: inputs.map(input => input.name), effect: write ? "write" : "read" };
  });
  return { tasks, async run(request, signal, log) {
    const task = catalog.prepare(request.task, request.arguments);
    const report = await host.execute(task.plan, signal, log);
    const verification = await host.verifyDetailed(report, task.plan, signal);
    signal.throwIfAborted();
    if (!verification.verified || !task.verify(report)) throw new Error("unverified");
    const { result, effects } = JSON.parse(report);
    return { status: "verified", possiblePartialEffects: false, result, effects };
  } };
}

function scalarTasks(host) {
  // The paired task host has already checked the interface and derived each
  // effect. Sorting the entry keys leaves native argument order with the binding.
  const catalog = host.discover();
  requireShape(catalog?.profile === "lese.tasks" && catalog.schema_version === 1 && Array.isArray(catalog.tasks));
  const tasks = catalog.tasks.map(({ id, parameters, effect }) => {
    requireShape(parameters && (effect === "read" || effect === "write"));
    const inputs = Object.keys(parameters).sort();
    const types = record(parameters, inputs);
    requireShape(inputs.every(name => types[name] === "string"));
    return { id, inputs, effect };
  });
  return { tasks, async run(request, signal) {
    signal.throwIfAborted();
    const cancel = () => host.cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      const outcome = await host.invoke(request.task, request.arguments);
      signal.throwIfAborted();
      return outcome;
    } finally { signal.removeEventListener("abort", cancel); }
  } };
}

export async function bindParticipant(name, host, object = objects.get(name)) {
  try {
    const { tasks, run } = typeof host.describe === "function" ? await guiTasks(host) : scalarTasks(host);
    return {
      manifest: { host: name, objects: [{ object, tasks }] },
      async execute(request, signal, log) {
        if (request.reference.host !== name || request.reference.object !== object) throw new Error("wrong_object");
        return run(request, signal, log);
      },
      close: () => host.close(),
    };
  } catch (error) { host.close(); throw error; }
}
