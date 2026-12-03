import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "lese-build-manifest-"));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const source = join(dir, "source"), script = join(dir, "tools", "scripts", "build-manifest.mjs");
  const metadata = join(dir, "tools", "project", "version.json");
  await Promise.all([mkdir(join(source, "packages/javascript"), { recursive: true }),
    mkdir(join(dir, "tools/scripts"), { recursive: true }), mkdir(join(dir, "tools/project"), { recursive: true }),
    mkdir(join(dir, "package/dist/node"), { recursive: true })]);
  await copyFile(new URL("./build-manifest.mjs", import.meta.url), script);
  await writeFile(join(source, "packages/javascript/package.json"), JSON.stringify({ name: "@leselang/bridge", version: "0.1.0" }));
  await writeFile(join(source, ".gitignore"), "/target/\n");
  function git(...args) { return execFileSync("git", ["-c", "user.name=Lese test", "-c", "user.email=test@example.invalid",
    "-c", "commit.gpgsign=false", ...args], { cwd: source, encoding: "utf8", stdio: "pipe" }).trim(); }
  git("init", "--quiet");
  git("add", ".");
  git("commit", "--quiet", "-m", "Baseline");
  const baseline = { project_version: "0.2.5", source_revision: git("rev-parse", "HEAD") };
  await writeFile(metadata, JSON.stringify({ schema_version: 1, ...baseline }));
  git("commit", "--quiet", "--allow-empty", "-m", "Integration checkout");
  const revision = git("rev-parse", "HEAD");
  const bridge = join(dir, "packed sdk.tgz"), worker = join(dir, "worker"), wasm = join(dir, "module.wasm");
  // Deliberately distinct from the checkout package version. Inventory describes supplied bytes.
  async function pack(name) {
    await writeFile(join(dir, "package/package.json"), JSON.stringify({ name, version: "0.2.0-rc.1" }));
    execFileSync("tar", ["-czf", bridge, "-C", dir, "package"]);
  }
  await writeFile(join(dir, "package/dist/index.js"), "export {};\n");
  await writeFile(join(dir, "package/dist/node/index.js"), "export {};\n");
  await pack("@leselang/bridge");
  await writeFile(worker, Buffer.from([1, 2, 3]));
  await writeFile(wasm, Buffer.from([0, 97, 115, 109, 1, 0, 0, 0]));
  const manifest = join(dir, "inventory.json");
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: "utf8" });
  const create = (...args) => run("create", "--source-root", source, "--bridge", bridge, ...args);
  const verify = (...args) => run("verify", "--manifest", manifest, "--bridge", bridge, ...args);
  return { dir, source, metadata, baseline, revision, manifest, bridge, worker, wasm, pack, run, create, verify };
}
function success(call) { assert.equal(call.status, 0, call.stderr); return call.stdout; }
function fails(call, expected) { assert.notEqual(call.status, 0); assert.match(call.stderr, expected); }

test("inventory distinguishes source baseline, clean checkout and untracked or modified source", async t => {
  const f = await fixture(t);
  const output = join(f.source, "target", "receipt.json");
  await mkdir(join(f.source, "target"));
  const create = (...more) => f.create("--worker", f.worker, ...more);
  const initial = JSON.parse(success(create()));
  assert.deepEqual(initial.baseline, f.baseline);
  assert.notEqual(f.baseline.source_revision, f.revision);
  assert.deepEqual(initial.checkout, { revision: f.revision, dirty: false });
  assert.equal(initial.artifacts.bridge.version, "0.2.0-rc.1");
  const packed = await readFile(f.bridge);
  assert.equal(initial.artifacts.bridge.sha256, createHash("sha256").update(packed).digest("hex"));
  assert.equal(initial.artifacts.bridge.bytes, packed.length);
  success(create("--output", output));
  assert.deepEqual(JSON.parse(success(create())), JSON.parse(await readFile(output, "utf8")));
  await writeFile(join(f.source, "new-source.rs"), "// work in progress");
  assert.equal(JSON.parse(success(create())).checkout.dirty, true);
  await rm(join(f.source, "new-source.rs"));
  await writeFile(join(f.source, ".gitignore"), "/target/\nchanged\n");
  assert.equal(JSON.parse(success(create())).checkout.dirty, true);
  fails(create("--output", output), /EEXIST/);
  assert.deepEqual(JSON.parse(await readFile(output, "utf8")), initial);
  fails(f.run("create", "--source-root", join(f.source, "packages"), "--bridge", f.bridge, "--wasm", f.wasm), /checkout root/);
});

test("standalone verification compares all requested artifact roles and the packed bridge identity", async t => {
  const f = await fixture(t);
  const native = ["--worker", f.worker], browser = ["--wasm", f.wasm];
  const manifest = JSON.parse(success(f.create(...native, ...browser)));
  await writeFile(f.manifest, JSON.stringify(manifest));
  // An installed verifier needs neither baseline metadata nor a Git repository.
  await rm(f.metadata);
  await rm(f.source, { force: true, recursive: true });
  success(f.verify(...native, ...browser));
  fails(f.verify(...native), /roles differ/);
  fails(f.verify(...browser), /roles differ/);
  fails(f.verify(), /at least one runtime/);
  await writeFile(f.manifest, JSON.stringify({ ...manifest, checkout: { revision: manifest.checkout.revision } }));
  fails(f.verify(...native, ...browser), /checkout identity/);
  manifest.artifacts.bridge.version = "9.0.0";
  await writeFile(f.manifest, JSON.stringify(manifest));
  fails(f.verify(...native, ...browser), /mismatch: bridge/);
  manifest.artifacts.bridge.version = "0.2.0-rc.1";
  await writeFile(f.manifest, JSON.stringify(manifest));
  await writeFile(f.worker, Buffer.from([3, 2, 1]));
  fails(f.verify(...native, ...browser), /mismatch: worker/);
  await writeFile(f.worker, Buffer.from([1, 2, 3]));
  await writeFile(f.wasm, Buffer.from([0, 97, 115, 109, 1, 0, 1, 0]));
  fails(f.verify(...native, ...browser), /mismatch: wasm/);
  await f.pack("other-bridge");
  fails(f.verify(...native, ...browser), /packed @leselang\/bridge/);
});

test("a browser-only inventory verifies Wasm and SDK without a native worker", async t => {
  const f = await fixture(t);
  success(f.create("--wasm", f.wasm, "--output", f.manifest));
  success(f.verify("--wasm", f.wasm));
  fails(f.verify("--wasm", f.wasm, "--worker", f.worker), /roles differ/);
  await writeFile(join(f.dir, "package/dist/node/worker-protocol.js"), "export const version = 1;\n");
  await f.pack("@leselang/bridge");
  fails(f.verify("--wasm", f.wasm), /mismatch: bridge/);
  await rm(join(f.dir, "package/dist/node/index.js"));
  await f.pack("@leselang/bridge");
  fails(f.create("--wasm", f.wasm), /dist\/node\/index\.js/);
});

test("a standalone native worker verifies without an SDK, and each artifact role is explicit", async t => {
  const f = await fixture(t);
  const create = (...args) => f.run("create", "--source-root", f.source, ...args);
  const verify = (...args) => f.run("verify", "--manifest", f.manifest, ...args);
  success(create("--worker", f.worker, "--output", f.manifest));
  success(verify("--worker", f.worker));
  fails(verify("--worker", f.worker, "--bridge", f.bridge), /roles differ/);
  fails(verify("--worker", f.worker, "--worker", f.wasm), /each option once/);
  fails(create("--wasm", f.wasm), /requires its packed bridge/);
  fails(create("--bridge", f.bridge), /at least one runtime/);
});

test("requiring the baseline selects only inventories of the clean recorded revision", async t => {
  const f = await fixture(t);
  const create = (...more) => f.create("--worker", f.worker, ...more);
  const verify = (...more) => f.verify("--worker", f.worker, ...more);
  async function checkDevelopmentInventory(reason) {
    fails(create("--require-baseline", "--output", f.manifest), reason);
    await assert.rejects(readFile(f.manifest), { code: "ENOENT" });
    success(create("--output", f.manifest));
    success(verify());
    fails(verify("--require-baseline"), reason);
    await rm(f.manifest);
  }
  await checkDevelopmentInventory(/revision differs from baseline/);
  await writeFile(f.metadata, JSON.stringify({ schema_version: 1, ...f.baseline, source_revision: f.revision }));
  success(create("--require-baseline", "--output", f.manifest));
  success(verify("--require-baseline"));
  await rm(f.manifest);
  await writeFile(join(f.source, "pending.rs"), "// uncommitted\n");
  await checkDevelopmentInventory(/requires a clean checkout/);
});
