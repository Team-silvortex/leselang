import ts from "typescript";

const kind = ts.SyntaxKind;
const identifier = /^[A-Za-z_][A-Za-z0-9_]*$/;

function fail(message, node) {
  const line = node?.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line;
  throw new Error(`invalid TypeScript interface${line === undefined ? "" : " at line " + (line + 1)}: ${message}`);
}

function tags(node, ...allowed) {
  // Inspect every directly attached comment. getJSDocTags can skip an earlier duplicate.
  const found = (node.jsDoc ?? []).flatMap(doc => doc.tags ?? []).filter(tag => /^lese/i.test(tag.tagName.text));
  for (const tag of found) {
    if (!allowed.includes(tag.tagName.text) || typeof tag.comment !== "string") {
      fail(`unexpected or empty @${tag.tagName.text}`, tag);
    }
  }
  return found;
}

function scalar(type) {
  const string = node => node.kind === kind.StringKeyword;
  const none = node => ts.isLiteralTypeNode(node) && node.literal.kind === kind.NullKeyword;
  if (string(type)) return "string";
  if (type.kind === kind.BigIntKeyword) return "integer";
  if (type.kind === kind.BooleanKeyword) return "boolean";
  if (none(type)) return "none";
  if (ts.isUnionTypeNode(type) && type.types.length === 2 && type.types.some(string) && type.types.some(none)) {
    return "optional_string";
  }
  const list = ts.isTypeOperatorNode(type) && type.operator === kind.ReadonlyKeyword ? type.type : type;
  if (ts.isArrayTypeNode(list) && string(list.elementType)) return "string_list";
  fail("unsupported scalar type", type);
}

function operation(member, tag, name) {
  if (!ts.isMethodDeclaration(member) || !ts.isIdentifier(member.name) || !member.body || !member.type ||
      member.modifiers?.some(m => m.kind !== kind.PublicKeyword) || member.typeParameters ||
      member.asteriskToken || member.questionToken) {
    fail("@lese requires a public synchronous instance method with an explicit return type", member);
  }
  const match = /^(read|write)\s+(\w+(?:\.\w+)+)$/.exec(tag.comment.trim());
  if (!match) fail("expected @lese read|write namespace.capability", tag);
  const [, effect, capability] = match;
  const parameters = new Map();
  for (const p of member.parameters) {
    if (!ts.isIdentifier(p.name) || p.name.text === "this" || !p.type || p.modifiers ||
        p.initializer || p.questionToken || p.dotDotDotToken || parameters.has(p.name.text)) {
      fail("expected a unique, required, explicitly typed parameter", p);
    }
    parameters.set(p.name.text, scalar(p.type));
  }
  return { name, parameters: Object.fromEntries(parameters), result: scalar(member.type), capability, effect };
}

/** Parse the declared surface only. Imports, initializers and method bodies never run. */
export function extractInterface(source) {
  if (typeof source !== "string" || Buffer.byteLength(source) > 256 * 1024 || !source.isWellFormed()) {
    fail("expected at most 256 KiB of well-formed TypeScript");
  }
  const file = ts.createSourceFile("host.mts", source, ts.ScriptTarget.Latest, true);
  if (file.parseDiagnostics.length) fail("syntax error in source");
  const hosts = file.statements.filter(node => tags(node, "leseHost", "leseTask").length);
  const [host] = hosts;
  if (hosts.length !== 1 || !ts.isClassDeclaration(host) || !host.name || host.typeParameters ||
      host.modifiers?.length !== 1 || host.modifiers[0].kind !== kind.ExportKeyword) {
    fail("expected one named export class with @leseHost", host);
  }
  const annotations = tags(host, "leseHost", "leseTask");
  const names = annotations.filter(tag => tag.tagName.text === "leseHost");
  if (names.length !== 1 || !identifier.test(names[0].comment.trim())) fail("expected one @leseHost namespace", host);
  const namespace = names[0].comment.trim();
  const qualify = name => namespace + "." + name;
  const operations = [];
  const members = new Set(), exposed = new Set();
  for (const member of host.members) {
    const [tag, extra] = tags(member, "lese");
    const key = member.name;
    const name = key && ts.isComputedPropertyName(key) && ts.isStringLiteralLike(key.expression)
      ? key.expression.text : key?.text;
    if (extra || (members.has(name) && (tag || exposed.has(name)))) fail("duplicate @lese method", member);
    members.add(name);
    if (!tag) continue;
    operations.push(operation(member, tag, qualify(name)));
    exposed.add(name);
  }
  const tasks = [], taskIds = new Set();
  for (const tag of annotations) {
    if (tag.tagName.text !== "leseTask") continue;
    const match = /^(\S+)\s+(\S+)\s+(.+)$/s.exec(tag.comment.trim());
    if (!match) fail("expected @leseTask id method[|method] summary", tag);
    const [, id, chain, summary] = match;
    const steps = chain.split("|");
    if (!identifier.test(id) || taskIds.has(id)) fail("invalid or duplicate task ID", tag);
    if (!steps.every(name => exposed.has(name))) fail("unknown method in @leseTask", tag);
    taskIds.add(id);
    tasks.push({ id, summary, steps: steps.map(qualify) });
  }
  if (!tasks.length) fail("missing @leseTask", host);
  return { schema_version: 1, profile: "lese.interface", operations, tasks };
}
