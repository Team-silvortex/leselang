import assert from "node:assert/strict";
import test from "node:test";
import * as hosts from "../agent/directory/directory.mjs";

const primary = { issuer: "application", subject: "reviewer" };
const other = { issuer: "application", subject: "auditor" };
const menu = { host: "views", objects: [{ object: "selection",
  tasks: [{ id: "read", inputs: [], effect: "read" }] }] };
const denied = { status: "rejected", error: "permission_denied", possiblePartialEffects: false };

function login(principal) {
  const controller = new AbortController();
  return { principal, signal: controller.signal, end: () => controller.abort() };
}

function managedReader(initial = login(primary)) {
  let current = initial, notify;
  const account = hosts.createAccountPairing({ sessions: {
    current() {
      if (current instanceof Error) throw current;
      return current;
    },
    subscribe(listener) { notify = listener; return () => { notify = undefined; }; },
  } });
  const dir = hosts.createHostDirectory();
  const reader = dir.connect({ accountPairing: account.pairing });
  const view = dir.join(menu, () => ({ status: "verified" }));
  const ref = reader.agent.resolve({ instance: view.instance });
  return {
    account, initial, set(session) { current = session; }, callback: () => notify,
    grant: () => view.grant(ref, "read", reader.agent),
    invoke: permit => reader.agent.invoke(ref, "read", {}, permit),
  };
}

test("a managed pairing follows the current host login and detaches on close", async () => {
  const reader = managedReader();
  const { account, grant, invoke, callback } = reader;
  const first = grant();
  assert.equal((await invoke(first.permit)).status, "verified");
  assert.equal(typeof callback(), "function");
  assert.deepEqual(Object.keys(account).sort(), ["close", "pairing"]);
  account.close();
  assert.equal(first.signal.reason, "account_changed");
  assert.equal(callback(), undefined);
  assert.throws(grant, /account_required/);
  assert.deepEqual(await invoke(first.permit), denied);
});

test("delayed login and logout notifications never retire a different login, even on return", async t => {
  const { account, initial, grant, set, callback, invoke } = managedReader();
  t.after(account.close);
  const original = grant(), notify = callback();
  const second = login(other);
  set(second);
  notify({ type: "sign_in", login: second });
  const next = grant();
  assert.equal(original.signal.reason, "account_changed");
  notify({ type: "sign_in", login: initial });
  assert.equal(next.signal.aborted, false);
  notify({ type: "sign_out", login: initial });
  assert.equal((await invoke(next.permit)).status, "verified");
  const third = login(primary);
  set(third);
  notify({ type: "sign_in", login: third });
  const fresh = grant();
  for (const old of [second, initial]) {
    notify({ type: "sign_out", login: old });
    notify({ type: "sign_in", login: old });
  }
  notify({ type: "sign_in", login: { ...third } });
  assert.equal(fresh.signal.aborted, false);
  assert.equal((await invoke(fresh.permit)).status, "verified");
  for (const old of [original, next]) assert.deepEqual(await invoke(old.permit), denied);
  set(null);
  notify({ type: "sign_out", login: third });
  notify({ type: "sign_in", login: third });
  assert.throws(grant, /account_required/);
});

test("the host ends authority before notification and a retired login can never come back", async t => {
  const initial = login(primary);
  // This application listener was installed before the adapter subscribed.
  // Check both ends of the route while logout is still notifying listeners.
  let attempted, duringLogout, dispatched = 0;
  initial.signal.addEventListener("abort", () => {
    attempted = [invoke(first.permit), dir.agent.invoke(ref, "read", {}, inbound.permit)];
    try { grant(); duringLogout = "granted"; }
    catch (error) { duringLogout = error.message; }
  }, { once: true });
  const { account, grant, set, callback, invoke } = managedReader(initial);
  t.after(account.close);
  const dir = hosts.createHostDirectory();
  const paired = dir.join(menu, () => { dispatched++; return { status: "verified" }; },
    { accountPairing: account.pairing });
  const ref = dir.agent.resolve({ instance: paired.instance });
  const inbound = paired.grant(ref, "read");
  const notify = callback(), first = grant();
  initial.end();
  assert.equal(dispatched, 0);
  assert.deepEqual(await Promise.all(attempted), [denied, denied]);
  assert.equal(duringLogout, "account_required");
  assert.equal(first.signal.reason, "account_changed");
  assert.deepEqual(await invoke(first.permit), denied);
  notify({ type: "sign_in", login: initial });
  assert.throws(grant, /account_required/);
  const next = login(primary);
  set(next);
  notify();
  const approval = grant();
  // The source can replace a session before its old abort callback runs.
  const latest = login(primary);
  set(latest);
  notify();
  assert.equal(approval.signal.reason, "account_changed");
  const current = grant();
  next.end();
  assert.equal(current.signal.aborted, false);
  latest.end();
  assert.equal(current.signal.reason, "account_changed");
});

test("notifications already queued when the owner detaches cannot restart the pairing", () => {
  const { account, callback, grant, set } = managedReader();
  const delayed = callback();
  const old = grant();
  account.close();
  set(login(other));
  delayed();
  assert.throws(grant, /account_required/);
  assert.equal(old.signal.reason, "account_changed");
  account.close();
});

for (const [name, invalid] of [
  ["unavailable source", () => new Error("host offline")],
  ["missing lifetime", () => ({ principal: primary })],
  ["changed principal on one lifetime", session => ({ ...session, principal: other })],
]) {
  test(`a managed pairing retires authority on ${name}`, t => {
    const { account, callback, initial, grant, set } = managedReader();
    t.after(account.close);
    const old = grant(), notify = callback();
    set(invalid(initial));
    notify();
    assert.equal(old.signal.reason, "account_changed");
    assert.throws(grant, /account_required/);
    set(initial);
    notify();
    assert.throws(grant, /account_required/);
    set(login(primary));
    notify();
    assert.equal(grant().signal.aborted, false);
  });
}

test("another host login during grant retirement cannot install the intermediate session", t => {
  const { account, grant, set, callback } = managedReader();
  t.after(account.close);
  const notify = callback();
  const old = grant(), transient = login(other), latest = login(primary);
  const errors = [];
  old.signal.addEventListener("abort", () => {
    set(latest);
    try { notify(); } catch (error) { errors.push(error.message); }
    try { grant(); errors.push("intermediate grant"); }
    catch (error) { if (error.message !== "account_required") errors.push(error.message); }
  });
  set(transient);
  notify();
  assert.deepEqual(errors, []);
  const fresh = grant();
  transient.end();
  assert.equal(fresh.signal.aborted, false);
  latest.end();
  assert.equal(fresh.signal.reason, "account_changed");
});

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
