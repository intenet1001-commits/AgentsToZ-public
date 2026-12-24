import {expect,test} from 'bun:test';
import {normalizeBeeperLocalRequest,normalizeBeeperLocalResult,type BeeperQuestionView} from '../src/beeperLocalProtocol';
import {BEEPER_PROTOCOL,type BeeperReply} from '../src/beeperProtocol';
test('local inbox request cannot name another path, command, provider or input target',()=>{
 const reply:BeeperReply={protocolVersion:BEEPER_PROTOCOL,attentionRequestId:'question_01',expectedRevision:1,responseId:'response_01',answer:{kind:'option',optionId:'number_1'}};
 for(const value of [{operation:'list',targetId:'project_01'},{operation:'reply',reply:{...reply,targetId:'project_02'}},{operation:'reply',reply:{...reply,answer:{kind:'option',optionId:'number_1',command:'run'}}},{operation:'receipt',id:'question_01',path:'/tmp'},{operation:'connect',provider:'gemini'}])expect(()=>normalizeBeeperLocalRequest(value)).toThrow();
 expect(normalizeBeeperLocalRequest({operation:'reply',reply})).toEqual({operation:'reply',reply});
});
test('inbox result rejects unchecked extra data instead of widening old terminal DTOs',()=>{
 const q:BeeperQuestionView={id:'question_01',revision:1,state:'pending',label:'예시 프로젝트',agent:'codex',prompt:'진행할까요?',options:[{optionId:'number_1',label:'진행'}],createdAt:1000,expiresAt:2000,targetId:'project_01',sessionId:'session_01'};
 expect(normalizeBeeperLocalResult({questions:[q],unavailable:0})).toEqual({questions:[q],unavailable:0});
 for(const question of [{...q,path:'/private'},{...q,apiKey:'secret'},{...q,options:[{optionId:'number_1',label:'진행',data:'1'}]},{...q,agent:'other'},{...q,prompt:'\x1bmalformed'}])expect(()=>normalizeBeeperLocalResult({questions:[question],unavailable:0})).toThrow();
 expect(()=>normalizeBeeperLocalResult({questions:Array(25).fill(q),unavailable:0})).toThrow();
});
