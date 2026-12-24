import {useId,useSyncExternalStore} from 'react';
import {Bot} from 'lucide-react';
import {readAppLanguage,subscribeAppLanguage} from './i18n';
import type {BrowserWorkspace} from './workroomBrowserProtocol';
import {workroomBrowserCopy} from './workroomBrowserCopy';
import './AgentOccupancyBadge.css';

/** True while a verified AgentsToZ AI holds a connected page: when the badge has something to say. */
export function agentOccupancyShown(workspace:BrowserWorkspace|null|undefined):boolean{
  return workspace?.connection==='connected'&&workspace.owner==='agent'&&!!workspace.page;
}

/** 「AgentsToZ AI 사용 중」: a verified AgentsToZ AI holds this page. It never covers a tab, the + button or a page control:
 *  it is in the row's flow, never positioned.
 *  `compact` (the built-in browser, 2026-12-01 fix): only the bot glyph shows, the words stay for screen readers and the
 *  tooltip. The control bar under the page already says 「AI가 사용 중」, so a second visible sentence would be a second
 *  owner line; in the tab strip it also takes the locked +'s own 28px, so the strip folds no extra tab. There `reason`
 *  (the locked +'s own reason: who holds it and the way back) is its tooltip and accessible description. */
export function AgentOccupancyBadge({workspace,compact=false,reason}:{workspace:BrowserWorkspace|null;compact?:boolean;reason?:string}) {
  const lang = useSyncExternalStore(subscribeAppLanguage, readAppLanguage, readAppLanguage),reasonId=useId();
  if (!agentOccupancyShown(workspace)) return null;
  const text = workroomBrowserCopy(lang).occupancy;
  const badge = <span className="agent-occupancy-badge" role="status" aria-label={text} aria-describedby={reason?reasonId:undefined} title={reason??text} data-testid="agent-occupancy-badge" data-compact={compact?'':undefined}>
    {compact?<Bot className="agent-occupancy-bot" size={14} strokeWidth={1.9} aria-hidden/>:<span className="agent-occupancy-dot" aria-hidden="true"/>}
    <span className={compact?'agent-occupancy-text agent-occupancy-text--hidden':'agent-occupancy-text'}>{text}</span>
  </span>;
  if(reason)return <div className="agent-occupancy-row" data-compact={compact?'':undefined}>{badge}<span id={reasonId} className="agent-occupancy-text--hidden">{reason}</span></div>;
  return <div className="agent-occupancy-row" data-compact={compact?'':undefined}>{badge}</div>;
}
