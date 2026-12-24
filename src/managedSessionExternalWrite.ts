import {callerHostOwns, type ComputerCallerHost} from './computerUseCallerHost';
import type {LiveDesktopSendOptions} from './liveDesktopComposer';
import {LiveExternalInputBlocked} from './liveExternalInput';
import type {SessionEffect} from './managedSessionControlProtocol';

/** One instruction or interrupt that agentstoz_use_managed_session_action (or project_sessions) sends into another app. */
export type ManagedExternalWrite = {
  /** The app the write enters. */
  bundleId: string;
  /** Orca writes also need Control's approval of the Orca app. */
  orca: boolean;
  write(options: LiveDesktopSendOptions, verifyOrca?: () => Promise<boolean>): Promise<SessionEffect>;
};

/**
 * The gates agentstoz_use_managed_session_followup applies before entering another app, for every caller including an
 * external MCP connection: a caller traced to its host app, never that host app itself, no automatic app configuration,
 * and for Orca, Control's approval of the Orca app. A refused gate sends nothing.
 */
export async function performManagedExternalWrite(deps: {
  caller(): Promise<ComputerCallerHost>;
  authorizeOrca(allowed: () => boolean): Promise<{verify(): Promise<boolean>; release(): void}>;
  live(): boolean;
}, write: ManagedExternalWrite): Promise<SessionEffect> {
  const host = await deps.caller();
  if (host.state !== 'known' || callerHostOwns(host, write.bundleId) || !deps.live()) return 'not-sent';
  let control: Awaited<ReturnType<typeof deps.authorizeOrca>> | undefined;
  try {
    if (write.orca) {
      control = await deps.authorizeOrca(deps.live);
      if (!await control.verify() || !deps.live()) return 'not-sent';
    }
    return await write.write({configure: false}, control?.verify);
  } catch (error) {
    if (error instanceof LiveExternalInputBlocked) return 'not-sent';
    throw error;
  } finally { control?.release(); }
}
