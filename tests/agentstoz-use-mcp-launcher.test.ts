import {describe, expect, test} from 'bun:test';
import {chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {
  AGENTSTOZ_USE_MCP_LAUNCHER_WAIT_STEPS,
  agentsToZUseMcpCommandNeedsUpgrade,
  agentsToZUseMcpLauncherPath,
  agentsToZUseMcpLauncherScript,
  isAgentsToZUseMcpCommand,
} from '../src/agentsToZUseMcpLauncher';

const BUNDLED = '/Applications/AgentsToZ_byCS.app/Contents/Resources/resources/agentstoz-use-mcp';

describe('MCP 명령은 앱 교체를 견뎌야 한다 (2026-10-06)', () => {
  // 실측: Codex 세션이 13:33에 「해당 도구를 사용할 수 없다」고 했고, 그때 설치된 앱 바이너리의
  // mtime 이 13:34였다 — 앱을 통째로 지웠다 복사하는 창에 걸린 세션은 서버를 아예 못 띄운다.
  test('설정에는 홈 아래 고정 경로를 적는다', () => {
    expect(agentsToZUseMcpLauncherPath('/Users/x', 'darwin')).toBe('/Users/x/.agentstoz/bin/agentstoz-use-mcp');
    expect(agentsToZUseMcpLauncherPath('/Users/x', 'win32')).toBe('/Users/x/.agentstoz/bin/agentstoz-use-mcp.cmd');
  });

  test('우리가 적은 옛 모양은 조용히 올리고, 남의 연결은 건드리지 않는다', () => {
    const launcher = agentsToZUseMcpLauncherPath('/Users/x', 'darwin');
    expect(isAgentsToZUseMcpCommand(BUNDLED, launcher, BUNDLED)).toBe(true);
    expect(agentsToZUseMcpCommandNeedsUpgrade(BUNDLED, launcher, BUNDLED)).toBe(true);
    // 설치 위치가 달라도 우리 것이다(사용자가 앱을 다른 곳에 두었을 수 있다).
    expect(agentsToZUseMcpCommandNeedsUpgrade('/Users/x/Apps/AgentsToZ_byCS.app/Contents/Resources/resources/agentstoz-use-mcp', launcher, BUNDLED)).toBe(true);
    // 이미 런처면 그대로 둔다.
    expect(agentsToZUseMcpCommandNeedsUpgrade(launcher, launcher, BUNDLED)).toBe(false);
    // 남의 명령은 우리 것이 아니다 — 충돌로 보고해야 한다.
    expect(isAgentsToZUseMcpCommand('npx', launcher, BUNDLED)).toBe(false);
    expect(isAgentsToZUseMcpCommand('/usr/local/bin/some-other-mcp', launcher, BUNDLED)).toBe(false);
    expect(isAgentsToZUseMcpCommand(undefined, launcher, BUNDLED)).toBe(false);
  });

  test('런처는 진짜 바이너리를 실행하고 인자와 종료 코드를 그대로 넘긴다', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mcp-launcher-'));
    const bundled = join(root, 'real-mcp');
    writeFileSync(bundled, '#!/bin/sh\necho "args:$*"\nexit 7\n');
    chmodSync(bundled, 0o755);
    const launcher = join(root, 'launcher');
    writeFileSync(launcher, agentsToZUseMcpLauncherScript({bundled}), {mode: 0o755});
    chmodSync(launcher, 0o755);
    const result = Bun.spawnSync([launcher, '--flag', 'value']);
    expect(result.stdout.toString().trim()).toBe('args:--flag value');
    expect(result.exitCode).toBe(7);
  });

  test.skipIf(process.platform==='win32')('reports an inaccessible cwd before invoking the compiled process', () => {
    const root=mkdtempSync(join(tmpdir(),'mcp-launcher-cwd-'));
    try {
      const cwd=join(root,'project'), bundled=join(root,'real-mcp'), launcher=join(root,'launcher');
      mkdirSync(cwd);
      writeFileSync(bundled,'#!/bin/sh\necho unexpected-execution\n',{mode:0o755});
      writeFileSync(launcher,agentsToZUseMcpLauncherScript({bundled}),{mode:0o755});
      const result=Bun.spawnSync(['/bin/sh','-c','rmdir "$1" && exec "$2"','launcher-test',cwd,launcher],{cwd});
      expect(result.exitCode).toBe(1);
      expect(result.stdout.toString()).toBe('');
      expect(result.stderr.toString()).toContain('Cannot access the current folder');
    } finally {
      rmSync(root,{recursive:true,force:true});
    }
  });

  test.skipIf(process.platform === 'win32')('an inaccessible cwd is reported while the app binary is absent or being replaced', () => {
    const root = mkdtempSync(join(tmpdir(), 'mcp-launcher-replacement-cwd-'));
    try {
      const cwd = join(root, 'project');
      const bundled = join(root, 'replacing-mcp');
      const launcher = join(root, 'launcher');
      const sleep = join(root, 'sleep');
      mkdirSync(cwd);
      writeFileSync(launcher, agentsToZUseMcpLauncherScript({bundled}), {mode: 0o755});
      const env = {PATH: `${root}:/usr/bin:/bin`, AGENTSTOZ_USE_MCP_PATH: '', REPLACING_BINARY: bundled, FIXTURE_CWD: cwd};
      writeFileSync(sleep, '#!/bin/sh\necho waited-during-replacement\n', {mode: 0o755});
      const beforeWait = Bun.spawnSync(['/bin/sh', '-c', '/bin/rmdir "$1" && exec "$2"', 'launcher-test', cwd, launcher], {cwd, env});
      expect(beforeWait.exitCode).toBe(1);
      expect(beforeWait.stdout.toString()).toBe('');
      expect(beforeWait.stderr.toString()).toContain('Cannot access the current folder');

      mkdirSync(cwd);
      writeFileSync(sleep, `#!/bin/sh
/bin/rmdir "$FIXTURE_CWD"
printf '#!/bin/sh\necho unexpected-execution\n' > "$REPLACING_BINARY"
/bin/chmod +x "$REPLACING_BINARY"
`, {mode: 0o755});
      const duringWait = Bun.spawnSync([launcher], {cwd, env});
      expect(duringWait.exitCode).toBe(1);
      expect(duringWait.stdout.toString()).toBe('');
      expect(duringWait.stderr.toString()).toContain('Cannot access the current folder');
    } finally {
      rmSync(root, {recursive: true, force: true});
    }
  });

  test('앱이 교체되는 동안에는 기다렸다가 실행한다', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mcp-launcher-wait-'));
    const bundled = join(root, 'appears-later');
    const launcher = join(root, 'launcher');
    writeFileSync(launcher, agentsToZUseMcpLauncherScript({bundled}), {mode: 0o755});
    chmodSync(launcher, 0o755);
    const child = Bun.spawn([launcher], {stdout: 'pipe'});
    // 설치가 끝나 바이너리가 생기는 상황.
    await Bun.sleep(900);
    writeFileSync(bundled, '#!/bin/sh\necho ready\n');
    chmodSync(bundled, 0o755);
    const text = await new Response(child.stdout).text();
    expect(await child.exited).toBe(0);
    expect(text.trim()).toBe('ready');
  }, 30_000);

  test('개발 소스로 떨어질 수 있지만, 영원히 매달리지는 않는다', () => {
    const root = mkdtempSync(join(tmpdir(), 'mcp-launcher-dev-'));
    const dev = join(root, 'dev-mcp');
    writeFileSync(dev, '#!/bin/sh\necho dev\n');
    chmodSync(dev, 0o755);
    const script = agentsToZUseMcpLauncherScript({bundled: join(root, 'missing'), dev});
    expect(script).toContain(String(AGENTSTOZ_USE_MCP_LAUNCHER_WAIT_STEPS));
    expect(script).toContain('AGENTSTOZ_USE_MCP_PATH');
    expect(script).toContain('exec "$BIN" "$@"');
  });

  test('경로에 작은따옴표가 있어도 셸이 깨지지 않는다', () => {
    const script = agentsToZUseMcpLauncherScript({bundled: "/Users/x/It's Here/agentstoz-use-mcp"});
    expect(script).toContain(`'/Users/x/It'\\''s Here/agentstoz-use-mcp'`);
  });
});

describe('Windows 경로는 구분자·대소문자가 달라도 우리 것으로 알아본다 (2026-12-06)', () => {
  // 실측: Windows PC의 Claude·agy·Codex 설정이 모두 per-user 설치 경로(백슬래시)를 적고 있었고, 예전
  // 판정은 `/`만 알아서 그 항목을 「남의 연결」(CONTROL_CONNECTION_CONFLICT)로 보고했다.
  const PER_MACHINE = 'C:\\Program Files\\AgentsToZ_byCS\\resources\\agentstoz-use-mcp.exe';
  const PER_USER = 'C:\\Users\\u\\AppData\\Local\\AgentsToZ_byCS\\resources\\agentstoz-use-mcp.exe';
  // Windows에서는 설정에 적을 명령이 번들 경로 그 자체다(`agentsToZUseMcpConfiguredCommand`).
  const launcher = PER_MACHINE;
  const bundled = PER_MACHINE;

  test('per-user 설치 경로(백슬래시)는 우리 것이고 올릴 것이다', () => {
    expect(isAgentsToZUseMcpCommand(PER_USER, launcher, bundled)).toBe(true);
    expect(agentsToZUseMcpCommandNeedsUpgrade(PER_USER, launcher, bundled)).toBe(true);
  });

  test('perMachine 설치 경로도 우리 것이다 — 기대값이 per-user여도', () => {
    expect(isAgentsToZUseMcpCommand(PER_MACHINE, PER_USER, PER_USER)).toBe(true);
    expect(agentsToZUseMcpCommandNeedsUpgrade(PER_MACHINE, PER_USER, PER_USER)).toBe(true);
    expect(isAgentsToZUseMcpCommand('D:\\Apps\\AgentsToZ_byCS\\resources\\agentstoz-use-mcp.exe', launcher, bundled)).toBe(true);
  });

  test('구분자가 섞이거나 대소문자가 달라도 같은 파일이다', () => {
    for (const variant of [
      'C:/Users/u/AppData/Local/AgentsToZ_byCS/resources/agentstoz-use-mcp.exe',
      'C:\\Users\\u/AppData\\Local/AgentsToZ_byCS\\resources/agentstoz-use-mcp.exe',
      'c:\\users\\u\\appdata\\local\\agentstoz_bycs\\resources\\agentstoz-use-mcp.exe',
      'C:\\Users\\u\\AppData\\Local\\AgentsToZ_byCS\\resources\\AGENTSTOZ-USE-MCP.EXE',
      'C:\\Users\\u\\AppData\\Local\\AgentsToZ_byCS\\\\resources\\agentstoz-use-mcp.exe',
    ]) {
      expect(isAgentsToZUseMcpCommand(variant, launcher, bundled)).toBe(true);
      expect(agentsToZUseMcpCommandNeedsUpgrade(variant, launcher, bundled)).toBe(true);
    }
  });

  test('기대값과 대소문자만 다른 경로는 우리 것이지만 한 번 정확한 표기로 다시 적는다', () => {
    const caseOnly = PER_MACHINE.toLowerCase();
    expect(isAgentsToZUseMcpCommand(caseOnly, launcher, bundled)).toBe(true);
    expect(agentsToZUseMcpCommandNeedsUpgrade(caseOnly, launcher, bundled)).toBe(true);
    // 정확히 같으면 고칠 것이 없다(부팅마다 다시 쓰는 루프가 아니다).
    expect(agentsToZUseMcpCommandNeedsUpgrade(PER_MACHINE, launcher, bundled)).toBe(false);
  });

  test('앱이 쓰는 호출 런처와 개발 빌드 산출물도 우리 것이다', () => {
    expect(isAgentsToZUseMcpCommand('C:\\Users\\u\\.agentstoz\\bin\\agentstoz-use-mcp.cmd', launcher, bundled)).toBe(true);
    expect(isAgentsToZUseMcpCommand('C:\\Users\\u\\src\\AgentsToZ_byCS\\src-tauri\\resources\\agentstoz-use-mcp.exe', launcher, bundled)).toBe(true);
    // 기대 런처가 섞인 구분자로 만들어져도(`${home}/.agentstoz/bin/…`) 같은 파일로 본다.
    expect(isAgentsToZUseMcpCommand('C:\\Users\\u\\.agentstoz\\bin\\agentstoz-use-mcp.cmd',
      agentsToZUseMcpLauncherPath('C:\\Users\\u', 'win32'), null)).toBe(true);
  });

  test('비슷하게 생긴 남의 경로는 우리 것이 아니다', () => {
    for (const lookalike of [
      'C:\\tools\\agentstoz-use-mcp.exe',
      'C:\\Users\\u\\Downloads\\AgentsToZ-copy\\agentstoz-use-mcp.exe',
      'C:/Users/u/Downloads/AgentsToZ-copy/agentstoz-use-mcp.exe',
      'C:\\Users\\u\\AppData\\Local\\AgentsToZ_byCS\\agentstoz-use-mcp.exe',
      'C:\\Users\\u\\AppData\\Local\\xAgentsToZ_byCS\\resources\\agentstoz-use-mcp.exe',
      'C:\\Users\\u\\AppData\\Local\\AgentsToZ_byCS\\resources\\agentstoz-use-mcp.exe.bak',
      'C:\\Users\\u\\AppData\\Local\\AgentsToZ_byCS\\resources\\other-mcp.exe',
      'C:\\Users\\u\\bin\\agentstoz-use-mcp.cmd',
      '\\\\server\\share\\AgentsToZ_byCS\\resources\\agentstoz-use-mcp.exe',
      'agentstoz-use-mcp.exe',
      'npx',
    ]) {
      expect(isAgentsToZUseMcpCommand(lookalike, launcher, bundled)).toBe(false);
      expect(agentsToZUseMcpCommandNeedsUpgrade(lookalike, launcher, bundled)).toBe(false);
    }
  });

  test('설치 폴더 이름은 productName이다 — 바꾸면 이 판정도 함께 고쳐야 한다', () => {
    const conf = JSON.parse(readFileSync(join(import.meta.dir, '..', 'src-tauri', 'tauri.conf.json'), 'utf8'));
    expect(conf.productName).toBe('AgentsToZ_byCS');
  });
});
