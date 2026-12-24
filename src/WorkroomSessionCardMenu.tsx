import React, {useEffect, useState} from 'react';
import {Copy} from 'lucide-react';
import {WorkroomHeaderMenuItem} from './WorkroomHeaderMenu';
import type {Lang} from './i18n';
import {AI_TERMINAL_PREFIX} from './aiTerminalProtocol';
import {normalizeWorkroomSessionCard, WORKROOM_SESSION_CARD_OPERATION, type WorkroomSessionCard} from './workroomSessionCard';
import {workroomSessionCardCopy} from './workroomSessionCardCopy';

/**
 * 「세션 카드 복사」 · 「세션 번호 복사」 · 「AI 대화 ID 복사」 — the Workroom's answer to Orca's terminal menu (Copy Session
 * ID · Copy Orca Session ID · Copy Terminal ID). The card comes from this Mac's host (src/workroomSessionCard.ts), read when
 * the menu opens, so a click copies at once inside the press (the clipboard wants the person's gesture). An ID the host does
 * not know is not offered: 「AI 대화 ID 복사」 appears only once the AI's own conversation ID is known.
 */
export type ReadWorkroomSessionCard = (sessionId: string) => Promise<WorkroomSessionCard | null>;
export const readLocalWorkroomSessionCard: ReadWorkroomSessionCard = async sessionId => {
  const {terminalLocalRequest} = await import('./aiTerminalClient');
  return normalizeWorkroomSessionCard(await terminalLocalRequest(AI_TERMINAL_PREFIX, {operation: WORKROOM_SESSION_CARD_OPERATION, sessionId}));
};
const writeClipboard = (text: string) => navigator.clipboard.writeText(text);

export function WorkroomSessionCardMenuItems({sessionId, lang, onNotice, read = readLocalWorkroomSessionCard, write = writeClipboard, initial}: {
  sessionId: string; lang: Lang; onNotice: (text: string, failed?: boolean) => void;
  read?: ReadWorkroomSessionCard; write?: (text: string) => Promise<void>;
  /** A card already read (tests); otherwise it is read when the menu opens (mounts). */
  initial?: WorkroomSessionCard | null;
}) {
  const copy = workroomSessionCardCopy[lang] ?? workroomSessionCardCopy.en;
  const [card, setCard] = useState<WorkroomSessionCard | null | undefined>(initial);
  useEffect(() => {
    if (initial !== undefined) return;
    let live = true;
    setCard(undefined);
    read(sessionId).then(found => { if (live) setCard(found); }, () => { if (live) setCard(null); });
    return () => { live = false; };
  }, [sessionId, read, initial]);
  const put = (text: string, said: string) => { write(text).then(() => onNotice(said), () => onNotice(copy.failed, true)); };
  const copied = (what: string) => copy.copied.replace('{what}', what);
  return <>
    <WorkroomHeaderMenuItem testId="workroom-session-card-copy" disabled={!card} title={card === undefined ? copy.loading : card ? copy.cardTitle : copy.unavailable}
      onSelect={() => { if (card) put(card.cardText, copy.copiedCard); }}>
      <Copy size={14} aria-hidden="true"/>{copy.card}</WorkroomHeaderMenuItem>
    {card?.sessionNumber && <WorkroomHeaderMenuItem testId="workroom-session-number-copy" title={copy.numberTitle}
      onSelect={() => put(card.sessionNumber!, copied(card.sessionNumber!))}>{copy.number}</WorkroomHeaderMenuItem>}
    {card?.conversationId && <WorkroomHeaderMenuItem testId="workroom-conversation-id-copy" title={copy.conversationTitle}
      onSelect={() => put(card.conversationId!, copied(card.conversationId!))}>{copy.conversation}</WorkroomHeaderMenuItem>}
  </>;
}
