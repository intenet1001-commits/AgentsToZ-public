import { createHash } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { hermesCompactionEvidence, observeHermesTurn, readHermesTurn, type HermesTurn } from './hermesMemoryEvidence';
import type { AutomaticMemoryTarget } from './memorySaveAutomaticHost';
import type { MemorySaveSource } from './memorySaveContract';
import type { MemoryInputSource } from './memorySaveInputMaterializer';
import type { MemorySaveStore } from './memorySaveStore';

const sha = (value: Uint8Array) => createHash('sha256').update(value).digest('hex');
const TURN_ID = /^hermes_([a-f0-9]{32})_([a-f0-9]{32})$/;

export class HermesMemoryBridge {
  constructor(private deps: {
    databasePaths: () => readonly string[];
    saves: Pick<MemorySaveStore, 'observe'>;
    now?: () => number;
  }) {}

  private unique(read: (path: string) => HermesTurn | null): HermesTurn | null {
    let result: HermesTurn | null = null;
    for (const path of [...new Set(this.deps.databasePaths())].slice(0, 32)) {
      const found = read(path);
      if (!found) continue;
      if (result) {
        result.bytes.fill(0);
        found.bytes.fill(0);
        return null;
      }
      result = found;
    }
    return result;
  }

  async observe(target: AutomaticMemoryTarget, instanceId: string, sessionId: string, enabled: () => boolean, enabledAt=0,
    onObserved?:(source:MemorySaveSource)=>void): Promise<boolean> {
    if (!enabled() || !await target.validate()) return false;
    const now = (this.deps.now ?? Date.now)();
    const cwd=realpathSync(target.cwd);
    const turn = this.unique(path => observeHermesTurn(path, cwd, sessionId, now));
    if (!turn) return false;
    try {
      if (turn.completedAt<=enabledAt || !await target.validate() || !enabled()) return false;
      const source:MemorySaveSource={
        agent: 'hermes', instanceId, memoryId: target.memoryId, policyEpoch: 1, sessionId,
        turnId: `hermes_${turn.first}_${turn.last}`, startByte: 0, endByte: turn.bytes.length,
        sourceDigest: sha(turn.bytes), completedAt: turn.completedAt, coverageKind: 'complete-turn',
      };
      this.deps.saves.observe(source);
      onObserved?.(source);
      return true;
    } finally { turn.bytes.fill(0); }
  }

  compaction(source:MemorySaveSource,cwd:string){
    const turn=TURN_ID.exec(source.turnId);
    if(source.agent!=='hermes'||!turn)return null;
    const now=this.deps.now??Date.now;
    const matches=[...new Set(this.deps.databasePaths())].slice(0,32).flatMap(path=>{
      const evidence=hermesCompactionEvidence(path,cwd,source.sessionId,{
        first:turn[1]!,last:turn[2]!,completedAt:source.completedAt,digest:source.sourceDigest,
      },now);
      return evidence?[evidence]:[];
    });
    return matches.length===1?matches[0]!:null;
  }

  source(target: AutomaticMemoryTarget, instanceId: string, source: MemorySaveSource): MemoryInputSource {
    const turn = TURN_ID.exec(source.turnId);
    if (source.agent !== 'hermes' || source.instanceId !== instanceId || source.memoryId !== target.memoryId || !turn) {
      throw Error('Hermes 기억 원본을 확인하세요.');
    }
    const [, first, last] = turn;
    return {
      source, path: target.cwd, transcriptRoot: target.cwd,
      binding: {agent: 'hermes', instanceId, sessionId: source.sessionId, cwd: target.cwd, memoryId: source.memoryId, policyEpoch: source.policyEpoch},
      readHermes: async () => {
        if (!await target.validate()) throw Error('Hermes 기억 대상이 변경되었습니다.');
        const cwd=realpathSync(target.cwd);
        const original = this.unique(path => readHermesTurn(path, cwd, source.sessionId, first!, last!));
        if (!original || original.completedAt !== source.completedAt || !await target.validate()) {
          original?.bytes.fill(0);
          throw Error('Hermes 기억 원본을 확인하지 못했습니다.');
        }
        return original.bytes;
      },
    };
  }
}
