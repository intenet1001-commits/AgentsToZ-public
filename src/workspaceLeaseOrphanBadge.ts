import { useEffect, useRef, useState } from 'react';
import { isTauri } from './lib/env';

/**
 * The toolbar's 「잠금 복구」 button says when there is something to recover (2026-11-06). 3호's Agent Runtime stayed off
 * for six weeks behind a lock left by a process that died on 2026-09-22: the recovery row existed, but the button looked
 * the same with or without a lock, and the refusal text only appeared when someone tried to use the runtime.
 *
 * Display only. Reading the list never recovers anything; recovery stays the person's confirmed choice in the dialog.
 * The list endpoint reads lock files and `.git` markers without spawning git, so an occasional read is cheap.
 */
export interface OrphanLockBadge { count: number; agentRuntime: boolean; label: string; title: string }

const BASE_TITLE = '작업공간 잠금 복구 — 종료된 프로세스가 남긴 잠금 확인·복구';

export function orphanLockBadge(orphans: readonly { kind?: unknown }[] | null): OrphanLockBadge {
  const count = orphans?.length ?? 0;
  const agentRuntime = !!orphans?.some(orphan => orphan.kind === 'agent-runtime');
  if (!count) return { count: 0, agentRuntime: false, label: '작업공간 잠금 복구', title: BASE_TITLE };
  return {
    count,
    agentRuntime,
    label: `작업공간 잠금 복구 — 복구할 잠금 ${count}개`,
    title: agentRuntime
      ? `복구할 잠금 ${count}개 — 에이전트 런타임이 꺼져 있습니다. 관련 작업이 끝났는지 확인한 뒤 복구하고 AgentsToZ를 다시 여세요.`
      : `복구할 잠금 ${count}개 — 종료된 프로세스가 남긴 잠금입니다. 관련 작업이 끝났는지 확인한 뒤 복구하세요.`,
  };
}

export const ORPHAN_LOCK_REFRESH_MS = 10 * 60_000;

/** Reads at start, every 10 minutes and when the recovery dialog closes. A failed read keeps the last answer. */
export function useOrphanLockBadge(dialogOpen: boolean, fetcher: (url: string) => Promise<Response> = url => fetch(url)): OrphanLockBadge {
  const [orphans, setOrphans] = useState<readonly { kind?: unknown }[] | null>(null);
  const wasOpen = useRef(dialogOpen), pending = useRef(false), alive = useRef(true);
  const read = useRef(async () => {
    if (pending.current) return;
    pending.current = true;
    try {
      const response = await fetcher(`${isTauri() ? 'http://localhost:3001' : ''}/api/workspace-leases/orphans`);
      if (!response.ok) return;
      const payload = await response.json() as { orphans?: unknown };
      if (alive.current && Array.isArray(payload.orphans)) setOrphans(payload.orphans.filter(o => !!o && typeof o === 'object'));
    } catch { /* keep the last answer; the dialog itself reports read failures */ }
    finally { pending.current = false; }
  });
  useEffect(() => {
    alive.current = true;
    void read.current();
    const timer = setInterval(() => void read.current(), ORPHAN_LOCK_REFRESH_MS);
    return () => { alive.current = false; clearInterval(timer); };
  }, []);
  useEffect(() => {
    if (wasOpen.current && !dialogOpen) void read.current();
    wasOpen.current = dialogOpen;
  }, [dialogOpen]);
  return orphanLockBadge(orphans);
}
