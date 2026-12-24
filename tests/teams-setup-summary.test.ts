import {expect,test} from 'bun:test';
import {teamsSetupSummary} from '../src/TeamsEffortSetupPanel';

const projects=[{projectId:'project-a',name:'첫 프로젝트',allowed:true},{projectId:'project-b',name:'둘째 프로젝트',allowed:false}];
test('the effort step names the Teams state the same way the Teams screen does',()=>{
  expect(teamsSetupSummary(null,'')).toBe('Teams 프로젝트 허용 상태 확인 중…');
  expect(teamsSetupSummary(null,'Teams 프로젝트 허용 상태를 확인해 주세요.')).toBe('Teams 프로젝트 허용 상태를 확인해 주세요.');
  expect(teamsSetupSummary({revision:1,configured:true,consent:'active',storedAllowed:1,projects},'')).toBe('Teams 허용 프로젝트 1개 · 첫 프로젝트');
  expect(teamsSetupSummary({revision:1,configured:true,projects:projects.map(p=>({...p,allowed:false}))},'')).toBe('Teams 허용 프로젝트가 없습니다. 원격 작업에 사용할 프로젝트를 선택하세요.');
  // Missing and unreadable are different answers; an older Main says neither.
  expect(teamsSetupSummary({revision:1,configured:false,consent:'missing',storedAllowed:2,projects},'')).toBe('Teams 사용 등록·동의가 필요합니다 · 저장된 허용 2개는 그때까지 사용되지 않습니다.');
  expect(teamsSetupSummary({revision:1,configured:false,consent:'unknown',storedAllowed:2,projects},'')).toBe('Teams 동의 상태를 확인하지 못했습니다 · 잠시 후 다시 확인하세요.');
  expect(teamsSetupSummary({revision:1,configured:false,projects},'')).toBe('Teams 공통 등록 확인이 필요합니다.');
});
