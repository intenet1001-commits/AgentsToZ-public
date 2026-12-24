/**
 * Journey scoring (M6) — one isolated portal build, run as a child by phonePortal.mjs with a scratch HOME and the
 * fixture VITE_* values already in its environment: `bun build-portal.mjs <source tree> <out dir>`.
 * The same configuration scripts/check-maintainer-web.ts builds for the phone e2e (empty envDir, maintainer-test mode).
 */
import {mkdtempSync, realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

const [given, out] = process.argv.slice(2);
if (!given || !out) throw new Error('usage: bun build-portal.mjs <source tree> <out dir>');
// A real path: vite names the html entry relative to the resolved root, and a symlinked root makes that name `../…`
// (rollup refuses it). phonePortal.mjs passes real paths already; this keeps a direct call safe too.
const source = realpathSync(given);
if (process.env.VITE_SUPABASE_URL !== 'https://fixture-offline.supabase.co') throw new Error('refusing to build without the fixture Supabase URL');
const {build} = await import(pathToFileURL(join(source, 'node_modules/vite/dist/node/index.js')).href);
process.chdir(source);
await build({
  configFile: join(source, 'vite.portal.config.ts'), configLoader: 'runner', root: source,
  envDir: realpathSync(mkdtempSync(join(tmpdir(), 'journeys-empty-env-'))), mode: 'maintainer-test',
  build: {outDir: out, emptyOutDir: true}, logLevel: 'warn',
});
