/** Build the portal that the iPhone app bundles (served at agentstoz-app://portal/).
 * No builder setting goes in: the app injects the QR's Supabase project at runtime (portalBuildEnvironment.ts). */
import { rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { bakedPortalValues, localPortalEnvFiles, nativeDeveloperVocEndpoint, portalBuildEnvironment, unintendedBundledPortalSettings } from './portalBuildEnvironment';
const root = resolve(import.meta.dir, '../../..');
const out = resolve(root, 'mobile/ios/build/portal-web');
rmSync(out, { recursive: true, force: true });
const files = localPortalEnvFiles(root);
const env = portalBuildEnvironment(process.env, files);
const child = Bun.spawnSync([resolve(root, 'node_modules/.bin/vite'), 'build', '--config', 'vite.portal.config.ts', '--outDir', out, '--emptyOutDir'], { cwd: root, env, stdout: 'inherit', stderr: 'inherit' });
if (child.exitCode !== 0) throw new Error(`portal build failed (exit ${child.exitCode})`);
if (!(await Bun.file(resolve(out, 'remote/index.html')).exists())) throw new Error('portal build has no remote/index.html');
const developerVoc = nativeDeveloperVocEndpoint(process.env);
if (developerVoc) writeFileSync(resolve(out, 'developer-voc-endpoint.txt'), developerVoc + '\n');
const baked = bakedPortalValues(out, unintendedBundledPortalSettings(process.env, files));
if (baked.length) {
  rmSync(out, { recursive: true, force: true });
  throw new Error(`BUNDLED_PORTAL_BAKES_BUILDER_SETTING: ${baked.join(', ')}`);
}
console.log(`bundled portal ready: ${out}`);
