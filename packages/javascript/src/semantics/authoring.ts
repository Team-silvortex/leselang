/** Compose a native catalog with owned, checked application task declarations. */
import { validate } from "./catalog.js";
import type { SemanticDescription } from "./declarations.js";
import { decode, encode, fail, ownDeclaration, record, type Json, type RecordValue } from "./json.js";

const CATALOG_LIMIT = 256 * 1024;

/**
 * Attach semantics v1/v2/v3 to a base catalog without executing or granting Effects.
 * The base must not already contain semantics. Raw base JSON preserves duplicate
 * key and integer-token checks; object bases retain the existing safe-Number rule.
 * Author declarations additionally accept exact bigint u64 values. Return raw
 * JSON for providers/transports: ordinary JSON.stringify cannot encode bigint.
 */
export function defineSemanticCatalog(base: unknown, semantics: SemanticDescription): string {
  return compose(readBase(base), ownDeclaration(semantics, CATALOG_LIMIT));
}

/**
 * Own a fixed set of task declarations for repeated discovery. Pass each fresh
 * base to the returned function. Only identical raw strings reuse a result.
 * Construct a new builder when the application changes its task declarations.
 */
export function createSemanticCatalogBuilder(semantics: SemanticDescription): (base: unknown) => string {
  const owned = ownDeclaration(semantics, CATALOG_LIMIT);
  let previous: { base: string; catalog: string } | undefined;
  return (base) => {
    if (previous && base === previous.base) return previous.catalog;
    const catalog = compose(readBase(base), owned);
    if (typeof base === "string") previous = { base, catalog };
    return catalog;
  };
}

function readBase(base: unknown): RecordValue {
  const catalog = record(decode(base, CATALOG_LIMIT));
  if (Object.hasOwn(catalog, "semantics")) fail("base catalog already has semantics");
  return catalog;
}

function compose(catalog: RecordValue, owned: Json): string {
  catalog.semantics = owned;
  // Validate before encoding: e.g. a raw schema_version:1.0 must not become 1.
  validate(catalog);
  const raw = encode(catalog);
  // Enforce the complete catalog's byte, depth and node budgets after merging.
  decode(raw, CATALOG_LIMIT);
  return raw;
}
