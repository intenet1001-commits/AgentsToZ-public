import {readSync} from 'node:fs';
import {basename, join} from 'node:path';
import {parseChatGptThreadTitles} from './contextSessionMetadata';
import {withLocalRegularFile} from './localMetadataFile';

/** The desktop app records that name a team member's conversation (see src/teamDesktopEffort.ts). Server-only: `bun:ffi`. */

const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const HEADER_LIMIT = 64 * 1024, INDEX_LIMIT = 4 * 1024 * 1024, WINDOW = 256 * 1024;
function readRange(fd: number, offset: number, length: number): Buffer | null {
  const bytes = Buffer.alloc(length);
  for (let n = 0; n < length;) { const read = readSync(fd, bytes, n, length - n, offset + n); if (!read) return null; n += read; }
  return bytes;
}
const json = (line: string): any => { try { return JSON.parse(line); } catch { return null; } };

/** The Codex app thread whose rollout was started in `cwd`, by its title in the session index; null unless exactly one. */
export function codexDesktopConversationForCwd(codexHome: string, rollouts: readonly string[], cwd: string): string | null {
  const ids = new Set<string>();
  for (const path of rollouts.slice(0, 256)) {
    const meta = withLocalRegularFile(path, (fd, stat) => {
      const head = readRange(fd, 0, Math.min(stat.size, HEADER_LIMIT));
      const end = head ? head.indexOf(10) : -1;
      return end < 0 ? null : json(head!.subarray(0, end).toString('utf8'));
    });
    const payload = meta?.type === 'session_meta' ? meta.payload : null;
    if (payload?.originator === 'Codex Desktop' && payload.cwd === cwd && typeof payload.id === 'string' && UUID.test(payload.id)
      && basename(path).endsWith(`-${payload.id}.jsonl`)) ids.add(payload.id);
  }
  if (ids.size !== 1) return null;
  const index = withLocalRegularFile(join(codexHome, 'session_index.jsonl'), (fd, stat) =>
    stat.size <= INDEX_LIMIT ? readRange(fd, 0, stat.size)?.toString('utf8') ?? null : null);
  if (!index || !index.endsWith('\n')) return null;
  const title = parseChatGptThreadTitles(index).get([...ids][0]!);
  return typeof title === 'string' && title.trim() && title.length <= 300 ? title : null;
}

/** The Claude app conversation (Claude Code desktop transcript) working in `cwd`, by its title; null unless exactly one. */
export function claudeDesktopConversationForCwd(transcripts: readonly string[], cwd: string): string | null {
  const titles: string[] = [];
  for (const path of transcripts.slice(0, 64)) {
    const id = basename(path, '.jsonl');
    if (!UUID.test(id)) continue;
    const title = withLocalRegularFile(path, (fd, stat) => {
      const start = Math.max(0, stat.size - WINDOW), bytes = readRange(fd, start, stat.size - start);
      if (!bytes) return null;
      const lines = bytes.toString('utf8').split('\n'); lines.pop(); if (start) lines.shift();
      let here = false, name: string | null = null;
      for (const line of lines) {
        if (!/"(?:custom-title|user|assistant)"/.test(line)) continue;
        const row = json(line);
        if (row?.sessionId !== id) continue;
        if (row.type === 'custom-title' && typeof row.customTitle === 'string') name = row.customTitle;
        else if (row.entrypoint === 'claude-desktop' && row.isSidechain === false && row.cwd === cwd) here = true;
      }
      return here ? name : null;
    });
    if (title) titles.push(title);
  }
  return titles.length === 1 && titles[0]!.trim() && titles[0]!.length <= 300 ? titles[0]! : null;
}
