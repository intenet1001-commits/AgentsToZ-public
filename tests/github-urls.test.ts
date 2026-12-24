import { describe, expect, test } from 'bun:test';
import {
  githubRepositoryUrlFields,
  githubRepositoryUrls,
  githubRepositoryUrlsText,
} from '../src/githubUrls';

describe('GitHub repository URL compatibility', () => {
  test('reads an existing single githubUrl as a one-item collection', () => {
    expect(githubRepositoryUrls({ githubUrl: 'https://github.com/acme/legacy' })).toEqual([
      'https://github.com/acme/legacy',
    ]);
  });

  test('keeps the legacy primary URL first and normalizes/deduplicates added repositories', () => {
    const urls = githubRepositoryUrls({
      githubUrl: 'git@github.com:acme/primary.git',
      githubUrls: [
        'https://github.com/acme/secondary/',
        'https://github.com/acme/primary',
      ],
    });

    expect(urls).toEqual([
      'https://github.com/acme/primary',
      'https://github.com/acme/secondary',
    ]);
    expect(githubRepositoryUrlsText({ githubUrl: urls[0], githubUrls: urls.slice(1) })).toBe([
      'https://github.com/acme/primary',
      'https://github.com/acme/secondary',
    ].join('\n'));
  });

  test('writes multi-line input to both the primary legacy field and the full collection', () => {
    expect(githubRepositoryUrlFields('https://github.com/acme/one\nhttps://github.com/acme/two')).toEqual({
      githubUrl: 'https://github.com/acme/one',
      githubUrls: [
        'https://github.com/acme/one',
        'https://github.com/acme/two',
      ],
    });
  });
});

describe('repairGitHubUrlsShape', () => {
  test('a bare string githubUrls (seen in ports.json) becomes an array the upload check accepts', async () => {
    const { repairGitHubUrlsShape } = await import('../src/githubUrls');
    const { findPortUploadMetadataConflicts } = await import('../src/portUploadConflict');
    const broken = { id: 'p1', githubUrl: 'https://github.com/o/r', githubUrls: 'https://github.com/o/r' as unknown };
    expect(() => findPortUploadMetadataConflicts([broken as never], [])).toThrow('PORT_AUTO_UPLOAD_METADATA_ROW_INVALID');
    const repaired = repairGitHubUrlsShape(broken);
    expect(repaired.githubUrls).toEqual(['https://github.com/o/r']);
    expect(() => findPortUploadMetadataConflicts([repaired as never], [])).not.toThrow();
  });
  test('valid and absent values are returned unchanged', async () => {
    const { repairGitHubUrlsShape } = await import('../src/githubUrls');
    const ok = { githubUrls: ['https://github.com/o/r'] };
    expect(repairGitHubUrlsShape(ok)).toBe(ok);
    const none = { id: 'x' } as { id: string; githubUrls?: unknown };
    expect(repairGitHubUrlsShape(none)).toBe(none);
  });
});
