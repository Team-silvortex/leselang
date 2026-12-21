import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, readdir, lstat } from "node:fs/promises";
import test from "node:test";

const root = new URL("../", import.meta.url);
const output = new URL("target/lese-site/", root);
const path = name => new URL(name, output);
const { project_version, source_revision } = JSON.parse(await readFile(new URL("project/version.json", root)));

test("both landing pages work from the repository subpath and publish only site assets", async () => {
  assert.ok(existsSync(path("index.html")), "build the Lese developer site before testing");
  const names = await readdir(output);
  assert.ok(names.includes("social.png"), "the social image must ship with both languages");
  const card = await readFile(path("social.png"));
  assert.deepEqual([card.readUInt32BE(16), card.readUInt32BE(20)], [1280, 640]);
  assert.deepEqual(names.map(name => name.replace(/-[A-Z0-9]{8}\./, ".")).sort(),
    ["app.js", "demo.js", "index.html", "leselang_registered_wasm.wasm", "mark.svg", "social.png", "style.css", "zh.html"]);
  for (const name of names) assert.ok((await lstat(path(name))).isFile(), name);
  for (const [page, lang, other] of [["index.html", "en", "zh.html"], ["zh.html", "zh-CN", "index.html"]]) {
    const html = await readFile(path(page), "utf8");
    assert.ok(html.includes(`<html lang="${lang}">`));
    assert.ok(html.includes(`href="./${other}"`));
    assert.ok(html.includes(project_version) && html.includes(source_revision));
    assert.ok(html.includes('property="og:image" content="https://team-silvortex.github.io/leselang/social.png"'));
    assert.match(html, /<meta http-equiv="Content-Security-Policy".*connect-src 'self'/);
    assert.doesNotMatch(html, /unsafe-inline|<script(?![^>]*src=)|\/Users\/|localhost|127\.0\.0\.1/);
    const ids = Array.from(html.matchAll(/ id="([^"]+)"/g), m => m[1]);
    assert.equal(new Set(ids).size, ids.length);
    assert.ok(ids.includes("playground"));
    for (const [, kind, url] of html.matchAll(/ (href|src)="([^"]+)"/g)) {
      if (url.startsWith("#")) assert.ok(ids.includes(url.slice(1)), url);
      else if (url.startsWith("./")) assert.ok(existsSync(path(url)), url);
      else {
        assert.equal(kind, "href");
        assert.ok(url.startsWith("https://github.com/Team-silvortex/leselang")
          || url.startsWith("https://team-silvortex.github.io/leselang/"), url);
        const file = url.match(/\/(?:tree|blob)\/[^/]+\/(.+?)(?:#.*)?$/)?.[1];
        if (file) assert.ok(existsSync(new URL(file, root)), file);
      }
    }
  }
});

test("the playground serves the actual compiler and VM without shipping a source checkout", async () => {
  const name = (await readdir(output)).find(n => n.endsWith(".wasm"));
  const wasm = await readFile(path(name));
  assert.deepEqual(wasm, await readFile(new URL("target/wasm32-unknown-unknown/release/leselang_registered_wasm.wasm", root)));
  const module = await WebAssembly.compile(wasm);
  const entryPoints = WebAssembly.Module.exports(module).map(e => e.name);
  assert.ok(entryPoints.includes("lese_run") && entryPoints.includes("lese_describe"));
});
