// Keep terminal clients out of API initialization (listeners, databases, installers and workers).
if (process.argv[2] === '--agentstoz-effort-cli') {
  const {runExternalCliEffort} = await import('./src/externalCliEffortHost');
  process.exit(await runExternalCliEffort(process.argv.slice(3)));
} else if (process.argv[2] === '--agentstoz-effort-cli-env') {
  // Windows windows: the arguments travel in one environment variable (src/cliEffortWindows.ts).
  const {runExternalCliEffortFromEnv} = await import('./src/externalCliEffortHost');
  process.exit(await runExternalCliEffortFromEnv());
} else if (process.argv[2] === '--agentstoz-workroom-pty-worker') {
  const {runWindowsWorkroomPtyWorker} = await import('./src/workroomPtyOwner');
  try { await runWindowsWorkroomPtyWorker(); }
  catch { console.error('Workroom terminal worker could not continue.'); process.exitCode = 1; }
} else if (process.argv[2] === '--agentstoz-workroom-pty-owner') {
  const {runWorkroomPtyOwner} = await import('./src/workroomPtyOwner');
  try { await runWorkroomPtyOwner(); }
  catch { console.error('Workroom terminal owner could not start.'); process.exitCode = 1; }
} else {
  // Before api-server runs anything: this thread never waits for iCloud to download a file (src/datalessReadPolicy.ts).
  const {refuseDatalessReadsOnThisThread} = await import('./src/datalessReadPolicy');
  const dataless = await refuseDatalessReadsOnThisThread();
  if (!dataless.applied && dataless.reason !== 'not-macos') console.warn(`[Sidecar] iCloud placeholder read policy not applied: ${dataless.reason}`);
  await import('./api-server');
}
