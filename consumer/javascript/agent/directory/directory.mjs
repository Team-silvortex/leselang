// In-process Consumer prototype. The pairing owner keeps join and the returned
// registration private. Discovery publishes immutable data, never transports.
import { readObjectReference } from "@leselang/bridge";
import { currentAccount } from "./accounts.mjs";
import { createCallLog } from "./call-log.mjs";
import { argumentText, identifier, record, requireShape } from "./records.mjs";
export { createAccountPairing } from "./accounts.mjs";

function list(value, normalize, key, minimum = 1) {
  requireShape(Array.isArray(value) && value.length >= minimum && value.length <= 64);
  const items = Array.from(value, normalize);
  requireShape(new Set(items.map(key)).size === items.length);
  return Object.freeze(items);
}

function task(value) {
  const { id, inputs, effect } = record(value, ["id", "inputs", "effect"]);
  requireShape(identifier(id) && ["read", "write"].includes(effect));
  const names = list(inputs, name => { requireShape(identifier(name)); return name; }, name => name, 0);
  return Object.freeze({ id, inputs: names, effect });
}

function manifest(value) {
  const { host, objects } = record(value, ["host", "objects"]);
  requireShape(identifier(host));
  return { host, objects: list(objects, item => {
    const { object, tasks } = record(item, ["object", "tasks"]);
    requireShape(identifier(object));
    return { object, tasks: list(tasks, task, info => info.id) };
  }, item => item.object) };
}

function argumentsFor(names, value) {
  const args = record(value, names, "invalid_arguments");
  for (const name of names) requireShape(argumentText(args[name]), "invalid_arguments");
  return Object.freeze(args);
}

function rejected(error, call) {
  call?.reject(error);
  return { status: "rejected", possiblePartialEffects: false, error };
}

function checkLimit(limit) {
  requireShape(Number.isInteger(limit) && limit >= 1 && limit <= 64, "invalid_query");
}

// Pull-only invalidations. One membership transition consumes one entry,
// regardless of object count. No callbacks, approvals or results are retained.
function changeLog() {
  const directory = crypto.randomUUID();
  const history = new Array(256);
  let sequence = 0n;
  const checkpoint = (at = sequence) => Object.freeze({ directory, sequence: String(at) });
  function publish(kind, host, instance) {
    history[Number(sequence % 256n)] = Object.freeze({ kind, host, instance });
    sequence++;
    return checkpoint();
  }
  function changes(since, limit = 32) {
    checkLimit(limit);
    const cursor = record(since, ["directory", "sequence"], "resync_required");
    requireShape(cursor.directory === directory && typeof cursor.sequence === "string"
      && /^(0|[1-9][0-9]{0,63})$/u.test(cursor.sequence), "resync_required");
    let at = BigInt(cursor.sequence);
    requireShape(at <= sequence && sequence - at <= 256n, "resync_required");
    const events = [];
    while (at < sequence && events.length < limit) {
      events.push(history[Number(at % 256n)]);
      at++;
    }
    return Object.freeze({ events: Object.freeze(events), checkpoint: checkpoint(at), more: at < sequence });
  }
  return { publish, changes, initial: checkpoint() };
}

// Logical retirement must not release an occupied transport. Even a peer
// which ignores cancellation can only drain the original invocation.
function dispatch(slot, request, grant, signal, call) {
  const { promise, resolve } = Promise.withResolvers();
  function stop() {
    const error = grant.signal.aborted ? grant.signal.reason : "caller_cancelled";
    call?.cancel(error);
    resolve({ status: "cancelled", possiblePartialEffects: true, error });
  }
  slot.active = true;
  signal.addEventListener("abort", stop, { once: true });
  async function run() {
    try {
      const outcome = await slot.dispatch(request, signal, call, grant.outbound.instance);
      call?.settle(signal.aborted, outcome);
      if (!signal.aborted) resolve(outcome);
    } catch {
      call?.settle(signal.aborted);
      resolve({ status: "failed", possiblePartialEffects: true, error: "unconfirmed" });
    } finally {
      signal.removeEventListener("abort", stop);
      slot.active = false;
    }
  }
  void run();
  return promise;
}

export function createHostDirectory({ log: subscription } = {}) {
  const observer = subscription ? createCallLog(subscription) : undefined;
  const all = new Set();
  const instances = new Map();
  const clients = new WeakMap();
  const indexes = { host: new Map(), instance: new Map(), object: new Map(), task: new Map() };
  const log = changeLog();
  let version = log.initial;

  function index(slot, add) {
    const { reference, tasks } = slot.entry;
    function update(table, name) {
      if (add) {
        if (!table.has(name)) table.set(name, new Set());
        table.get(name).add(slot);
      } else {
        const entries = table.get(name);
        entries.delete(slot);
        if (!entries.size) table.delete(name);
      }
    }
    if (add) all.add(slot);
    else all.delete(slot);
    for (const key of ["host", "instance", "object"]) update(indexes[key], reference[key]);
    for (const info of tasks) update(indexes.task, info.id);
  }

  function discover(query = {}, limit = 32) {
    checkLimit(limit);
    const filter = record(query, Object.keys(indexes), "invalid_query");
    const sets = [];
    let shortest = all;
    for (const [field, key] of Object.entries(filter)) {
      requireShape(identifier(key), "invalid_query");
      const matches = indexes[field].get(key) ?? new Set();
      if (matches.size < shortest.size) shortest = matches;
      sets.push(matches);
    }
    // Iterate the smallest index, with one lookahead. A cursor never copies
    // the directory and cannot resume across a membership or context change.
    const snapshot = version;
    function* matching() {
      for (const slot of shortest) if (sets.every(set => set.has(slot))) yield slot.entry;
    }
    const iterator = matching();
    let row = iterator.next();
    function page() {
      const entries = [];
      while (!row.done && entries.length < limit) {
        entries.push(row.value);
        row = iterator.next();
      }
      let spent = false;
      return Object.freeze({
        entries: Object.freeze(entries),
        checkpoint: row.done ? snapshot : undefined,
        next: row.done ? undefined : () => {
          requireShape(!spent, "cursor_spent");
          spent = true;
          requireShape(version === snapshot, "discovery_changed");
          return page();
        },
      });
    }
    return page();
  }

  function resolve(query) {
    const { entries } = discover(query, 2);
    requireShape(entries.length, "not_found");
    requireShape(entries.length === 1, "ambiguous");
    return entries[0].reference;
  }

  function lookup(reference) {
    const slot = instances.get(reference.instance)?.get(reference.object);
    const current = slot?.entry.reference;
    if (current && current.host === reference.host && current.visit === reference.visit
      && current.revision === reference.revision) return slot;
  }

  function permission(slot, task, permit, outbound) {
    const grant = slot?.grants.get(permit);
    if (!grant || grant.task !== task || grant.outbound !== outbound || grant.signal.aborted) return;
    if (outbound.accountPairing && !currentAccount(outbound.accountPairing)) return;
    if (slot.accountPairing && !currentAccount(slot.accountPairing)) return;
    return grant;
  }

  async function invoke(agent, parent, value, task, args, permit, signal) {
    const outbound = clients.get(agent);
    if (!outbound) return rejected("caller_left", observer?.call(agent, parent));
    let reference;
    try { reference = readObjectReference(value); }
    catch { return rejected("invalid_reference", observer?.call(agent, parent)); }
    const slot = lookup(reference);
    const info = slot?.entry.tasks.find(item => item.id === task);
    const call = observer?.call(agent, parent, slot?.entry.reference, info?.id);
    if (!slot) return rejected("stale_reference", call);
    if (!info) return rejected("unknown_task", call);
    const grant = permission(slot, task, permit, outbound);
    if (!grant) return rejected("permission_denied", call);
    let inputs;
    try { inputs = argumentsFor(info.inputs, args); }
    catch { return rejected("invalid_arguments", call); }
    let lifetime;
    try { lifetime = AbortSignal.any(signal === undefined ? [grant.signal] : [grant.signal, signal]); }
    catch { return rejected("invalid_signal", call); }
    if (!clients.has(agent)) return rejected("caller_left", call);
    if (slot.grants.get(permit) !== grant) return rejected("permission_denied", call);
    if (lifetime.aborted) return rejected("caller_cancelled", call);
    if (slot.active) return rejected("busy", call);
    call?.authorize(grant.label);
    return dispatch(slot, Object.freeze({ reference, task, arguments: inputs }), grant, lifetime, call);
  }

  function client(instance, accountPairing) {
    if (accountPairing !== undefined) currentAccount(accountPairing);
    const agent = Object.freeze({
      discover(query, limit) { requireShape(clients.has(agent), "caller_left"); return discover(query, limit); },
      changes(since, limit) { requireShape(clients.has(agent), "caller_left"); return log.changes(since, limit); },
      resolve(query) { requireShape(clients.has(agent), "caller_left"); return resolve(query); },
      // Planning can observe the actual lifetime of a matched permission.
      // Every dispatch still checks the live directory independently.
      approvalSignal(reference, task, permit) {
        requireShape(clients.has(agent), "caller_left");
        const slot = lookup(readObjectReference(reference));
        const grant = permission(slot, task, permit, clients.get(agent));
        if (!grant) {
          observer?.denied(agent, slot?.entry, task);
          throw new Error("permission_denied");
        }
        return grant.signal;
      },
      invoke: (...args) => invoke(agent, undefined, ...args),
      traceCalls(run) {
        if (!observer) return run(agent.invoke);
        return observer.workflow(agent, parent => run((...args) => invoke(agent, parent, ...args)));
      },
    });
    clients.set(agent, { instance, accountPairing, lifetime: new AbortController() });
    observer?.register(agent, instance);
    return agent;
  }
  const launcher = client();

  // A caller may own no inbound tasks. Keep its lifetime private to the
  // pairing owner, without publishing an empty manifest or changing discovery.
  function connect({ accountPairing } = {}) {
    const instance = crypto.randomUUID();
    const agent = client(instance, accountPairing);
    instances.set(instance, new Map());
    return Object.freeze({ instance, agent, leave() {
      if (!instances.delete(instance)) return false;
      const outbound = clients.get(agent);
      clients.delete(agent);
      outbound.lifetime.abort("caller_left");
      return true;
    } });
  }
  const isPaired = instance => instances.has(instance);

  function join(value, dispatch, { accountPairing } = {}) {
    const { host, objects } = manifest(value);
    requireShape(typeof dispatch === "function");
    const instance = crypto.randomUUID();
    const agent = client(instance, accountPairing);
    // A nested call uses this application's own grants. Only the observation
    // relationship is inherited. Its lifetime is chosen by the application.
    function handle(request, signal, call, caller) {
      const next = call ? (...args) => invoke(agent, call.context, ...args) : agent.invoke;
      // Peer identity comes from the matched caller, independently of tracing.
      return dispatch(request, signal, call?.dispatch(), next, caller);
    }
    const slots = objects.map(({ object, tasks }) => {
      const reference = readObjectReference({ host, instance, object, visit: crypto.randomUUID(), revision: "0" });
      return { entry: Object.freeze({ reference, tasks }), dispatch: handle, accountPairing,
        grants: new WeakMap(), scope: new AbortController() };
    });
    const bound = new Map(slots.map(slot => [slot.entry.reference.object, slot]));
    instances.set(instance, bound);
    for (const slot of slots) index(slot, true);
    version = log.publish("joined", host, instance);
    function grant(value, task, recipient = launcher) {
      const reference = readObjectReference(value);
      const slot = lookup(reference);
      requireShape(slot && reference.instance === instance, "stale_reference");
      requireShape(slot.entry.tasks.some(info => info.id === task), "unknown_task");
      // Empty, process-local identity. A serialized copy grants nothing.
      const permit = Object.freeze({});
      const outbound = clients.get(recipient);
      requireShape(outbound, "caller_left");
      const approval = new AbortController();
      const sources = [slot.scope.signal, outbound.lifetime.signal, approval.signal];
      for (const pairing of [outbound.accountPairing, accountPairing]) {
        if (pairing === undefined) continue;
        const account = currentAccount(pairing);
        requireShape(account, "account_required");
        sources.push(account.signal);
      }
      const signal = AbortSignal.any(sources);
      const label = observer?.grant(recipient, slot.entry.reference, task, signal);
      slot.grants.set(permit, { task, outbound, signal, label });
      return Object.freeze({ permit, signal, revoke() {
        if (!slot.grants.delete(permit)) return false;
        approval.abort("permission_revoked");
        return true;
      } });
    }
    function rotate(object, revisit) {
      requireShape(instances.has(instance), "host_left");
      const slot = bound.get(object);
      requireShape(slot, "not_found");
      const { reference: previous, tasks } = slot.entry;
      const reference = readObjectReference({ ...previous,
        visit: revisit ? crypto.randomUUID() : previous.visit,
        revision: revisit ? "0" : String(BigInt(previous.revision) + 1n) });
      slot.entry = Object.freeze({ reference, tasks });
      slot.grants = new WeakMap();
      const old = slot.scope;
      slot.scope = new AbortController();
      version = log.publish("changed", host, instance);
      old.abort("stale_reference");
      return reference;
    }
    function leave() {
      if (!instances.delete(instance)) return false;
      const outbound = clients.get(agent);
      clients.delete(agent);
      for (const slot of slots) {
        index(slot, false);
        slot.grants = new WeakMap();
      }
      version = log.publish("left", host, instance);
      // Abort listeners may reenter discovery. Remove all objects first.
      outbound.lifetime.abort("caller_left");
      for (const slot of slots) slot.scope.abort("host_left");
      return true;
    }
    return Object.freeze({ instance, agent, grant, leave, isPaired,
      changed: object => rotate(object, false), revisit: object => rotate(object, true) });
  }

  return Object.freeze({ join, connect, agent: launcher });
}
