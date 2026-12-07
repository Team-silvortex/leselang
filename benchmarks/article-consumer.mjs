import { registerHooks } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const defaultDirectory = fileURLToPath(new URL("../consumer/javascript/agent/", import.meta.url));

/** Load each candidate's independent Consumer against its matching SDK, including bare package imports. */
export async function loadArticleConsumer(entry, directory = defaultDirectory) {
  const sdkUrl = pathToFileURL(resolve(entry));
  const sdk = await import(sdkUrl);
  const hook = registerHooks({ resolve(specifier, context, next) {
    return specifier === "@leselang/bridge"
      ? { url: sdkUrl.href, shortCircuit: true } : next(specifier, context);
  } });
  try {
    const applicationUrl = pathToFileURL(resolve(directory, "multi-input-application.mjs"));
    const catalogUrl = pathToFileURL(resolve(directory, "multi-input-catalog.mjs"));
    const { createArticleApplication } = await import(applicationUrl);
    const start = process.hrtime.bigint();
    const { createArticleCatalog } = await import(catalogUrl);
    const catalogLoadNs = Number(process.hrtime.bigint() - start);
    return { sdk, sdkUrl, createArticleApplication, createArticleCatalog, catalogLoadNs };
  } finally {
    hook.deregister();
  }
}
