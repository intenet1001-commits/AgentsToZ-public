import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {OWNER_SHEET_SECONDS} from '../src/CommunitySeatsPane';

// 2026-11-29: the owner approved the 선임 order, yet the screen said «시간이 지나» — the sheet had opened behind other windows
// and was found after the app stopped waiting. The window now comes forward first and the screen counts down the same wait.
test('the seat screen counts down the wait the app gives the owner sheet, and the window comes forward first',()=>{
  const rust=readFileSync(join(import.meta.dir,'..','src-tauri','src','community_seat_write.rs'),'utf8');
  expect(rust).toContain(`pub(crate) const OWNER_SHEET_SECONDS: u32 = ${OWNER_SHEET_SECONDS};`);
  expect(rust).toContain('agentstoz_owner_authenticate(text.as_ptr(), super::OWNER_SHEET_SECONDS)');
  const command=rust.slice(rust.indexOf('pub(crate) async fn community_seat_write'));
  expect(command.indexOf('window.set_focus()')).toBeGreaterThan(0);
  expect(command.indexOf('window.set_focus()')).toBeLessThan(command.indexOf('mac::authenticate'));
  const pane=readFileSync(join(import.meta.dir,'..','src','CommunitySeatsPane.tsx'),'utf8');
  expect(pane).toContain('data-testid="rooms-seats-waiting"');
  expect(pane).toContain('setWaitUntil(Date.now()+OWNER_SHEET_SECONDS*1000)');
});

// Re-opening 「자리·선임」 used to drop a filled-in 선임 order, so 「순서 저장」 sat dimmed and pressing it asked nothing.
test('an unsaved 선임 order survives leaving the screen until the saved order changes',()=>{
  const pane=readFileSync(join(import.meta.dir,'..','src','CommunitySeatsPane.tsx'),'utf8');
  expect(pane).toContain('let unsavedOrder:{order:string[];revision:string}|null=null;');
  expect(pane).toContain('if(unsavedOrder?.revision===reply.senior.revision)setOrderState(unsavedOrder.order);');
  expect(pane).not.toContain('useEffect(()=>{setOrder(null);}');
});
