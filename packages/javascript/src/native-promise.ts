/** A refused native Promise may still reject later, including one from another window. */
export function consumePromiseRejection(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  try {
    if (!("then" in value)) return false;
    // Use the native brand without reading the object's then getter.
    Promise.prototype.then.call(value, undefined, () => {});
    return true;
  } catch {
    return false;
  }
}
