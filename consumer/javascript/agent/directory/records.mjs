export const identifier = value => typeof value === "string" && /^[a-zA-Z0-9_-]{1,64}$/u.test(value);
const encoder = new TextEncoder();

export function argumentText(value) {
  return typeof value === "string" && value.length <= 4096 && value.isWellFormed()
    && !value.includes("\0") && encoder.encode(value).length <= 4096;
}

export function requireShape(condition, code = "invalid_manifest") {
  if (!condition) throw new Error(code);
}

// Stable eligibility is scoped to the authority that issued the subject.
export function readPrincipal(value) {
  const { issuer, subject } = record(value, ["issuer", "subject"], "invalid_principal");
  requireShape(identifier(issuer) && identifier(subject), "invalid_principal");
  return Object.freeze({ issuer, subject });
}

export function record(value, allowed, code) {
  requireShape(value && [Object.prototype, null].includes(Object.getPrototypeOf(value)), code);
  const result = Object.create(null);
  for (const key of Reflect.ownKeys(value)) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    requireShape(allowed.includes(key) && field.enumerable && "value" in field, code);
    result[key] = field.value;
  }
  return result;
}
