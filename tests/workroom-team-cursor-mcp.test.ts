import {expect,test} from 'bun:test';
import {AGENTSTOZ_USE_MCP_TOOLS,agentsToZUseMcpActionForTool} from '../agentstoz-use-mcp-server';
import {parseAgentsToZUseActionRequest} from '../src/agentstozUseControl';
import {AGENTSTOZ_TEAM_SKILL} from '../src/agentstozTeamSkill';

test('a team wait keeps the callers own event cursor through MCP and host parsing',()=>{
 const args={teamId:'team_0123456789ab',timeoutMs:1000,afterCursor:'abcdef01.123'};
 const action=agentsToZUseMcpActionForTool('agentstoz_use_wait_team',args,'fixture-controller');
 expect(parseAgentsToZUseActionRequest(action).team).toEqual({op:'wait',...args,until:'any'});
 const schema=AGENTSTOZ_USE_MCP_TOOLS.find(tool=>tool.name==='agentstoz_use_wait_team')!.inputSchema as any;
 expect(schema.additionalProperties).toBe(false);
 const pattern=new RegExp(schema.properties.afterCursor.pattern);
 expect(pattern.test(args.afterCursor)).toBe(true);
 for(const afterCursor of ['123','abcdef01.-1','abcdef01.01','abcdef01.1000000000','another-team.1']){
  expect(pattern.test(afterCursor)).toBe(false);
  expect(()=>parseAgentsToZUseActionRequest(agentsToZUseMcpActionForTool('agentstoz_use_wait_team',{...args,afterCursor},'fixture-controller'))).toThrow();
 }
 expect(AGENTSTOZ_TEAM_SKILL).toContain('passing `afterCursor` = the `settledCursor`');
});
// T4 D2: the host parser already took afterQuestionCursor, but the MCP schema (additionalProperties:false) did not, so no
// MCP leader could pass it and a wait spun while a member's question was open.
test('a team wait forwards afterQuestionCursor unchanged and the schema names reason=question',()=>{
 const questionCursor='0123456789abcdef'.repeat(4);
 const args={teamId:'team_0123456789ab',timeoutMs:1000,afterQuestionCursor:questionCursor};
 const action=agentsToZUseMcpActionForTool('agentstoz_use_wait_team',args,'fixture-controller');
 expect(parseAgentsToZUseActionRequest(action).team).toEqual({op:'wait',...args,until:'any'});
 const tool=AGENTSTOZ_USE_MCP_TOOLS.find(tool=>tool.name==='agentstoz_use_wait_team')!,schema=tool.inputSchema as any;
 const pattern=new RegExp(schema.properties.afterQuestionCursor.pattern);
 expect(pattern.test(questionCursor)).toBe(true);
 for(const afterQuestionCursor of ['', 'A'.repeat(64), '0'.repeat(63), '0'.repeat(65), 'abcdef01.12']){
  expect(pattern.test(afterQuestionCursor)).toBe(false);
  expect(()=>parseAgentsToZUseActionRequest(agentsToZUseMcpActionForTool('agentstoz_use_wait_team',{...args,afterQuestionCursor},'fixture-controller'))).toThrow();
 }
 expect(tool.description).toContain('reason=question');
 expect(tool.description).toContain('questionCursor as afterQuestionCursor');
});
