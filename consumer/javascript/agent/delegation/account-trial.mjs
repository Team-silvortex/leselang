// Delegation recovery trials with a test supervisor or local host sessions.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { isDeepStrictEqual as same } from "node:util";
import { createAccountPairing } from "../directory/accounts.mjs";

// Only used by --account-switch. The supervisor owns both identities before
// either launcher starts. The launchers cannot request a subject by name.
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

async function deniedAssignment(assign) {
  try { await assign(); }
  catch (error) {
    if (error.message === "restart_not_eligible") return error.message;
    throw error;
  }
  throw new Error("unexpected_assignment");
}

export async function switchDuringRead(account, d, b, ref, record) {
  const reader = d.instance;
  const assign = () => b.assignRecovery(record, ref, d.agent);
  const grant = () => b.grant(ref, "recover", d.agent);
  const initialMismatch = await deniedAssignment(assign);
  await account.nextLogin();
  const handle = await assign(), read = grant();
  const pending = d.recover(handle, read.permit);
  const held = await Promise.race([d.paused, pending]);
  assert.deepEqual(held, { status: "verified", hasObservation: true });
  await account.nextLogin();
  const wrongAccount = await deniedAssignment(assign);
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

// Keep D alive across all three logins. Each assignment still needs its
// own read grant, even when the same application and principal return.
export async function switchProfiles(account, d, b, ref, record, second, order) {
  const reader = d.instance;
  const otherRef = d.agent.resolve({ instance: b.instance, object: second.origin.authority.object });
  async function approve(value, target) {
    const handle = await b.assignRecovery(value, target, d.agent);
    return { handle, read: b.grant(target, "recover", d.agent) };
  }
  const first = await approve(record, ref);
  const pending = d.recover(first.handle, first.read.permit);
  const held = await Promise.race([d.paused, pending]);
  assert.deepEqual(held, { status: "verified", hasObservation: true });
  // A separate read has reached the application, but the UI has not
  // displayed it yet. The original verified reply is still inside D.
  const publishFirst = await account.prepareDisplay(d, first.handle, first.read);
  const replays = [], latePublications = [], retired = [];
  async function replay(previous, current, notify, publish, release = false) {
    const seen = [];
    for (const event of order) {
      if (event === "receipt") {
        if (release) await d.resume();
        latePublications.push(publish());
        // Round-trip on D's own pipe before delivering the next notification.
        retired.push({
          reason: previous.read.signal.reason,
          handle: await d.recover(previous.handle, current.read.permit),
          grant: await d.recover(current.handle, previous.read.permit),
        });
      } else assert.equal(notify(event), true);
      assert.equal(current.read.signal.aborted, false);
      seen.push(event);
    }
    replays.push(seen);
  }
  const oldPrimary = account.login("other");
  const interrupted = await pending;
  const wrongAccount = [await deniedAssignment(() => b.assignRecovery(record, ref, d.agent))];
  const middle = await approve(second, otherRef);
  const publishOther = await account.prepareDisplay(d, middle.handle, middle.read);
  assert.equal(publishOther(), true);
  await replay(first, middle, oldPrimary, publishFirst);
  const other = account.visible;

  const oldOther = account.login("primary");
  const clearedOnReturn = account.visible === null;
  wrongAccount.push(await deniedAssignment(() => b.assignRecovery(second, otherRef, d.agent)));
  assert.throws(() => b.grant(ref, "recover", d.agent), /restart_not_eligible/);
  const fresh = await approve(record, ref);
  const publishCurrent = await account.prepareDisplay(d, fresh.handle, fresh.read);
  assert.equal(publishCurrent(), true);
  await replay(middle, fresh, oldOther, publishOther);
  await replay(first, fresh, oldPrimary, publishFirst, true);
  return { ...fresh, sessions: {
    sameReader: reader === d.instance, verifiedBeforeSwitch: held.hasObservation,
    interrupted, wrongAccount, other, retired, replays, latePublications,
    clearedOnReturn, freshGrantsLive: !fresh.read.signal.aborted, returned: account.visible,
  } };
}

// Keep private identities and receipts inside this test harness. Compare each
// accepted display against the reservation and the independently reopened DB.
export function summarizeSessions(runs, fixture, { primary, other, profiles, otherWrite, jobs }) {
  const first = primary.origin.authority.object;
  const second = other.origin.authority.object;
  const conclusion = otherWrite.receipt === null ? "unresolved" : "request_succeeded";
  const paired = same(primary.reader_subject, profiles.primary) && same(other.reader_subject, profiles.other) &&
    !same(profiles.primary, profiles.other) && first !== second && second === otherWrite.intent;
  function matches(display, intent) {
    const job = jobs.find(job => job.intent === intent);
    const expected = job ? { status: job.status, receipt: job.receipt, result: job.result }
      : { status: "unknown", receipt: null, result: null };
    return display.status === "verified" && display.proof.intent === intent && same(display.observation, expected);
  }
  const trials = runs.map(run => run.sessions);
  return {
    orders: trials.length,
    cancelledReads: trials.filter(s => same(s.interrupted, fixture.delivery)).length,
    wrongAccountDenials: trials.flatMap(s => s.wrongAccount).filter(code => code === fixture.unpaired).length,
    blockedUpdates: trials.flatMap(s => s.latePublications).filter(accepted => accepted === false).length,
    grantsPreserved: trials.every(s => s.freshGrantsLive),
    retiredAccessDenied: trials.every(s => s.retired.length === 3 && s.retired.every(({ reason, handle, grant }) =>
      reason === fixture.delivery.error && same(handle, fixture.retired_handle) && same(grant, fixture.retired_grant))),
    matchedBothAccounts: paired && runs.every(({ sessions: s, observation, proof, query, submit, withoutGrant }, i) => {
      const order = fixture.host_sessions.late_orders[i];
      return s.sameReader && s.verifiedBeforeSwitch && s.clearedOnReturn && same(s.replays, [order, order, order]) &&
        matches(s.other, second) && matches(s.returned, first) && s.other.proof.conclusion === conclusion &&
        same(s.returned.observation, observation) && same(s.returned.proof, proof) && same(proof, runs[0].proof) &&
        query === "verified" && submit === "unknown_task" && withoutGrant === "permission_denied";
    }),
  };
}
