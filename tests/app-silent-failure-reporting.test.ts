import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const appSource = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');

/**
 * 두 결함 모두 「요청이 실패했는데 성공한 것처럼 지나간다」는 같은 모양이다.
 * App.tsx는 통째로 렌더할 수 없어, 이 저장소의 다른 App 검사처럼 원문으로 확인한다.
 */
describe('git 활동 조회 — 실패는 끝난 것이 아니다', () => {
  const block = (() => {
    const start = appSource.indexOf('const gitActivityFetchedRef = useRef');
    const end = appSource.indexOf('const lastActivityFor = (id: string)', start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    return appSource.slice(start, end);
  })();

  test('HTTP 오류 응답을 성공으로 읽지 않는다', () => {
    // 403/500의 {error} 본문을 그대로 읽으면 아무것도 저장되지 않은 채 「조회 끝」이 된다.
    expect(block).toContain('if (!r.ok) throw new Error(');
    expect(block).not.toContain('.then(r => r.json())');
  });

  test('실패를 삼키고 끝내지 않는다', () => {
    expect(block).not.toContain('.catch(() => {});');
    expect(block).toContain('targets.forEach(t => gitActivityFailedRef.current.add(t.portId));');
  });

  test('실패한 요청의 id만 다시 풀어 준다', () => {
    // 전체를 비우면 이미 받은 다른 요청의 id까지 다시 묻는다.
    expect(block).toContain('for (const id of gitActivityFailedRef.current) gitActivityFetchedRef.current.delete(id);');
    expect(block).not.toContain('gitActivityFetchedRef.current.clear()');
    expect(block).not.toContain('gitActivityFetchedRef.current = new Set');
  });

  test('id는 타이머가 울릴 때에만 풀린다 — ports가 바뀔 때마다 다시 묻지 않는다', () => {
    const timerAt = block.indexOf('retry.timer = setTimeout(');
    const releaseAt = block.indexOf('gitActivityFetchedRef.current.delete(id)');
    expect(timerAt).toBeGreaterThan(0);
    expect(releaseAt).toBeGreaterThan(timerAt);
    // 풀어 주는 곳은 타이머 안 한 곳뿐이다.
    expect(block.match(/gitActivityFetchedRef\.current\.delete\(/g)).toHaveLength(1);
  });

  test('재시도는 횟수가 정해져 있고 겹치지 않는다', () => {
    // 계속 거절하는 사이드카(설치 앱이 떠 있는 dev 페이지의 403)를 끝없이 두드리면 안 된다.
    expect(block).toContain('const GIT_ACTIVITY_MAX_RETRIES = 5;');
    expect(block).toContain('if (retry.timer !== null || retry.attempts >= GIT_ACTIVITY_MAX_RETRIES) return;');
    expect(block).toContain('retry.attempts += 1;');
  });

  test('타이머는 정리 때 지운다', () => {
    expect(block).toContain('if (retry.timer !== null) clearTimeout(retry.timer);');
  });

  test('재시도 신호는 이 effect만 다시 돌린다', () => {
    expect(block).toContain('}, [ports, gitActivityRetry]);');
    expect(appSource.match(/gitActivityRetry\]/g)).toHaveLength(1);
    expect(appSource.match(/gitActivityRetry,/g)).toHaveLength(1); // useState 선언 한 곳
  });
});

describe('프로젝트 정리 — 서버가 거절한 장기기억 보관도 알린다', () => {
  const archiveBlock = (() => {
    const start = appSource.indexOf('const cleanupProject = async');
    const end = appSource.indexOf('revokeWhatISaidSharingBeforeRemoval(item)', start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    return appSource.slice(start, end);
  })();

  test('fetch가 성공해도 res.ok가 아니면 실패 토스트를 띄운다', () => {
    const okAt = archiveBlock.indexOf('if (res.ok && data.archived)');
    const refusedAt = archiveBlock.indexOf('else if (!res.ok) {');
    const catchAt = archiveBlock.indexOf('} catch {');
    expect(okAt).toBeGreaterThan(0);
    expect(refusedAt).toBeGreaterThan(okAt);
    expect(catchAt).toBeGreaterThan(refusedAt);
    // 거절 갈래와 네트워크 오류 갈래, 두 곳에서 알린다.
    expect(archiveBlock.match(/장기기억 보관 실패 — 삭제는 계속합니다/g)).toHaveLength(2);
  });

  test('기억이 없던 프로젝트(200 · archived:false)는 조용하다', () => {
    // 조건이 res.ok가 아닌 경우로만 좁혀져 있어야 한다.
    expect(archiveBlock).not.toContain('else if (!data.archived)');
    expect(archiveBlock).not.toMatch(/\n\s*else \{/);
  });

  test('보관 실패가 삭제를 막지 않는다', () => {
    // 문서화된 순서: 보관 실패는 삭제를 막지 않는다. 이 구간에 return이 생기면 정리가 멈춘다.
    expect(archiveBlock).not.toMatch(/\breturn\b/);
  });

  test('서버 오류 문구는 짧게 잘라 붙인다', () => {
    expect(archiveBlock).toContain("typeof data.error === 'string' ? data.error.trim().slice(0, 80) : ''");
  });
});
