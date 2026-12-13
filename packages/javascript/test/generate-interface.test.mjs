import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";
import { commitOnlyRegistries } from "../dist/operations/schema.js";

const cli = fileURLToPath(new URL("../tools/generate-interface.mjs", import.meta.url));
const source = `
throw new Error("build executed the host");
/** @leseHost labels
 * @leseTask print_label print Print a shelf label.
 */
export class Labels {
  /** @lese write labels.update */
  print(zone: string, code: string): string { return ""; }
  hidden(): number { return 0; }
}`;

async function setup(t) {
  // Generated code imports the public SDK from this package's scope.
  const dir = await mkdtemp(fileURLToPath(new URL("../.test-map-", import.meta.url)));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const input = join(dir, "labels.mts");
  await writeFile(input, source);
  function run(...args) {
    const result = spawnSync(process.execPath, [cli, ...args, input, dir], { cwd: tmpdir(), encoding: "utf8", timeout: 15_000 });
    assert.ifError(result.error);
    return result;
  }
  return { dir, run, input };
}

test("source mapping generates a working binding and catalog without executing the host", async t => {
  const { dir, run } = await setup(t);
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  const catalog = JSON.parse(await readFile(join(dir, "catalog.json"), "utf8"));
  const descriptor = JSON.parse(await readFile(join(dir, "interface.json"), "utf8"));
  assert.deepEqual(descriptor.operations.map(op => op.name), ["labels.print"]);
  assert.deepEqual(catalog.tasks[0].parameters, { zone: "string", code: "string" });
  assert.equal(catalog.tasks[0].id, "print_label");
  const { bindOperations } = await import(pathToFileURL(join(dir, "bindings.mjs")));
  const writes = [];
  const registry = bindOperations({ print(zone, code) { writes.push([zone, code]); return code; } });
  assert.ok(commitOnlyRegistries.has(registry), "generated methods receive only the commit gate");
  let checks = 0;
  const authority = { signal: new AbortController().signal, allows() { return ++checks < 2; } };
  const args = { code: "1", zone: "east" };
  await assert.rejects(registry.dispatch("labels.print", args, authority));
  assert.deepEqual(writes, []);
  assert.equal(await registry.dispatch("labels.print", args, { ...authority, allows: () => true }), "1");
  assert.deepEqual(writes, [["east", "1"]]);
});

test("check reports drift without writing and invalid replacements preserve the previous artifacts", async t => {
  const { dir, run, input } = await setup(t);
  const built = run();
  assert.equal(built.status, 0, built.stderr);
  assert.equal(run("--check").status, 0);
  const path = join(dir, "interface.json");
  const before = await readFile(path, "utf8");
  await writeFile(input, source.replace("zone:", "area:"));
  const stale = run("--check");
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /interface.json/);
  await writeFile(input, source.replace("zone: string", "zone: bigint"));
  assert.equal(run().status, 1);
  assert.equal(await readFile(path, "utf8"), before);
});

test("mixing an old binding with a changed effect or task catalog fails before registration", async t => {
  for (const file of ["interface.json", "catalog.json"]) {
    const { dir, run } = await setup(t);
    const built = run();
    assert.equal(built.status, 0, built.stderr);
    const path = join(dir, file);
    const changed = (await readFile(path, "utf8")).replace('"effect": "write"', '"effect": "read"');
    await writeFile(path, changed);
    await assert.rejects(import(pathToFileURL(join(dir, "bindings.mjs"))), /generated_interface_mismatch/);
  }
});

test("generated bindings reject changed JSON tokens even when ordinary parsing hides the change", async t => {
  const { dir, run } = await setup(t);
  const built = run();
  assert.equal(built.status, 0, built.stderr);
  const binding = pathToFileURL(join(dir, "bindings.mjs"));
  for (const [file, key, replacement] of [
    ["interface.json", '"zone":', '"zone": "integer", "zone":'],
    ["interface.json", '"schema_version": 1', '"schema_version": 1.0'],
    ["catalog.json", '"effect":', '"effect": "read", "effect":'],
  ]) {
    const path = join(dir, file);
    const original = await readFile(path, "utf8");
    const changed = original.replace(key, replacement);
    assert.notEqual(changed, original);
    assert.deepEqual(JSON.parse(changed), JSON.parse(original));
    await writeFile(path, changed);
    binding.searchParams.set("variant", key);
    await assert.rejects(import(binding.href), /generated_interface_mismatch/, file);
    await writeFile(path, original);
  }
});
