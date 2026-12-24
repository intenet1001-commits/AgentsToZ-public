/**
 * Journey scoring (M6, J3) — the desktop App build, run as a child process by desktopBuild.mjs.
 *
 *   <the runner's bun, by absolute path> build-desktop-child.mjs <outDir> <emptyEnvDir>
 *
 * The same shipped App build the rail e2e take (`vite build`, production, scripts/check-maintainer-web.ts
 * `shippedAppBuild`): the developer's .env is never read (an empty envDir), every VITE_* comes from the parent, which
 * sets only fixture values. The parent runs this with an isolated HOME/TMPDIR/XDG_*.
 */
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'vite';

const [outDir, envDir] = process.argv.slice(2);
if (!outDir || !envDir) throw new Error('usage: build-desktop-child.mjs <outDir> <emptyEnvDir>');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
process.env.NODE_ENV = 'production';
await build({configFile: join(root, 'vite.config.ts'), configLoader: 'runner', root, envDir, mode: 'maintainer-test',
  build: {outDir, emptyOutDir: true}, logLevel: 'warn'});
