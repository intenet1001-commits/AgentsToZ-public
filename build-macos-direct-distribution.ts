#!/usr/bin/env bun
import { executeMacOSDirectDistribution } from './src/macOSDirectDistributionPipeline';

const args = process.argv.slice(2);
const usage = 'bun build-macos-direct-distribution.ts --profile PROFILE [--keychain /absolute/path] [--screen-push-url HTTPS_URL]';
if (args.length === 1 && args[0] === '--help') {
  console.log(usage + '\nBuilds, Developer ID signs, notarizes and staples an arm64 DMG. Set the release relay to enable mobile push in the bundled Screen.');
  process.exit(0);
}

try {
  const flags = new Map<string, string>();
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    const value = args[i + 1];
    if (!flag || !['--profile', '--keychain', '--screen-push-url'].includes(flag) || !value || value.startsWith('--') || flags.has(flag)) {
      throw new Error(usage);
    }
    flags.set(flag, value);
  }
  const profile = flags.get('--profile');
  if (!profile) throw new Error(usage);
  const receipt = await executeMacOSDirectDistribution({ profile, keychain: flags.get('--keychain'), screenPushUrl: flags.get('--screen-push-url') });
  console.log(JSON.stringify(receipt, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Mac direct distribution failed');
  process.exit(2);
}
