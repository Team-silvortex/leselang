import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readDelegation, readRestart, validRecoveryProof } from "../agent/delegation/contract.mjs";

const load = async path => JSON.parse(await readFile(new URL("../../../" + path, import.meta.url), "utf8"));
const { contract } = await load("fixtures/discovery/delegation-v1.json");

test("the restart schema wraps one original delegation and one bounded reader subject", async () => {
  const { profile, schema_version, reader_subject } = await load("fixtures/discovery/delegation-cold-v1.json");
  const schema = await load("docs/schemas/lese-restart-v1.schema.json");
  const delegation = await load("docs/schemas/lese-delegation-v1.schema.json");
  const sample = { profile, schema_version, origin: contract, reader_subject };
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(new Set(schema.required), new Set(Object.keys(sample)));
  assert.deepEqual(Object.keys(schema.properties).sort(), Object.keys(sample).sort());
  assert.equal(schema.properties.profile.const, profile);
  assert.equal(schema.properties.schema_version.const, schema_version);
  assert.equal(schema.properties.origin.$ref, delegation.$id);
  assert.equal(schema.properties.reader_subject.$ref, delegation.$id + "#/$defs/identifier");
  assert.deepEqual(readRestart(sample), sample);
  for (const key of schema.required) {
    const copy = { ...sample };
    delete copy[key];
    assert.throws(() => readRestart(copy), /invalid_restart_record/);
  }
  for (const subject of [42, null, " ", "a".repeat(65), "reviewer-7\n"])
    assert.throws(() => readRestart({ ...sample, reader_subject: subject }), /invalid_restart_record/);
  for (const field of ["permit", "receipt", "result", "input", "path"])
    assert.throws(() => readRestart({ ...sample, [field]: "extra" }), /invalid_restart_record/);
});

test("the contract, fixture and existing object handoff use the same closed reference", async () => {
  const schema = await load("docs/schemas/lese-delegation-v1.schema.json");
  const handoff = await load("docs/schemas/lese-handoff-v1.schema.json");
  assert.deepEqual(schema.$defs, handoff.$defs);
  assert.equal(schema.properties.authority.$ref, "#/$defs/objectReference");
  assert.equal(schema.properties.profile.const, contract.profile);
  assert.equal(schema.properties.schema_version.const, contract.schema_version);
  assert.equal(schema.properties.recovery.properties.mode.const, contract.recovery.mode);
  for (const [field, rule] of [[null, schema], ["authority", schema.$defs.objectReference],
    ["recovery", schema.properties.recovery]]) {
    const sample = field ? contract[field] : contract;
    assert.equal(rule.additionalProperties, false);
    assert.deepEqual(new Set(rule.required), new Set(Object.keys(sample)));
    assert.deepEqual(Object.keys(rule.properties).sort(), Object.keys(sample).sort());
    for (const key of rule.required) {
      const copy = structuredClone(contract);
      delete (field ? copy[field] : copy)[key];
      assert.throws(() => readDelegation(copy), /invalid_delegation/);
    }
  }
  assert.deepEqual(readDelegation(contract), contract);
});

test("a delegated route admits only decoded inert data, three distinct roles and two distinct tasks", () => {
  let touched = false;
  const accessor = Object.defineProperty({ ...contract }, "caller", {
    enumerable: true, get() { touched = true; return contract.caller; },
  });
  for (const value of [
    null, JSON.stringify(contract), accessor, Object.create(contract), { ...contract, [Symbol()]: "hidden" },
    { ...contract, authority: JSON.stringify(contract.authority) }, { ...contract, caller: contract.authority.instance },
    { ...contract, caller: contract.recovery.reader }, { ...contract, submit_task: contract.recovery.task },
    { ...contract, recovery: { ...contract.recovery, reader: contract.authority.instance } },
    { ...contract, recovery: { ...contract.recovery, task: "x".repeat(65) } },
    { ...contract, caller: "name with spaces" }, { ...contract, schema_version: "1" },
  ]) assert.throws(() => readDelegation(value), /invalid_delegation/);
  assert.equal(touched, false);
});

test("v2 fixes goal or per-request proof before the write and preserves its version on restart", async () => {
  const { contract: declaration, reader_subject } = await load("fixtures/discovery/delegation-v2.json");
  const original = structuredClone(declaration);
  const read = readDelegation(declaration);
  assert.deepEqual(read, original);
  assert.ok(Object.isFrozen(read.recovery.proof) && Object.isFrozen(read.recovery.proof.goal));
  declaration.recovery.proof.goal.environment = "other";
  assert.deepEqual(read, original);
  const wrapper = { profile: "lese.restart", schema_version: 2, origin: read, reader_subject };
  assert.deepEqual(readRestart(wrapper), wrapper);
  const withProof = proof => ({ ...read, recovery: { ...read.recovery, proof } });
  const { goal } = read.recovery.proof;
  for (const proof of [{ basis: "per_request" }, { basis: "per_request", goal }])
    assert.deepEqual(readDelegation(withProof(proof)), withProof(proof));
  let touched = false;
  for (const proof of [null, undefined, [], {}, { basis: "goal_state" }, { basis: "either", goal },
    { basis: { per_request: null } }, { basis: { goal_state: null }, goal },
    { basis: "per_request", goal: null }, { basis: "goal_state", goal, retry: true },
    { basis: "goal_state", goal: { ...goal, permit: {} } },
    { basis: "goal_state", goal: { ...goal, get target() { touched = true; return "x"; } } },
    ...Object.keys(goal).flatMap(name => ["", "a b", "x".repeat(65), null, 1].map(value =>
      ({ basis: "goal_state", goal: { ...goal, [name]: value } })))])
    assert.throws(() => readDelegation(withProof(proof)), /invalid_delegation/);
  assert.equal(touched, false);
  for (const changed of [{ ...read, schema_version: 1 }, { ...contract, schema_version: 2 }])
    assert.throws(() => readDelegation(changed), /invalid_delegation/);
  for (const changed of [{ ...wrapper, schema_version: 1 }, { ...wrapper, origin: contract }])
    assert.throws(() => readRestart(changed), /invalid_restart_record/);
});

test("v2 schemas bind the proof and its conclusions without adding fields to v1", async () => {
  const schema = name => load("docs/schemas/lese-" + name + ".schema.json");
  const v1 = await schema("delegation-v1");
  const declaration = await schema("delegation-v2"), restart = await schema("restart-v2");
  const proof = await schema("recovery-v1");
  const { contract, cases } = await load("fixtures/discovery/delegation-v2.json");
  const route = declaration.properties.recovery;
  const id = v1.$id + "#/$defs/identifier";
  assert.equal(v1.properties.recovery.properties.proof, undefined);
  assert.equal(restart.properties.origin.$ref, declaration.$id);
  assert.equal(restart.properties.reader_subject.$ref, id);
  assert.equal(declaration.properties.authority.$ref, v1.$id + "#/$defs/objectReference");
  for (const rule of [declaration, restart]) assert.equal(rule.properties.schema_version.const, contract.schema_version);
  assert.equal(route.properties.proof.$ref, proof.$id);
  for (const [rule, fields] of [[declaration, Object.keys(contract)], [route, Object.keys(contract.recovery)],
    [restart, ["profile", "schema_version", "origin", "reader_subject"]],
    [proof.$defs.goal, Object.keys(contract.recovery.proof.goal)],
    [proof.$defs.snapshot, ["target", "environment", "postcondition", "state", "revision"]],
    [proof.$defs.report, ["intent", "basis", "conclusion", "goal"]]]) {
    assert.equal(rule.additionalProperties, false);
    assert.deepEqual(new Set(rule.required), new Set(fields));
    assert.deepEqual(new Set(Object.keys(rule.properties)), new Set(fields));
  }
  assert.equal(proof.additionalProperties, false);
  assert.deepEqual(proof.required, ["basis"]);
  assert.equal(proof.if.properties.basis.const, "goal_state");
  assert.deepEqual(proof.then.required, ["goal"]);
  assert.equal(proof.properties.goal.$ref, "#/$defs/goal");
  for (const rule of Object.values(proof.$defs.goal.properties)) assert.equal(rule.$ref, id);
  const all = Object.values(cases);
  for (const { conclusions } of all)
    assert.deepEqual(new Set(Object.keys(conclusions)), new Set(proof.$defs.basis.enum));
  assert.deepEqual(new Set(all.map(c => c.goal)), new Set(proof.$defs.snapshot.properties.state.enum));
  assert.deepEqual(new Set(all.flatMap(c => Object.values(c.conclusions))),
    new Set(proof.$defs.report.properties.conclusion.enum));
});

test("the generic reader only accepts the reserved conclusion for each shared case", async () => {
  const { contract, cases } = await load("fixtures/discovery/delegation-v2.json");
  const { goal } = contract.recovery.proof;
  const intent = contract.authority.object;
  const choices = new Set(Object.values(cases).flatMap(s => Object.values(s.conclusions)));
  for (const scenario of Object.values(cases)) {
    const snapshot = { ...goal, state: scenario.goal, revision: scenario.goal === "unknown" ? null : "observed-revision" };
    for (const [basis, accepted] of Object.entries(scenario.conclusions)) {
      const bound = readDelegation({ ...contract, recovery: { ...contract.recovery, proof: { basis, goal } } });
      for (const conclusion of choices) {
        assert.equal(validRecoveryProof(bound, scenario.request, { intent, basis, conclusion, goal: snapshot }),
          conclusion === accepted);
      }
    }
  }
});

test("account restart pins both issuer and subject without persisting a live account session", async () => {
  const { profile, schema_version, example_principal } = await load("fixtures/discovery/delegation-account-v1.json");
  const { contract: withProof } = await load("fixtures/discovery/delegation-v2.json");
  for (const origin of [contract, withProof]) {
    const value = { profile, schema_version, origin, reader_subject: { ...example_principal } };
    const restart = readRestart(value);
    assert.deepEqual(restart, value);
    assert.ok(Object.isFrozen(restart.reader_subject));
    value.reader_subject.subject = "replaced";
    assert.deepEqual(restart.reader_subject, example_principal);
    let touched = false;
    for (const candidate of [undefined, null, example_principal.subject, {}, ["owner", "reader"],
      { ...example_principal, issuer: "" }, { ...example_principal, subject: "a".repeat(65) },
      { ...example_principal, grant: "forbidden" }, { ...example_principal, session: "forbidden" },
      { ...example_principal, get issuer() { touched = true; return "x"; } }])
      assert.throws(() => readRestart({ ...restart, reader_subject: candidate }), /invalid_restart_record/);
    assert.throws(() => readRestart({ ...restart, schema_version: origin.schema_version }), /invalid_restart_record/);
    assert.equal(touched, false);
  }
});

test("the account pairing schema carries a closed issuer and subject and no live grant", async () => {
  const sample = await load("fixtures/discovery/delegation-account-v1.json");
  const schema = await load("docs/schemas/lese-restart-v3.schema.json");
  const old = await load("docs/schemas/lese-delegation-v1.schema.json");
  const proof = await load("docs/schemas/lese-delegation-v2.schema.json");
  const principal = schema.properties.reader_subject;
  for (const [rule, keys] of [[schema, ["profile", "schema_version", "origin", "reader_subject"]],
    [principal, Object.keys(sample.example_principal)]]) {
    assert.equal(rule.additionalProperties, false);
    assert.deepEqual(new Set(rule.required), new Set(keys));
    assert.deepEqual(new Set(Object.keys(rule.properties)), new Set(keys));
  }
  assert.equal(schema.properties.profile.const, sample.profile);
  assert.equal(schema.properties.schema_version.const, sample.schema_version);
  for (const value of Object.values(principal.properties)) assert.equal(value.$ref, old.$id + "#/$defs/identifier");
  assert.deepEqual(schema.properties.origin.oneOf.map(item => item.$ref), [old.$id, proof.$id]);
});
