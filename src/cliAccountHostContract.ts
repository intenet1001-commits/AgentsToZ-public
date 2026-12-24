import type {CliAccountAgent,CliAccountSelection} from './cliAccountProtocol';

export interface CliAccountLaunch {
  accountId: string;
  label: string;
  env: Record<string, string | undefined>;
  args: string[];
}

/** Host-owned CLI account selection. The runtime does not need the account manager's login, usage, or storage implementation. */
export interface RuntimeCliAccounts {
  store: {
    selected(targetId: string, agent: CliAccountAgent): string;
    record(accountId: string): {agent: CliAccountAgent};
  };
  selection(targetId: string, agent: CliAccountAgent): CliAccountSelection;
  select(targetId: string, agent: CliAccountAgent, accountId: string, requestId: string, owner: string, authorized: () => boolean): Promise<CliAccountSelection>;
  launch(targetId: string, agent: CliAccountAgent, requestedId: string | undefined, base: Record<string,string|undefined>, shareClaudeMcp?: boolean): Promise<CliAccountLaunch>;
  validateLaunch(accountId: string): void;
  reconnectEnvironment?(agent: 'codex' | 'claude', accountId: string, base: Record<string,string|undefined>): Pick<CliAccountLaunch,'accountId'|'label'|'env'>;
}
