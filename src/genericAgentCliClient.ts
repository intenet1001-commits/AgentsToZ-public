import {useEffect, useState} from 'react';
import {isTauri} from './lib/env';
import {terminalLocalRequest} from './aiTerminalClient';
import {GENERIC_AGENT_CLI_CHOICES_PATH, normalizeGenericAgentCliChoices, type GenericAgentCliChoice} from './genericAgentCli';

/**
 * 「다른 에이전트 CLI」 as this Mac sees them (src/genericAgentCli.ts ↔ api-server.ts): which of the catalog's CLIs are
 * installed. One shared read for every launch list on screen, like the Hermes variants (src/hermesVariantsClient.ts).
 *
 * Only this Mac: a browser (the deployed portal) has no sidecar to ask, and a phone over the relay or LAN never lists a
 * generic CLI (the host refuses it for any remote authority). A failed read lists none — never a CLI it could not find.
 */
const FRESH_MS = 60_000;
let cached: {at: number; choices: GenericAgentCliChoice[]} | null = null;
let inFlight: Promise<GenericAgentCliChoice[]> | null = null;
const listeners = new Set<(choices: GenericAgentCliChoice[]) => void>();

export function readGenericAgentClis(force = false): Promise<GenericAgentCliChoice[]> {
  if (!isTauri() && typeof window !== 'undefined' && window.location?.protocol === 'https:') return Promise.resolve([]);
  if (!force && cached && Date.now() - cached.at < FRESH_MS) return Promise.resolve(cached.choices);
  return inFlight ??= terminalLocalRequest(GENERIC_AGENT_CLI_CHOICES_PATH, {})
    .then(normalizeGenericAgentCliChoices)
    .catch(() => [] as GenericAgentCliChoice[])
    .then(choices => {
      cached = {at: Date.now(), choices};
      inFlight = null;
      for (const listener of [...listeners]) listener(choices);
      return choices;
    });
}

/** The installed generic CLIs, read once per window while mounted. `enabled: false` (a phone) asks nothing and lists none. */
export function useInstalledGenericAgentClis(enabled = true): GenericAgentCliChoice[] {
  const [choices, setChoices] = useState<GenericAgentCliChoice[]>(() => enabled ? (cached?.choices ?? []) : []);
  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const listener = (next: GenericAgentCliChoice[]) => { if (active) setChoices(next); };
    listeners.add(listener);
    void readGenericAgentClis().then(listener);
    return () => { active = false; listeners.delete(listener); };
  }, [enabled]);
  return enabled ? choices.filter(choice => choice.installed) : [];
}

/** The picker's label: the CLI's name and what it does not have, said plainly. */
export function genericAgentCliOptionLabel(choice: GenericAgentCliChoice): string {
  return `${choice.label} · ${choice.effortLabel}${choice.launchPrompt ? '' : ' · 첫 요청은 연 뒤 보냄'}`;
}
