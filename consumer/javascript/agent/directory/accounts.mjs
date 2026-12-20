import { readPrincipal, requireShape } from "./records.mjs";

// Only the trusted owner receives signIn/signOut. Participants and discovery
// never receive a control, an identity assertion or an account credential.
const accounts = new WeakMap();
export const retiredRead = Object.freeze({ status: "cancelled", error: "account_changed", possiblePartialEffects: false });

export function currentAccount(pairing) {
  const state = accounts.get(pairing);
  requireShape(state, "invalid_account_pairing");
  return state.current;
}

export function onAccountRetired(pairing, retire) {
  const { listeners } = accounts.get(pairing);
  listeners.add(retire);
  return () => listeners.delete(retire);
}

export function createAccountPairing() {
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

  return Object.freeze({ pairing, signIn: identity => replace(identity, true), signOut: () => replace(null, false) });
}
