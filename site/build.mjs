import { readFile, mkdir, writeFile, copyFile, readdir, unlink } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { page } from "./page.mjs";

// Use the same pinned bundler as the offline Consumers.
const root = new URL("../", import.meta.url);
const buildTools = createRequire(new URL("consumer/javascript/browser/offline/package.json", root));
const version = JSON.parse(await readFile(new URL("project/version.json", root)));
const target = new URL("target/lese-site/", root);
const { outputFiles } = await buildTools("esbuild").build({
  absWorkingDir: fileURLToPath(root),
  entryPoints: ["site/app.mjs", "site/style.css"], outdir: fileURLToPath(target),
  bundle: true, platform: "browser", format: "esm", target: "es2022", minify: true,
  splitting: true, write: false, entryNames: "[name]-[hash]", loader: { ".wasm": "file" },
});
const files = outputFiles.map(file => basename(file.path));
const asset = name => files.find(file => file.startsWith(name + "-"));
await mkdir(target, { recursive: true });
// Only retire fingerprinted assets produced by this build. Validation rejects
// unexpected files before a Pages artifact is uploaded.
for (const old of await readdir(target)) {
  if (/^(app|style|demo|chunk|leselang_registered_wasm)-[A-Z0-9]{8}\.(js|css|wasm)$/.test(old) && !files.includes(old)) {
    await unlink(new URL(old, target));
  }
}
for (const { path, contents } of outputFiles) await writeFile(path, contents);
await copyFile(new URL("docs/brand/mark.svg", root), new URL("mark.svg", target));
for (const lang of ["en", "zh-CN"]) {
  await writeFile(new URL(lang === "en" ? "index.html" : "zh.html", target),
    page(lang, version, asset("app"), asset("style")));
}
console.log("Staged", version.project_version, ...files);
