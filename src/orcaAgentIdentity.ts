/**
 * 「Orca 신원」 (design §3.2-1 and §5-7, 2026-12-05): which Orca chat an asking AI runs in. Orca starts each chat's provider
 * through `orca-provider-exec` with `ORCA_AGENT_SESSION_ID` in its environment, which the CLI and its MCP servers inherit.
 * An AI may name its chat (`agentSession`), but that claim alone moves nothing: it must equal the MCP server's own
 * environment (read by the MCP server, never sent by the AI) and the calling connection's process ancestry must hold an
 * `orca-provider-exec`. Anything else is `target-unconfirmed`, and nothing is pressed.
 */
const UUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
export const ORCA_AGENT_SESSION_ENV='ORCA_AGENT_SESSION_ID';
export const isOrcaAgentSession=(value:unknown):value is string=>typeof value==='string'&&UUID.test(value);

/** The MCP server's own Orca chat, from its environment; null when absent or not a session id. */
export function orcaAgentSessionFromEnv(env:Record<string,string|undefined>):string|null{
  const value=env[ORCA_AGENT_SESSION_ENV];
  return isOrcaAgentSession(value)?value:null;
}

const PROVIDER_EXEC=/(?:^|\/)orca-provider-exec$/;
/** Whether the chain from `pid` up to launchd passes an `orca-provider-exec`. A chain that cannot be read to its end is false. */
export function hasOrcaProviderAncestor(pid:number,table:ReadonlyMap<number,{ppid:number;command:string}>):boolean{
  const seen=new Set<number>();
  for(let current=pid,depth=0;current>1;depth++){
    const row=table.get(current);
    if(!row||seen.has(current)||depth>=64)return false;
    seen.add(current);
    if(PROVIDER_EXEC.test(row.command.trim()))return true;
    current=row.ppid;
  }
  return false;
}

export type OrcaAgentIdentity={state:'confirmed';sessionId:string}|{state:'unconfirmed';reason:'invalid'|'no-env'|'mismatch'|'no-ancestor'};
/** The claimed chat is confirmed only by the MCP server's environment and an `orca-provider-exec` ancestor together. */
export function verifyOrcaAgentSession(input:{claimed:unknown;env:unknown;ancestor:boolean}):OrcaAgentIdentity{
  if(!isOrcaAgentSession(input.claimed))return {state:'unconfirmed',reason:'invalid'};
  if(input.env===undefined||input.env===null)return {state:'unconfirmed',reason:'no-env'};
  if(!isOrcaAgentSession(input.env)||input.env.toLowerCase()!==input.claimed.toLowerCase())return {state:'unconfirmed',reason:'mismatch'};
  if(!input.ancestor)return {state:'unconfirmed',reason:'no-ancestor'};
  return {state:'confirmed',sessionId:input.claimed.toLowerCase()};
}
