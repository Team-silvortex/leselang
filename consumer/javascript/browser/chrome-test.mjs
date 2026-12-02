// Privately drive an isolated Chrome process through the DevTools pipe.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { withBrowserPage } from "./chrome-page.mjs";

export function launchChrome(profile) {
  const executable = process.env.CHROME_BIN || (process.platform === "darwin"
    ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "chromium");
  const child = spawn(executable, [
    "--headless", "--remote-debugging-pipe", "--no-first-run", "--no-default-browser-check",
    "--disable-background-networking", "--disable-extensions", `--user-data-dir=${profile}`, "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"] });
  const messages = new EventEmitter();
  const stopped = new AbortController();
  const closed = new Promise((resolve) => child.once("close", (code, signal) => {
    stopped.abort(new Error(`Chrome closed (${code ?? signal})\n${stderr}`));
    resolve();
  }));
  let stderr = "", buffer = "", serial = 0;
  child.stderr.setEncoding("utf8").on("data", (part) => { stderr = (stderr + part).slice(-2000); });
  const fail = (error) => stopped.abort(error);
  child.on("error", fail);
  child.stdio[3].on("error", fail);
  child.stdio[4].on("error", fail).setEncoding("utf8").on("data", (part) => {
    buffer += part;
    let end;
    while ((end = buffer.indexOf("\0")) >= 0) {
      const packet = buffer.slice(0, end);
      buffer = buffer.slice(end + 1);
      const message = JSON.parse(packet);
      if (message.id !== undefined) messages.emit(String(message.id), message);
      else if (message.sessionId && message.method) {
        messages.emit(message.sessionId, message.method, message.params);
      }
    }
  });

  async function command(method, params = {}, sessionId) {
    stopped.signal.throwIfAborted();
    const id = ++serial;
    const signal = AbortSignal.any([stopped.signal, AbortSignal.timeout(15_000)]);
    const response = once(messages, String(id), { signal });
    child.stdio[3].write(JSON.stringify({ id, method, params, sessionId }) + "\0");
    const [message] = await response;
    if (message.error) throw new Error(`${method}: ${message.error.message}`);
    return message.result;
  }

  return {
    command,
    watch(sessionId, listener) {
      messages.on(sessionId, listener);
      return () => messages.off(sessionId, listener);
    },
    async close() {
      if (!stopped.signal.aborted) {
        // Closing the pipe also asks Chrome to exit and release its temporary profile.
        child.stdio[3].end();
      }
      const kill = setTimeout(() => child.kill("SIGKILL"), 3000);
      try { await closed; } finally { clearTimeout(kill); }
    },
  };
}

// Drive the same agent form in both single-page applications.
export function withAgentPage(browser, url, browserContextId, exercise) {
  return withBrowserPage(browser, url, browserContextId, async ({ read, waitFor, send, click }) => {
    await waitFor('document.querySelector("#submit:enabled") !== null', "the agent form");
    assert.equal(await read("document.documentElement.dataset.runtime"), url.protocol === "file:" ? "wasm" : "native");
    async function submit(message) {
      await read('document.querySelector("#message").focus(); document.querySelector("#message").select()');
      await send("Input.insertText", { text: message });
      await click("#submit");
      await waitFor('["verified", "failed", "cancelled"].includes(document.querySelector("#outcome")?.dataset.status) && document.querySelector("#submit:enabled") !== null', "the submitted task");
      return read(`({
        status: document.querySelector("#outcome").dataset.status,
        reason: document.querySelector("#outcome").dataset.predicate,
        partial: document.querySelector("#outcome").dataset.partialEffects,
        outcome: document.querySelector("#outcome").textContent,
        source: document.querySelector("#generated-source").textContent,
        report: document.querySelector("#report").textContent,
      })`);
    }
    return exercise({ read, submit });
  });
}
