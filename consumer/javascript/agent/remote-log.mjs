// Transport only the SessionLog label and severity. Each endpoint uses the
// SDK to select native metadata. The subscriber stays with the caller.
import { createSessionLog } from "@leselang/bridge";

const limit = 64;

export function logRequest(log) {
  return { sessionId: log.sessionId, minLevel: log.minLevel };
}

export function collectLog(options) {
  if (!options) return;
  const lines = [];
  let truncated = false;
  try {
    const log = createSessionLog({
      sessionId: options.sessionId, minLevel: options.minLevel,
      sink(record) {
        if (lines.length < limit) lines.push(JSON.stringify(record));
        else if (!truncated) {
          truncated = true;
          lines[limit - 1] = JSON.stringify({ schema_version: 1, kind: "lese_log",
            session_id: record.session_id, event: "log_truncated", level: "warn" });
        }
      },
    });
    return { log, lines };
  } catch { /* Invalid diagnostic options do not affect task execution. */ }
}

export function deliverLog(log, lines) {
  if (!log || !Array.isArray(lines) || lines.length > limit) return;
  for (const line of lines) log.acceptRuntimeLine(line);
}
