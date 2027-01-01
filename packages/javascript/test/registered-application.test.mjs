import assert from "node:assert/strict";
import test from "node:test";
import { Bridge, createRegisteredApplication } from "../dist/index.js";
import { registeredSnapshotReader } from "../dist/agent/registered-application.js";

const state = (value = "", options = {}) => ({ role: "button", title: "Control", value,
  enabled: true, editable: false, clicks: 0, ...options });
let serial = 0;
function bridge(BridgeType = Bridge) {
  return new BridgeType({ window: "application", epoch: "page", session: `run_${++serial}` });
}
function carrier(current) {
  let request = 0;
  return (operation, args = {}) => current.handle({ transport_version: 1, ...current.scope,
    request_id: ++request, budget_ms: 1000, operation, arguments: args });
}
async function target(call, name) {
  const found = await call("gui.find", { name });
  assert.equal(found.status, "ok");
  const observed = await call("gui.observe", { target: found.value });
  assert.equal(observed.status, "ok");
  return { target: found.value, expected_revision: observed.value.revision };
}
function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

test("application declarations are bounded, fixed and admitted without invoking accessors or readers", () => {
  let calls = 0;
  const valid = { read() { calls++; return state(); } };
  const declarations = { item: valid };
  const app = createRegisteredApplication(declarations);
  assert.equal(calls, 0);
  declarations.later = valid;
  declarations.item = { read() { throw new Error("replaced declaration"); } };
  valid.read = () => { throw new Error("replaced function"); };
  assert.deepEqual(app.observe().map((row) => row.identifier), ["item"]);
  assert.equal(calls, 1);
  const accessor = {};
  Object.defineProperty(accessor, "read", { enumerable: true, get() { calls++; return () => state(); } });
  const mapAccessor = {};
  Object.defineProperty(mapAccessor, "item", { enumerable: true, get() { calls++; return valid; } });
  for (const value of [null, [], 1, { "bad name": valid }, { "": valid },
    { ["a".repeat(65)]: valid }, { [Symbol("control")]: valid }, { item: null }, { item: {} },
    { item: { read: 1 } }, { item: { read() {}, click: "not a function" } },
    { item: accessor }, mapAccessor, Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`c${i}`, valid]))]) {
    assert.throws(() => createRegisteredApplication(value), /invalid_registered_application_controls/);
  }
  assert.equal(calls, 1, "accessor admission performs no user callback");
});

test("observations read live state before attach and after detach and own the returned records", () => {
  const model = state("before");
  const app = createRegisteredApplication({ z: { read: () => model }, a: { read: () => state("other") } });
  const before = app.observe();
  assert.deepEqual(before.map((row) => row.identifier), ["z", "a"]);
  const current = bridge(); app.attach(current);
  model.value = "after";
  assert.equal(app.observe()[0].value, "after");
  app.detach(current);
  model.value = "detached";
  const after = app.observe();
  assert.equal(after[0].value, "detached");
  after[0].value = "forged";
  assert.equal(app.observe()[0].value, "detached");
  assert.equal(before[0].value, "before");
});

test("a later reader changing shared state preserves what the earlier reader returned", () => {
  const shared = state("draft");
  const app = createRegisteredApplication({
    first: { read: () => shared },
    second: { read() {
      shared.value = "published";
      return shared;
    } },
  });
  const rows = app.observe();
  assert.deepEqual(rows.map(({ identifier, value }) => [identifier, value]),
    [["first", "draft"], ["second", "published"]]);
  assert.equal(app.observe()[0].value, "published");
  assert.equal(rows[0].value, "draft");
});

test("small public observations return independent plain rows without a JSON round trip", (t) => {
  const model = Object.assign(Object.create(null), state("retained", { clicks: -0, role: "🌿".repeat(16) }));
  const app = createRegisteredApplication({ z: { read: () => model }, a: { read: () => state("last") } });
  const parser = t.mock.method(JSON, "parse");
  const encoder = t.mock.method(JSON, "stringify");
  const rows = app.observe();
  encoder.mock.restore();
  parser.mock.restore();
  assert.deepEqual(rows.map(row => row.identifier), ["z", "a"]);
  assert.deepEqual(rows[0], { ...model, identifier: "z", clicks: 0 });
  assert.deepEqual(Object.keys(rows[0]), ["clicks", "editable", "enabled", "identifier", "role", "title", "value"]);
  assert.equal(Object.getPrototypeOf(rows[0]), Object.prototype);
  assert.ok(Object.is(model.clicks, -0));
  const snapshot = registeredSnapshotReader(app)();
  assert.deepEqual(JSON.parse(snapshot), [rows[1], rows[0]]);
  rows[0].value = "edited view";
  assert.equal(model.value, "retained");
  model.role += "x";
  assert.throws(() => app.observe(), /invalid_application_observation/);
  assert.equal(parser.mock.callCount(), 0);
  assert.equal(encoder.mock.callCount(), 0);
});

test("a public read publishes the captured controls without discarded private rows", t => {
  const shared = state("draft", { clicks: -0 });
  const reads = [];
  const app = createRegisteredApplication({
    z: { read() { reads.push("z"); return shared; } },
    a: { read() { reads.push("a"); shared.value = "final"; return shared; } },
  });
  const create = t.mock.method(Object, "create");
  const first = app.observe();
  const captured = first[0].value;
  first[0].value = "edited outside";
  const second = app.observe();
  const discarded = create.mock.calls.filter(({ result }) => result?.role === "button");
  create.mock.restore();
  assert.deepEqual(reads, ["z", "a", "z", "a"]);
  assert.equal(captured, "draft");
  assert.deepEqual(second, ["z", "a"].map(identifier => ({ ...shared, clicks: 0, identifier })));
  assert.equal(first[0].value, "edited outside");
  assert.notEqual(first[1], second[1]);
  assert.ok(Object.is(shared.clicks, -0));
  assert.equal(discarded.length, 0);
});

test("application observation captures control descriptors once per row", (t) => {
  const left = state("first"), right = state("second");
  const app = createRegisteredApplication({ z: { read: () => left }, a: { read: () => right } });
  const rowFields = new Set(["identifier", ...Object.keys(left)]);
  const batches = t.mock.method(Object, "getOwnPropertyDescriptors");
  const fields = t.mock.method(Object, "getOwnPropertyDescriptor");
  const rows = app.observe();
  const fieldReads = fields.mock.calls.filter(call => rowFields.has(call.arguments[1])).length;
  fields.mock.restore();
  const captured = batches.mock.calls.map(call => call.arguments[0]);
  batches.mock.restore();
  assert.deepEqual(rows, [{ ...left, identifier: "z" }, { ...right, identifier: "a" }]);
  assert.equal(captured.length, 2);
  assert.equal(captured[0], left);
  assert.equal(captured[1], right);
  assert.equal(fieldReads, 0);
});

test("a captured row reuses its field check in both public and canonical reads", t => {
  const model = state("pending");
  const app = createRegisteredApplication({ review: { read: () => model } });
  const keys = t.mock.method(Object, "keys");
  const [before] = app.observe();
  model.value = "done";
  const after = registeredSnapshotReader(app)();
  keys.mock.restore();
  assert.deepEqual(before, { ...state("pending"), identifier: "review" });
  assert.deepEqual(JSON.parse(after), [{ ...model, identifier: "review" }]);
  model.extra = true;
  assert.throws(() => app.observe(), /invalid_application_observation/);
  assert.throws(() => registeredSnapshotReader(app)(), /invalid_application_observation/);
  const rescans = keys.mock.calls.filter(call => call.arguments[0]?.identifier === "review");
  assert.equal(rescans.length, 0);
});

test("fresh control lists skip array descriptor reads while nested arrays remain checked", (t) => {
  let reads = 0;
  const app = createRegisteredApplication({ item: { read: () => state(String(++reads)) } });
  const descriptor = t.mock.method(Object, "getOwnPropertyDescriptor");
  const keys = t.mock.method(Reflect, "ownKeys");
  const adds = t.mock.method(Set.prototype, "add");
  const first = app.observe();
  const second = registeredSnapshotReader(app)();
  adds.mock.restore();
  const arrayCalls = mock => mock.mock.calls.filter(call => Array.isArray(call.arguments[0])).length;
  const inspections = arrayCalls(descriptor) + arrayCalls(keys);
  descriptor.mock.restore();
  keys.mock.restore();
  assert.equal(first[0].value, "1");
  assert.equal(JSON.parse(second)[0].value, "2");
  let invoked = false;
  const nested = Object.defineProperty([], "0", { enumerable: true, get() { invoked = true; return 1; } });
  const invalid = createRegisteredApplication({ item: { read: () => state(nested) } });
  assert.throws(() => invalid.observe(), /invalid_application_evidence/);
  assert.equal(invoked, false);
  const cyclic = [];
  cyclic.push(cyclic);
  const loop = createRegisteredApplication({ item: { read: () => state(cyclic) } });
  assert.throws(() => loop.observe(), /invalid_application_evidence/);
  assert.equal(inspections, 0);
  assert.equal(adds.mock.calls.filter(call => typeof call.arguments[0] === "object").length, 0);
});

test("control names come from the binding without writing into the reader's descriptors", (t) => {
  const shared = state("same");
  const app = createRegisteredApplication({ b: { read: () => shared }, a: { read: () => shared } });
  const capture = t.mock.method(Object, "getOwnPropertyDescriptors");
  const rows = app.observe();
  const snapshot = registeredSnapshotReader(app)();
  const maps = capture.mock.calls.filter(call => call.arguments[0] === shared).map(call => call.result);
  capture.mock.restore();
  assert.deepEqual(rows.map(row => row.identifier), ["b", "a"]);
  assert.deepEqual(JSON.parse(snapshot), [rows[1], rows[0]]);
  assert.equal(maps.length, 4);
  assert.equal(maps.filter(map => Object.hasOwn(map, "identifier")).length, 0);
});

test("application observation enforces the byte bound on the complete escaped inventory", () => {
  const limit = 128 * 1024;
  const models = Array.from({ length: 6 }, () => state("\0".repeat(3600)));
  const app = createRegisteredApplication(Object.fromEntries(
    models.map((model, index) => [`item${index}`, { read: () => model }]),
  ));
  const padding = limit - Buffer.byteLength(JSON.stringify(app.observe()));
  assert.ok(padding > 0 && models[0].title.length + padding < 4096);
  models[0].title += "x".repeat(padding);
  assert.equal(Buffer.byteLength(JSON.stringify(app.observe())), limit);
  models[0].title += "x";
  assert.throws(() => app.observe(), /invalid_application_evidence/);
});

test("large public observations check the exact size without rebuilding private rows", t => {
  const model = state("x".repeat(512), { clicks: -0 });
  let reads = 0;
  const app = createRegisteredApplication(Object.fromEntries(
    Array.from({ length: 64 }, (_, i) => [`item${i}`, { read() { reads++; return model; } }]),
  ));
  const create = t.mock.method(Object, "create");
  const encode = t.mock.method(JSON, "stringify");
  const rows = app.observe();
  model.value = "x".repeat(2048);
  assert.throws(() => app.observe(), /invalid_application_evidence/);
  encode.mock.restore();
  create.mock.restore();
  assert.equal(reads, 128);
  assert.equal(rows.length, 64);
  assert.equal(rows[0].value.length, 512);
  assert.equal(rows[63].clicks, 0);
  assert.equal(encode.mock.callCount(), 1, "reject raw overflow before encoding");
  assert.equal(create.mock.calls.filter(({ result }) => result?.role === "button").length, 0);
});

test("independent observations reject malformed state and never evaluate evidence getters", () => {
  let accesses = 0;
  const getter = state();
  class EditorState { constructor() { Object.assign(this, state()); } }
  Object.defineProperty(getter, "value", { enumerable: true, get() { accesses++; return "forged"; } });
  for (const value of [getter, new EditorState(), { ...state(), clicks: -1 }, { ...state(), clicks: 2 ** 32 },
    { ...state(), enabled: "yes" }, { ...state(), role: "x".repeat(65) },
    { ...state(), value: "\ud800" }, { ...state(), value: "x".repeat(4097) },
    { ...state(), identifier: "forged" }, { ...state(), extra: true },
    { ...state(), [Symbol("hidden")]: "extra" }, new (class { value = "wrong prototype"; })()]) {
    const app = createRegisteredApplication({ item: { read: () => value } });
    assert.throws(() => app.observe(), /invalid_application_(evidence|observation)/);
  }
  assert.equal(accesses, 0);
});

test("a Promise from a control reader cannot escape an independent observation", async () => {
  const late = Promise.withResolvers();
  let reading = late.promise;
  const app = createRegisteredApplication({ item: { read: () => reading } });
  assert.throws(() => app.observe(), /invalid_application_observation/);

  reading = state("current");
  late.reject(new Error("old observation failed"));
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(app.observe()[0].value, "current");
});

test("another SDK copy can attach a live Bridge but never its prototype, a clone or a closed instance", async () => {
  const { Bridge: OtherBridge } = await import("../dist/bridge.js?other-sdk");
  const other = new OtherBridge({ window: "second", epoch: "page", session: "first" });
  assert.equal(other instanceof Bridge, false);
  let reads = 0, writes = 0;
  const app = createRegisteredApplication({
    save: { read() { reads++; return state(); }, click(ctx) { ctx.commit(() => writes++); } },
  });
  const clone = Object.create(OtherBridge.prototype, Object.getOwnPropertyDescriptors(other));
  const closed = new OtherBridge(other.scope);
  closed.close();
  for (const invalid of [null, { register() {}, closed: false }, OtherBridge.prototype, clone, closed]) {
    assert.throws(() => app.attach(invalid), /registered_application_detached/);
    assert.equal(reads, 0);
  }
  app.attach(other);
  const call = carrier(other);
  assert.equal((await call("gui.click", await target(call, "save"))).status, "ok");
  app.detach(other);
  assert.equal(writes, 1);
  assert.equal(other.closed, true);
  assert.throws(() => app.attach(other), /registered_application_detached/);
});

test("Bridge subclasses preserve attach and close semantics across SDK copies", async () => {
  const other = await import("../dist/bridge.js?other-sdk");
  const app = createRegisteredApplication({});
  for (const Parent of [Bridge, other.Bridge]) {
    class AppBridge extends Parent {}
    const current = new AppBridge({ window: "custom", epoch: "page", session: "run" });
    app.attach(current);
    app.detach(current);
    assert.equal(current.closed, true);
    assert.throws(() => app.attach(current), /registered_application_detached/);
  }
});

test("an empty application can attach but a closed bridge cannot attach", () => {
  const app = createRegisteredApplication({});
  const closed = bridge(); closed.close();
  assert.equal(closed.closed, true);
  assert.throws(() => app.attach(closed), /detached/);
  const current = bridge(); app.attach(current);
  assert.deepEqual(app.observe(), []);
  assert.throws(() => app.attach(bridge()), /already_attached/);
  app.detach(current);
  assert.equal(current.closed, true);
  const next = bridge(); app.attach(next); app.detach(next);
});

test("reader reentry cannot attach a second bridge before the first attachment completes", () => {
  const current = bridge(), other = bridge();
  let app;
  let reads = 0;
  app = createRegisteredApplication({ item: { read() {
    reads++;
    assert.throws(() => app.attach(other), /already_attached/);
    return state();
  } } });
  app.attach(current);
  assert.equal(reads, 1);
  assert.equal(other.closed, false, "a refused contender retains its own lifecycle");
  app.detach(current); other.close();
});

for (const reason of ["throw", "close", "detach"]) {
  test(`partial attachment ${reason} retires the old bridge and releases the application`, async () => {
    const current = bridge(), other = bridge();
    let app, failing = true;
    app = createRegisteredApplication({ first: { read: () => state() }, last: { read() {
      if (failing) {
        if (reason === "throw") throw new Error("reader failed");
        if (reason === "close") current.close();
        if (reason === "detach") {
          app.detach(current);
          assert.throws(() => app.attach(other), /already_attached/, "detach during read retains the attachment slot");
        }
      }
      return state();
    } } });
    assert.throws(() => app.attach(current));
    assert.equal(current.closed, true);
    assert.equal((await carrier(current)("gui.list")).status, "rejected");
    failing = false;
    app.attach(other);
    app.detach(current);
    assert.equal((await carrier(other)("gui.list")).status, "ok", "old detach cannot retire the next session");
    app.detach(other);
  });
}

test("Bridge register cannot resurrect a closed bridge or overwrite a reentrant registration", async () => {
  const closed = bridge();
  assert.throws(() => closed.register("item", { read() { closed.close(); return state(); } }), /closed/);
  const current = bridge();
  assert.throws(() => current.register("item", { read() {
    current.register("item", { read: () => state("inner") });
    return state("outer");
  } }), /stale_object/);
  const call = carrier(current), item = await target(call, "item");
  assert.equal((await call("gui.observe", { target: item.target })).value.value, "inner");
  current.close();
});

test("manual changes fence invisible dependencies and ABA without partially accepting unknown names", async () => {
  let draft = "original";
  const app = createRegisteredApplication({
    draft: { read: () => state(draft, { role: "text_field", editable: true }) },
    save: { read: () => state("saved") },
  });
  assert.doesNotThrow(() => app.changed("draft", "save"));
  assert.throws(() => app.changed("unknown"), /unknown_registered_control/);
  const current = bridge(); app.attach(current); const call = carrier(current);
  const old = await target(call, "save");
  assert.throws(() => app.changed("save", "unknown"), /unknown_registered_control/);
  assert.equal((await call("gui.observe", { target: old.target })).value.revision, old.expected_revision);
  draft = "temporary"; app.changed("draft", "save");
  draft = "original"; app.changed("draft", "save");
  const after = (await call("gui.observe", { target: old.target })).value;
  assert.equal(after.value, "saved");
  assert.equal(after.revision, old.expected_revision + 2);
  const stale = await call("gui.click", old);
  assert.equal(stale.error, "stale_revision");
  app.detach(current);
});

test("explicit action commits notify dependencies and permit the action to disable itself", async () => {
  let done = false, saved = "before";
  const app = createRegisteredApplication({
    action: { read: () => state(done ? "done" : "pending", { enabled: !done, clicks: Number(done) }),
      click(context) { context.commit(() => { done = true; saved = "after"; context.changed("action", "saved"); }); } },
    saved: { read: () => state(saved) },
  });
  const current = bridge(); app.attach(current); const call = carrier(current);
  const savedBefore = await target(call, "saved"), action = await target(call, "action");
  assert.equal((await call("gui.click", action)).status, "ok");
  const after = (await call("gui.observe", { target: action.target })).value;
  assert.equal(after.enabled, false);
  assert.equal(after.clicks, 1);
  assert.equal((await call("gui.observe", { target: savedBefore.target })).value.value, "after");
  assert.equal((await call("gui.click", { target: action.target, expected_revision: after.revision })).error, "disabled");
  app.detach(current);
});

test("dependency notification requires the explicit synchronous commit and validates every name first", async () => {
  let mode = "outside";
  const app = createRegisteredApplication({
    action: { read: () => state(), click(context) {
      if (mode === "outside") context.changed("dependency");
      else context.commit(() => context.changed("dependency", "unknown"));
    } },
    dependency: { read: () => state() },
  });
  const current = bridge(); app.attach(current); const call = carrier(current);
  const dep = await target(call, "dependency");
  for (mode of ["outside", "invalid"]) {
    const reply = await call("gui.click", await target(call, "action"));
    assert.equal(reply.status, "uncertain");
    assert.equal(reply.error, "adapter_failed");
    assert.equal((await call("gui.observe", { target: dep.target })).value.revision, dep.expected_revision);
  }
  app.detach(current);
});

for (const stop of ["cancel", "revoke", "detach"]) {
  async function checkLateCommit(BridgeType) {
    const waiting = deferred(), entered = deferred(), settled = deferred();
    let model = "before", captured;
    const app = createRegisteredApplication({
      action: { read: () => state(model), async click(context) {
        captured = context; entered.resolve(); await waiting.promise;
        try { context.commit(() => { model = "late"; context.changed("dependency"); }); }
        finally { settled.resolve(); }
      } },
      dependency: { read: () => state() },
    });
    const current = bridge(BridgeType); app.attach(current); const call = carrier(current);
    const pending = call("gui.click", await target(call, "action")); await entered.promise;
    if (stop === "cancel") current.cancel(current.scope.session);
    if (stop === "revoke") current.revoke();
    if (stop === "detach") app.detach(current);
    assert.equal(captured.signal.aborted, true);
    assert.equal((await pending).status, "uncertain");
    app.detach(current);
    const next = bridge(); app.attach(next); const nextCall = carrier(next);
    const dep = await target(nextCall, "dependency");
    waiting.resolve(); await settled.promise;
    assert.equal(model, "before");
    assert.throws(() => captured.commit(() => { model = "late"; }), /detached/);
    assert.throws(() => captured.changed("dependency"), /outside_commit/);
    assert.equal((await nextCall("gui.observe", { target: dep.target })).value.revision, dep.expected_revision);
    app.detach(next);
  }
  test(`${stop} fences a late action commit and cannot notify the next session`, () => checkLateCommit(Bridge));
  test(`${stop} fences a late action crossing SDK copies after reattachment`, async () => {
    const other = await import("../dist/bridge.js?other-sdk");
    await checkLateCommit(other.Bridge);
  });
}

test("revoke within commit blocks later dependency notification but retains earlier partial mutation", async () => {
  let model = "before", notificationError;
  const current = bridge();
  const app = createRegisteredApplication({
    action: { read: () => state(model), click(context) { context.commit(() => {
      model = "committed"; current.revoke();
      try { context.changed("dependency"); } catch (error) { notificationError = error; throw error; }
    }); } },
    dependency: { read: () => state() },
  });
  app.attach(current); const call = carrier(current);
  const reply = await call("gui.click", await target(call, "action"));
  assert.equal(reply.status, "uncertain");
  assert.match(notificationError.message, /registered_action_cancelled/);
  assert.equal(app.observe()[0].value, "committed");
  app.detach(current);
});

test("a throwing mutation keeps partial effects without retry or rollback", async () => {
  let writes = 0;
  const app = createRegisteredApplication({ action: {
    read: () => state(String(writes), { clicks: writes }),
    click(context) { context.commit(() => { writes++; throw new Error("after mutation"); }); },
  } });
  const current = bridge(); app.attach(current); const call = carrier(current);
  const reply = await call("gui.click", await target(call, "action"));
  assert.equal(reply.status, "uncertain");
  assert.equal(writes, 1);
  app.detach(current);
  assert.equal(app.observe()[0].clicks, 1);
});

test("async commits and reentrant commits retain the underlying bridge rejection", async () => {
  let mode = "async";
  const app = createRegisteredApplication({ action: { read: () => state(), click(context) {
    if (mode === "async") context.commit(async () => {});
    else context.commit(() => context.commit(() => {}));
  } } });
  const current = bridge(); app.attach(current); const call = carrier(current);
  for (mode of ["async", "reentrant"]) {
    const reply = await call("gui.click", await target(call, "action"));
    assert.equal(reply.status, "uncertain");
    assert.equal(reply.error, mode === "async" ? "async_commit" : "reentrant_commit");
  }
  app.detach(current);
});

for (const stop of ["revoke", "close", "replace", "unregister"]) {
  test(`a reader's reentrant ${stop} fences the underlying Bridge before commit mutation`, async () => {
    const current = bridge();
    let armed = false, writes = 0;
    current.register("action", {
      read() {
        if (armed) {
          armed = false;
          if (stop === "revoke") current.revoke();
          if (stop === "close") current.close();
          if (stop === "replace") current.replace("action", { read: () => state() });
          if (stop === "unregister") current.unregister("action");
        }
        return state();
      },
      click(context) { armed = true; context.commit(() => { writes++; }); },
    });
    const call = carrier(current);
    const reply = await call("gui.click", await target(call, "action"));
    assert.equal(reply.status, "uncertain");
    assert.equal(writes, 0, "authority and identity must still hold after the reader returns");
    current.close();
  });
}

test("a reentrant replacement cannot reuse its inner generation or redirect the inner target", async () => {
  const current = bridge();
  current.register("item", { read: () => state("original") });
  const call = carrier(current);
  let innerTarget;
  assert.throws(() => current.replace("item", { read() {
    current.replace("item", { read: () => state("inner") });
    innerTarget = call("gui.find", { name: "item" });
    return state("outer");
  } }), /stale_object/);
  const found = await innerTarget;
  assert.equal(found.status, "ok");
  assert.equal(found.value.generation, 2);
  const observed = await call("gui.observe", { target: found.value });
  assert.equal(observed.status, "ok");
  assert.equal(observed.value.value, "inner");
  current.close();
});

test("an observation whose reader replaces or unregisters itself cannot return an obsolete snapshot", async () => {
  for (const change of ["replace", "unregister"]) {
    const current = bridge();
    let armed = false;
    current.register("item", { read() {
      if (armed) {
        armed = false;
        if (change === "replace") current.replace("item", { read: () => state("replacement") });
        else current.unregister("item");
      }
      return state("obsolete");
    } });
    const call = carrier(current), item = await target(call, "item");
    armed = true;
    const reply = await call("gui.observe", { target: item.target });
    assert.equal(reply.status, "rejected");
    assert.equal(reply.error, "stale_object");
    assert.equal(reply.value, null);
    current.close();
  }
});
