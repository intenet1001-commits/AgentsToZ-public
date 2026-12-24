import {describe,expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {worktreePanelRevealTarget} from '../src/worktreePanelReveal';

// Desk review 3921 ⑤b: opening 「워크트리 N」 left the new panel at the bottom edge, its first linked worktree below the fold,
// so the person scrolled before they could press the row's 「워크룸 · …」. The browser check is
// tests/projects-tab-ui.e2e.mjs --worktree-reveal-only.
type Fake={dataset:{worktreePanel?:string};rects:number;branch?:object|null;getClientRects():{length:number};querySelector(selector:string):object|null};
const panel=(id:string,{shown=true,branch=null as object|null}={}):Fake=>({dataset:{worktreePanel:id},rects:shown?1:0,branch,
  getClientRects(){return {length:this.rects};},querySelector(selector){return selector==='[data-worktree-kind="branch"]'?this.branch??null:null;}});
const root=(panels:Fake[])=>({querySelectorAll:(selector:string)=>selector==='[data-worktree-panel]'?panels:[]}) as unknown as ParentNode;

describe('the row 「워크트리 N」 brings into view',()=>{
  test('the first linked worktree row of that project\'s shown panel',()=>{
    const row={},other=panel('p2',{branch:{}}),mine=panel('p1',{branch:row});
    expect(worktreePanelRevealTarget(root([other,mine]),'p1') as unknown).toBe(row);
  });
  test('the panel itself when the project has only its main checkout',()=>{
    const mine=panel('p1');
    expect(worktreePanelRevealTarget(root([mine]),'p1') as unknown).toBe(mine);
  });
  test('a hidden copy of the panel is skipped, and nothing when none is shown',()=>{
    const hidden=panel('p1',{shown:false,branch:{}}),row={},shown=panel('p1',{branch:row});
    expect(worktreePanelRevealTarget(root([hidden,shown]),'p1') as unknown).toBe(row);
    expect(worktreePanelRevealTarget(root([hidden]),'p1')).toBeNull();
    expect(worktreePanelRevealTarget(root([]),'p1')).toBeNull();
  });
  test('the project id is compared, never put into a selector',()=>{
    expect(readFileSync(new URL('../src/worktreePanelReveal.ts',import.meta.url),'utf8')).toContain('element.dataset.worktreePanel === projectId');
  });
  test('expanding asks for the reveal once the list is there; collapsing cancels it',()=>{
    const app=readFileSync(new URL('../src/App.tsx',import.meta.url),'utf8');
    const toggle=app.slice(app.indexOf('const toggleWorktreePanel = useCallback('));
    const body=toggle.slice(0,toggle.indexOf('}, [loadWorktrees]);'));
    expect(body).toContain('setWorktreeReveal(current => current === portId ? null : current);');
    expect(body).toContain('setWorktreeReveal(portId);');
    expect(app).toContain("worktreePanelRevealTarget(document, id)?.scrollIntoView({block: 'nearest'});");
    expect(app).toContain('data-worktree-panel={portItem.id}');
  });
});
