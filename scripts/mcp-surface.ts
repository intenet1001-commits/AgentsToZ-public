// The released agentstoz_use MCP surface and the phone workspace-v1 action surface, as data.
//
// A connected AI keeps the tool list it loaded at session start, and an older phone keeps sending the
// workspace actions and fields it shipped with. Removing a tool, a parameter, an enum value, a workspace
// action or one of its fields, or newly requiring a parameter, breaks those clients silently. This script
// derives that surface from the code and compares it with tests/fixtures/agentstoz-use-released.json:
// the surface may only grow. tests/mcp-surface.test.ts runs the same comparison under `bun test`.
//
//   bun run mcp:surface   compare; exit 1 on a break, list additions that are not blessed yet
//   bun run mcp:bless     rewrite the fixture from the current code (an intended break, or to freeze additions)
//
// What is compared
//   MCP tool   name -> required (always-required) params, optional params, enum values per param.
//              `required` is the top-level `required` plus whatever every oneOf/anyOf branch requires;
//              `optional` is every other property declared at the top level or in a branch;
//              enum values come from `enum`, `items.enum` and branch `const` values of the same param.
//   Phone      MOBILE_WORKSPACE_FEATURE, MOBILE_WORKSPACE_SCOPES, and every MobileWorkspaceOperation with
//              the request fields normalizeMobileWorkspaceRequest accepts for it (the phone normalizer
//              rejects an unknown field, so a removed field rejects an older phone's request).
//
// Output is deterministic: object keys sorted, arrays sorted, two-space JSON, LF, one trailing newline.
import {readFileSync, writeFileSync} from 'node:fs';
import {join, resolve} from 'node:path';
import ts from 'typescript';
import {AGENTSTOZ_USE_MCP_TOOLS} from '../agentstoz-use-mcp-server';
import {MOBILE_WORKSPACE_FEATURE, MOBILE_WORKSPACE_SCOPES} from '../src/mobileWorkspaceProtocol';

export const ROOT = resolve(import.meta.dir, '..');
export const RELEASED_PATH = join(ROOT, 'tests/fixtures/agentstoz-use-released.json');
const MOBILE_PROTOCOL_PATH = join(ROOT, 'src/mobileWorkspaceProtocol.ts');
export const BLESS_HINT =
  'If this break is intended, run `bun run mcp:bless` (it rewrites tests/fixtures/agentstoz-use-released.json) ' +
  'and explain the break in the commit. Do not bless an accidental removal: restore the tool, parameter, enum value, ' +
  'action or field instead, or keep accepting it as optional.';

export type ToolSurface = {required: string[]; optional: string[]; enums?: Record<string, string[]>};
export type MobileWorkspaceSurface = {feature: string; scopes: string[]; actions: Record<string, {fields: string[]}>};
export type Surface = {$comment?: string; mcp: {tools: Record<string, ToolSurface>}; mobileWorkspace: MobileWorkspaceSurface};

type Schema = Record<string, unknown>;
const isObject = (value: unknown): value is Schema => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const strings = (value: unknown): string[] => Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
const sorted = (values: Iterable<string>) => [...new Set(values)].sort();
const branchesOf = (schema: Schema): Schema[] => [schema.oneOf, schema.anyOf].flatMap(list => Array.isArray(list) ? list.filter(isObject) : []);

/** Parameters some caller must always send: the schema's own `required`, plus what every alternative branch requires. */
function alwaysRequired(schema: Schema): Set<string> {
  const out = new Set(strings(schema.required));
  for (const all of Array.isArray(schema.allOf) ? schema.allOf.filter(isObject) : []) for (const name of alwaysRequired(all)) out.add(name);
  for (const list of [schema.oneOf, schema.anyOf]) {
    const branches = Array.isArray(list) ? list.filter(isObject) : [];
    if (!branches.length) continue;
    const [first, ...rest] = branches.map(alwaysRequired);
    for (const name of first!) if (rest.every(set => set.has(name))) out.add(name);
  }
  return out;
}

/** Every declared parameter and its enum values, through oneOf/anyOf/allOf branches (`not` declares nothing). */
function collectParams(schema: Schema, params: Set<string>, enums: Map<string, Set<string>>): void {
  if (isObject(schema.properties)) {
    for (const [name, def] of Object.entries(schema.properties)) {
      params.add(name);
      if (!isObject(def)) continue;
      const values = [...strings(def.enum), ...(isObject(def.items) ? strings(def.items.enum) : []), ...(typeof def.const === 'string' ? [def.const] : [])];
      if (values.length) {
        const set = enums.get(name) ?? new Set<string>();
        for (const v of values) set.add(v);
        enums.set(name, set);
      }
    }
  }
  for (const branch of [...branchesOf(schema), ...(Array.isArray(schema.allOf) ? schema.allOf.filter(isObject) : [])]) collectParams(branch, params, enums);
}

export function toolSurface(inputSchema: Schema): ToolSurface {
  const params = new Set<string>(), enums = new Map<string, Set<string>>();
  collectParams(inputSchema, params, enums);
  const required = alwaysRequired(inputSchema);
  for (const name of required) params.add(name);
  const out: ToolSurface = {required: sorted(required), optional: sorted([...params].filter(p => !required.has(p)))};
  if (enums.size) out.enums = Object.fromEntries([...enums.keys()].sort().map(k => [k, sorted(enums.get(k)!)]));
  return out;
}

export function mcpToolsSurface(tools: readonly {name: string; inputSchema: Schema}[] = AGENTSTOZ_USE_MCP_TOOLS): Record<string, ToolSurface> {
  const out: Record<string, ToolSurface> = {};
  for (const tool of tools) {
    if (out[tool.name]) throw new Error(`MCP tool declared twice: ${tool.name}`);
    out[tool.name] = toolSurface(tool.inputSchema);
  }
  return Object.fromEntries(Object.keys(out).sort().map(k => [k, out[k]!]));
}

/**
 * The phone's workspace actions with their accepted request fields, read from the `fields` table in
 * normalizeMobileWorkspaceRequest with the TypeScript checker (computed keys are constants from other modules).
 * Throws on a shape it does not know, so a new kind of entry is never skipped silently.
 */
export function mobileWorkspaceActions(sourcePath = MOBILE_PROTOCOL_PATH): Record<string, {fields: string[]}> {
  const program = ts.createProgram([sourcePath], {
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler,
    allowImportingTsExtensions: true, strict: true, skipLibCheck: true, noEmit: true, types: [],
  });
  const checker = program.getTypeChecker(), sf = program.getSourceFile(sourcePath);
  if (!sf) throw new Error(`cannot read ${sourcePath}`);
  const literal = (type: ts.Type): string => {
    if (!type.isStringLiteral()) throw new Error(`workspace action key is not a string literal: ${checker.typeToString(type)}`);
    return type.value;
  };
  let operations: string[] | undefined, table: ts.ObjectLiteralExpression | undefined;
  const visit = (node: ts.Node): void => {
    if (ts.isTypeAliasDeclaration(node) && node.name.text === 'MobileWorkspaceOperation') {
      const type = checker.getTypeAtLocation(node.name);
      operations = (type.isUnion() ? type.types : [type]).map(literal);
    }
    if (ts.isFunctionDeclaration(node) && node.name?.text === 'normalizeMobileWorkspaceRequest') {
      const find = (n: ts.Node): void => {
        if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.name.text === 'fields' && n.initializer && ts.isObjectLiteralExpression(n.initializer)) table = n.initializer;
        if (!table) ts.forEachChild(n, find);
      };
      find(node);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  if (!operations?.length) throw new Error('src/mobileWorkspaceProtocol.ts has no MobileWorkspaceOperation union');
  if (!table) throw new Error('normalizeMobileWorkspaceRequest has no `fields` table');
  const actions: Record<string, {fields: string[]}> = {};
  for (const prop of table.properties) {
    if (!ts.isPropertyAssignment(prop)) throw new Error(`unsupported workspace fields entry: ${prop.getText(sf)}`);
    const name = ts.isComputedPropertyName(prop.name) ? literal(checker.getTypeAtLocation(prop.name.expression))
      : ts.isIdentifier(prop.name) || ts.isStringLiteral(prop.name) ? prop.name.text
      : (() => { throw new Error(`unsupported workspace action key: ${prop.name.getText(sf)}`); })();
    if (!ts.isArrayLiteralExpression(prop.initializer) || prop.initializer.elements.some(e => !ts.isStringLiteral(e))) {
      throw new Error(`workspace action ${name}: fields are not a string-literal array: ${prop.initializer.getText(sf)}`);
    }
    if (actions[name]) throw new Error(`workspace action declared twice: ${name}`);
    actions[name] = {fields: sorted(prop.initializer.elements.map(e => (e as ts.StringLiteral).text))};
  }
  const keys = sorted(Object.keys(actions)), ops = sorted(operations);
  if (keys.join('\n') !== ops.join('\n')) {
    throw new Error(`workspace fields table and MobileWorkspaceOperation disagree: table-only [${keys.filter(k => !ops.includes(k))}], union-only [${ops.filter(o => !keys.includes(o))}]`);
  }
  return Object.fromEntries(keys.map(k => [k, actions[k]!]));
}

export function currentSurface(): Surface {
  return {
    $comment: 'Released agentstoz_use MCP and phone workspace-v1 surface. It may only grow; rewrite only with `bun run mcp:bless` (scripts/mcp-surface.ts).',
    mcp: {tools: mcpToolsSurface()},
    mobileWorkspace: {feature: MOBILE_WORKSPACE_FEATURE, scopes: sorted(MOBILE_WORKSPACE_SCOPES), actions: mobileWorkspaceActions()},
  };
}

/** Changes from `released` to `current` that break a client built against `released`. Additions are not breaks. */
export function surfaceBreaks(released: Surface, current: Surface): string[] {
  const breaks: string[] = [];
  for (const [name, was] of Object.entries(released.mcp.tools)) {
    const now = current.mcp.tools[name];
    if (!now) { breaks.push(`MCP tool removed: ${name}`); continue; }
    const nowParams = new Set([...now.required, ...now.optional]);
    for (const param of was.required) if (!nowParams.has(param)) breaks.push(`MCP ${name}: required param "${param}" removed`);
    for (const param of was.optional) if (!nowParams.has(param)) breaks.push(`MCP ${name}: optional param "${param}" removed`);
    for (const param of now.required) {
      if (was.required.includes(param)) continue;
      breaks.push(was.optional.includes(param) ? `MCP ${name}: optional param "${param}" became required` : `MCP ${name}: new required param "${param}"`);
    }
    for (const [param, values] of Object.entries(was.enums ?? {})) {
      const nowValues = now.enums?.[param];
      // A param that lost its enum entirely accepts any value now, which is wider, not a break.
      if (!nowValues || !nowParams.has(param)) continue;
      for (const value of values) if (!nowValues.includes(value)) breaks.push(`MCP ${name}: enum value "${value}" removed from "${param}"`);
    }
  }
  const was = released.mobileWorkspace, now = current.mobileWorkspace;
  if (was.feature !== now.feature) breaks.push(`mobile workspace feature changed: ${was.feature} -> ${now.feature}`);
  for (const scope of was.scopes) if (!now.scopes.includes(scope)) breaks.push(`mobile workspace scope removed: ${scope}`);
  for (const [action, {fields}] of Object.entries(was.actions)) {
    const nowAction = now.actions[action];
    if (!nowAction) { breaks.push(`mobile workspace action removed: ${action}`); continue; }
    for (const field of fields) if (!nowAction.fields.includes(field)) breaks.push(`mobile workspace ${action}: field "${field}" removed`);
  }
  return breaks;
}

/** What `current` adds over `released` (not a break; listed so `mcp:surface` can show what a bless would freeze). */
export function surfaceAdditions(released: Surface, current: Surface): string[] {
  const out: string[] = [];
  for (const [name, now] of Object.entries(current.mcp.tools)) {
    const was = released.mcp.tools[name];
    if (!was) { out.push(`MCP tool added: ${name}`); continue; }
    const wasParams = new Set([...was.required, ...was.optional]);
    for (const param of now.optional) if (!wasParams.has(param)) out.push(`MCP ${name}: optional param "${param}" added`);
    for (const param of now.optional) if (was.required.includes(param)) out.push(`MCP ${name}: param "${param}" no longer required`);
    for (const [param, values] of Object.entries(now.enums ?? {})) for (const value of values) {
      if (was.enums?.[param] && !was.enums[param]!.includes(value)) out.push(`MCP ${name}: enum value "${value}" added to "${param}"`);
    }
  }
  for (const scope of current.mobileWorkspace.scopes) if (!released.mobileWorkspace.scopes.includes(scope)) out.push(`mobile workspace scope added: ${scope}`);
  for (const [action, {fields}] of Object.entries(current.mobileWorkspace.actions)) {
    const was = released.mobileWorkspace.actions[action];
    if (!was) { out.push(`mobile workspace action added: ${action}`); continue; }
    for (const field of fields) if (!was.fields.includes(field)) out.push(`mobile workspace ${action}: field "${field}" added`);
  }
  return out;
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (isObject(value)) return Object.fromEntries(Object.keys(value).sort().map(k => [k, sortKeys(value[k])]));
  return value;
}

/** Stable JSON text: sorted keys, two spaces, LF, trailing newline. */
export function formatSurface(surface: Surface): string {
  return `${JSON.stringify(sortKeys(surface), null, 2)}\n`;
}

export function readReleasedSurface(path = RELEASED_PATH): Surface {
  return JSON.parse(readFileSync(path, 'utf8')) as Surface;
}

if (import.meta.main) {
  const current = currentSurface();
  if (process.argv.includes('--bless')) {
    writeFileSync(RELEASED_PATH, formatSurface(current));
    console.log(`blessed ${Object.keys(current.mcp.tools).length} MCP tools and ${Object.keys(current.mobileWorkspace.actions).length} workspace actions -> ${RELEASED_PATH}`);
  } else {
    const released = readReleasedSurface(), breaks = surfaceBreaks(released, current), additions = surfaceAdditions(released, current);
    for (const line of additions) console.log(`+ ${line}`);
    if (breaks.length) {
      for (const line of breaks) console.error(`! ${line}`);
      console.error(BLESS_HINT);
      process.exit(1);
    }
    console.log(`surface ok: ${Object.keys(current.mcp.tools).length} MCP tools, ${Object.keys(current.mobileWorkspace.actions).length} workspace actions, ${additions.length} unblessed additions`);
  }
}
