import {expect,test} from 'bun:test';
import {overlappingMemoryRules} from '../src/MemoryRuleComparison';
import {browserProjectMemoryPrompt} from '../src/BrowserProjectMemoryDraft';
import {validWorkroomSessionStatus} from '../src/workroomSessionStatus';
import type {UserProfileEntry} from '../src/userProfileContract';

function rule(id:string, body:string, patch:Partial<UserProfileEntry>={}):UserProfileEntry {
  return {id,title:'Report format',body,scope:'all-projects',projectMemoryId:null,state:'active',origin:'user-confirmed',
    ruleKey:'report-format',updatedAt:'2026-12-01T00:00:00.000Z',...patch};
}

test('only current rules with the same key and overlapping scopes enter review',()=>{
  const ceo=rule('ceo','Use tables',{scope:'project',projectMemoryId:'shorts'});
  const local=rule('local','Use bullets');
  expect(overlappingMemoryRules([ceo],[local],Date.parse('2026-12-13'))).toEqual([{ceo,local}]);
  expect(overlappingMemoryRules([ceo],[
    rule('other','Use bullets',{scope:'project',projectMemoryId:'podcast'}),
    rule('expired','Use headings',{expiresAt:'2026-12-01T00:00:00.000Z'}),
    rule('same','Use tables'),
    rule('different','Use bullets',{ruleKey:'report-delivery'}),
  ],Date.parse('2026-12-13'))).toEqual([]);
});

test('browser memory drafts describe the approved notes and use the project save path',()=>{
  const prompt=browserProjectMemoryPrompt('Studio에서 지난 28일 지표를 확인했다.');
  expect(prompt).toContain('remember-session');
  expect(prompt).toContain('프로젝트 장기기억');
  expect(prompt).toContain('Studio에서 지난 28일 지표를 확인했다.');
});

test('workroom memory status accepts bounded source names and older status responses',()=>{
  const status={sessionId:'workroom-1',context:{usedPercent:null,observedAt:null,source:'unavailable'},
    lastSavedAt:null,initialized:true,save:{requestId:null,state:'idle',localSaved:false,backupSaved:false,message:''}};
  expect(validWorkroomSessionStatus(status)).toBe(true);
  expect(validWorkroomSessionStatus({...status,projectMemorySources:['Shorts report workflow']})).toBe(true);
  expect(validWorkroomSessionStatus({...status,projectMemorySources:[{title:'Private rule',body:'private'}]})).toBe(false);
  expect(validWorkroomSessionStatus({...status,projectMemorySources:['x'.repeat(121)]})).toBe(false);
});
