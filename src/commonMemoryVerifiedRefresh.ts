import type { CommonMemorySourceEntry } from './commonMemory';
import { readCommonTopicEvidence, withCommonTopicEvidence } from './commonMemoryTopicEvidence';
import type { MetaCommonMemory } from './metaCommonMemoryContract';
import { contentVersionHash, isContestedProjectMemorySection } from './projectMemoryRecall';

type Entry = MetaCommonMemory['entries'][number];
type Evidence = NonNullable<ReturnType<typeof readCommonTopicEvidence>['evidence']>;
const key = ({ memoryId, entryId }: Pick<CommonMemorySourceEntry, 'memoryId' | 'entryId'>) =>
  JSON.stringify([memoryId, entryId]);

/** Only an established verbatim mirror can follow a content change. A curated summary keeps its own meaning. */
export function verifiedCommonMemoryMirrors(memory: MetaCommonMemory) {
  if (memory.archived) return [];
  const excluded = new Set(memory.members.filter(member => member.mode === 'exclude').map(member => member.memoryId));
  const decoded = memory.entries.map(entry => {
    try {
      return { entry, ...readCommonTopicEvidence(entry.body) };
    } catch {
      return { entry, body: entry.body, evidence: null };
    }
  });
  const pending = decoded.filter(item => item.entry.state === 'candidate');
  return decoded.flatMap(({ entry, body, evidence }) => {
    if (entry.state !== 'active' || !evidence || pending.some(item =>
      item.entry.title === entry.title || item.evidence?.supersedes?.entryId === entry.id)) return [];
    if (new Set(evidence.sources.map(ref => ref.memoryId)).size < 2) return [];
    const hash = contentVersionHash(body);
    if (evidence.sources.some(ref => ref.title !== entry.title || ref.contentHash !== hash || excluded.has(ref.memoryId))) return [];
    return [{ entry, evidence }];
  });
}

export function verifiedCommonMemoryChanges(
  mirrors: Array<{ entry: Entry; evidence: Evidence }>,
  entries: CommonMemorySourceEntry[],
  now: string,
) {
  // Duplicate IDs are ambiguous even within a single source document.
  const byKey = new Map<string, CommonMemorySourceEntry | null>();
  for (const entry of entries) {
    const id = key(entry);
    byKey.set(id, byKey.has(id) ? null : entry);
  }
  return mirrors.flatMap(({ entry, evidence }) => {
    const resolved = evidence.sources.map(ref => byKey.get(key(ref)));
    const first = resolved[0];
    if (!first || !first.excerpt || first.excerpt !== first.excerpt.trim()) return [];
    const same = resolved.every(item => item && item.title === entry.title
      && item.excerpt === first.excerpt && item.contentHash === first.contentHash
      && !isContestedProjectMemorySection(item.section));
    if (!same || resolved.every((item, index) => item!.revisionId === evidence.sources[index]!.revisionId)) return [];
    const sources = evidence.sources.map((ref, index) => ({
      ...ref, revisionId: resolved[index]!.revisionId, contentHash: resolved[index]!.contentHash,
    }));
    try {
      return [{ entry: { ...entry, body: withCommonTopicEvidence(first.excerpt, { ...evidence, sources }), updatedAt: now }, sources }];
    } catch {
      // Keep the active text when the new exact body cannot be represented within the existing evidence contract.
      return [];
    }
  });
}
