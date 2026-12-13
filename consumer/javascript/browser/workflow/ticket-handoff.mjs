import { createHandoffReceiver, readHandoff, readObjectReference } from "@leselang/bridge";

// The trusted launcher pairs one fresh channel per submission. Only these two
// applications ever hold its ends. No pairing secret travels in the envelope.
function claim(port, id, signal) {
  const { promise, resolve, reject } = Promise.withResolvers();
  const stop = () => reject(new Error("handoff_unconfirmed"));
  port.onmessage = ({ data }) => resolve(data);
  port.onmessageerror = stop;
  port.addEventListener("close", stop, { once: true });
  signal.addEventListener("abort", stop, { once: true });
  port.postMessage(id);
  return promise.finally(() => {
    signal.removeEventListener("abort", stop);
    port.removeEventListener("close", stop);
  });
}

export function bindDraft(host, scope, revision) {
  let pending, check;
  function retire() {
    pending?.receiver.close();
    pending?.peer.close();
    pending = check = undefined;
  }
  function checkCommit() {
    if (!check) throw new Error("handoff_spent");
    check();
  }
  return {
    describe: host.describe,
    checkCommit,
    discardHandoff(id) { if (pending?.receiver.offer.id === id) retire(); },
    reserveHandoff(visit, peer) {
      retire();
      try {
        const receiver = createHandoffReceiver({
          id: crypto.randomUUID(), authorized: scope.authorized,
          currentTarget: () => ({ host: "draft", instance: scope.instance, object: "title",
            visit: scope.visit, revision: revision() }),
        });
        pending = { receiver, peer, visit };
        // A revocation may arrive before the delayed execute. Once claimed,
        // claim() observes closure until the source has answered.
        peer.addEventListener("close", () => {
          if (pending?.peer === peer && !pending.claimed) retire();
        }, { once: true });
        peer.start();
        return receiver.offer;
      } catch (error) { peer.close(); throw error; }
    },
    async executeHandoff(plan, signal, delivery, ports) {
      const attempt = pending;
      if (!attempt || attempt.claimed) throw new Error("handoff_spent");
      attempt.claimed = true;
      const { receiver, peer, visit } = attempt;
      try {
        if (ports.length || typeof delivery !== "string") throw new Error("invalid_handoff");
        const evidence = readHandoff(await claim(peer, receiver.offer.id, signal));
        signal.throwIfAborted();
        if (evidence.source.host !== "queue" || evidence.source.visit !== visit || evidence.source.object !== "display"
          || evidence.source_task !== "call_ticket" || evidence.target_task !== "save_draft" || evidence.input !== "title") {
          throw new Error("handoff_route");
        }
        check = receiver.accept(delivery, evidence, plan);
        const report = await host.execute(plan, signal);
        checkCommit();
        return report;
      } catch (error) { retire(); throw error; }
      finally { peer.close(); }
    },
    async verifyDetailed(report, plan, signal) {
      try {
        checkCommit();
        const result = await host.verifyDetailed(report, plan, signal);
        checkCommit();
        return result;
      } finally { retire(); }
    },
    close() { retire(); host.close(); },
  };
}

// Keep the source's evidence local until its own readback succeeds. The
// destination must still claim it on the paired channel before dispatch.
export function bindQueue(host, scope, display) {
  let pending;
  function retire() {
    if (!pending) return;
    pending.peer.onmessage = null;
    pending.peer.close();
    pending = undefined;
  }
  return {
    describe: host.describe,
    discardHandoff(id) { if (pending?.id === id) retire(); },
    async executeHandoff(plan, signal, offer, ports) {
      retire();
      try {
        if (ports.length !== 1 || plan.task !== "call_ticket" || scope.authorized() !== true
          || typeof offer?.id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(offer.id)) throw new Error("handoff_route");
        const target = readObjectReference(offer.target);
        if (target.host !== "draft" || target.object !== "title") throw new Error("handoff_route");
        const [peer] = ports;
        pending = { peer, id: offer.id, target };
        peer.addEventListener("close", () => { if (pending?.peer === peer) retire(); }, { once: true });
        peer.start();
        return await host.execute(plan, signal);
      } catch (error) {
        for (const peer of ports) peer.close();
        pending = undefined;
        throw error;
      }
    },
    async verifyDetailed(report, plan, signal) {
      try {
        const result = await host.verifyDetailed(report, plan, signal);
        if (!result.verified) { retire(); return result; }
        signal.throwIfAborted();
        if (!pending) throw new Error("handoff_spent");
        const { peer, id, target } = pending;
        const { revision, value } = display();
        const observed = JSON.parse(report).result;
        if (scope.authorized() !== true || observed.type !== "string" || observed.value !== value) {
          throw new Error("handoff_stale");
        }
        const handoff = readHandoff({
          schema_version: 1, profile: "lese.handoff", id,
          source: { host: "queue", instance: scope.instance, object: "display", visit: scope.visit, revision },
          target, source_task: "call_ticket", target_task: "save_draft", input: "title", value,
        });
        peer.onmessage = ({ data }) => {
          if (pending?.peer !== peer) return;
          try {
            const current = display();
            const live = data === id && scope.authorized() === true && current.revision === revision && current.value === value;
            peer.postMessage(live ? JSON.stringify(handoff) : null);
          } finally { retire(); }
        };
        return { ...result, handoff };
      } catch (error) { retire(); throw error; }
    },
    close() { retire(); host.close(); },
  };
}
