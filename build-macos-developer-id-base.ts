#!/usr/bin/env bun
import { executeMacOSBaseAppPipeline } from './src/macOSBaseAppPipeline';
const args = process.argv.slice(2);
const usage = 'Usage: bun build-macos-developer-id-base.ts [--screen-push-url HTTPS_URL]';
if (args.length === 1 && args[0] === '--help') {
  console.log(usage);
  process.exit(0);
}
if (args.length !== 0 && (args.length !== 2 || args[0] !== '--screen-push-url' || !args[1] || args[1].startsWith('--'))) {
  console.error(usage);
  process.exit(64);
}
try {
  console.log(JSON.stringify(await executeMacOSBaseAppPipeline({ screenPushUrl: args[1] })));
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Developer ID base build failed');
  process.exit(2);
}
