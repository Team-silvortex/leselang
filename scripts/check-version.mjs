import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { pathToFileURL } from "node:url";

const root = new URL("../", import.meta.url);
const readFile = path => readFileSync(new URL(path, root), "utf8");
const referenceWorkspaces = [
  "consumer", "consumer/rust-jobs", "hosts/appkit", "hosts/macos-ax", "hosts/registered",
  "hosts/registered/tests/consumer", "hosts/tauri", "hosts/wasm",
];

function validateBaseline(baseline) {
  assert.equal(baseline.schema_version, 1, "unsupported project/version.json schema");
  const { project_version: version, source_revision: revision } = baseline;
  assert.equal(typeof version, "string", "expected a project_version string");
  assert.match(version, /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/, "expected the released project version");
  assert.equal(typeof revision, "string", "expected a source_revision string");
  assert.match(revision, /^[0-9a-f]{40}$/, "expected a full source_revision");
}

function checkSource(read, baseline) {
  const { project_version: version, source_revision: revision } = baseline;
  const header = read("README.md").split(/\r?\n/).find(line => line.startsWith("**Project version "));
  assert.ok(header?.startsWith(`**Project version ${version}**`), "README.md project version drift");
  const pin = header.match(/\[Source revision `([0-9a-f]+)`\]\(https:\/\/github\.com\/Team-silvortex\/leselang\/commit\/([0-9a-f]+)\)/);
  assert.ok(pin && pin[1].length >= 7 && revision.startsWith(pin[1]) && pin[2] === revision, "README.md source revision drift");
  for (const [path, marker] of [
    ["STATUS.md", /^The \[([^\s]+) project revision\]/m],
    ["docs/README.md", /^These guides cover the \[LeseLang ([^\s]+) source baseline\]/m],
    ["docs/javascript-sdk.md", /The project baseline is ([^\s]+)/],
    ["docs/embedding.md", /this dependency pins the LeseLang ([^\s]+) source revision/],
  ]) assert.equal(read(path).match(marker)?.[1], version, `${path}: expected project baseline ${version}`);
  const cargoPin = read("docs/embedding.md").match(/^leselang-vm = \{ git = "https:\/\/github\.com\/Team-silvortex\/leselang\.git", rev = "([^"]+)" \}/m);
  assert.equal(cargoPin?.[1], revision, "docs/embedding.md dependency pin drift");
}

// Read literal name/version fields in the repository's package sections and
// Cargo-generated lock records. Cargo's --locked checks own graph resolution.
function cargoIdentity(section, path) {
  const name = section.match(/^name\s*=\s*"([^"]+)"/m)?.[1];
  const version = section.match(/^version\s*=\s*"([^"]+)"/m)?.[1];
  assert.ok(name && version, `${path}: missing package identity`);
  return { name, version };
}

function checkRust(read, candidate) {
  const crates = readdirSync(new URL("crates/", root), { withFileTypes: true })
    .filter(entry => entry.isDirectory()).map(entry => `crates/${entry.name}`);
  // A workspace lock covers all its local members, including nested SDK crates.
  const workspaces = [
    ["", crates],
    ["packages/rust", ["packages/rust", "packages/rust/macros", "packages/rust/schema"]],
    ...["tools/leselang-dev", ...referenceWorkspaces].map(dir => [dir, [dir]]),
  ];
  const packages = new Map(), names = new Map();
  for (const dir of workspaces.flatMap(([, members]) => members)) {
    const path = `${dir}/Cargo.toml`;
    const section = read(path).split(/^\[package\]\s*$/m)[1]?.split(/^\[/m)[0] ?? "";
    const { name, version } = cargoIdentity(section, path);
    assert.ok(!packages.has(name), `${path}: duplicate Rust package ${name}`);
    if (candidate !== undefined) assert.equal(version, candidate, `${path}: expected candidate ${candidate}`);
    packages.set(name, version);
    names.set(dir, name);
  }
  const rustVersion = packages.get("leselang-vm");
  assert.ok(rustVersion, "missing leselang-vm");
  for (const dir of [...crates, ...referenceWorkspaces]) {
    assert.equal(packages.get(names.get(dir)), rustVersion, `${dir}/Cargo.toml: Rust package version drift`);
  }
  for (const [dir, members] of workspaces) {
    const path = dir ? `${dir}/Cargo.lock` : "Cargo.lock";
    const contents = read(path);
    const locked = new Set();
    for (const section of contents.split(/^\[\[package\]\]\s*$/m).slice(1)) {
      if (/^source\s*=/m.test(section)) continue;
      const { name, version } = cargoIdentity(section, path);
      assert.equal(version, packages.get(name), `${path}: version drift for ${name}`);
      assert.ok(!locked.has(name), `${path}: duplicate local package ${name}`);
      locked.add(name);
    }
    for (const member of members) assert.ok(locked.has(names.get(member)), `${path}: missing ${member}`);
    for (const [, dep] of contents.matchAll(/^ "(leselang-[^ "\n]+)(?: [^"\n]+)?",?$/gm)) {
      if (packages.has(dep)) assert.ok(locked.has(dep), `${path}: missing local dependency ${dep}`);
    }
  }
}

function checkJavascript(read, candidate) {
  const sdk = JSON.parse(read("packages/javascript/package.json"));
  assert.equal(sdk.name, "@leselang/bridge", "unexpected SDK package name");
  assert.ok(typeof sdk.version === "string" && sdk.version, "missing SDK package version");
  for (const dir of ["packages/javascript", "hosts/tauri", "consumer/javascript", "consumer/javascript/browser/offline"]) {
    const pkg = JSON.parse(read(`${dir}/package.json`));
    if (candidate !== undefined) assert.equal(pkg.version, candidate, `${dir}/package.json: expected candidate ${candidate}`);
    const path = `${dir}/package-lock.json`;
    const lock = JSON.parse(read(path));
    for (const entry of [lock, lock.packages?.[""]]) {
      assert.equal(entry?.name, pkg.name, `${path}: root name drift`);
      assert.equal(entry?.version, pkg.version, `${path}: root version drift`);
    }
    const bridge = pkg.dependencies?.[sdk.name];
    if (!bridge) continue;
    const link = lock.packages[`node_modules/${sdk.name}`];
    assert.equal(lock.packages[""].dependencies?.[sdk.name], bridge, `${path}: SDK dependency drift`);
    assert.ok(link?.link === true && bridge === `file:${link.resolved}`, `${path}: SDK link drift`);
    const target = lock.packages[link.resolved];
    assert.ok(target?.name === sdk.name && target.version === sdk.version, `${path}: SDK version drift`);
  }
}

// An explicitly coordinated build may advance ahead of the published pin.
// Only inspect the literal version declarations used by these projects.
function checkOtherPackages(read, candidate) {
  const config = "hosts/tauri/tauri.conf.json";
  assert.equal(JSON.parse(read(config)).version, candidate, `${config}: expected candidate ${candidate}`);
  const dotnet = /^\s*<Version>([^<]+)<\/Version>\s*$/gm;
  for (const [path, pattern] of [
    ["packages/dotnet/LeseLang.Operations.csproj", dotnet],
    ["consumer/dotnet/LeseLang.Consumer.csproj", dotnet],
    ["packages/python/setup.cfg", /^version\s*=\s*(\S+)\s*$/gm],
  ]) {
    const versions = Array.from(read(path).matchAll(pattern), match => match[1]);
    assert.deepEqual(versions, [candidate], `${path}: expected candidate ${candidate}`);
  }
}

export function checkVersion(read = readFile, candidate) {
  const baseline = JSON.parse(read("project/version.json"));
  validateBaseline(baseline);
  checkSource(read, baseline);
  checkRust(read, candidate);
  checkJavascript(read, candidate);
  if (candidate !== undefined) checkOtherPackages(read, candidate);
  return baseline;
}

export function checkHistory(baseline, cwd = root) {
  validateBaseline(baseline);
  const revision = baseline.source_revision;
  const git = args => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8",
      env: { ...process.env, GIT_NO_LAZY_FETCH: "1", GIT_NO_REPLACE_OBJECTS: "1" } });
    if (result.error) throw result.error;
    return result;
  };
  const shallow = git(["rev-parse", "--is-shallow-repository"]);
  assert.ok(shallow.status === 0 && shallow.stdout.trim() === "false",
    "release registration needs complete Git history; use a full clone or fetch the missing history");
  const type = git(["cat-file", "-t", revision]);
  assert.equal(type.status, 0, `Git history is unavailable for ${revision}; use a checkout containing the release commit`);
  assert.equal(type.stdout.trim(), "commit", `source_revision ${revision} must identify a commit`);
  const ancestor = git(["merge-base", "--is-ancestor", revision, "HEAD"]);
  assert.equal(ancestor.status, 0, `source_revision ${revision} is not reachable from HEAD in this checkout's history`);

  // Read each distinct registration ever reachable at this path, including
  // records later deleted or superseded by a different project version.
  const file = "project/version.json";
  const objects = git(["rev-list", "--full-history", "--objects", "HEAD", "--", file]);
  assert.equal(objects.status, 0, "failed to enumerate historical release registrations");
  const registered = new Map([[baseline.project_version, revision]]);
  for (const row of objects.stdout.split(/\r?\n/)) {
    const [oid, name] = row.split(" ");
    if (name !== file) continue;
    const blob = git(["cat-file", "blob", oid]);
    assert.equal(blob.status, 0, `failed to read historical release registration ${oid}`);
    const record = JSON.parse(blob.stdout);
    validateBaseline(record);
    const known = registered.get(record.project_version);
    assert.ok(!known || known === record.source_revision,
      `project version ${record.project_version} has conflicting source revisions ${known} and ${record.source_revision}`);
    registered.set(record.project_version, record.source_revision);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    const candidate = args[0] === "--candidate" && args.length === 2 ? args[1] : undefined;
    const history = args.length === 1 && args[0] === "--history";
    if (args.length && !history && candidate === undefined) {
      throw new Error("Usage: node scripts/check-version.mjs [--history | --candidate VERSION]");
    }
    const baseline = checkVersion(readFile, candidate);
    if (candidate !== undefined) console.log(`Coordinated package versions match candidate ${candidate}.`);
    if (history) {
      checkHistory(baseline);
      console.log(`Release commit ${baseline.source_revision} is reachable from HEAD. Historical version pins agree.`);
    }
    console.log(`LeseLang ${baseline.project_version} source baseline ${baseline.source_revision} and package locks verified.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
