import { describe, expect, test } from 'bun:test';
// Paseo compiles the template with its own SDK, which the AgentsToZ runtime does not import.
const { default: contribute } = await import(new URL('../templates/paseo-plugin/agentstoz-composer/index.client.tsx',import.meta.url).href);

const one = '7d8cf0fc-4c42-4599-989b-282a0fbfaa70';
const two = '3ee8b689-1893-43e3-bdcb-d2b43494ca92';
const originalServer = 'srv_original';
type Pill = { id:string; agentId: string; button: { title: string; behavior: { onPress(): Promise<void> } } };
type AgentEntry = { agent: { id: string; workspaceId: string } };

describe('AgentsToZ Paseo composer witness', () => {
  test('exposes only registered agent IDs and focuses the named composer without editing it', async () => {
    const registered = new Map<string, Pill>();
    const focused: string[] = [];
    let receive: (entries: AgentEntry[]) => void = () => {};
    let unregister: (id: string) => void = () => {};
    let subscriptionSignal: AbortSignal | undefined;
    let connectedServer = originalServer;
    const client = {
      paseo: { agents: { ref() { return { address: { serverId: connectedServer } }; }, async list({ signal }: { signal: AbortSignal }) {
        subscriptionSignal = signal;
        return { subscription: { subscribe(callbacks: { snapshot(value: { entries: AgentEntry[] }): void; update(value: unknown): void }) {
          receive = entries => callbacks.snapshot({ entries });
          unregister = agentId => callbacks.update({ type: 'agent_update', payload: { kind: 'remove', agentId } });
        } } };
      } } },
      addComposerPill(options: Pill) {
        registered.set(options.id, options);
        return { remove: () => registered.delete(options.id) };
      },
      composers: ({ agentId }: { agentId: string }) => [{ context: 'agent', async focus() { focused.push(agentId); } }],
    };
    const cleanup = contribute(client);
    try {
      await Promise.resolve();
      receive([one, two, 'unknown'].map(id => ({ agent: { id, workspaceId: 'wks_fixture' } })));
      expect([...new Set([...registered.values()].map(pill=>pill.agentId))]).toEqual([one, two]);
      expect(registered.get('atz-composer-'+one)?.button.title).toBe(`AgentsToZ composer ${originalServer} ${one}`);
      expect(registered.get('atz-composer-'+two)?.button.title).toBe(`AgentsToZ composer ${originalServer} ${two}`);
      expect(registered.get('atz-high-'+two)?.button.title).toBe(`AgentsToZ set high ${originalServer} ${two}`);
      await registered.get('atz-composer-'+two)?.button.behavior.onPress();
      expect(focused).toEqual([two]);
      connectedServer = 'srv_otherhost';
      await registered.get('atz-composer-'+two)?.button.behavior.onPress();
      expect(focused).toEqual([two]);
      unregister(two);
      expect([...new Set([...registered.values()].map(pill=>pill.agentId))]).toEqual([one]);
    } finally {
      cleanup();
    }
    expect(subscriptionSignal?.aborted).toBe(true);
    expect(registered.size).toBe(0);
    receive([{ agent: { id: one, workspaceId: 'wks_fixture' } }]);
    expect(registered.size).toBe(0);
  });
});
