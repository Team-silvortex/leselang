export type OperationScalarType = "string" | "integer" | "boolean" | "none" | "optional_string" | "string_list";

// Only createOperationRegistry owns and freezes every declaration and parameter.
export const registrySchemas = new WeakSet<readonly object[]>();

const types = new Set<unknown>(["string", "integer", "boolean", "none", "optional_string", "string_list"]);

export function isOperationScalarType(value: unknown): value is OperationScalarType {
  return types.has(value);
}

export function operationIdentifier(name: unknown): name is string {
  return typeof name === "string" && /^[A-Za-z_][A-Za-z0-9_]{0,63}$/u.test(name)
    && !["fn", "true", "false", "none", "body"].includes(name) && !name.startsWith("_lese_");
}

export function qualifiedOperationName(value: unknown): value is string {
  return typeof value === "string" && value.length <= 128 && value.includes(".") && value.split(".").every(operationIdentifier);
}
