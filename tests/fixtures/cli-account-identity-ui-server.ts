/**
 * The owner's 2026-12-01 case on a throwaway home: 「NHUX」 and 「개인계정」 hold one personal Go login, 「NHUX (복구)」 and
 * this Mac's own Codex login hold the NHUX Pro login. Real API (temp HOME and app data), fake CLIs, fixture addresses only.
 * No status check runs before the page opens: the picker must reach 로그인됨 on its own.
 */
import {join, basename} from 'node:path';
import {mkdirSync, writeFileSync} from 'node:fs';
import {createCliAccountsApiFixture} from './cliAccountsApi';

const port = Number(process.env.IDENTITY_UI_PORT || 9451);
if (port < 9450 || port > 9459) throw Error('Use a port from 9450-9459.');
const fixture = await createCliAccountsApiFixture(home => ({CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude')}));
const accounts = '/api/agent-runtime/terminals/accounts';
const codexAuth = (accountId: string, email: string, plan: string) => {
  const claims = Buffer.from(JSON.stringify({email, 'https://api.openai.com/auth': {chatgpt_account_id: accountId, chatgpt_plan_type: plan}})).toString('base64url');
  return JSON.stringify({auth_mode: 'chatgpt', tokens: {id_token: 'eyJhbGciOiJub25lIn0.' + claims + '.sig', access_token: 'access-SECRET-fixture', refresh_token: 'refresh-SECRET-fixture', account_id: accountId}});
};
const ids: Record<string, string> = {};
for (const label of ['NHUX', '개인계정', 'NHUX (복구)']) {
  const r = await fixture.post(accounts, {operation: 'create', agent: 'codex', label, requestId: crypto.randomUUID()});
  if (r.status !== 200) throw Error('create failed: ' + JSON.stringify(r.body));
  ids[label] = r.body.accounts.find((s: {label: string}) => s.label === label).id;
}
const store = join(fixture.data, 'cli-accounts-v1');
const login = {NHUX: ['acct-personal', 'me.personal@gmail.com', 'go'], 개인계정: ['acct-personal', 'me.personal@gmail.com', 'go'], 'NHUX (복구)': ['acct-nhux', 'nhux.owner@naver.com', 'pro']} as const;
for (const [label, [id, email, plan]] of Object.entries(login)) {
  const dir = join(store, ids[label]!);
  writeFileSync(join(dir, 'auth.json'), codexAuth(id, email, plan), {mode: 0o600});
  writeFileSync(join(dir, 'signed-in'), '', {mode: 0o600}); // what the fake CLI's `login status` reads
}
const own = join(fixture.home, '.codex');
mkdirSync(own, {recursive: true, mode: 0o700});
writeFileSync(join(own, 'auth.json'), codexAuth('acct-nhux', 'nhux.owner@naver.com', 'pro'), {mode: 0o600});

const out = join(fixture.home, 'ui'); mkdirSync(out);
const built = await Bun.build({entrypoints: [join(import.meta.dir, 'cli-accounts-ui.tsx')], outdir: out, target: 'browser', minify: false});
if (!built.success) throw Error('UI fixture build failed');
const script = built.outputs.find(o => o.kind === 'entry-point')!, style = built.outputs.find(o => o.path.endsWith('.css'));
const server = Bun.serve({hostname: '127.0.0.1', port, fetch: async req => {
  const u = new URL(req.url);
  if (u.pathname.startsWith('/api/')) {
    const headers = new Headers({'Content-Type': 'application/json', Origin: 'http://localhost:9000'});
    return fetch(fixture.baseUrl + u.pathname + u.search, {method: req.method, headers, body: req.method === 'GET' ? undefined : await req.arrayBuffer()});
  }
  if (u.pathname.endsWith('.js')) return new Response(Bun.file(script.path), {headers: {'Content-Type': 'text/javascript'}});
  if (u.pathname.endsWith('.css') && style) return new Response(Bun.file(style.path), {headers: {'Content-Type': 'text/css'}});
  return new Response(`<!doctype html><html lang="ko"><meta name="viewport" content="width=device-width,initial-scale=1"><head>${style ? `<link rel="stylesheet" href="/${basename(style.path)}">` : ''}</head><body style="margin:0"><div id="root"></div><script type="module" src="/${basename(script.path)}"></script></body></html>`, {headers: {'Content-Type': 'text/html'}});
}});
console.log(JSON.stringify({url: server.url.toString(), ids}));
const close = async () => {server.stop(true); await fixture.close(); process.exit(0);};
process.on('SIGTERM', () => void close()); process.on('SIGINT', () => void close());
