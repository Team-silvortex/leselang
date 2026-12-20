// Local test account source. The supervisor owns the two identities before
// either launcher starts. The launchers cannot request a subject by name.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { createAccountPairing } from "../directory/accounts.mjs";

export function demoAccountSource() {
  const issuer = crypto.randomUUID();
  const original = { issuer, subject: crypto.randomUUID() };
  const replacement = { issuer, subject: crypto.randomUUID() };
  return async (launcher, phase, args) => {
    const signIns = phase === "submit" ? [original] : [replacement, original, replacement, original];
    const child = fork(launcher, ["--account-switch", ...args], {
      execArgv: [], stdio: ["ignore", "pipe", "inherit", "ipc"], timeout: 15000,
    });
    let output = "", invalid = false;
    child.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
    child.on("message", event => {
      if (invalid) return;
      if (event !== "next-login" || !signIns.length) {
        invalid = true;
        if (child.connected) child.disconnect();
        return;
      }
      child.send(signIns.shift());
    });
    // Parent-initiated disconnect can suppress the combined close event.
    const [[status]] = await Promise.all([once(child, "exit"), once(child.stdout, "end"), once(child, "disconnect")]);
    if (invalid || status !== 0 || signIns.length) throw new Error("account_trial_failed");
    return JSON.parse(output);
  };
}

// Only the launcher has this dedicated channel to the trusted test source.
// Account changes never come from a guest task or the restart note.
export async function pairWithSupervisor() {
  if (!process.connected) throw new Error("missing_identity_source");
  const owner = createAccountPairing();
  let waiting;
  process.once("disconnect", () => {
    owner.signOut();
    waiting?.reject(new Error("identity_source_closed"));
  });
  async function nextLogin() {
    if (!process.connected) throw new Error("identity_source_closed");
    waiting = Promise.withResolvers();
    process.once("message", identity => waiting.resolve(identity));
    process.send("next-login");
    const identity = await waiting.promise;
    waiting = undefined;
    if (!process.connected) throw new Error("identity_source_closed");
    owner.signIn(identity);
  }
  await nextLogin();
  return { pairing: owner.pairing, nextLogin };
}

export async function switchDuringRead(account, d, b, ref, record) {
  const reader = d.instance;
  const assign = () => b.assignRecovery(record, ref, d.agent);
  const grant = () => b.grant(ref, "recover", d.agent);
  async function deniedAssignment() {
    try { await assign(); }
    catch (error) {
      if (error.message === "restart_not_eligible") return error.message;
      throw error;
    }
    throw new Error("unexpected_assignment");
  }
  const initialMismatch = await deniedAssignment();
  await account.nextLogin();
  const handle = await assign(), read = grant();
  const pending = d.recover(handle, read.permit);
  const held = await Promise.race([d.paused, pending]);
  assert.deepEqual(held, { status: "verified", hasObservation: true });
  await account.nextLogin();
  const wrongAccount = await deniedAssignment();
  assert.throws(() => grant(), /restart_not_eligible/);
  const lateReply = await pending;
  assert.deepEqual(lateReply, { status: "cancelled", error: "account_changed", possiblePartialEffects: false });

  // Re-pair and grant the original account before releasing the old pipe.
  await account.nextLogin();
  const fresh = await assign(), current = grant();
  assert.notEqual(handle, fresh);
  const oldHandle = (await d.recover(handle, current.permit)).error;
  const oldApproval = (await d.recover(fresh, read.permit)).error;
  await d.resume();
  return { handle: fresh, read: current, accountSwitch: {
    initialMismatch, sameReader: reader === d.instance, verifiedBeforeSwitch: held.hasObservation,
    oldGrantRevoked: read.signal.reason === "account_changed", wrongAccount, lateReply, oldHandle, oldApproval,
  } };
}
