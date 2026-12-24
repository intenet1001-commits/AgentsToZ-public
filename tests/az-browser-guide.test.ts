import {describe, expect, test} from 'bun:test';
import {readdirSync, readFileSync} from 'node:fs';
import {AGENTSTOZ_USE_MCP_TOOLS, handleAgentsToZUseMcpRequest} from '../agentstoz-use-mcp-server';
import {AGENTSTOZ_USE_MCP_SERVER_VERSION} from '../src/agentstozUseMcpVersion';
import {
  AZ_BROWSER_GUIDE_END,
  AZ_BROWSER_GUIDE_ERROR_CODES,
  AZ_BROWSER_GUIDE_MCP_TOOL,
  AZ_BROWSER_GUIDE_OPERATIONS,
  AZ_BROWSER_GUIDE_PAGE_CHARS,
  AZ_BROWSER_GUIDE_REFUSALS,
  AZ_BROWSER_GUIDE_TAG,
  AZ_BROWSER_GUIDE_TOOL_NAME,
  AZ_BROWSER_GUIDE_VERSION,
  AzBrowserGuideError,
  azBrowserGuideChunks,
  azBrowserGuideMcpResult,
  azBrowserGuidePage,
  azBrowserGuideText,
} from '../src/azBrowserGuide';
import {AZ_BROWSER_LEARNINGS} from '../src/azBrowserLearnings';
import {BROWSER_ERROR_CODES} from '../src/workroomBrowserErrorCodes';
import {WORKROOM_BROWSER_MCP_TOOL} from '../src/workroomBrowserMcp';
import {BROWSER_AGENT_OPERATIONS, BROWSER_PRESS_KEYS, parseBrowserAgentRequest} from '../src/workroomBrowserProtocol';
import {sensitiveKind} from '../src/workroomBrowserSensitive';

const GUIDE = azBrowserGuideText();
const NOTES = AZ_BROWSER_LEARNINGS.map(site => site.text);
const EVERYTHING = [GUIDE, ...NOTES].join('\n');
const schema = WORKROOM_BROWSER_MCP_TOOL.inputSchema;
const properties = schema.properties as Record<string, {enum?: readonly unknown[]; maxLength?: number; pattern?: string; const?: unknown}>;
const BASE = {workspaceId: 'browser-workspace-1', grant: 'a'.repeat(64), epoch: 3};

/** Read a whole topic the way an agent does: page after page until the end marker. */
function readAll(topic?: string): {text: string; pages: number} {
  let text = '', page = 1, pages = 0;
  for (;;) {
    const result = azBrowserGuidePage(topic === undefined ? {page} : {topic, page});
    pages = result.pages;
    text += result.text;
    if (result.end) return {text, pages};
    expect(result.text).toContain(`page=${page + 1}`);
    page += 1;
    expect(page).toBeLessThanOrEqual(50);
  }
}

describe('AZ browser guide: every claim maps to something the tool accepts', () => {
  test('the guide describes exactly the tool\'s operations, each one by name', () => {
    expect(Object.keys(AZ_BROWSER_GUIDE_OPERATIONS).sort()).toEqual([...BROWSER_AGENT_OPERATIONS].sort());
    expect([...schema.properties.operation.enum].sort()).toEqual([...BROWSER_AGENT_OPERATIONS].sort());
    for (const operation of BROWSER_AGENT_OPERATIONS) expect(GUIDE).toContain(`- operation=${operation}: `);
  });

  test('no text anywhere names an operation, key, reason, wait kind or error code the tool does not have', () => {
    const named = (pattern: RegExp) => [...EVERYTHING.matchAll(pattern)].map(match => match[1]!);
    for (const operation of named(/operation=([a-z-]+)/g)) expect(BROWSER_AGENT_OPERATIONS as readonly string[]).toContain(operation);
    for (const operation of named(/"operation":"([^"]+)"/g)) expect(BROWSER_AGENT_OPERATIONS as readonly string[]).toContain(operation);
    for (const reason of named(/reason=([a-z-]+)/g)) expect(properties.reason!.enum).toContain(reason);
    for (const until of named(/until=([a-z]+)/g)) expect(properties.until!.enum).toContain(until);
    for (const history of named(/history=([a-z]+)/g)) expect(properties.history!.enum).toContain(history);
    for (const key of named(/"key":"([^"]+)"/g)) expect(BROWSER_PRESS_KEYS as readonly string[]).toContain(key);
    for (const key of BROWSER_PRESS_KEYS) expect(GUIDE).toContain(key);
    for (const code of AZ_BROWSER_GUIDE_ERROR_CODES) {
      expect(BROWSER_ERROR_CODES as readonly string[]).toContain(code);
      expect(GUIDE).toContain(`- ${code}: `);
    }
    // Any code-looking word next to "fails with" / in parentheses that is an error code elsewhere must be a real one.
    for (const code of named(/\(([a-z]+(?:-[a-z]+)+)\)/g).filter(word => /-(unavailable|observation|confirmation|grant|open|first|set|limit|lost|full)$/.test(word)))
      expect(BROWSER_ERROR_CODES as readonly string[]).toContain(code);
  });

  test('opening an agent tab uses the observation returned by switching to it', () => {
    const openTab = AZ_BROWSER_GUIDE_OPERATIONS['open-tab'];
    expect(openTab.does).toContain('act from the returned observation');
    expect(WORKROOM_BROWSER_MCP_TOOL.description).toContain('switch-tab to it and act from the returned observation');
  });

  test('every example is a call the tool\'s schema and the host\'s request parser accept', () => {
    for (const operation of BROWSER_AGENT_OPERATIONS) {
      const example = AZ_BROWSER_GUIDE_OPERATIONS[operation].example;
      expect(GUIDE).toContain(JSON.stringify({operation, ...example}));
      for (const [key, value] of Object.entries(example)) {
        const property = properties[key];
        expect(property, `${operation}.${key} is not an input of the tool`).toBeDefined();
        if (property!.enum) expect(property!.enum).toContain(value);
        if (property!.maxLength !== undefined) expect(String(value).length).toBeLessThanOrEqual(property!.maxLength);
        if (property!.pattern) expect(String(value)).toMatch(new RegExp(property!.pattern));
        if ('const' in property!) expect(value).toBe(property!.const as never);
      }
      const request = parseBrowserAgentRequest({...BASE, operation, ...example});
      expect(request.operation).toBe(operation);
      // The host's own shape for an action id.
      if (typeof example.requestId === 'string') expect(example.requestId).toMatch(/^[-\w]{8,128}$/);
    }
    // What the guide says needs a new requestId carries one in its example, and the host's parser agrees on the rest.
    for (const operation of ['click', 'fill', 'select', 'type', 'press', 'navigate', 'open-tab', 'download', 'upload'] as const) expect(AZ_BROWSER_GUIDE_OPERATIONS[operation].example.requestId).toBeDefined();
    expect(() => parseBrowserAgentRequest({...BASE, operation: 'navigate', url: 'https://example.com/a', history: 'back', requestId: 'nav-00000001'})).toThrow();
    expect(() => parseBrowserAgentRequest({...BASE, operation: 'press', selector: '#q', key: 'a'})).toThrow();
    expect(() => parseBrowserAgentRequest({...BASE, operation: 'request-human', reason: 'login', url: 'https://example.com/'})).toThrow();
  });

  test('what the guide says is refused is not an operation, and it promises none of it', () => {
    const operations = BROWSER_AGENT_OPERATIONS as readonly string[];
    for (const refusal of AZ_BROWSER_GUIDE_REFUSALS) {
      expect(operations).not.toContain(refusal.name);
      expect(GUIDE).toContain(`- ${refusal.name}: ${refusal.instead}`);
    }
    for (const missing of ['login', 'password', 'drag', 'evaluate', 'cookies', 'double-click', 'right-click', 'resize'])
      expect(operations).not.toContain(missing);
    for (const name of ['password', 'file-chooser', 'save-anywhere', 'drag', 'popup', 'captcha']) expect(AZ_BROWSER_GUIDE_REFUSALS.map(refusal => refusal.name)).toContain(name);
    // The limits it states are the tool's own.
    expect(properties.timeoutMs).toMatchObject({maximum: 10000});
    expect(GUIDE).toContain('at most 10 s');
    expect(properties.note!.maxLength).toBe(120);
    expect(GUIDE).toContain('cut at 120 characters');
    expect(properties.textFilter!.maxLength).toBe(200);
    expect(GUIDE).toContain('at most 200 characters');
    // And the tool's own description still says what the guide leans on.
    for (const phrase of ['never retried with a new ID', 'needs-confirmation', 'origin-outside-grant', 'dialog-open', 'request-human', 'not CSS to reuse elsewhere', 'canvas editors such as Google Docs are not supported', 'password or file field'])
      expect(WORKROOM_BROWSER_MCP_TOOL.description).toContain(phrase);
  });

  test('r8 files and sign-in: each file needs the person, a path stays in the project, and no secret reaches the AI', () => {
    for (const title of ['Files: downloads and uploads', 'Signing in']) expect(GUIDE).toContain(`## ${title}\n`);
    // The approval is per file, by the person, before anything happens.
    for (const operation of ['download', 'upload'] as const) expect(AZ_BROWSER_GUIDE_OPERATIONS[operation].does).toContain('needs-confirmation');
    expect(GUIDE).toContain('one approval covers one file once');
    expect(GUIDE).toContain('It is never opened or run');
    expect(GUIDE).toContain('file.status is saved, saving or failed');
    // The parser holds what the guide says about upload: a path only there, absolute, and required.
    expect(properties.path).toMatchObject({maxLength: 4096, pattern: '^/'});
    // r9: without path the person chooses the file, so the parser takes an upload with no path.
    expect(() => parseBrowserAgentRequest({...BASE, operation: 'upload', selector: '#f', observationId: 'o', requestId: 'upload-0000001'})).not.toThrow();
    expect(GUIDE).toContain('Without path: the person chooses the file in the browser bar');
    expect(GUIDE).toContain('Up to 4 save at the same time');
    expect(GUIDE).toContain('Content-Disposition');
    expect(WORKROOM_BROWSER_MCP_TOOL.description).toContain('without path the person chooses any file in the browser bar');
    expect(() => parseBrowserAgentRequest({...BASE, operation: 'upload', selector: '#f', observationId: 'o', requestId: 'upload-0000001', path: 'docs/a.pdf'})).toThrow();
    expect(() => parseBrowserAgentRequest({...BASE, operation: 'click', selector: '#f', observationId: 'o', requestId: 'click-00000001', path: '/a'})).toThrow();
    expect(() => parseBrowserAgentRequest({...BASE, operation: 'download', requestId: 'download-0000001', url: 'file:///etc/passwd'})).toThrow();
    expect(() => parseBrowserAgentRequest({...BASE, operation: 'download', requestId: 'download-0000001', selector: '#a'})).toThrow();
    // Sign-in: the guide never offers a way to type a secret, and names the vault tool that exists.
    expect(GUIDE).toContain('You never see, type, fill or ask for a password');
    expect(GUIDE).toContain('agentstoz_use_account_vault');
    expect(GUIDE).toContain('route=person');
    expect(GUIDE).toContain('route=vault');
    expect(WORKROOM_BROWSER_MCP_TOOL.description).toContain('observation.signIn=true');
    expect(WORKROOM_BROWSER_MCP_TOOL.description).toContain('never opened');
  });

  test('the guide covers the handoff, the gate, control, receipts and how to start and end a reply', () => {
    for (const title of ['Before you start: the handoff', 'Spaces and tabs', 'Reading a page: observation and selectors', 'Acting on a page', 'Looking, scrolling and waiting', 'Receipts and unknown outcomes', 'Dialogs and popups', 'The safety gate and approvals', 'Handing control to the person and getting it back', 'What it refuses, and what to do instead', 'Starting and ending a reply', 'Site notes'])
      expect(GUIDE).toContain(`## ${title}\n`);
    expect(GUIDE).toContain('An unknown outcome is never retried');
    expect(GUIDE).toContain('same requestId, same observationId, same input');
    expect(GUIDE).toContain('[Workroom browser access — only for the requested task]');
    expect(readFileSync(new URL('../src/workroomBrowserHandoff.ts', import.meta.url), 'utf8')).toContain('[Workroom browser access — only for the requested task]');
    expect(readFileSync(new URL('../src/workroomBrowserHandoff.ts', import.meta.url), 'utf8')).toContain(AZ_BROWSER_GUIDE_TOOL_NAME);
  });
});

describe('AZ browser site notes', () => {
  test('each site in the folder is listed, pointed to by the guide, and says what was checked', () => {
    const files = readdirSync(new URL('../src/azBrowserLearnings/', import.meta.url)).filter(name => !['index.ts', 'types.ts'].includes(name)).map(name => name.replace(/\.ts$/, '')).sort();
    expect(AZ_BROWSER_LEARNINGS.map(site => site.id).sort()).toEqual(files);
    expect(AZ_BROWSER_LEARNINGS.length).toBeGreaterThanOrEqual(2);
    for (const site of AZ_BROWSER_LEARNINGS) {
      expect(site.id).toMatch(/^[a-z0-9-]{1,40}$/);
      expect(GUIDE).toContain(`topic="site:${site.id}"`);
      expect(site.text).toContain(`Checked: ${site.checked}`);
      expect(site.checked).toContain('UNVERIFIED');
      expect(site.text.length).toBeLessThan(AZ_BROWSER_GUIDE_PAGE_CHARS * 2);
    }
  });

  test('a note holds no element selector: this browser\'s selectors live for one observation', () => {
    for (const text of NOTES) {
      expect(text).not.toMatch(/\[data-[a-z-]+/);
      expect(text).not.toMatch(/(^|[\s`(])[.#][a-zA-Z][\w-]*[\s`),]/m);
      expect(text).not.toMatch(/\b(?:input|button|div|span|a)\[[^\]]+\]/);
      expect(text).not.toContain('querySelector');
    }
  });

  test('every safety-gate row says what the real gate does with that name', () => {
    for (const site of AZ_BROWSER_LEARNINGS) {
      expect(site.gate.length).toBeGreaterThan(0);
      for (const row of site.gate) {
        expect(sensitiveKind({role: 'button', name: row.name}), `${site.id}: "${row.name}"`).toBe(row.kind);
        expect(site.text).toContain(row.kind ? `- "${row.name}": paused as ${row.kind}` : `- "${row.name}": NOT paused by the gate`);
      }
    }
  });
});

describe('AZ browser guide tool', () => {
  test('pages end with a next-page line or the end marker, carry the build version, and add up to the whole guide', () => {
    const first = azBrowserGuidePage(undefined);
    expect(first.page).toBe(1);
    expect(first.pages).toBeGreaterThan(1);
    expect(first.version).toBe(AGENTSTOZ_USE_MCP_SERVER_VERSION);
    expect(first.text.split('\n')[0]).toBe(`${AZ_BROWSER_GUIDE_TAG} topic=guide version=${AGENTSTOZ_USE_MCP_SERVER_VERSION} guide-version=${AZ_BROWSER_GUIDE_VERSION} page=1/${first.pages}`);
    expect(first.end).toBe(false);
    expect(first.text.trimEnd().split('\n').at(-1)).toBe(`${AZ_BROWSER_GUIDE_TAG} continues: call ${AZ_BROWSER_GUIDE_TOOL_NAME} again with topic="guide" and page=2`);
    expect(first.text).not.toContain(AZ_BROWSER_GUIDE_END);

    const whole = readAll();
    expect(whole.pages).toBe(first.pages);
    expect(whole.text.trimEnd().endsWith(AZ_BROWSER_GUIDE_END)).toBe(true);
    expect(whole.text.split(AZ_BROWSER_GUIDE_END).length).toBe(2);
    // Nothing is lost or repeated between pages: every line of the guide is on exactly one page.
    const body = whole.text.split('\n').filter(line => !line.startsWith(AZ_BROWSER_GUIDE_TAG)).join('\n').replace(/\n{2,}/g, '\n');
    expect(body.trim()).toBe(GUIDE.replace(/\n{2,}/g, '\n').trim());
    for (let page = 1; page <= first.pages; page++) {
      const result = azBrowserGuidePage({page});
      expect(result.text.length).toBeLessThanOrEqual(AZ_BROWSER_GUIDE_PAGE_CHARS + 400);
      expect(result.end).toBe(page === first.pages);
      // A page starts at a section heading (or the title), never mid-section.
      expect(result.text.split('\n')[2]!.startsWith('#')).toBe(true);
    }
  });

  test('a section longer than a page is cut at a line break, and short text is one page', () => {
    const long = `# T\n\n## A\n\n${Array.from({length: 40}, (_, index) => `line ${index} ${'x'.repeat(40)}`).join('\n')}\n\n## B\n\nshort\n`;
    const chunks = azBrowserGuideChunks(long, 500);
    expect(chunks.length).toBeGreaterThan(3);
    for (const chunk of chunks) expect(chunk.length).toBeLessThanOrEqual(500);
    expect(chunks.join('\n')).toBe(long);
    expect(azBrowserGuideChunks('# T\n\nshort\n')).toEqual(['# T\n\nshort\n']);
  });

  test('topics: the site list and each site note; unknown topics and pages are refused', () => {
    const sites = azBrowserGuidePage({topic: 'sites'});
    expect(sites.end).toBe(true);
    for (const site of AZ_BROWSER_LEARNINGS) {
      expect(sites.text).toContain(`topic="site:${site.id}"`);
      const note = readAll(`site:${site.id}`);
      expect(note.text).toContain(`# ${site.name} in the AZ browser`);
      expect(note.text.trimEnd().endsWith(AZ_BROWSER_GUIDE_END)).toBe(true);
    }
    expect(() => azBrowserGuidePage({topic: 'site:nowhere'})).toThrow(AzBrowserGuideError);
    expect(() => azBrowserGuidePage({topic: '../../etc/passwd'})).toThrow(AzBrowserGuideError);
    expect(() => azBrowserGuidePage({page: 0})).toThrow(AzBrowserGuideError);
    expect(() => azBrowserGuidePage({page: 99})).toThrow(AzBrowserGuideError);
    expect(() => azBrowserGuidePage({page: '1'})).toThrow(AzBrowserGuideError);
    expect(() => azBrowserGuidePage({grant: 'a'.repeat(64)})).toThrow(AzBrowserGuideError);
    expect(() => azBrowserGuidePage([])).toThrow(AzBrowserGuideError);
  });

  test('the MCP server lists the tool and answers it without a grant, a network call or the local API', async () => {
    expect(AGENTSTOZ_USE_MCP_TOOLS.filter(tool => tool.name === AZ_BROWSER_GUIDE_TOOL_NAME)).toHaveLength(1);
    expect(AZ_BROWSER_GUIDE_MCP_TOOL.inputSchema.additionalProperties).toBe(false);
    expect(AZ_BROWSER_GUIDE_MCP_TOOL.description).toContain(AZ_BROWSER_GUIDE_END);
    expect(AZ_BROWSER_GUIDE_MCP_TOOL.description.length).toBeLessThan(800);
    const result = azBrowserGuideMcpResult({});
    expect(result.isError).toBe(false);
    expect(result.content).toHaveLength(1);
    expect(result.structuredContent).toMatchObject({topic: 'guide', page: 1, end: false, guideVersion: AZ_BROWSER_GUIDE_VERSION, version: AGENTSTOZ_USE_MCP_SERVER_VERSION});
    expect('text' in result.structuredContent).toBe(false);

    // The server answers from text compiled into it: a fetch would mean the guide depends on the running app.
    const calls: string[] = [], realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: unknown) => { calls.push(String(input)); throw new Error('the guide must not reach the network'); }) as unknown as typeof fetch;
    try {
    const reply = await handleAgentsToZUseMcpRequest({jsonrpc: '2.0', id: 7, method: 'tools/call', params: {name: AZ_BROWSER_GUIDE_TOOL_NAME, arguments: {topic: 'sites'}}}) as any;
    expect(calls).toEqual([]);
    expect(reply.result.isError).toBe(false);
    expect(reply.result.content[0].text.trimEnd().endsWith(AZ_BROWSER_GUIDE_END)).toBe(true);
    const bad = await handleAgentsToZUseMcpRequest({jsonrpc: '2.0', id: 8, method: 'tools/call', params: {name: AZ_BROWSER_GUIDE_TOOL_NAME, arguments: {topic: 'site:nowhere'}}}) as any;
    expect(JSON.stringify(bad)).toContain('Unknown topic');
    expect(calls).toEqual([]);
    } finally { globalThis.fetch = realFetch; }
  });
});

// Review fixes (2026-12-01): the checklist must agree with how the lease and the safety gate work, and the tool must show the codes.
describe('the guide agrees with the lease, the gate and what the tool answers', () => {
  test('a follow-up message keeps the last handoff, and an allowed request is resent before any observe', () => {
    expect(GUIDE).toContain("A follow-up message carries no block: keep using the last block's values until a call fails with grant-unavailable.");
    expect(GUIDE).toContain('send that identical request first, with no observe or other action before it');
    expect(GUIDE).toContain('as your very next call');
    expect(GUIDE).toContain('any other call makes the paused request stale and the pause starts over');
    // The old wording told an agent to drop a live lease and to observe first every turn.
    expect(GUIDE).not.toContain('Check that the latest message carries a handoff block.');
  });

  test('stale-observation always means nothing was sent, and the GitHub note says what a Raw click really does', () => {
    expect(GUIDE).toContain('carries the fresh look already: {success:false, code, error, workspace}');
    expect(GUIDE).toContain('stale-observation: the page, frame or element changed since you read it. It is always raised before anything reaches the page, so nothing was sent');
    expect(GUIDE).not.toContain('only if the first attempt said nothing was sent');
    const github = AZ_BROWSER_LEARNINGS.find(site => site.text.includes('"Raw"'))!.text;
    expect(github).toContain('clicking it ends your access and returns control to the person');
    expect(github).not.toContain('both are refused');
    expect(AZ_BROWSER_GUIDE_VERSION).toBeGreaterThanOrEqual(2);
  });

  test('a refused browser call shows the code the guide teaches and never claims nothing was performed', async () => {
    const realFetch = globalThis.fetch;
    const refuse = async (code: string, error: string) => {
      globalThis.fetch = (async () => new Response(JSON.stringify({success: false, code, error}), {status: 409})) as unknown as typeof fetch;
      const reply = await handleAgentsToZUseMcpRequest({jsonrpc: '2.0', id: 9, method: 'tools/call',
        params: {name: WORKROOM_BROWSER_MCP_TOOL.name, arguments: {...BASE, operation: 'observe'}}}) as any;
      expect(reply.result.isError).toBe(true);
      return JSON.parse(reply.result.content[0].text) as Record<string, unknown>;
    };
    try {
      for (const code of AZ_BROWSER_GUIDE_ERROR_CODES) {
        const body = await refuse(code, 'Refused for the test.');
        expect(body).toEqual({success: false, code, error: `${code}: Refused for the test.`});
      }
      // A refusal after the page was touched: the outcome is unknown, so `performed:false` would be a lie.
      const typed = await refuse('target-lost', 'Focus moved while typing. Check where the text went before anything else.');
      expect('performed' in typed).toBe(false);
      expect(String(typed.error)).toContain('Focus moved while typing');
      // An answer without a code (an old host) still reads as a failure, with no invented code.
      globalThis.fetch = (async () => new Response(JSON.stringify({success: false, error: 'Browser operation failed.'}), {status: 500})) as unknown as typeof fetch;
      const plain = await handleAgentsToZUseMcpRequest({jsonrpc: '2.0', id: 10, method: 'tools/call',
        params: {name: WORKROOM_BROWSER_MCP_TOOL.name, arguments: {...BASE, operation: 'observe'}}}) as any;
      expect(JSON.parse(plain.result.content[0].text)).toEqual({success: false, error: 'Browser operation failed.'});
    } finally { globalThis.fetch = realFetch; }
  });
});
