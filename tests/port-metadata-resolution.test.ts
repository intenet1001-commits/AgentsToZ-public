/**
 * K-2c (docs/design/agentstoz-unified-upgrade-2026-11-04/DESIGN.md K): 「프로젝트 정보 차이」 is resolved per item instead of
 * 「앱을 다시 열어 주세요」. The person picks this Mac's value or the remote value for every differing field of a project;
 * the plan is pure (this file) and the app applies it: local first, then — only when a field keeps this Mac's value — one
 * compare-and-set upload at the remote generation the person reviewed, so a remote that changed again is refused.
 */
import {describe,expect,test} from 'bun:test';
import {keptPortMetadataChoices,planPortMetadataResolution,refreshPortMetadataReview} from '../src/portMetadataResolution';
import {findPortUploadMetadataConflicts,type PortUploadMetadataRow} from '../src/portUploadConflict';

const local:PortUploadMetadataRow={id:'p1',syncGeneration:'3',name:'로컬 이름',port:3000,deployUrl:'https://local.example',description:'로컬 설명',favorite:true,memo:'로컬 메모',memoUpdatedAt:'2026-11-01T00:00:00.000Z'};
const remote:PortUploadMetadataRow={id:'p1',syncGeneration:'7',name:'원격 이름',port:3000,deployUrl:'https://remote.example',description:'로컬 설명',favorite:true,memo:'원격 메모',memoUpdatedAt:'2026-11-03T00:00:00.000Z',manualPath:'/docs/remote-manual.md'};
const fields=findPortUploadMetadataConflicts([local],[remote])[0]!.fields;

describe('per-item resolution of project info differences',()=>{
  test('the fixture differs in name, deploy URL and memo only',()=>{
    expect(fields).toEqual(['name','deployUrl','memo']);
  });

  test('choosing the remote value for every field changes this Mac only: nothing is uploaded',()=>{
    const plan=planPortMetadataResolution({local,remote,fields,choices:{name:'remote',deployUrl:'remote',memo:'remote'}});
    expect(plan.pushLocal).toBe(false);
    expect(plan.patch).toEqual({name:'원격 이름',deployUrl:'https://remote.example',manualPath:'/docs/remote-manual.md'});
    expect(plan.memo).toEqual({content:'원격 메모',updatedAt:'2026-11-03T00:00:00.000Z'});
    // Afterwards the two copies no longer disagree.
    expect(findPortUploadMetadataConflicts([{...local,...plan.patch,memo:plan.memo!.content}],[remote])).toEqual([]);
  });

  test('keeping a field of this Mac uploads once, at the reviewed remote generation, with the remote-only field kept',()=>{
    const plan=planPortMetadataResolution({local,remote,fields,choices:{name:'local',deployUrl:'remote',memo:'local'}});
    expect(plan.pushLocal).toBe(true);
    expect(plan.expectedGeneration).toBe('7');
    // A field only the remote has (this Mac never knew it) is adopted, never sent back as empty.
    expect(plan.patch).toEqual({deployUrl:'https://remote.example',manualPath:'/docs/remote-manual.md'});
    expect(plan.memo).toBeUndefined();
    expect(plan.next).toMatchObject({name:'로컬 이름',deployUrl:'https://remote.example',manualPath:'/docs/remote-manual.md',memo:'로컬 메모'});
  });

  test('every differing field needs a choice before anything is planned',()=>{
    expect(()=>planPortMetadataResolution({local,remote,fields,choices:{name:'remote',deployUrl:'remote'}})).toThrow('모든 항목');
    expect(()=>planPortMetadataResolution({local,remote,fields,choices:{name:'remote',deployUrl:'remote',memo:'both' as never}})).toThrow('모든 항목');
  });

  test('a remote clear chosen for an optional field clears it the way the desktop editor does',()=>{
    const cleared:PortUploadMetadataRow={...remote,deployUrl:null,syncGeneration:'8'};
    const differing=findPortUploadMetadataConflicts([local],[cleared])[0]!.fields;
    expect(differing).toContain('deployUrl');
    const plan=planPortMetadataResolution({local,remote:cleared,fields:differing,choices:Object.fromEntries(differing.map(f=>[f,'remote']))});
    expect(plan.patch.deployUrl).toBe('');
  });

  test('GitHub repositories and the port keep their own shapes',()=>{
    const l:PortUploadMetadataRow={id:'p2',syncGeneration:'1',name:'n',port:3000,githubUrls:['https://github.com/a/local']};
    const r:PortUploadMetadataRow={id:'p2',syncGeneration:'2',name:'n',port:4000,githubUrls:['https://github.com/a/remote','https://github.com/a/second']};
    const differing=findPortUploadMetadataConflicts([l],[r])[0]!.fields;
    expect(differing).toEqual(['port','githubUrls']);
    const plan=planPortMetadataResolution({local:l,remote:r,fields:differing,choices:{port:'remote',githubUrls:'remote'}});
    expect(plan.patch).toEqual({port:4000,githubUrl:'https://github.com/a/remote',githubUrls:['https://github.com/a/remote','https://github.com/a/second']});
  });

  test('a project name cannot be cleared by taking an empty remote name',()=>{
    const r:PortUploadMetadataRow={...remote,name:'',syncGeneration:'9'};
    const differing=findPortUploadMetadataConflicts([local],[r])[0]!.fields;
    expect(differing).toContain('name');
    expect(()=>planPortMetadataResolution({local,remote:r,fields:differing,choices:Object.fromEntries(differing.map(f=>[f,'remote']))})).toThrow('프로젝트명');
  });

  test('refreshing one project after a refusal keeps every other project under review, with its own choices',()=>{
    const other:PortUploadMetadataRow={id:'p0',syncGeneration:'1',name:'다른 프로젝트',category:'로컬'};
    const otherRemote:PortUploadMetadataRow={...other,category:'원격',syncGeneration:'2'};
    const stored=new Map([
      ['p0',{local:other,remote:otherRemote,fields:findPortUploadMetadataConflicts([other],[otherRemote])[0]!.fields}],
      ['p1',{local,remote,fields}],
    ]);
    const moved:PortUploadMetadataRow={...remote,name:'또 바뀐 원격 이름',syncGeneration:'8'};
    const refreshed=refreshPortMetadataReview(stored,'p1',local,moved);
    expect(refreshed.conflicts.map(c=>c.id)).toEqual(['p0','p1']);
    // Every conflict has its two rows: the app builds its display from them (a missing one crashed it).
    for(const c of refreshed.conflicts){
      expect(refreshed.local.find(r=>r.id===c.id)).toBeTruthy();expect(refreshed.remote.find(r=>r.id===c.id)).toBeTruthy();
    }
    expect(refreshed.remote.find(r=>r.id==='p1')?.name).toBe('또 바뀐 원격 이름');
    expect(keptPortMetadataChoices({p0:{category:'remote'},p1:{name:'local'}},'p1')).toEqual({p0:{category:'remote'}});
    // The refreshed project no longer differing leaves only the others.
    expect(refreshPortMetadataReview(stored,'p1',local,{...local,syncGeneration:'9'}).conflicts.map(c=>c.id)).toEqual(['p0']);
  });
});
