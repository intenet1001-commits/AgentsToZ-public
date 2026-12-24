import {expect,test} from 'bun:test';
import {renderToStaticMarkup} from 'react-dom/server';
import {AiTerminalPanel} from '../src/AiTerminalPanel';

const transport=async()=>({ok:true,sessions:[]}) as any;
const projects=[{targetId:'p-mcp',label:'mcp-series'},{targetId:'p-ops',label:'AgentsToZ-OPS'},{targetId:'p-blog',label:'블로그'}];
const projectSelect=(html:string)=>html.slice(html.indexOf('aria-label="터미널 프로젝트"'),html.indexOf('</select>',html.indexOf('aria-label="터미널 프로젝트"')));

test('총괄 leads the project picker in its own group (VOC 2026-10-08: OPS sat below mcp-series)',()=>{
  const select=projectSelect(renderToStaticMarkup(<AiTerminalPanel visible={false} projects={projects} transport={transport} remote opsTargetId="p-ops" deviceName="아젠투지3호"/>));
  const ops=select.indexOf('label="총괄 (OPS)"'),rest=select.indexOf('label="프로젝트"');
  expect(ops).toBeGreaterThan(-1);expect(rest).toBeGreaterThan(ops);
  expect(select.indexOf('AgentsToZ-OPS')).toBeLessThan(rest);
  expect(select.indexOf('mcp-series')).toBeGreaterThan(rest);
  expect(select.match(/AgentsToZ-OPS/g)?.length).toBe(1);
});

test('without an OPS target the list stays a plain list',()=>{
  const select=projectSelect(renderToStaticMarkup(<AiTerminalPanel visible={false} projects={projects} transport={transport}/>));
  expect(select).not.toContain('optgroup');
  expect(select.indexOf('mcp-series')).toBeLessThan(select.indexOf('AgentsToZ-OPS'));
});

// Review 2026-12-08: the Face ID card handed to the panel (`sessionViewNotice`) belongs inside an open session view or 「새 작업」
// sheet only. The list keeps the portal's own inline card; the panel must not draw a second copy there.
test('the session-view notice is not drawn on the Workroom list',()=>{
  const html=renderToStaticMarkup(<AiTerminalPanel projects={projects} transport={transport} remote sessionFullscreen sessionViewNotice={<p data-testid="probe-session-notice">probe</p>} deviceName="아젠투지3호"/>);
  // The phone's list: its 「새 작업」 button and the session list are drawn, the notice is not.
  expect(html).toContain('data-testid="workroom-new-task"');
  expect(html).toContain('data-testid="workroom-remote-sessions-loading"');
  expect(html).not.toContain('probe-session-notice');
});

// iPhone 13 (2026-12-12): 「+ 새 작업」 was listed as 「Other」, not 「Button」, in the accessibility tree. WebKit and Chromium
// expose a <button> carrying aria-haspopup as a pop-up button; the phone's start control and the other phone triggers that open
// a modal sheet stay plain buttons (the dialog announces itself).
test('「+ 새 작업」 is a plain button: no aria-haspopup',()=>{
  const html=renderToStaticMarkup(<AiTerminalPanel projects={projects} transport={transport} remote sessionFullscreen deviceName="아젠투지3호"/>);
  const start=html.indexOf('<button',html.lastIndexOf('<',html.indexOf('data-testid="workroom-new-task"')));
  const tag=html.slice(start,html.indexOf('>',start)+1);
  expect(tag).toContain('data-testid="workroom-new-task"');
  expect(tag).toContain('aria-expanded="false"');
  expect(tag).not.toContain('aria-haspopup');
});
