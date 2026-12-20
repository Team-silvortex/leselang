import assert from "node:assert/strict";
import test from "node:test";
import * as hosts from "../agent/directory/directory.mjs";

const primary = { issuer: "application", subject: "reviewer" };
const other = { issuer: "application", subject: "auditor" };
const menu = { host: "views", objects: [{ object: "selection",
  tasks: [{ id: "read", inputs: [], effect: "read" }] }] };
const denied = { status: "rejected", error: "permission_denied", possiblePartialEffects: false };

test("an owner pairing retires grants on both sides without changing the application instance", async () => {
  const dir = hosts.createHostDirectory();
  const account = hosts.createAccountPairing();
  const reader = dir.connect({ accountPairing: account.pairing });
  const view = dir.join(menu, () => ({ status: "verified" }));
  const ref = reader.agent.resolve({ instance: view.instance });
  const invoke = permit => reader.agent.invoke(ref, "read", {}, permit);
  const grant = () => view.grant(ref, "read", reader.agent);
  const independent = view.grant(ref, "read");
  assert.throws(grant, /account_required/);
  account.signIn(primary);
  const first = grant();
  assert.equal((await invoke(first.permit)).status, "verified");
  account.signIn(other);
  assert.equal(first.signal.reason, "account_changed");
  assert.deepEqual(await invoke(first.permit), denied);
  const second = grant();
  assert.equal((await invoke(second.permit)).status, "verified");
  account.signOut();
  assert.equal(second.signal.reason, "account_changed");
  assert.throws(grant, /account_required/);
  account.signIn(primary);
  assert.deepEqual(await invoke(first.permit), denied);
  const third = grant();
  account.signIn({ ...primary });
  assert.equal(third.signal.reason, "account_changed");
  const fourth = grant();
  const local = dir.join(menu, () => ({ status: "verified" }), { accountPairing: account.pairing });
  const dest = reader.agent.resolve({ instance: local.instance });
  const inbound = local.grant(dest, "read");
  const outbound = view.grant(ref, "read", local.agent);
  account.signOut();
  for (const grant of [inbound, outbound, fourth]) assert.equal(grant.signal.reason, "account_changed");
  assert.equal(independent.signal.aborted, false);
  assert.equal((await dir.agent.invoke(ref, "read", {}, independent.permit)).status, "verified");
  assert.ok(!JSON.stringify(dir.agent.discover()).includes(primary.subject));
  assert.ok(!JSON.stringify(dir.agent.discover()).includes(other.subject));
});

test("a serialized account handle or a principal supplied as a pairing cannot authorize a participant", () => {
  const dir = hosts.createHostDirectory();
  const account = hosts.createAccountPairing();
  account.signIn(primary);
  for (const accountPairing of [null, primary, structuredClone(account.pairing), { ...account.pairing }, account]) {
    assert.throws(() => dir.connect({ accountPairing }), /invalid_account_pairing/);
    assert.throws(() => dir.join(menu, () => {}, { accountPairing }), /invalid_account_pairing/);
  }
  assert.deepEqual(dir.agent.discover().entries, []);
});

test("a retiring grant cannot insert a temporary login inside an account change", async () => {
  const dir = hosts.createHostDirectory();
  const account = hosts.createAccountPairing();
  account.signIn(primary);
  const reader = dir.connect({ accountPairing: account.pairing });
  const view = dir.join(menu, () => ({ status: "verified" }));
  const ref = reader.agent.resolve({ instance: view.instance });
  const grant = () => view.grant(ref, "read", reader.agent);
  const old = grant();
  const outcomes = [];
  old.signal.addEventListener("abort", () => {
    for (const action of [() => account.signIn(primary), grant]) {
      try { action(); outcomes.push("admitted"); }
      catch (error) { outcomes.push(error.message); }
    }
  });
  account.signIn(other);
  assert.deepEqual(outcomes, ["account_changing", "account_required"]);
  const active = grant();
  assert.throws(() => account.signIn({ ...other, session: "old" }), /invalid_principal/);
  assert.equal(active.signal.reason, "account_changed");
  assert.throws(grant, /account_required/);
});
