import {expect,test} from 'bun:test';
import {WorkroomBrowserClosedTabs,workroomClosedTabs} from '../src/workroomBrowserClosedTabs';

const tab=(n:number,profileKey='personal-a')=>({tab:`t${n}`,profileKey,url:`https://example.test/closed/${n}`,title:`Test ${n}`});
test('only the latest ten human web pages are retained, isolated by Workroom and profile',()=>{
 const history=workroomClosedTabs('closed-fixture-a');
 for(let n=1;n<=11;n++)expect(history.remember(tab(n),n-1)).toBeTrue();
 expect(history.remember({...tab(12),tab:'ai2'},0)).toBeFalse();
 expect(history.remember({...tab(12),url:'about:blank'},0)).toBeFalse();
 expect(history.remember({...tab(12),url:'https://user:secret@example.test'},0)).toBeFalse();
 expect(history.list('personal-a').map(x=>x.title)).toEqual([11,10,9,8,7,6,5,4,3,2].map(n=>`Test ${n}`));
 expect(workroomClosedTabs('closed-fixture-b').list('personal-a')).toEqual([]);
 expect(workroomClosedTabs('closed-fixture-a').list('personal-b')).toEqual([]);
 const [restored]=history.list('personal-a');
 history.forget(restored!);
 expect(history.list('personal-a')[0]?.title).toBe('Test 10');
});

test('the restored tab takes its former position and keeps it across subsequent native lists',()=>{
 const history=new WorkroomBrowserClosedTabs();
 history.place([tab(1),tab(2),tab(3)]);
 history.remember(tab(2),1);
 const [closed]=history.list('personal-a');
 const tabs=[tab(1),tab(3),tab(4)];
 expect(history.place(tabs,{tab:'t4',closed:closed!}).map(x=>x.tab)).toEqual(['t1','t4','t3']);
 expect(history.place([...tabs,tab(5)]).map(x=>x.tab)).toEqual(['t1','t4','t3','t5']);
 expect(history.place([tab(3),tab(5)]).map(x=>x.tab)).toEqual(['t3','t5']);
});

test('adjacent tabs recover their original order even when restored oldest first',()=>{
 const history=new WorkroomBrowserClosedTabs();
 history.place([tab(1),tab(2),tab(3),tab(4)]);
 history.remember(tab(2),1);
 history.place([tab(1),tab(3),tab(4)]);
 history.remember(tab(3),history.position('t3'));
 history.place([tab(1),tab(4)]);
 const [newer,older]=history.list('personal-a');
 history.place([tab(1),tab(4),tab(5)],{tab:'t5',closed:older!});
 history.forget(older!);
 const restored=history.place([tab(1),tab(4),tab(5),tab(6)],{tab:'t6',closed:newer!});
 expect(restored.map(entry=>entry.tab)).toEqual(['t1','t5','t6','t4']);
});
