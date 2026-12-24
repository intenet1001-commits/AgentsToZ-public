import {afterEach,describe,expect,test} from 'bun:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {existsSync,mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AGENT_INSTRUCTIONS_CONSENT_FILE,AgentInstructionsError,handleAgentInstructionsWithMcp,readAgentInstructionsConsent} from '../src/agentInstructionsConsent';
import {
  agentInstructionsDraftFrom,agentInstructionsMcpRowView,agentInstructionsPending,normalizeAgentInstructionsView,type AgentInstructionsView,
} from '../src/agentInstructionsProtocol';
import {AgentInstructionsConsentView} from '../src/AgentInstructionsConsentCard';
import {ControlProfileError} from '../src/controlProfileContract';
import {createControlProfileConnections,type ControlProfileAgent} from '../src/controlProfileConnections';
import {HelpdeskSteps,helpdeskMcpCandidates} from '../src/HelpdeskPanel';
import {AGENT_INSTRUCTIONS_PENDING_TITLE,toolsAttention} from '../src/agentInstructionsPendingBadge';

const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
function person(){
  const root=realpathSync(mkdtempSync(join(tmpdir(),'atz-mcp-onboarding-')));roots.push(root);
  return {home:join(root,'home'),appData:join(root,'app')};
}
/** A connection host that records what it was asked; `fail` makes one AI's install throw. */
function fakeConnections(fail:Partial<Record<ControlProfileAgent,string>>={}){
  const calls:string[]=[];
  const connection=(agent:ControlProfileAgent,state:'configured'|'not-configured')=>({agent,state,profiles:state==='configured'?1:0,message:''});
  const configured=new Set<ControlProfileAgent>();
  const host={
    inspect:async(agent:ControlProfileAgent)=>{calls.push(`inspect:${agent}`);return connection(agent,configured.has(agent)?'configured':'not-configured');},
    install:async(agent:ControlProfileAgent)=>{calls.push(`install:${agent}`);
      if(fail[agent])throw new ControlProfileError(fail[agent]!,'fixture');
      configured.add(agent);return {connection:connection(agent,'configured'),changed:true,executionVerified:false};},
  };
  return {calls,connections:()=>host as any};
}
const context=(p:{home:string;appData:string})=>({appDataDir:p.appData,homes:()=>({home:p.home})});

describe('the Helpdesk connects every ticked AI with the same opt-in', ()=>{
  test('reading the status asks each AI and writes nothing before 적용', async()=>{
    const p=person(),{calls,connections}=fakeConnections();
    const view=await handleAgentInstructionsWithMcp({operation:'status',mcpAgents:['codex','claude']},context(p),connections);
    expect(view.decided).toBe(false);
    expect(agentInstructionsPending(view)).toBe(true);
    expect(view.mcpAgents).toEqual([{agent:'codex',state:'not-configured',skillInstalled:false},{agent:'claude',state:'not-configured',skillInstalled:false}]);
    expect(view.mcp).toBeUndefined();
    expect(calls).toEqual(['inspect:codex','inspect:claude']);
    expect(existsSync(p.home)).toBe(false);
    expect(existsSync(join(p.appData,AGENT_INSTRUCTIONS_CONSENT_FILE))).toBe(false);
  });

  test('one 적용 registers the MCP and the skill for both AIs', async()=>{
    const p=person(),{calls,connections}=fakeConnections();
    const view=await handleAgentInstructionsWithMcp({operation:'apply',integration:true,englishTranslation:false,mcpAgents:['codex','claude']},context(p),connections);
    expect(calls).toEqual(['install:codex','install:claude']);
    expect(view.decided).toBe(true);
    expect(view.mcpAgents).toEqual([{agent:'codex',state:'configured',skillInstalled:true},{agent:'claude',state:'configured',skillInstalled:true}]);
    expect(agentInstructionsPending(view)).toBe(false);
  });

  test('one AI failing leaves the other connected and reports each', async()=>{
    const p=person(),{calls,connections}=fakeConnections({codex:'CONTROL_CONNECTION_CONFLICT'});
    const view=await handleAgentInstructionsWithMcp({operation:'apply',integration:true,englishTranslation:false,mcpAgents:['codex','claude']},context(p),connections);
    expect(calls).toEqual(['install:codex','install:claude']);
    expect(view.mcpAgents?.map(row=>[row.agent,row.state])).toEqual([['codex','needs-attention'],['claude','configured']]);
  });

  test('「연결 마치기」 needs the integration already agreed, and never changes the saved choice', async()=>{
    const p=person(),{calls,connections}=fakeConnections();
    await expect(handleAgentInstructionsWithMcp({operation:'connect',mcpAgents:['claude']},context(p),connections))
      .rejects.toMatchObject({code:'AGENT_INSTRUCTIONS_NOT_AGREED'});
    expect(calls).toEqual([]);
    expect(existsSync(join(p.appData,AGENT_INSTRUCTIONS_CONSENT_FILE))).toBe(false);
    // Agreed with only Codex signed in; Claude signs in later and is finished on its own click.
    await handleAgentInstructionsWithMcp({operation:'apply',integration:true,englishTranslation:false,mcpAgents:['codex']},context(p),connections);
    const saved=readFileSync(join(p.appData,AGENT_INSTRUCTIONS_CONSENT_FILE),'utf8');
    const view=await handleAgentInstructionsWithMcp({operation:'connect',mcpAgents:['claude']},context(p),connections);
    expect(calls).toEqual(['install:codex','install:claude']);
    expect(view.mcpAgents).toEqual([{agent:'claude',state:'configured',skillInstalled:true}]);
    expect(readFileSync(join(p.appData,AGENT_INSTRUCTIONS_CONSENT_FILE),'utf8')).toBe(saved);
    // Turned off: nothing more is connected.
    await handleAgentInstructionsWithMcp({operation:'apply',integration:false,englishTranslation:false},context(p),connections);
    expect(readAgentInstructionsConsent(p.appData)?.mode).toBe('off');
    await expect(handleAgentInstructionsWithMcp({operation:'connect',mcpAgents:['codex']},context(p),connections)).rejects.toBeInstanceOf(AgentInstructionsError);
    expect(calls).toEqual(['install:codex','install:claude']);
  });

  test('a malformed list is refused before anything runs', async()=>{
    const p=person(),{calls,connections}=fakeConnections();
    for(const body of [
      {operation:'status',mcpAgents:[]},{operation:'status',mcpAgents:['codex','codex']},{operation:'status',mcpAgents:['hermes']},
      {operation:'status',mcpAgents:['codex','claude','codex']},{operation:'status',mcpAgents:'codex'},
      {operation:'status',mcpAgent:'codex',mcpAgents:['claude']},
      {operation:'apply',integration:false,englishTranslation:false,mcpAgents:['codex']},
    ])await expect(handleAgentInstructionsWithMcp(body,context(p),connections)).rejects.toBeInstanceOf(AgentInstructionsError);
    expect(calls).toEqual([]);
  });

  test('the real Claude connection writes its MCP entry next to the skill, on the click only', async()=>{
    const p=person();
    const executable=join(p.home,'.agentstoz','bin','agentstoz-use-mcp');
    const real=createControlProfileConnections({home:p.home,appDataDir:p.appData,executable,agents:{claude:'/fixture/claude'},
      run:async()=>{throw Error('no AI CLI runs in this test');}});
    const status=await handleAgentInstructionsWithMcp({operation:'status',mcpAgents:['claude']},context(p),()=>real);
    expect(status.mcpAgents).toEqual([{agent:'claude',state:'not-configured',skillInstalled:false}]);
    expect(existsSync(join(p.home,'.claude.json'))).toBe(false);
    const view=await handleAgentInstructionsWithMcp({operation:'apply',integration:true,englishTranslation:false,mcpAgents:['claude']},context(p),()=>real);
    expect(view.mcpAgents).toEqual([{agent:'claude',state:'configured',skillInstalled:true}]);
    expect(JSON.parse(readFileSync(join(p.home,'.claude.json'),'utf8')).mcpServers.agentstoz_use).toEqual({command:executable,args:[]});
  });
});

describe('the card shows each AI and offers to finish one signed in later', ()=>{
  const base:AgentInstructionsView={decided:true,integration:'on',englishTranslation:'off',promptClarity:'off',source:'user',
    installed:{integration:true,englishTranslation:false,promptClarity:false},modelDocs:null};
  test('rows: connected, skill without MCP, not yet agreed', ()=>{
    const view={...base,mcpAgents:[{agent:'codex' as const,state:'configured' as const,skillInstalled:true},{agent:'claude' as const,state:'not-configured' as const,skillInstalled:true}]};
    expect(agentInstructionsMcpRowView(view,{agent:'codex',signedIn:true})).toMatchObject({finish:false});
    expect(agentInstructionsMcpRowView(view,{agent:'codex',signedIn:true}).text).toContain('Codex · 연결됨');
    // Signed in after the choice: an unfinished connection the person can finish with one click.
    expect(agentInstructionsMcpRowView(view,{agent:'claude',signedIn:true})).toEqual({text:'Claude Code · 스킬은 있지만 MCP 연결이 아직이에요.',finish:true});
    // Not signed in yet: shown as unfinished, nothing offered.
    expect(agentInstructionsMcpRowView(view,{agent:'claude',signedIn:false})).toEqual({text:'Claude Code · 스킬은 있지만 MCP 연결이 아직이에요 · 로그인하면 여기서 연결을 마칠 수 있어요.',finish:false});
    const undecided={...base,decided:false,integration:null,mcpAgents:[]} as AgentInstructionsView;
    expect(agentInstructionsMcpRowView(undecided,{agent:'claude',signedIn:true})).toEqual({text:'Claude Code · 적용을 누르면 함께 연결해요.',finish:false});
    expect(agentInstructionsMcpRowView({...view,mcpAgents:[{agent:'claude',state:'needs-attention'}]},{agent:'claude',signedIn:true}).finish).toBe(false);
  });

  test('the normalizer keeps valid rows and refuses bad ones', ()=>{
    const raw={...base,mcpAgents:[{agent:'claude',state:'configured',skillInstalled:true}]};
    expect(normalizeAgentInstructionsView(raw)?.mcpAgents).toEqual([{agent:'claude',state:'configured',skillInstalled:true}]);
    expect(normalizeAgentInstructionsView({...base,mcpAgents:[{agent:'hermes',state:'configured'}]})).toBeNull();
    expect(normalizeAgentInstructionsView({...base,mcpAgents:[{agent:'claude',state:'odd'}]})).toBeNull();
    expect(normalizeAgentInstructionsView({...base,mcpAgents:[1,2,3]})).toBeNull();
    expect(normalizeAgentInstructionsView(base)?.mcpAgents).toBeUndefined();
  });

  test('undecided: a pending line stays on the card; the signed-in AIs start ticked in one 적용', ()=>{
    const undecided={...base,decided:false,integration:null,source:null,installed:{integration:false,englishTranslation:false,promptClarity:false},mcpAgents:[]} as AgentInstructionsView;
    const html=renderToStaticMarkup(<AgentInstructionsConsentView view={undecided} draft={agentInstructionsDraftFrom(undecided)} busy={false} error=""
      mcpCandidates={[{agent:'codex',signedIn:true},{agent:'claude',signedIn:true}]} mcpSelected={['codex','claude']} onToggleMcp={()=>{}} onFinishMcp={()=>{}}
      onChange={()=>{}} onApply={()=>{}}/>);
    expect(html).toContain('data-testid="agent-instructions-pending"');
    expect(html).toContain('data-pending="true"');
    expect(html).toContain('적용하고 Codex·Claude Code MCP 연결');
    expect(html).toContain('data-testid="agent-instructions-mcp-pick-codex"');
    expect(html).not.toContain('agent-instructions-mcp-finish-');
    const decided=renderToStaticMarkup(<AgentInstructionsConsentView view={{...base,mcpAgents:[{agent:'claude',state:'not-configured',skillInstalled:true}]}} draft={agentInstructionsDraftFrom(base)} busy={false} error=""
      mcpCandidates={[{agent:'claude',signedIn:true}]} mcpSelected={['claude']} onToggleMcp={()=>{}} onFinishMcp={()=>{}} onChange={()=>{}} onApply={()=>{}}/>);
    expect(decided).not.toContain('agent-instructions-pending');
    expect(decided).toContain('data-testid="agent-instructions-mcp-finish-claude"');
    expect(decided).toContain('Claude Code 연결 마치기');
  });

  test('an AI that is not signed in cannot be ticked', ()=>{
    const html=renderToStaticMarkup(<AgentInstructionsConsentView view={{...base,mcpAgents:[]}} draft={agentInstructionsDraftFrom(base)} busy={false} error=""
      mcpCandidates={[{agent:'codex',signedIn:false},{agent:'claude',signedIn:true}]} mcpSelected={['claude']} onChange={()=>{}} onApply={()=>{}}/>);
    expect(html).toContain('적용하고 Claude Code MCP 연결');
    expect(html).toMatch(/data-testid="agent-instructions-mcp-pick-codex"[^>]*disabled=""/);
  });
});

describe('the Helpdesk keeps the choice visible until it is made', ()=>{
  test('candidates are the installed AIs; signed-in ones are ticked', ()=>{
    expect(helpdeskMcpCandidates({codex:'ready',claude:'signed-out'})).toEqual([{agent:'codex',signedIn:true},{agent:'claude',signedIn:false}]);
    expect(helpdeskMcpCandidates({codex:'missing',claude:'unknown'})).toEqual([]);
    expect(helpdeskMcpCandidates(undefined)).toEqual([]);
  });
  test('the tools group counts a pending choice next to locks', ()=>{
    expect(toolsAttention({count:0,title:'locks'},false)).toBeUndefined();
    expect(toolsAttention({count:0,title:'locks'},true)).toEqual({count:1,title:AGENT_INSTRUCTIONS_PENDING_TITLE});
    expect(toolsAttention({count:2,title:'locks'},true)).toEqual({count:3,title:`locks · ${AGENT_INSTRUCTIONS_PENDING_TITLE}`});
  });
  test('the pending marker describes the 「AI 연결」 step without renaming it (2026-12-11)', ()=>{
    const html=renderToStaticMarkup(<HelpdeskSteps activeTab="auth" instructionsPending onSelect={()=>{}}/>);
    const auth=html.match(/<button[^>]*>AI 연결(?:(?!<\/button>).)*<\/button>/)?.[0]??'';
    // Accessible name = button text minus aria-hidden children; it must stay exactly 「AI 연결」.
    expect(auth.replace(/<span aria-hidden="true"[^>]*>.*?<\/span>/g,'').replace(/<[^>]+>/g,'')).toBe('AI 연결');
    expect(auth).toContain('data-testid="helpdesk-auth-pending"');
    expect(auth).toMatch(/<span aria-hidden="true" data-testid="helpdesk-auth-pending">/);
    const describedBy=auth.match(/aria-describedby="([^"]+)"/)?.[1];
    expect(describedBy).toBeTruthy();
    expect(html).toContain(`<span id="${describedBy}" class="helpdesk-sr-only">AI 공통 지침 선택 필요</span>`);
    const settled=renderToStaticMarkup(<HelpdeskSteps activeTab="auth" instructionsPending={false} onSelect={()=>{}}/>);
    expect(settled).not.toContain('aria-describedby');expect(settled).not.toContain('helpdesk-auth-pending');expect(settled).not.toContain('선택 필요');
  });
  test('the card sits right under sign-in, and the header opens 「AI 연결」 while the choice is pending', ()=>{
    const panel=readFileSync(join(import.meta.dir,'..','src','HelpdeskPanel.tsx'),'utf8');
    const card=panel.indexOf('<AgentInstructionsConsentCard'),actions=panel.indexOf("askAssist({service:provider,goal:'auth'"),accounts=panel.indexOf('계정을 여러 개 쓰려면');
    expect(card).toBeGreaterThan(0);expect(card).toBeLessThan(actions);expect(card).toBeLessThan(accounts);
    expect(panel).toContain("firstRun||initialStage==='auth'?'auth'");
    const app=readFileSync(join(import.meta.dir,'..','src','App.tsx'),'utf8');
    expect(app).toContain("setHelpdeskStartStage(agentInstructionsPending ? 'auth' : undefined)");
    expect(app).toContain('initialStage={helpdeskStartStage}');
    expect(app).toContain('attention={toolsAttention(orphanLocks, agentInstructionsPending)}');
  });
});
