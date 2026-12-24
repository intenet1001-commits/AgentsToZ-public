import {useEffect, useRef, useState} from 'react';
import {manageAgentDialogue} from './AgentDialoguePanel';
import {startRoomPoll} from './agentstozRoomsTimeline';
import {communityDeviceLabel} from './workroomDeviceLabel';
import {
  announcementRefusal,
  normalizeAnnouncementConfirmation,
  normalizeAnnouncementInbox,
  normalizeAnnouncementReceipt,
  type AnnouncementInbox,
  type PendingAnnouncement,
} from './communityAnnouncementContract';

export type {PendingAnnouncement, SentAnnouncement} from './communityAnnouncementContract';

export async function readCommunityAnnouncements(inboxOnly = false): Promise<AnnouncementInbox> {
  return normalizeAnnouncementInbox(await manageAgentDialogue('announcement-list', {inboxOnly}));
}

export async function confirmCommunityAnnouncement(notice: PendingAnnouncement) {
  return normalizeAnnouncementConfirmation(
    await manageAgentDialogue('announcement-confirm', {seq: notice.seq, roomId: notice.roomId}), notice);
}

export async function sendCommunityAnnouncement(requestId: string, text: string) {
  return normalizeAnnouncementReceipt(await manageAgentDialogue('announcement-send', {requestId, text}));
}

export function announcementErrorText(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : String(error);
  return announcementRefusal(message) ?? `${fallback} ${message}`.trim();
}

/**
 * Counts each time the network comes back, so a poll keyed on it reads again at once instead of waiting out the backoff
 * it built up while this Mac was offline — the 「오프라인 재접속 후 복구」 path.
 */
export function useReconnectKey(): number {
  const [key, setKey] = useState(0);
  useEffect(() => {
    const again = () => setKey(value => value + 1);
    window.addEventListener('online', again);
    return () => window.removeEventListener('online', again);
  }, []);
  return key;
}

export function CommunityAnnouncementBanner({active, onOpen}: {active: boolean; onOpen: () => void}) {
  const [pending, setPending] = useState<PendingAnnouncement[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const confirmationRevision = useRef(0);
  const reconnect = useReconnectKey();

  useEffect(() => {
    if (!active) {
      setPending([]);
      return;
    }
    let current = true;
    const stop = startRoomPoll(async () => {
      if (document.visibilityState === 'hidden') return true;
      const revision = confirmationRevision.current;
      const result = await readCommunityAnnouncements(true);
      if (current && revision === confirmationRevision.current) setPending(result.pending);
      return true;
    }, 30_000);
    return () => {
      current = false;
      stop();
    };
  }, [active, reconnect]);

  const notice = pending[0];
  if (!notice) return null;
  const confirm = async () => {
    setBusy(true);
    setError('');
    try {
      await confirmCommunityAnnouncement(notice);
      confirmationRevision.current++;
      setPending(items => items.filter(item => item.seq !== notice.seq || item.roomId !== notice.roomId));
    } catch (e) {
      setError(announcementErrorText(e, '공지를 확인하지 못했습니다. 다시 시도해 주세요.'));
    } finally {
      setBusy(false);
    }
  };

  return <aside className="workspace-toast w-96 max-w-full items-start" aria-label="커뮤니티 공지" data-testid="community-announcement-banner">
    <div className="min-w-0 flex-1">
      <p className="font-semibold" role="status">공지 · {communityDeviceLabel(notice.from)}{pending.length > 1 ? ` · 미확인 ${pending.length}건` : ''}</p>
      <p className="mt-1 max-h-48 overflow-y-auto whitespace-pre-wrap break-words">{notice.text}</p>
      {error && <p role="alert">{error}</p>}
      <div className="mt-2 flex gap-3">
        <button type="button" onClick={onOpen} className="underline">전체방 열기</button>
        <button type="button" onClick={() => void confirm()} disabled={busy} className="underline" data-testid="community-announcement-confirm">확인</button>
      </div>
    </div>
  </aside>;
}
