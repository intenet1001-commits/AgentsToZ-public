import {aiTerminalLaunchArgs, launchModelError, type AiTerminalLaunchModel} from './aiTerminalLaunchArgs';
import {checkHermesExternalVariant, type HermesExternalSurface, type HermesExternalVariant} from './hermesExternalVariants';
import type {HermesProviderState} from './hermesProviderCredentials';

/**
 * Host-only: the Hermes argv an external launch (iTerm·Terminal·cmux·Herdr·Orca) adds for a variant. It is the Workroom
 * start's own builder (aiTerminalLaunchArgs with the variant's host-only model), so `hermes chat -m <model> --provider
 * <provider>` is byte-identical on both paths. 「기본」 adds nothing: the bare `hermes` command stays as before.
 */
export function hermesExternalChatArgs(launchModel: AiTerminalLaunchModel | null): string[] {
  if (!launchModel) return [];
  const error = launchModelError('hermes', launchModel); if (error) throw new Error(error);
  return aiTerminalLaunchArgs('hermes', '', undefined, false, null, null, false, null, launchModel);
}

const quote = (part: string) => /^[A-Za-z0-9_@%+=:,./-]+$/.test(part) ? part : `'${part.replace(/'/g, `'\\''`)}'`;
/** The shell command line with the variant's arguments after the executable (and nothing else changed). */
export function withHermesExternalArgs(command: string, args: readonly string[]): string {
  return args.length ? `${command} ${args.map(quote).join(' ')}` : command;
}

export interface HermesExternalLaunchPlan {
  variant: HermesExternalVariant;
  launchModel: AiTerminalLaunchModel | null;
  args: string[];
}
/**
 * One request's `hermesVariant`, checked the way the Workroom path checks it (the fixed preset, the credential names this
 * Mac's Hermes reports) before anything opens. Absent is 「기본」. Throws the person-readable reason otherwise.
 */
export function planHermesExternalLaunch(surface: HermesExternalSurface, raw: unknown, providers: ReadonlySet<string> | null, options: {windows?: boolean; states?: ReadonlyMap<string, HermesProviderState> | null} = {}): HermesExternalLaunchPlan {
  const checked = checkHermesExternalVariant(surface, raw, providers, options);
  if (!checked.ok) throw new HermesExternalVariantError(checked.error);
  return {variant: checked.variant, launchModel: checked.launchModel, args: hermesExternalChatArgs(checked.launchModel)};
}
export class HermesExternalVariantError extends Error {
  readonly code = 'HERMES_VARIANT_UNSUPPORTED';
}
/** What a successful launch reports back (the Workroom's receipt names its variant the same way). */
export function hermesExternalReceipt(plan: HermesExternalLaunchPlan): {hermesVariant: HermesExternalVariant; launchModel?: AiTerminalLaunchModel} {
  return {hermesVariant: plan.variant, ...(plan.launchModel ? {launchModel: {...plan.launchModel}} : {})};
}
