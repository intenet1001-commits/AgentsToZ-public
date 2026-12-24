/**
 * One next step for the phone's empty states that need a Mac (TestFlight 3921 HT-07): 현황's 사용량·자동화·통계 and 기록 → 내가 한 말
 * said 「Mac에 연결되면 …」 and stopped there. The action opens the 워크룸 tab, which carries the Mac connect guide when no Mac is
 * paired. It presses the bottom tab itself — the same navigation (history, scroll, panel loading) a finger uses — so these panels
 * need no new callback through the portal page.
 */
import React from 'react';

export const CONNECT_MAC_IN_WORKROOM = '워크룸에서 Mac 연결하기';

export function openWorkroomTab(doc: Document = document): boolean {
  const tab = doc.querySelector<HTMLElement>('nav.workspace-navigation [data-workspace-tab="workroom"]');
  if (!tab) return false;
  tab.click();
  return true;
}

export function ConnectMacInWorkroomButton() {
  return <button type="button" className="remote-secondary" data-testid="remote-connect-mac-in-workroom" onClick={() => { openWorkroomTab(); }}>{CONNECT_MAC_IN_WORKROOM}</button>;
}
