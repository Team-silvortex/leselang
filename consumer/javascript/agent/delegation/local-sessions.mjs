// Local application profiles for the cold-launch example. The application
// owns the stable subjects. Neither the test parent nor a job supplies them.
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createAccountPairing } from "../directory/accounts.mjs";
import { readPrincipal, record } from "../directory/records.mjs";

export function readProfiles(value) {
  const entries = record(value, ["primary", "other"]);
  const primary = readPrincipal(entries.primary), other = readPrincipal(entries.other);
  if (primary.issuer !== other.issuer || primary.subject === other.subject) throw new Error("invalid_profiles");
  return { primary, other };
}

export async function openLocalSessions(root, profiles) {
  if (!profiles) {
    const issuer = randomUUID();
    profiles = readProfiles({
      primary: { issuer, subject: randomUUID() },
      other: { issuer, subject: randomUUID() },
    });
    await writeFile(join(root, "profiles.json"), JSON.stringify(profiles), { flag: "wx", mode: 0o600, flush: true });
  }
  const events = new EventEmitter();
  let current = null, lifetime, visible = null, closed = false;
  const account = createAccountPairing({ sessions: {
    current: () => current,
    subscribe(listener) {
      events.on("change", listener);
      return () => events.off("change", listener);
    },
  } });
  function login(profile) {
    if (closed) throw new Error("session_source_closed");
    if (!Object.hasOwn(profiles, profile)) throw new Error("unknown_profile");
    const previous = current, ending = lifetime;
    visible = null;
    lifetime = new AbortController();
    current = Object.freeze({ principal: profiles[profile], signal: lifetime.signal });
    // Revocation can synchronously start a newer login. Publish the snapshot
    // first and never overwrite it after running application callbacks.
    const started = { type: "sign_in", login: current };
    ending?.abort();
    events.emit("change", started);
    // Delay the previous logout and a duplicate login independently.
    return type => events.emit("change", { type, login: previous });
  }
  // The application may defer painting even after D has accepted a result.
  // Capture the actual permission at dispatch and check again at publication.
  async function prepareDisplay(reader, handle, { signal, permit }) {
    const login = current;
    const outcome = await reader.recover(handle, permit);
    if (outcome.status !== "verified") throw new Error("read_unconfirmed");
    return () => {
      if (!login || login !== current || login.signal.aborted || signal.aborted) return false;
      visible = outcome;
      return true;
    };
  }
  function close() {
    closed = true;
    current = visible = null;
    lifetime?.abort();
    account.close();
  }
  login("primary");
  return { pairing: account.pairing, close, login, prepareDisplay, get visible() { return visible; } };
}
