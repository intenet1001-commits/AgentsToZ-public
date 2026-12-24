import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { firstWindowsRunnableWhereResult, isWindowsRunnablePath } from '../src/windowsAgentExecutable';

const apiSource = readFileSync(new URL('../api-server.ts', import.meta.url), 'utf8');

// 2호 실측(2026-11-13): `where supabase` lists npm's extensionless POSIX script
// first, so the Workroom's project CLI preparation refused every start.
const NPM_WHERE = 'C:\\Users\\inten\\AppData\\Roaming\\npm\\supabase\r\nC:\\Users\\inten\\AppData\\Roaming\\npm\\supabase.cmd\r\n';

describe('Windows `where` resolution keeps only runnable files', () => {
  test('skips the extensionless npm script and returns its .cmd', () => {
    expect(firstWindowsRunnableWhereResult(NPM_WHERE)).toBe('C:\\Users\\inten\\AppData\\Roaming\\npm\\supabase.cmd');
  });

  test('keeps PATH order among runnable results', () => {
    expect(firstWindowsRunnableWhereResult('C:\\Program Files\\GitHub CLI\\gh.exe\nC:\\tools\\gh.cmd\n'))
      .toBe('C:\\Program Files\\GitHub CLI\\gh.exe');
  });

  test('returns nothing when no line is runnable', () => {
    expect(firstWindowsRunnableWhereResult('C:\\Users\\a\\AppData\\Roaming\\npm\\gws\r\nC:\\x\\gws.ps1\r\n')).toBeNull();
    expect(firstWindowsRunnableWhereResult('')).toBeNull();
    expect(firstWindowsRunnableWhereResult('INFO: Could not find files for the given pattern(s).')).toBeNull();
  });

  test('recognizes runnable extensions without regard to case', () => {
    for (const path of ['C:\\a\\x.EXE', 'C:\\a\\x.Cmd', 'C:\\a\\x.bat', 'C:\\a\\x.com']) expect(isWindowsRunnablePath(path)).toBe(true);
    for (const path of ['C:\\a\\x', 'C:\\a\\x.ps1', 'C:\\a\\x.js', 'C:\\a\\x.sh']) expect(isWindowsRunnablePath(path)).toBe(false);
  });

  test('the shared resolver uses it for `where` output and direct candidates', () => {
    const start = apiSource.indexOf('function resolveLocalExecutable(');
    const body = apiSource.slice(start, apiSource.indexOf('\n}\n', start));
    expect(body).toContain('IS_WIN ? firstWindowsRunnableWhereResult(result.stdout.toString())');
    expect(body).toContain('(!IS_WIN || isWindowsRunnablePath(candidate))');
  });

  test('the memory provider takes the real claude.exe on Windows, never npm claude.cmd', () => {
    const start = apiSource.indexOf('providerHost:id=>(');
    const host = apiSource.slice(start, apiSource.indexOf('acquireApp:', start));
    expect(host).toContain("if(IS_WIN){const bin=resolveAgentBin('claude');return isAbsolute(bin)&&bin.toLowerCase().endsWith('.exe')?bin:null;}");
  });
});
