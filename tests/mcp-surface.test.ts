import {expect, test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {AGENTSTOZ_USE_MCP_TOOLS} from '../agentstoz-use-mcp-server';
import {BLESS_HINT, RELEASED_PATH, currentSurface, formatSurface, readReleasedSurface, surfaceAdditions, surfaceBreaks, toolSurface, type Surface} from '../scripts/mcp-surface';

// The released agentstoz_use MCP and phone workspace-v1 surface may only grow (scripts/mcp-surface.ts).
const current = currentSurface();

test('the agentstoz_use MCP and phone workspace surface only grows against the blessed fixture', () => {
  const breaks = surfaceBreaks(readReleasedSurface(), current);
  if (breaks.length) {
    throw new Error(`The released MCP/phone surface lost something:\n${breaks.map(b => `  - ${b}`).join('\n')}\n${BLESS_HINT}`);
  }
});

test('the fixture is the generator\'s own stable output, so a bless is a reviewable diff', () => {
  const released = readReleasedSurface();
  expect(readFileSync(RELEASED_PATH, 'utf8')).toBe(formatSurface(released));
  expect(Object.keys(released.mcp.tools).length).toBeGreaterThan(100);
  expect(Object.keys(released.mobileWorkspace.actions).length).toBeGreaterThan(50);
  expect(released.mobileWorkspace.feature).toBe('workspace-v1');
});

test('the generated surface covers every MCP tool and reads the phone workspace action table', () => {
  expect(Object.keys(current.mcp.tools)).toEqual(AGENTSTOZ_USE_MCP_TOOLS.map(t => t.name).sort());
  expect(current.mcp.tools.agentstoz_use_account_vault!.required).toEqual(['operation']);
  expect(current.mcp.tools.agentstoz_use_account_vault!.enums!.operation).toContain('status');
  // Branch-only params count, and a param every oneOf branch requires is always required.
  expect(current.mcp.tools.agentstoz_use_read_reference).toMatchObject({required: ['query', 'role'], enums: {role: ['dev', 'ops', 'use']}});
  expect(current.mcp.tools.agentstoz_use_read_reference!.optional).toEqual(expect.arrayContaining(['portId', 'serviceKey']));
  expect(current.mobileWorkspace.actions['files.read']).toEqual({fields: ['fileId']});
  expect(current.mobileWorkspace.actions['tester.start']!.fields).toEqual(['profileId', 'revisionHash', 'testRequestId']);
});

const base = (): Surface => ({
  mcp: {tools: {
    t_a: {required: ['id'], optional: ['mode', 'note'], enums: {mode: ['a', 'b']}},
    t_b: {required: [], optional: ['x']},
  }},
  mobileWorkspace: {feature: 'workspace-v1', scopes: ['records.read'], actions: {'said.list': {fields: ['query']}}},
});
const mutate = (edit: (s: Surface) => void) => { const s = structuredClone(base()); edit(s); return s; };

test('removals, newly required params and lost enum values are breaks', () => {
  const cases: [string, (s: Surface) => void, string][] = [
    ['tool removed', s => { delete s.mcp.tools.t_b; }, 'MCP tool removed: t_b'],
    ['optional removed', s => { s.mcp.tools.t_a!.optional = ['mode']; }, 'MCP t_a: optional param "note" removed'],
    ['required removed', s => { s.mcp.tools.t_a!.required = []; }, 'MCP t_a: required param "id" removed'],
    ['optional to required', s => { s.mcp.tools.t_a = {...s.mcp.tools.t_a!, required: ['id', 'note'], optional: ['mode']}; }, 'MCP t_a: optional param "note" became required'],
    ['new required', s => { s.mcp.tools.t_b!.required = ['y']; }, 'MCP t_b: new required param "y"'],
    ['enum value removed', s => { s.mcp.tools.t_a!.enums = {mode: ['a']}; }, 'MCP t_a: enum value "b" removed from "mode"'],
    ['action removed', s => { s.mobileWorkspace.actions = {}; }, 'mobile workspace action removed: said.list'],
    ['field removed', s => { s.mobileWorkspace.actions['said.list'] = {fields: []}; }, 'mobile workspace said.list: field "query" removed'],
    ['scope removed', s => { s.mobileWorkspace.scopes = []; }, 'mobile workspace scope removed: records.read'],
    ['feature renamed', s => { s.mobileWorkspace.feature = 'workspace-v2'; }, 'mobile workspace feature changed: workspace-v1 -> workspace-v2'],
  ];
  for (const [name, edit, message] of cases) expect({name, breaks: surfaceBreaks(base(), mutate(edit))}).toEqual({name, breaks: [message]});
});

test('additions and relaxations pass, and are listed for the next bless', () => {
  const grown = mutate(s => {
    s.mcp.tools.t_c = {required: ['z'], optional: []};
    s.mcp.tools.t_a = {required: [], optional: ['id', 'mode', 'note', 'extra'], enums: {mode: ['a', 'b', 'c']}};
    s.mcp.tools.t_b!.optional.push('w');
    s.mobileWorkspace.scopes.push('voice.use');
    s.mobileWorkspace.actions['said.list']!.fields.push('beforeSeq');
    s.mobileWorkspace.actions['said.read'] = {fields: []};
  });
  expect(surfaceBreaks(base(), grown)).toEqual([]);
  expect(surfaceAdditions(base(), grown)).toEqual([
    'MCP t_a: optional param "extra" added', 'MCP t_a: param "id" no longer required', 'MCP t_a: enum value "c" added to "mode"',
    'MCP t_b: optional param "w" added', 'MCP tool added: t_c',
    'mobile workspace scope added: voice.use', 'mobile workspace said.list: field "beforeSeq" added', 'mobile workspace action added: said.read',
  ]);
  // A param that drops its enum accepts any value: wider, not a break.
  expect(surfaceBreaks(base(), mutate(s => { delete s.mcp.tools.t_a!.enums; }))).toEqual([]);
});

test('the schema reader sees params, enums and consts through oneOf branches', () => {
  expect(toolSurface({type: 'object', required: ['op'], properties: {op: {type: 'string', enum: ['go']}, tags: {type: 'array', items: {enum: ['x', 'y']}}},
    oneOf: [{required: ['a', 'k'], properties: {k: {const: 'one'}, a: {type: 'string'}}}, {required: ['b', 'k'], properties: {k: {const: 'two'}, b: {type: 'string'}}, not: {required: ['c']}}]}))
    .toEqual({required: ['k', 'op'], optional: ['a', 'b', 'tags'], enums: {k: ['one', 'two'], op: ['go'], tags: ['x', 'y']}});
});
