import {afterAll, beforeAll, describe, expect, test} from 'bun:test';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {acquireWorkspaceLease} from '../src/workspaceLease';

describe.skipIf(process.platform !== 'win32')('native Windows Git authority probe limits', () => {
  let root: string;
  let executable: string;
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'lease-native-probe-'));
    executable = join(root, 'probe.exe');
    const source = join(root, 'probe.cs');
    writeFileSync(source, `using System; using System.IO; using System.Diagnostics; using System.Threading;
class Probe { static int Main(string[] a) {
  if(a.Length!=5 || a[0]!="-C" || a[2]!="rev-parse" || a[3]!="--path-format=absolute" || a[4]!="--git-common-dir") return 71;
  string d=a[1]; File.WriteAllText(Path.Combine(d,"pid"),Process.GetCurrentProcess().Id.ToString());
  string mode=File.ReadAllText(Path.Combine(d,"mode"));
  if(mode=="waitretarget") {
    // All workspace file handles are closed before the external ready signal.
    string control=d+"-control";
    File.WriteAllText(Path.Combine(control,"ready"),"");
    for(int i=0;i<300 && !File.Exists(Path.Combine(control,"continue"));i++) Thread.Sleep(10);
    if(!File.Exists(Path.Combine(control,"continue"))) return 73;
  }
  if(mode=="waitnonrepo") {
    for(int i=0;i<300 && !File.Exists(Path.Combine(d,"continue"));i++) Thread.Sleep(10);
    return 128;
  }
  if(mode=="timeout") { Thread.Sleep(15000); return 0; }
  if(mode=="stdout") { Console.Write(new string('x',131072)); return 0; }
  if(mode=="stderr") { Console.Error.Write(new string('x',131072)); return 0; }
  if(mode=="terminated") { Process.GetCurrentProcess().Kill(); return 0; }
  if(mode=="nonrepo") return 128;
  if(mode=="invalid") { Console.WriteLine("relative/path"); return 0; }
  if(Environment.GetEnvironmentVariable("GIT_DIR")!=null || Environment.GetEnvironmentVariable("GIT_WORK_TREE")!=null
    || Environment.GetEnvironmentVariable("GIT_OPTIONAL_LOCKS")!="0" || Environment.GetEnvironmentVariable("GIT_TERMINAL_PROMPT")!="0"
    || Environment.GetEnvironmentVariable("LC_ALL")!="C") return 72;
  Console.WriteLine(Path.Combine(d,".git")); return 0;
} }`);
    const compiler = join(process.env.SystemRoot!, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
    const compiled = Bun.spawnSync([compiler, '/nologo', '/target:exe', '/out:' + executable, source], {
      stdout: 'pipe', stderr: 'pipe', timeout: 15000, maxBuffer: 65536, windowsHide: true,
    });
    expect(compiled.exitCode, compiled.stdout.toString() + compiled.stderr.toString()).toBe(0);
  }, 20000);
  afterAll(() => { if (root) rmSync(root, {recursive: true, force: true}); });

  async function acquire(mode: string, marker = false) {
    const workspace = join(root, mode + '-' + crypto.randomUUID());
    mkdirSync(workspace);
    if (marker) mkdirSync(join(workspace, '.git'));
    writeFileSync(join(workspace, 'mode'), mode);
    const appDataDir = join(workspace, 'app');
    try {
      return await acquireWorkspaceLease({workspacePath: workspace, appDataDir, gitExecutable: executable, attempts: 1});
    } finally {
      const pid = Number(readFileSync(join(workspace, 'pid'), 'utf8'));
      expect(() => process.kill(pid, 0)).toThrow();
    }
  }

  test('keeps strict Git environment and canonical authority output', async () => {
    const oldDir = process.env.GIT_DIR, oldTree = process.env.GIT_WORK_TREE;
    process.env.GIT_DIR = join(root, 'hostile'); process.env.GIT_WORK_TREE = join(root, 'hostile');
    try {
      const lease = await acquire('valid', true);
      expect(lease.identity.kind).toBe('git-family');
      expect(lease.release()).toBe(true);
    } finally {
      if (oldDir === undefined) delete process.env.GIT_DIR; else process.env.GIT_DIR = oldDir;
      if (oldTree === undefined) delete process.env.GIT_WORK_TREE; else process.env.GIT_WORK_TREE = oldTree;
    }
  }, 15000);

  test('allows a clean nonrepository but refuses failed Git with an existing marker', async () => {
    const lease = await acquire('nonrepo');
    expect(lease.identity.kind).toBe('directory'); expect(lease.release()).toBe(true);
    await expect(acquire('nonrepo', true)).rejects.toMatchObject({code: 'WORKSPACE_LEASE_IO'});
    await expect(acquire('invalid')).rejects.toMatchObject({code: 'WORKSPACE_LEASE_UNSAFE'});
  }, 20000);

  test('requests termination after five seconds and confirms the owned probe has exited', async () => {
    const started = performance.now();
    await expect(acquire('timeout')).rejects.toMatchObject({code: 'WORKSPACE_LEASE_IO'});
    expect(performance.now() - started).toBeGreaterThanOrEqual(4500);
    expect(performance.now() - started).toBeLessThan(8000);
  }, 10000);

  test('rejects a workspace retargeted through a junction while its Git child runs', async () => {
    const workspace = join(root, 'retarget'), moved = join(root, 'retarget-original'), other = join(root, 'retarget-other');
    mkdirSync(workspace); mkdirSync(other); mkdirSync(join(workspace, '.git')); mkdirSync(join(other, '.git'));
    writeFileSync(join(workspace, 'mode'), 'waitretarget');
    writeFileSync(join(other, 'mode'), 'valid');
    const control = workspace + '-control'; mkdirSync(control);
    const ready = join(control, 'ready'), proceed = join(control, 'continue');
    const appDataDir = join(root, 'retarget-app');
    const pending = acquireWorkspaceLease({workspacePath: workspace, appDataDir, gitExecutable: executable, attempts: 1})
      .then(lease => { lease.release(); return {code: 'UNEXPECTED_LEASE'}; }, error => error);
    try {
      for (let i = 0; i < 100 && !existsSync(ready); i++) await Bun.sleep(10);
      expect(existsSync(ready)).toBe(true);
      const pid = Number(readFileSync(join(workspace, 'pid'), 'utf8'));
      expect(Number.isSafeInteger(pid) && pid > 1).toBe(true);
      expect(() => process.kill(pid, 0)).not.toThrow();
      renameSync(workspace, moved); symlinkSync(other, workspace, 'junction');
      writeFileSync(proceed, '');
      expect(await pending).toMatchObject({code: 'WORKSPACE_LEASE_UNSAFE'});
      expect(readdirSync(join(appDataDir, 'workspace-leases-v1')).filter(v => v.endsWith('.lock'))).toEqual([]);
      expect(() => process.kill(pid, 0)).toThrow();
    } finally {
      // Even a failed assertion or rename must release and drain this owned probe
      // before afterAll can remove its still-executing executable.
      try { writeFileSync(proceed, ''); } finally { await pending; }
    }
  });

  test('refuses a new Git marker created while a nonrepository probe is running', async () => {
    const workspace = join(root, 'new-marker'); mkdirSync(workspace);
    writeFileSync(join(workspace, 'mode'), 'waitnonrepo');
    const appDataDir = join(workspace, 'app');
    const pending = acquireWorkspaceLease({workspacePath: workspace, appDataDir, gitExecutable: executable, attempts: 1})
      .then(lease => { lease.release(); return {code: 'UNEXPECTED_LEASE'}; }, error => error);
    for (let i = 0; i < 100 && !existsSync(join(workspace, 'pid')); i++) await Bun.sleep(10);
    expect(existsSync(join(workspace, 'pid'))).toBe(true);
    mkdirSync(join(workspace, '.git')); writeFileSync(join(workspace, 'continue'), '');
    expect(await pending).toMatchObject({code: 'WORKSPACE_LEASE_IO'});
    expect(() => process.kill(Number(readFileSync(join(workspace, 'pid'), 'utf8')), 0)).toThrow();
    expect(readdirSync(join(appDataDir, 'workspace-leases-v1')).filter(v => v.endsWith('.lock'))).toEqual([]);
  });

  test('refuses stdout/stderr overflow and terminated repository probes without leaving a lease', async () => {
    for (const mode of ['stdout', 'stderr', 'terminated']) {
      await expect(acquire(mode, true)).rejects.toMatchObject({code: 'WORKSPACE_LEASE_IO'});
    }
    for (const directory of readdirSync(root, {withFileTypes: true}).filter(v => v.isDirectory())) {
      const leases = join(root, directory.name, 'app', 'workspace-leases-v1');
      if (existsSync(leases)) expect(readdirSync(leases).filter(v => v.endsWith('.lock'))).toEqual([]);
    }
  }, 10000);
});
