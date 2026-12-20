// A product shell and its application can each install their own copy of the SDK.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const sdk = fileURLToPath(new URL("../../../packages/javascript/", import.meta.url));
const executable = fileURLToPath(new URL(`../../../target/lean/leselang-agent-worker${process.platform === "win32" ? ".exe" : ""}`, import.meta.url));

async function install(directory, archive) {
  const target = join(directory, "node_modules/@leselang/bridge");
  await mkdir(target, { recursive: true });
  execFileSync("tar", ["-xzf", archive, "--strip-components=1", "-C", target]);
  await mkdir(join(directory, "agent"));
  for (const name of ["assistant", "application", "catalog", "dom-application", "worker"]) {
    await copyFile(new URL(`../agent/${name}.mjs`, import.meta.url), join(directory, "agent", name + ".mjs"));
  }
  await copyFile(new URL("../semantic-contract.mjs", import.meta.url), join(directory, "semantic-contract.mjs"));
  const entry = join(directory, "index.mjs");
  await writeFile(entry, `
    export { Bridge } from "@leselang/bridge";
    export { createDomButtonControl, createDomTextControl } from "@leselang/bridge/dom";
    export { createDomArticleApplication } from "./agent/dom-application.mjs";
    export { createPublicationAgent } from "./agent/assistant.mjs";
    export { createPublicationApplication } from "./agent/application.mjs";
  `);
  return import(pathToFileURL(entry));
}

async function checkDeclarations(directory) {
  await writeFile(join(directory, "right/application.mts"), `
    import { createRegisteredApplication, createDynamicRegisteredApplication } from "@leselang/bridge";
    export const fixed = createRegisteredApplication({});
    export const dynamic = createDynamicRegisteredApplication({ slot: null });
  `);
  await writeFile(join(directory, "left/host.mts"), `
    import type { RegisteredAgentHostOptions } from "@leselang/bridge";
    import { fixed, dynamic } from "../right/application.mjs";
    const connections: RegisteredAgentHostOptions["application"][] = [fixed, dynamic];
  `);
  execFileSync(process.execPath, [join(sdk, "node_modules/typescript/bin/tsc"), "--noEmit", "--strict",
    "--target", "ES2022", "--module", "NodeNext", "left/host.mts"], { cwd: directory, stdio: "inherit" });
}

let copies;
before(async () => {
  const directory = await mkdtemp(join(tmpdir(), "leselang-sdk-copies-"));
  after(() => rm(directory, { recursive: true, force: true }));
  const [packed] = JSON.parse(execFileSync("npm", ["pack", "--ignore-scripts", "--offline", "--json",
    "--pack-destination", directory, "--cache", join(directory, "cache")], { cwd: sdk, encoding: "utf8" }));
  const archive = join(directory, packed.filename);
  const left = await install(join(directory, "left"), archive);
  const right = await install(join(directory, "right"), archive);
  assert.notEqual(left.Bridge, right.Bridge);
  await checkDeclarations(directory);
  copies = [[left, right], [right, left]];
});

test("separate packed SDK copies cannot bind the same live DOM controls twice", () => {
  for (const [shell, plugin] of copies) {
    const app = plugin.createDomArticleApplication();
    const common = { changed() {}, read() { throw new Error("binding must not read"); } };
    const button = () => shell.createDomButtonControl({ ...common, element: app.elements.publish, onClick() {} });
    const field = () => shell.createDomTextControl({ ...common, element: app.elements.title, onInput() {} });
    try {
      assert.throws(button, /dom_control_already_bound/);
      assert.throws(field, /dom_control_already_bound/);
      app.manualInput("title", "original");
      assert.equal(app.eventCounts().title, 1);
    } finally { app.dispose(); }
    button().dispose();
    field().dispose();
  }
});

test("separate packed SDK copies publish once and verify the application through a fresh worker", async () => {
  for (const [shell, plugin] of copies) {
    const application = plugin.createPublicationApplication();
    let trace = "";
    const agent = shell.createPublicationAgent({ application, executable, onStderr: chunk => { trace += chunk; } });
    try {
      const saved = await agent.session.submit("task publish_article:Two copies");
      assert.equal(saved.status, "verified", saved.error);
      assert.equal(JSON.parse(saved.report).effects, 9);
      const read = await agent.session.submit("task read_publication");
      assert.equal(read.status, "verified", read.error);
      assert.deepEqual(JSON.parse(read.report).result, { type: "string", value: "Two copies" });
      assert.deepEqual([...trace.matchAll(/dispatch: gui\.(\w+)/gu)].map(match => match[1]), [
        "list", "find", "observe", "set_text", "observe", "find", "observe", "click", "observe",
        "find", "observe",
      ]);
      assert.deepEqual(application.snapshot(), { draft: "Two copies", published: "Two copies",
        status: "published", publishes: 1, resets: 0, unrelated: 0 });
    } finally { agent.close(); }
  }
});
