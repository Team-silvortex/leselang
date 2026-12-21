// Test driver shared by the in-process launcher and its restartable peer.
import { prepareSave } from "../../agent/directory/transfer.mjs";

export function approve(agent, members) {
  const approvals = new Map(), selected = new Map();
  for (const member of members) {
    const ref = agent.resolve({ instance: member.instance });
    selected.set(ref.host, ref.instance);
    approvals.set(ref.instance, member.grant(ref, ref.host === "editor" ? "save_draft" : "inspect", agent));
  }
  return { approvals, selected, prepare: () => prepareSave(agent, approvals, selected) };
}

// Hold only the first completed delivery. Both the browser and the caller's
// verifier must have accepted the real report before the test can retire it.
export function holdDelivery(directory) {
  const held = Promise.withResolvers(), release = Promise.withResolvers();
  const drained = Promise.withResolvers();
  let used = false;
  return { held: held.promise, release: release.resolve, drained: drained.promise,
    directory: { ...directory, join(manifest, execute) {
      return directory.join(manifest, async (...args) => {
        const outcome = await execute(...args);
        if (!used) {
          used = true;
          held.resolve(outcome);
          await release.promise;
          setImmediate(drained.resolve);
        }
        return outcome;
      });
    } },
  };
}
