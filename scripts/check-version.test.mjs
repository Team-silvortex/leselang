import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { checkHistory, checkVersion } from "./check-version.mjs";

const root = new URL("../", import.meta.url);
const read = path => readFileSync(new URL(path, root), "utf8");
const baseline = JSON.parse(read("project/version.json"));
function changing(path, replace) {
  return requested => requested === path ? replace(read(path)) : read(requested);
}

test("the released source pin and current installation guides agree", () => {
  assert.deepEqual(checkVersion(), baseline);
  for (const source_revision of ["HEAD", baseline.source_revision.slice(0, 7), "a".repeat(40)]) {
    assert.throws(() => checkVersion(changing("project/version.json", () =>
      JSON.stringify({ ...baseline, source_revision }))), /source_revision|source revision drift/);
  }
  assert.throws(() => checkVersion(changing("docs/embedding.md", text =>
    text.replace(baseline.source_revision, "b".repeat(40)))), /dependency pin drift/);
  assert.throws(() => checkVersion(changing("STATUS.md", text =>
    text.replace(`[${baseline.project_version} project revision]`, "[0.0.0 project revision]"))), /STATUS.md/);
});

test("stale local Rust versions and missing referenced packages fail in their own locks", () => {
  const amendPackage = text => text.replace(/\[\[package\]\]\s+name = "leselang-vm"[\s\S]*?(?=\[\[package\]\]|$)/, "");
  assert.throws(() => checkVersion(changing("consumer/Cargo.lock", amendPackage)), /missing local dependency leselang-vm/);
  assert.throws(() => checkVersion(changing("hosts/wasm/Cargo.lock", text =>
    text.replace(/(name = "leselang-vm"\s+version = )"[^"]+"/, '$1"9.9.9"'))), /version drift for leselang-vm/);
});

test("the independent job authority tracks the common Rust version in its own workspace", () => {
  const manifest = "consumer/rust-jobs/Cargo.toml", lock = "consumer/rust-jobs/Cargo.lock";
  assert.throws(() => checkVersion(changing(manifest, text => text.replace(/^version = ".+"$/m, 'version = "9.9.9"'))),
    error => error.message.includes(manifest + ": Rust package version drift"));
  assert.throws(() => checkVersion(changing(lock, text => text.replace(
    /(name = "leselang-job-authority"\s+version = )"[^"]+"/, '$1"9.9.9"'))),
    /version drift for leselang-job-authority/);
});

test("the Rust interface SDK and both member crates share one checked workspace lock", () => {
  const lock = "packages/rust/Cargo.lock";
  for (const dir of ["packages/rust", "packages/rust/macros", "packages/rust/schema"]) {
    const manifest = dir + "/Cargo.toml";
    const name = read(manifest).match(/^name = "([^"]+)"/m)[1];
    const stale = changing(manifest, text => text.replace(/^version = ".+"$/m, 'version = "9.9.9"'));
    assert.throws(() => checkVersion(stale), error => error.message.includes("version drift for " + name), dir);
    const missing = text => text.split("[[package]]")
      .filter(section => !section.includes('name = "' + name + '"')).join("[[package]]");
    assert.throws(() => checkVersion(changing(lock, missing)),
      error => error.message.includes(lock + ": missing " + dir), dir);
    assert.throws(() => checkVersion(changing("consumer/Cargo.lock", missing)),
      error => error.message.includes("consumer/Cargo.lock: missing local dependency " + name), dir);
  }
});

test("the consuming npm lock must agree with the SDK and with its own manifest", () => {
  const path = "consumer/javascript/package-lock.json";
  for (const key of ["", "../../packages/javascript"]) {
    const change = text => {
      const lock = JSON.parse(text);
      lock.packages[key].version = "9.9.9";
      return JSON.stringify(lock);
    };
    assert.throws(() => checkVersion(changing(path, change)), /root version drift|SDK version drift/);
  }
});

test("a coordinated SDK-only version change can retain the same project release baseline", () => {
  const sdk = JSON.parse(read("packages/javascript/package.json"));
  const candidate = "9.9.9-preview.1";
  const result = checkVersion(path => {
    const text = read(path);
    if (!path.endsWith("package.json") && !path.endsWith("package-lock.json")) return text;
    const doc = JSON.parse(text);
    for (const entry of [doc, ...Object.values(doc.packages ?? {})]) {
      if (entry.name === sdk.name) entry.version = candidate;
    }
    return JSON.stringify(doc);
  });
  assert.deepEqual(result, baseline);
});

function historyFixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), "lese-release-history-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = args => execFileSync("git", ["-c", "user.name=Lese Test", "-c", "user.email=test@example.invalid",
    "-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd, encoding: "utf8" }).trim();
  git(["init", "--quiet", "--object-format=sha1"]);
  git(["commit", "--quiet", "--allow-empty", "-m", "implementation"]);
  return { cwd, git, first: git(["rev-parse", "HEAD"]) };
}

test("release registration requires a commit reachable from a full checkout", t => {
  const { cwd, git, first } = historyFixture(t);
  const check = source_revision => checkHistory({ ...baseline, source_revision }, cwd);
  check(first);
  git(["commit", "--quiet", "--allow-empty", "-m", "record baseline"]);
  check(first);
  const tree = git(["rev-parse", "HEAD^{tree}"]);
  assert.throws(() => check(tree), /must identify a commit/);
  const orphan = git(["commit-tree", tree, "-m", "other history"]);
  assert.throws(() => check(orphan), /not reachable from HEAD/);
  assert.throws(() => check("0".repeat(40)), /Git history is unavailable/);
  const shallow = join(cwd, "shallow");
  git(["clone", "--quiet", "--depth=1", pathToFileURL(cwd).href, shallow]);
  assert.throws(() => checkHistory({ ...baseline, source_revision: git(["rev-parse", "HEAD"]) }, shallow),
    /needs complete Git history/);
});

test("updating all installation pins cannot reassign an already registered project version", t => {
  const { cwd, git, first } = historyFixture(t);
  mkdirSync(join(cwd, "project"));
  writeFileSync(join(cwd, "project/version.json"), JSON.stringify({ ...baseline, source_revision: first }));
  git(["add", "project/version.json"]);
  git(["commit", "--quiet", "-m", "register first release"]);
  // Recover an earlier registration even if the file disappears between versions.
  git(["rm", "--quiet", "project/version.json"]);
  git(["commit", "--quiet", "-m", "next implementation"]);
  const next = git(["rev-parse", "HEAD"]);
  const candidate = checkVersion(path => {
    const text = read(path);
    if (path === "project/version.json") return JSON.stringify({ ...baseline, source_revision: next });
    if (path === "README.md") return text.replace(/Source revision `[0-9a-f]+`/, `Source revision \`${next.slice(0, 7)}\``)
      .replace(baseline.source_revision, next);
    if (path === "docs/embedding.md") return text.replace(baseline.source_revision, next);
    return text;
  });
  assert.throws(() => checkHistory(candidate, cwd), /conflicting source revisions/);
  const [major, minor, patch] = baseline.project_version.split(".");
  checkHistory({ ...candidate, project_version: `${major}.${minor}.${BigInt(patch) + 1n}` }, cwd);
});

test("coordinated candidate checks include Python, both .NET projects and Tauri without moving the release pin", () => {
  const version = "8.7.6";
  // Keep this fixture coordinated even during an independent SDK release.
  const aligned = path => {
    const text = read(path);
    if (path.endsWith("Cargo.toml") || path.endsWith("Cargo.lock"))
      return text.replace(/^version = "[^"]+"/gm, `version = "${version}"`);
    if (path.endsWith("package.json") || path.endsWith("package-lock.json") || path.endsWith("tauri.conf.json"))
      return text.replace(/"version": "[^"]+"/g, `"version": "${version}"`);
    if (path.endsWith(".csproj")) return text.replace(/<Version>[^<]+/, `<Version>${version}`);
    if (path.endsWith("setup.cfg")) return text.replace(/^version = .+$/m, `version = ${version}`);
    return text;
  };
  for (const path of ["packages/python/setup.cfg", "packages/dotnet/LeseLang.Operations.csproj",
    "consumer/dotnet/LeseLang.Consumer.csproj", "hosts/tauri/tauri.conf.json"]) {
    const stale = file => file === path ? aligned(file).replace(version, "9.9.9") : aligned(file);
    assert.throws(() => checkVersion(stale, version), error => error.message.includes(path), path);
  }
  assert.deepEqual(checkVersion(aligned, version), baseline);
  assert.throws(() => checkVersion(aligned, "9.9.9"), /Cargo.toml/);
});
