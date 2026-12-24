import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

// Found on the iPhone 13 (dev app 4182): VoiceOver read every project's 「작업」 as the same bare word,
// so a person could not tell which project a 작업 button belonged to.
test('each phone project row names its project on the 작업 button', () => {
  const source = readFileSync(new URL('../src/portal-main.tsx', import.meta.url), 'utf8');
  const work = source.match(/<button[^>]*data-testid="portal-project-row-work"[^>]*>/);
  expect(work?.[0]).toContain('aria-label={`${p.name} 작업');
  // No unnamed 작업 button may come back beside it.
  expect(source).not.toContain('className="portal-mini-button" onClick={()=>onRemoteWork({name:p.name,deviceId})}>작업</button>');
});

// Found on the iPhone 13 (TestFlight 4741): a project with no port drew its second line as 「· 프로젝트」, a separator
// with nothing before it.
test('a phone project row only puts the dot between a port and a category', () => {
  const source = readFileSync(new URL('../src/portal-main.tsx', import.meta.url), 'utf8');
  const category = source.match(/<span[^>]*data-testid="portal-project-row-category"[^>]*>[^\n]*<\/span>/);
  expect(category?.[0]).toContain("{p.port ? '· ' : ''}{p.category}");
  expect(source).not.toContain('<span className="text-zinc-500">· {p.category}</span>');
});

// Found on the iPhone 13 (TestFlight 4741): the GitHub/배포 link's pencil was a 19pt target touching the link.
test('the phone project row link pencil is a real tap target that names its project', () => {
  const source = readFileSync(new URL('../src/portal-main.tsx', import.meta.url), 'utf8');
  const start = source.indexOf('data-testid="portal-project-link-edit"');
  expect(start).toBeGreaterThan(0);
  const tag = source.slice(source.lastIndexOf('<button', start), source.indexOf('</button>', start));
  expect(tag).toContain('min-h-9 min-w-9');
  expect(tag).toContain('aria-label={`${p.name} ${label} 수정`}');
});
