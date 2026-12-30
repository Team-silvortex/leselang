import { applicationBinder, type Bridge, type ActionContext, type Adapter, type ControlState } from "../bridge.js";
import { consumePromiseRejection } from "../native-promise.js";
import type { RegisteredApplicationConnection } from "./registered-host.js";
import { applicationEvidence } from "./registered-evidence.js";

// Only the exact frozen SDK connection owns this reader. A wrapper may
// reconcile a separate application model in observe() and must run as given.
const snapshotReaders = new WeakMap<RegisteredApplicationConnection, () => string>();
export function registeredSnapshotReader(application: RegisteredApplicationConnection) {
  return snapshotReaders.get(application);
}

export interface RegisteredActionContext extends ActionContext {
  /** Notify dependencies inside this context's synchronous commit callback. */
  changed(...names: string[]): void;
}

export interface RegisteredControl {
  read(): ControlState;
  setText?(text: string, context: RegisteredActionContext): void | Promise<void>;
  click?(context: RegisteredActionContext): void | Promise<void>;
}

export interface RegisteredApplicationObservation extends ControlState {
  readonly identifier: string;
}

export interface RegisteredApplication extends RegisteredApplicationConnection {
  /** Read current application state, independently of any bridge's cache. */
  observe(): RegisteredApplicationObservation[];
  /** Notify current-session revisions after a manual application mutation. */
  changed(...names: string[]): void;
}

/** Fixed logical names whose mounted control instances may change explicitly. */
export interface DynamicRegisteredApplication extends RegisteredApplication {
  /** Notify mounted dependencies; declared empty slots are valid and skipped. */
  changed(...names: string[]): void;
  /** Populate a declared empty slot. Names cannot be added after construction. */
  mount(name: string, control: RegisteredControl): void;
  /** Replace a mounted instance, including a same-value replacement. */
  replace(name: string, control: RegisteredControl): void;
  /** Retire a mounted instance without removing its declared logical slot. */
  unmount(name: string): void;
  /** Local structural identity; ordinary state changes and attachments do not increment it. */
  bindingRevision(): number;
}

interface Declaration {
  readonly name: string;
  readonly read: () => ControlState;
  readonly setText?: (text: string, context: RegisteredActionContext) => void | Promise<void>;
  readonly click?: (context: RegisteredActionContext) => void | Promise<void>;
}

interface Attachment {
  readonly bridge: Bridge;
  readonly bind: (adapter: Adapter, revision: () => number) => void;
  attaching: boolean;
  detached: boolean;
}

function invalid(): never { throw new Error("invalid_registered_application_controls"); }

function declaration(name: string, control: unknown): Declaration {
  if (!control || typeof control !== "object" || Array.isArray(control)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(control))) invalid();
  const methods = Object.getOwnPropertyDescriptors(control);
  if (Reflect.ownKeys(control).some((method) => !["read", "setText", "click"].includes(method as string))) invalid();
  for (const method of ["read", "setText", "click"]) {
    const descriptor = methods[method];
    if (descriptor && (!("value" in descriptor) || typeof descriptor.value !== "function")) invalid();
  }
  if (!methods.read) invalid();
  // Capture function identities once without calling any application reader.
  return Object.freeze({ name, read: methods.read.value.bind(control),
    setText: methods.setText?.value.bind(control), click: methods.click?.value.bind(control) });
}

/**
 * Fixed registered objects with application-owned readers and action handlers.
 * Mutations remain explicit synchronous commit callbacks, including after any
 * await. No scheduler, retry, rollback or cached application evidence is added.
 */
export function createRegisteredApplication(
  controls: Readonly<Record<string, RegisteredControl>>,
): RegisteredApplication {
  const engine = applicationEngine(controls, false);
  snapshotReaders.set(engine.application, engine.snapshot);
  return engine.application;
}

/**
 * Explicit mounting for at most 64 predeclared names. Structural changes never
 * retry an action, reuse an old generation or roll back domain side effects.
 */
export function createDynamicRegisteredApplication(
  slots: Readonly<Record<string, RegisteredControl | null>>,
): DynamicRegisteredApplication {
  const engine = applicationEngine(slots, true);
  const application = Object.freeze({ ...engine.application, mount: engine.mount, replace: engine.replace,
    unmount: engine.unmount, bindingRevision: engine.bindingRevision });
  snapshotReaders.set(application, engine.snapshot);
  return application;
}

function applicationEngine(controls: Readonly<Record<string, RegisteredControl | null>>, dynamic: boolean) {
  if (!controls || typeof controls !== "object" || Array.isArray(controls)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(controls))) invalid();
  const keys = Reflect.ownKeys(controls);
  if (keys.length > 64 || keys.some((name) => typeof name !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(name))) invalid();
  const slots = new Map<string, Declaration | null>(keys.map((key): [string, Declaration | null] => {
    const name = key as string;
    const field = Object.getOwnPropertyDescriptor(controls, name);
    if (!field || !("value" in field) || !field.enumerable) invalid();
    return [name, dynamic && field.value === null ? null : declaration(name, field.value)];
  }));
  let active: Attachment | null = null;
  let revision = 0;
  const bindingRevision = () => revision;
  let busy = false;
  let readers = 0;

  function available(): void {
    if (dynamic && (busy || readers)) throw new Error("registered_application_busy");
  }
  function mounted(): Declaration[] {
    return [...slots.values()].filter((value): value is Declaration => value !== null);
  }
  function read(declared: Declaration): ControlState {
    const before = revision;
    readers++;
    try {
      const value = declared.read();
      if (dynamic && revision !== before) throw new Error("registered_application_bindings_changed");
      return value;
    } finally { readers--; }
  }

  function checkedNames(values: string[]): string[] {
    if (values.some((name) => typeof name !== "string" || !slots.has(name))) {
      throw new Error("unknown_registered_control");
    }
    return [...new Set(values)];
  }
  function requireAttached(attachment: Attachment): void {
    if (active !== attachment || attachment.detached || attachment.bridge.closed) {
      throw new Error("registered_application_detached");
    }
  }
  function actionContext(attachment: Attachment, original: ActionContext, declared: Declaration): RegisteredActionContext {
    const capturedRevision = revision;
    let committing = false;
    function current(): void {
      requireAttached(attachment);
      if (dynamic && (revision !== capturedRevision || slots.get(declared.name) !== declared)) {
        throw new Error("registered_application_bindings_changed");
      }
    }
    return Object.freeze({
      signal: original.signal,
      commit<T>(mutation: () => T): T {
        current();
        return original.commit(() => {
          current();
          committing = true;
          try { return mutation(); }
          finally { committing = false; }
        });
      },
      changed(...values: string[]): void {
        const selected = checkedNames(values);
        if (!committing) throw new Error("registered_change_outside_commit");
        current();
        if (original.signal.aborted) throw new Error("registered_action_cancelled");
        // The enclosing original.commit supplied authority and revision gates.
        // Reentering it here would reject both nesting and self-disabling actions.
        for (const name of selected) if (slots.get(name)) attachment.bridge.changed(name);
      },
    });
  }

  function adapter(attachment: Attachment, declared: Declaration): Adapter {
    const value: Adapter = { read: () => read(declared) };
    if (declared.setText) value.setText = (text, context) =>
      declared.setText!(text, actionContext(attachment, context, declared));
    if (declared.click) value.click = (context) =>
      declared.click!(actionContext(attachment, context, declared));
    if (dynamic) attachment.bind(value, bindingRevision);
    return value;
  }

  function retire(attachment: Attachment): void {
    attachment.detached = true;
    try { attachment.bridge.close(); }
    finally { if (active === attachment && !attachment.attaching) active = null; }
  }

  function change(kind: "mount" | "replace" | "unmount", name: string, control?: RegisteredControl): void {
    available();
    if (typeof name !== "string" || !slots.has(name)) throw new Error("unknown_registered_control");
    const previous = slots.get(name) ?? null;
    if (kind === "mount" ? previous !== null : previous === null) {
      throw new Error(kind === "mount" ? "registered_control_already_mounted" : "registered_control_not_mounted");
    }
    if (revision === Number.MAX_SAFE_INTEGER) throw new Error("registered_binding_revision_exhausted");
    busy = true;
    let attachment: Attachment | null = null;
    try {
      const next = kind === "unmount" ? null : declaration(name, control);
      attachment = active;
      if (attachment) {
        requireAttached(attachment);
        if (kind === "mount") attachment.bridge.register(name, adapter(attachment, next!));
        else if (kind === "replace") attachment.bridge.replace(name, adapter(attachment, next!));
        else attachment.bridge.unregister(name);
        requireAttached(attachment);
      }
      // No application callback can run between these two publication writes.
      slots.set(name, next);
      revision++;
    } catch (error) {
      // A Bridge failure can have invalidated an entry before throwing. Never
      // leave a live session with mismatched tables; keep declarations recoverable.
      if (attachment) retire(attachment);
      throw error;
    } finally { busy = false; }
  }

  function observe(order: "declared" | "canonical") {
    available();
    const declarations = mounted(), before = revision;
    if (dynamic) busy = true;
    try {
      const rows = declarations.map((declared) => {
        const { name } = declared;
        const value = read(declared);
        if (!value || typeof value !== "object" || Array.isArray(value)
          || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) {
          consumePromiseRejection(value);
          throw new Error("invalid_application_observation");
        }
        const fields = Object.getOwnPropertyDescriptors(value);
        if (Object.hasOwn(fields, "identifier")) throw new Error("invalid_application_observation");
        // Capture now so a later reader cannot replace this control's fields.
        const prototype = Object.getPrototypeOf(value);
        Object.defineProperty(fields, "identifier", {
          enumerable: true, value: { enumerable: true, value: name },
        });
        return { prototype, fields };
      });
      const owned = applicationEvidence(rows, order);
      if (dynamic && revision !== before) throw new Error("registered_application_bindings_changed");
      return owned;
    } finally { if (dynamic) busy = false; }
  }

  const application: RegisteredApplication = Object.freeze({
    attach(bridge: Bridge): void {
      if (active) throw new Error("registered_application_already_attached");
      available();
      const bind = applicationBinder(bridge);
      if (!bind) throw new Error("registered_application_detached");
      // Keep this slot through all reader callbacks, even a reentrant detach.
      const attachment: Attachment = { bridge, bind, attaching: true, detached: false };
      active = attachment;
      if (dynamic) busy = true;
      try {
        for (const declared of mounted()) {
          bridge.register(declared.name, adapter(attachment, declared));
          requireAttached(attachment);
        }
        requireAttached(attachment);
      } catch (error) {
        bridge.close();
        if (active === attachment) active = null;
        throw error;
      } finally { attachment.attaching = false; if (dynamic) busy = false; }
    },
    detach(bridge: Bridge): void {
      if (dynamic && active?.bridge === bridge) active.detached = true;
      bridge.close();
      if (active?.bridge === bridge) {
        active.detached = true;
        if (!active.attaching) active = null;
      }
    },
    observe(): RegisteredApplicationObservation[] {
      // Copy the validated fields in wire order without enumerating each
      // null-prototype row again. JSON represents -0 as 0.
      return observe("declared").rows.map(row => ({
        clicks: row.clicks || 0, editable: row.editable, enabled: row.enabled,
        identifier: row.identifier, role: row.role, title: row.title, value: row.value,
      }));
    },
    changed(...values: string[]): void {
      const selected = checkedNames(values);
      available();
      if (!active) return;
      const attachment = active;
      requireAttached(attachment);
      if (attachment.attaching) throw new Error("registered_application_attaching");
      for (const name of selected) if (slots.get(name)) attachment.bridge.changed(name);
    },
  });
  return { application,
    snapshot: () => observe("canonical").snapshot,
    mount: (name: string, control: RegisteredControl) => change("mount", name, control),
    replace: (name: string, control: RegisteredControl) => change("replace", name, control),
    unmount: (name: string) => change("unmount", name),
    bindingRevision };
}
