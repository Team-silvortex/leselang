import { randomUUID } from "node:crypto";
import { createJobService, jobPrograms, openJobWindow } from "../receipt-jobs.mjs";
import { argumentText } from "../directory/records.mjs";
import { readDelegation, readRestart, recoveryProof, sameReference, sameSubject } from "./contract.mjs";

const reject = error => ({ status: "rejected", error, possiblePartialEffects: false });

export function openJobAuthority(hold, intentSlots, jobs = createJobService()) {
  const bindings = new Map();
  let submissions = 0, reads = 0;
  // Count entries to the mutation itself, independently of deduplication.
  const service = jobs.recovery ? jobs : {
    lookup: jobs.lookup,
    observe: jobs.observe,
    submit(key, value) {
      submissions++;
      return jobs.submit(key, value, bindings.get(key)?.evidence);
    },
  };
  const tasks = [
    { id: "submit", inputs: ["value"], effect: "write" },
    { id: "recover", inputs: [], effect: "read" },
  ];
  const objects = jobs.recovery
    ? jobs.intents().map(object => ({ object, tasks: tasks.filter(task => task.effect === "read") }))
    : Array.from({ length: intentSlots }, () => ({ object: randomUUID(), tasks }));
  return {
    manifest: { host: "jobs", objects },
    bind(value) {
      if (jobs.recovery) return reject("unknown_task");
      const evidence = value.profile === "lese.restart" ? readRestart(value) : readDelegation(value);
      const contract = evidence.origin ?? evidence;
      if (contract.recovery.proof && !jobs.record) return reject("recovery_requires_store");
      const key = contract.authority.object;
      if (bindings.has(key)) return reject("delegation_bound");
      try { jobs.record?.(evidence); }
      catch { return reject("job_store_unavailable"); }
      bindings.set(key, { contract, evidence });
      return { status: "bound" };
    },
    restore({ origin, record, reference, reader, subject }) {
      const evidence = record ? readRestart(record) : readDelegation(origin);
      const original = evidence.origin ?? evidence;
      if ((record && !sameSubject(subject, evidence.reader_subject)) ||
          !jobs.recovery || original.authority.object !== reference.object ||
          original.authority.host !== reference.host || !jobs.matches(evidence))
        return reject("evidence_mismatch");
      const recovery = record ? { ...original.recovery, reader } : original.recovery;
      const contract = readDelegation({ ...original, authority: reference, recovery });
      const previous = bindings.get(reference.object);
      if (previous && (previous.contract.recovery.reader !== recovery.reader ||
          JSON.stringify(previous.evidence) !== JSON.stringify(evidence) ||
          !sameReference(previous.contract.authority, reference))) return reject("delegation_bound");
      // Route this instance only. Compare reads with the unchanged reservation.
      bindings.set(reference.object, { contract, evidence });
      return { status: "bound" };
    },
    // Owner-only control for the independent job executor in this example.
    finish({ reference, status, result }) {
      const bound = bindings.get(reference.object)?.contract;
      const receipt = jobs.lookup(reference.object);
      const valid = status === "succeeded"
        ? argumentText(result) && argumentText(JSON.stringify({ receipt, status, result }))
        : status === "failed" && result === undefined;
      if (!bound || !sameReference(bound.authority, reference) || !receipt ||
          jobs.observe(receipt).status !== "queued" || !valid)
        return { error: "invalid_completion" };
      jobs.start(receipt);
      if (status === "succeeded") jobs.succeed(receipt, result);
      else jobs.fail(receipt);
      return jobs.observe(receipt);
    },
    snapshot: () => ({ submissions, jobs: jobs.size, reads }),
    async execute({ reference, task, arguments: args }, signal, log, caller) {
      const key = reference.object;
      const binding = bindings.get(key);
      if (!binding) return reject("delegation_required");
      const { contract, evidence } = binding;
      const submit = !jobs.recovery && task === contract.submit_task && caller === contract.caller;
      const recover = task === contract.recovery.task && caller === contract.recovery.reader;
      if (!sameReference(reference, contract.authority) || !(submit || recover)) return reject("delegation_mismatch");
      if (submit && jobs.lookup(key) !== null) return reject("already_submitted");
      const goal = contract.recovery.proof?.goal;
      if (submit && goal && args.value && args.value !== goal.postcondition) return reject("intent_mismatch");
      const capability = submit ? "jobs.submit" : "jobs.read";
      const window = openJobWindow(service, {
        grants: () => signal.aborted ? [] : [capability],
        beforeSubmitReply: jobs.record ? () => hold("after-commit") : undefined,
        readGoal: recover && goal ? intent => {
          if (key !== intent) throw new Error("intent_mismatch");
          return jobs.goal(evidence);
        } : undefined,
      });
      signal.addEventListener("abort", window.close, { once: true });
      let effects = 0;
      async function run(program, inputs) {
        const outcome = await window.run(program, inputs, log);
        signal.throwIfAborted();
        if (outcome.status !== "verified") throw new Error("unconfirmed");
        const report = JSON.parse(outcome.report);
        effects += report.effects;
        if (recover) reads += report.effects;
        return report.result.value;
      }
      try {
        if (submit) {
          await hold("before-submit");
          signal.throwIfAborted();
          const receipt = await run(jobPrograms.submit, { key, value: args.value });
          await hold("after-submit");
          return { status: "verified", possiblePartialEffects: false, effects, receipt };
        }
        const receipt = await run(jobPrograms.lookup, { key });
        await hold("after-lookup");
        signal.throwIfAborted();
        if (jobs.confirms && !jobs.confirms(evidence, receipt)) return reject("evidence_mismatch");
        const snapshot = goal ? JSON.parse(await run(jobPrograms.goal, { key })) : null;
        if (snapshot) {
          await hold("after-goal");
          signal.throwIfAborted();
        }
        const observation = receipt === null ? { status: "unknown", receipt: null, result: null }
          : JSON.parse(await run(jobPrograms.observe, { receipt }));
        if (observation?.receipt !== receipt) throw new Error("job_receipt_mismatch");
        await hold("after-observe");
        signal.throwIfAborted();
        if (jobs.confirms && !jobs.confirms(evidence, receipt, observation, snapshot)) return reject("evidence_mismatch");
        const outcome = { status: "verified", possiblePartialEffects: false, effects, observation };
        if (contract.recovery.proof) outcome.proof = recoveryProof(contract, observation.status, snapshot);
        return outcome;
      } finally {
        signal.removeEventListener("abort", window.close);
        window.close();
      }
    },
    close() { bindings.clear(); jobs.close?.(); },
  };
}
