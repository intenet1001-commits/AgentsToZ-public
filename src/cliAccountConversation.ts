import {existsSync, lstatSync, mkdirSync, readlinkSync, realpathSync, renameSync, symlinkSync} from 'node:fs';
import {dirname, isAbsolute, join, relative, sep} from 'node:path';
import {homedir} from 'node:os';
import {claudeProjectSlugCandidates} from './sessionTranscript';
import {codexRolloutPathById} from './aiTerminalResume';

/**
 * 「이 세션을 다른 계정으로」 (2026-11-08): a conversation continues under another CLI account.
 *
 * Each account keeps its conversations under its own folder (Claude `projects/`, Codex `sessions/`), so
 * `--resume` / `resume` in the new account would not find it. The new account's folder gets a **link** to the
 * one transcript file, at the path that CLI looks under. Measured with Claude Code 2.1.319 and Codex 0.167.0
 * against a local fake model server: both resumed the full history through the link and appended to the
 * original file, and the link stayed a link.
 *
 * A link, not a copy: the conversation stays one file. A copy would be a second source for 「내가 한 말」 and the
 * memory observers (their event IDs are file and line), so every earlier request would be captured twice. Those
 * collectors skip symlinked entries, so the original is read once, where it always was.
 */
export interface CliConversationRoots {home?: string; codexHome?: string; claudeConfigDir?: string}
export type CliConversationCarry = 'linked' | 'present' | 'missing';

const claudeRoot = (r: CliConversationRoots) => r.claudeConfigDir || join(r.home || homedir(), '.claude');
const codexRoot = (r: CliConversationRoots) => r.codexHome || join(r.home || homedir(), '.codex');
const inside = (root: string, path: string) => { const rel = relative(root, path); return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel); };
const real = (path: string) => { try { return realpathSync(path); } catch { return null; } };

/** Places `fromFile` at `toFile` as a link to the real transcript. An unrelated file already there is set aside, never removed. */
function linkInto(fromFile: string, fromRoot: string, toFile: string, toRoot: string, now: () => number): CliConversationCarry {
  const source = real(fromFile), rootReal = real(fromRoot);
  if (!source || !rootReal) return 'missing';
  // The transcript is the CLI's own file: a regular file, reached from its account root (possibly through an earlier link).
  const info = lstatSync(source);
  if (!info.isFile()) throw new Error('이어 갈 대화 파일을 확인하지 못했습니다.');
  if (!inside(rootReal, source) && !lstatSync(fromFile).isSymbolicLink()) throw new Error('이어 갈 대화 파일의 위치를 확인하지 못했습니다.');
  if (!isAbsolute(toFile) || !inside(toRoot, toFile)) throw new Error('새 계정의 대화 위치를 확인하지 못했습니다.');
  let existing: ReturnType<typeof lstatSync> | null = null;
  try { existing = lstatSync(toFile); } catch { existing = null; }
  if (existing) {
    if (real(toFile) === source) return 'present';
    // An older copy or another link: kept beside it under a name neither CLI lists.
    renameSync(toFile, `${toFile}.replaced-${now()}`);
  }
  mkdirSync(dirname(toFile), {recursive: true, mode: 0o700});
  symlinkSync(source, toFile);
  if (readlinkSync(toFile) !== source) throw new Error('새 계정에 대화를 연결하지 못했습니다.');
  return 'linked';
}

/**
 * Makes `conversationId` resumable under the `to` account. Call it while the old CLI may still run (the link
 * names the same file, so its last writes are not lost) and before closing it: a failure leaves the session open.
 */
export function carryCliConversation(input: {agent: 'claude' | 'codex'; conversationId: string; cwd: string; from: CliConversationRoots; to: CliConversationRoots; now?: () => number}): CliConversationCarry {
  const now = input.now ?? Date.now;
  if (input.agent === 'claude') {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.conversationId)) return 'missing';
    const fromRoot = join(claudeRoot(input.from), 'projects'), toRoot = join(claudeRoot(input.to), 'projects');
    for (const slug of claudeProjectSlugCandidates(input.cwd)) {
      const fromFile = join(fromRoot, slug, `${input.conversationId}.jsonl`);
      if (!existsSync(fromFile)) continue;
      return linkInto(fromFile, fromRoot, join(toRoot, slug, `${input.conversationId}.jsonl`), toRoot, now);
    }
    return 'missing';
  }
  const fromSessions = join(codexRoot(input.from), 'sessions'), toSessions = join(codexRoot(input.to), 'sessions');
  const fromFile = codexRolloutPathById(codexRoot(input.from), input.conversationId);
  if (!fromFile) return 'missing';
  const rel = relative(fromSessions, fromFile);
  if (!rel || rel.startsWith('..') || isAbsolute(rel) || rel.split(sep).length !== 4) throw new Error('이어 갈 Codex 대화 위치를 확인하지 못했습니다.');
  return linkInto(fromFile, fromSessions, join(toSessions, rel), toSessions, now);
}

/** The account roots a terminal environment points its CLI at (unset: that CLI's default under HOME). */
export function cliConversationRoots(env: Record<string, string | undefined>): CliConversationRoots {
  return {home: env.HOME || homedir(), ...(env.CODEX_HOME ? {codexHome: env.CODEX_HOME} : {}), ...(env.CLAUDE_CONFIG_DIR ? {claudeConfigDir: env.CLAUDE_CONFIG_DIR} : {})};
}
