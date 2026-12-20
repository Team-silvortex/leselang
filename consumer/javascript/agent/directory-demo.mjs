// Self-contained harness. Only the in-memory applications launched here
// receive test approvals. It uses no pre-existing applications or saved data.
import { createHostDirectory } from "./directory/directory.mjs";
import { startApplication } from "./directory/process.mjs";
import { prepareSave } from "./directory/transfer.mjs";

const args = process.argv.slice(2);
const tracing = args.includes("--trace");
if (tracing) args.splice(args.indexOf("--trace"), 1);
const count = args.length === 0 ? 1 : Number(args[1]);
if (args.length && (args.length !== 2 || args[0] !== "--editors" || !Number.isInteger(count)
  || count < 1 || count > 32)) throw new Error("Usage: node directory-demo.mjs [--editors 1..32] [--trace]");

const directory = createHostDirectory({
  log: tracing && { minLevel: "debug", sink: row => console.error(JSON.stringify(row)) },
});
const { agent } = directory;
const launched = [];
const approvals = new Map();
const address = app => agent.resolve({ instance: app.instance });
async function start(name) {
  const app = await startApplication(directory, name);
  launched.push(app);
  return app;
}
function approve(app, task) {
  const grant = app.grant(address(app), task);
  approvals.set(app.instance, grant);
  return grant.permit;
}
function prepare(editor) {
  return prepareSave(agent, approvals, new Map([["editor", editor.instance]]));
}

try {
  const catalog = await start("catalog");
  const siblings = [];
  for (let i = 1; i < count; i++) siblings.push(await start("editor"));
  const original = await start("editor");
  const { checkpoint } = agent.discover({}, 64);
  const service = await start("service");
  approve(catalog, "inspect");
  approve(service, "inspect");
  const old = address(original);
  const permit = approve(original, "save_draft");
  const pinned = prepare(original);
  await original.close();
  const editor = await start("editor");
  const changes = agent.changes(checkpoint).events.map(event => event.kind + ":" + event.host);
  const stale = await pinned.run();
  const tryOld = ref => agent.invoke(ref, "save_draft", { title: "obsolete" }, permit);
  const oldAddress = await tryOld(old);
  const oldPermission = await tryOld(address(editor));

  approve(editor, "save_draft");
  const result = await prepare(editor).run();
  const states = await Promise.all([...siblings, editor].map(app => app.snapshot()));
  const report = {
    live: agent.discover({}, 64).entries.length, changes,
    stalePlan: stale.status, staleSteps: stale.steps.length,
    oldAddress: oldAddress.error, oldPermission: oldPermission.error,
    status: result.status, effects: result.steps.map(step => step.effects),
    saved: states.at(-1).saved, writes: states.map(state => state.saves),
  };
  console.log(JSON.stringify(report, null, 2));
  if (result.status !== "verified" || stale.status !== "cancelled" || stale.steps.length
    || report.oldAddress !== "stale_reference" || report.oldPermission !== "permission_denied"
    || report.saved !== result.steps[0].result.value
    || states.some((state, i) => state.saves !== Number(i === count - 1))) process.exitCode = 1;
} finally {
  await Promise.all(launched.map(app => app.close()));
}
