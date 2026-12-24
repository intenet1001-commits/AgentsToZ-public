/**
 * 「모든 자동화」 from a session's 예약 관리 card (src/WorkroomScheduleCard.tsx `onShowAll`): the main window's App opens
 * 「자동화 · 이 Mac」 (src/AutomationsPanel.tsx). A same-window event only — a pop-out window has no App to open it, so
 * the card there shows no such button.
 */
export const AUTOMATIONS_OPEN_EVENT='agentstoz:automations-open';

export function requestAutomationsOpen():void{
  try{window.dispatchEvent(new Event(AUTOMATIONS_OPEN_EVENT));}catch{/* no window */}
}
