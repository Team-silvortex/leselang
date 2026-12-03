// Inventory supplied artifact bytes. This standalone verifier does not execute a worker.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { link, mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";

const root = fileURLToPath(new URL("../", import.meta.url));
const kind = "leselang.build-inventory";
const usage = "Usage: node build-manifest.mjs create [--worker PATH] [--wasm PATH] [--bridge SDK.tgz] [--source-root CHECKOUT] [--output PATH] [--require-baseline]\n"
  + "       node build-manifest.mjs verify --manifest PATH [--worker PATH] [--wasm PATH] [--bridge SDK.tgz] [--require-baseline]\n"
  + "Supply at least one runtime artifact. A Wasm distribution also requires its packed bridge SDK.";

function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}
function isRevision(value) {
  return typeof value === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
}
function isVersion(value) {
  return typeof value === "string" && /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(value);
}
function checkSource(baseline, checkout, requireBaseline) {
  requireValue(isVersion(baseline?.project_version) && isRevision(baseline?.source_revision), "Invalid published baseline");
  requireValue(isRevision(checkout?.revision) && typeof checkout?.dirty === "boolean", "Invalid checkout identity");
  if (requireBaseline) {
    requireValue(checkout.revision === baseline.source_revision, "Checkout revision differs from baseline");
    requireValue(checkout.dirty === false, "Baseline inventory requires a clean checkout");
  }
}

async function source(checkoutRoot) {
  const git = (...args) => execFileSync("git", ["-C", checkoutRoot, ...args], { encoding: "utf8", stdio: "pipe" });
  requireValue(await realpath(checkoutRoot) === await realpath(git("rev-parse", "--show-toplevel").trimEnd()), "Expected a Git checkout root");
  const sdk = JSON.parse(await readFile(resolve(checkoutRoot, "packages/javascript/package.json"), "utf8"));
  requireValue(sdk.name === "@leselang/bridge", "Expected a Lese source checkout");
  const { schema_version, project_version, source_revision } = JSON.parse(await readFile(resolve(root, "project/version.json"), "utf8"));
  requireValue(schema_version === 1, "Unsupported baseline metadata");
  const baseline = { project_version, source_revision };
  const checkout = { revision: git("rev-parse", "--verify", "HEAD").trimEnd(),
    dirty: git("status", "--porcelain=v1", "-z", "--untracked-files=normal").length !== 0 };
  return { baseline, checkout };
}

async function checkFile(path) {
  const info = await stat(path);
  requireValue(info.isFile() && info.size > 0, `Expected a nonempty artifact file: ${path}`);
}
async function runtimeDigest(path) {
  await checkFile(path);
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    bytes += chunk.length;
    hash.update(chunk);
  }
  requireValue(bytes > 0, `Empty runtime artifact: ${path}`);
  return { bytes, sha256: hash.digest("hex") };
}
async function bridgeDigest(path) {
  await checkFile(path);
  const packed = await readFile(path);
  // tar reads the same bytes we hash, including when a producer replaces the file.
  const tar = (...args) => execFileSync("tar", args, { input: packed, stdio: "pipe", encoding: "utf8", maxBuffer: 256 * 1024 });
  const { name, version } = JSON.parse(tar("-xOzf", "-", "package/package.json"));
  requireValue(name === "@leselang/bridge" && isVersion(version), "Expected the packed @leselang/bridge SDK");
  tar("-tzf", "-", "package/dist/index.js", "package/dist/node/index.js");
  return { name, version, bytes: packed.length, sha256: createHash("sha256").update(packed).digest("hex") };
}
async function artifacts(paths) {
  const inventory = {};
  if (paths.bridge) inventory.bridge = await bridgeDigest(paths.bridge);
  for (const role of ["worker", "wasm"]) {
    if (paths[role]) inventory[role] = await runtimeDigest(paths[role]);
  }
  return inventory;
}

async function writeNewInventory(path, json) {
  const dir = await mkdtemp(join(dirname(resolve(path)), ".lese-inventory-"));
  try {
    const staged = join(dir, "manifest");
    await writeFile(staged, json);
    // Publish complete bytes at once. A concurrent creator or existing file wins.
    await link(staged, path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function main([action, ...args]) {
  if (action === "--help") { console.log(usage); return; }
  requireValue(action === "create" || action === "verify", usage);
  const names = ["worker", "wasm", "bridge", ...(action === "create" ? ["output", "source-root"] : ["manifest"])];
  const options = Object.fromEntries(names.map(name => [name, { type: "string" }]));
  options["require-baseline"] = { type: "boolean" };
  const { values, tokens } = parseArgs({ args, tokens: true, options });
  requireValue(tokens.filter(t => t.kind === "option").length === Object.keys(values).length, "Supply each option once");
  requireValue((values.worker || values.wasm) && (!values.wasm || values.bridge), usage);
  if (action === "create") {
    const { baseline, checkout } = await source(values["source-root"] ?? root);
    checkSource(baseline, checkout, values["require-baseline"]);
    const manifest = { schema_version: 1, kind, baseline, checkout, artifacts: await artifacts(values) };
    const json = JSON.stringify(manifest, null, 2) + "\n";
    // Capture the source tree before creating any output. Use target/ for local receipts.
    if (values.output) await writeNewInventory(values.output, json);
    else process.stdout.write(json);
    return;
  }
  requireValue(values.manifest, usage);
  const receipt = JSON.parse(await readFile(values.manifest, "utf8"));
  requireValue(receipt?.schema_version === 1 && receipt?.kind === kind, "Unsupported build inventory");
  checkSource(receipt.baseline, receipt.checkout, values["require-baseline"]);
  const expected = receipt.artifacts;
  const roles = names.filter(name => name !== "manifest" && values[name]);
  requireValue(expected && isDeepStrictEqual(Object.keys(expected).sort(), roles.sort()), "Artifact roles differ from the inventory");
  const actual = await artifacts(values);
  for (const role of roles) {
    requireValue(isDeepStrictEqual(actual[role], expected[role]), `Artifact mismatch: ${role}`);
  }
  console.log(`Verified artifact bytes: ${roles.join(", ")}`);
}

try { await main(process.argv.slice(2)); }
catch (error) { console.error(error.message); process.exitCode = 1; }
