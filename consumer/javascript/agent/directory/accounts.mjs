import { readPrincipal, requireShape } from "./records.mjs";

// Only the trusted owner receives signIn/signOut. Participants and discovery
// never receive a control, an identity assertion or an account credential.
const accounts = new WeakMap();
export const retiredRead = Object.freeze({ status: "cancelled", error: "account_changed", possiblePartialEffects: false });

export function currentAccount(pairing) {
  const state = accounts.get(pairing);
  requireShape(state, "invalid_account_pairing");
  // Earlier host listeners can run after the source has ended but before
  // our abort listener has retired the derived directory grants.
  return state.hostSignal?.aborted ? null : state.current;
}

export function onAccountRetired(pairing, retire) {
  const { listeners } = accounts.get(pairing);
  listeners.add(retire);
  return () => listeners.delete(retire);
}

export function createAccountPairing({ sessions } = {}) {
  const pairing = Object.freeze({});
  const state = { current: null, listeners: new Set() };
  accounts.set(pairing, state);
  let controller, changing = false;

  function replace(identity, entering) {
    requireShape(!changing, "account_changing");
    changing = true;
    try {
      const previous = controller;
      controller = undefined;
      state.current = null;
      previous?.abort("account_changed");
      if (previous) for (const retire of state.listeners) retire();
      if (entering) {
        const subject = readPrincipal(identity);
        controller = new AbortController();
        state.current = Object.freeze({ subject, signal: controller.signal });
      }
    } finally { changing = false; }
  }

  const signIn = identity => replace(identity, true);
  const signOut = () => replace(null, false);
  if (sessions === undefined) return Object.freeze({ pairing, signIn, signOut });

  // Notifications are hints only. The host owns a fresh lifetime per login,
  // including consecutive visits by exactly the same principal.
  const retired = new WeakSet();
  let closed = false, notified = false;
  function retire() {
    const active = state.hostSignal;
    if (!active) return;
    retired.add(active);
    active.removeEventListener("abort", retire);
    state.hostSignal = undefined;
    signOut();
    // Retiring grants may synchronously run application listeners. If they
    // switched again, discard the earlier snapshot and sample the host anew.
    if (notified) {
      notified = false;
      refresh();
      return true;
    }
  }
  function refresh() {
    if (closed) return;
    if (changing) { notified = true; return; }
    let signal, principal;
    try {
      const login = sessions.current();
      signal = login?.signal;
      if (signal instanceof AbortSignal && !signal.aborted && !retired.has(signal))
        principal = readPrincipal(login.principal);
    } catch { /* Loss of the host's current identity ends the pairing. */ }
    if (!principal) return retire();
    if (state.hostSignal === signal) {
      const { issuer, subject } = state.current.subject;
      if (issuer !== principal.issuer || subject !== principal.subject) retire();
      return;
    }
    if (retire() || closed || signal.aborted) return;
    signIn(principal);
    state.hostSignal = signal;
    signal.addEventListener("abort", retire, { once: true });
  }
  const detach = sessions.subscribe(refresh);
  refresh();
  return Object.freeze({ pairing, close() {
    if (closed) return;
    closed = true;
    retire();
    detach();
  } });
}
