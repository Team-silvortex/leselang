// Compare the observed writes, selected job and fresh reads from three independent Consumers.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { root, runtimePaths, runConsumer, verifiedObservations } from "./consumer-observations.mjs";

const fixture = JSON.parse(await readFile(join(root, "fixtures/application-operations/operation-evidence.json"), "utf8"));
assert.equal(fixture.schema_version, 1);
const expected = new Map(fixture.cases.map(({ id, expected }) => [id, expected]));
assert.ok(expected.size > 0 && expected.size === fixture.cases.length, "fixture requires distinct case IDs");
const { worker, dotnet } = runtimePaths();
const commands = [
  ["rust", "cargo", ["test", "--locked", "--offline", "--profile", "lean", "--target-dir", join(root, "target"),
    "--manifest-path", "consumer/Cargo.toml", "--test", "operation_evidence", "--", "--nocapture", "--test-threads=1"]],
  ["node", process.execPath, ["--test", "--test-reporter=spec", "consumer/javascript/agent/operation-evidence.test.mjs"]],
  ["dotnet", dotnet, ["--operation-evidence", worker]],
];

const parent = join(root, "target/verification");
await mkdir(parent, { recursive: true });
const output = await mkdtemp(join(parent, "operation-evidence."));
console.log(`Operation evidence: ${output}`);
let reference;
for (const command of commands) {
  const [name] = command;
  const rows = verifiedObservations(runConsumer(command), expected, name, "LESE_OPERATION_EVIDENCE ");
  await writeFile(join(output, name + ".json"), JSON.stringify(Object.fromEntries(rows), null, 2) + "\n");
  if (reference) assert.deepEqual(rows, reference, `${name}: observations differ from Rust`);
  else reference = rows;
}
for (const [id, row] of reference) {
  console.log(`${id}: ${row.outcome}, writes=${row.writes}, jobs=${row.jobs}, opens=${row.opens}, lookup=${row.lookup_result}`);
}
console.log(`All ${reference.size} operation cases matched across Rust, Node and C#.`);
