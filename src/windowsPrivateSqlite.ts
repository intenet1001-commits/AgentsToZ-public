import {lstatSync} from 'node:fs';
import {dirname, isAbsolute, join} from 'node:path';

// Windows reports DOS writability as POSIX mode bits. Check the real ACL instead,
// including the directory that owns SQLite's journal and can replace its files.
const windowsSqliteAcl=`
$ErrorActionPreference = 'Stop'
$owner = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$sid = [Security.Principal.SecurityIdentifier]
$allowed = @($owner, 'S-1-5-18', 'S-1-5-32-544')
function Assert-PrivateAcl($path, $acl) {
  if (([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or
      $acl.GetOwner($sid).Value -notin $allowed) { exit 1 }
  $rules = $acl.GetAccessRules($true, $true, $sid)
  $foundAllow = $false
  foreach ($rule in $rules) {
    if ($rule.AccessControlType -ne 'Allow') { continue }
    if ($rule.IdentityReference.Value -notin $allowed) { exit 1 }
    $foundAllow = $true
  }
  if (!$foundAllow) { exit 1 }
}
$file = $env:AGENTSTOZ_SQLITE_ACL_FILE
$directory = [IO.Path]::GetDirectoryName($file)
Assert-PrivateAcl $directory ([IO.Directory]::GetAccessControl($directory))
Assert-PrivateAcl $file ([IO.File]::GetAccessControl($file))
foreach ($suffix in @('-wal', '-shm', '-journal')) {
  $companion = $file + $suffix
  if ([IO.File]::Exists($companion)) {
    Assert-PrivateAcl $companion ([IO.File]::GetAccessControl($companion))
  }
}
`;

// Pin the entries inspected by PowerShell across its asynchronous startup. A
// companion appearing, disappearing or changing identity requires a fresh check.
function sqliteEntries(file: string): (string | null)[] {
  return [dirname(file), file, file + '-wal', file + '-shm', file + '-journal'].map((path, index) => {
    let stat;
    try {
      stat = lstatSync(path, {bigint: true});
    } catch (error) {
      if (index > 1 && (error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    if (stat.ino === 0n || (index === 0 ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1n)) {
      throw Error('Invalid SQLite path');
    }
    return stat.dev + ':' + stat.ino;
  });
}

export async function withPrivateWindowsSqliteFile<T>(file: string, open: () => T, unsafe: () => never): Promise<T> {
  const systemRoot = process.env.SystemRoot ?? process.env.WINDIR;
  if (!systemRoot || !isAbsolute(systemRoot) || !isAbsolute(file)) return unsafe();
  const powershell = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  let verified = false;
  try {
    const before = sqliteEntries(file);
    const child = Bun.spawn([powershell, '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', windowsSqliteAcl], {
      env: {...process.env, AGENTSTOZ_SQLITE_ACL_FILE: file},
      stdin: 'ignore', stdout: 'ignore', stderr: 'ignore', timeout: 20_000, killSignal: 'SIGKILL',
    });
    const code = await child.exited;
    verified = code === 0 && !child.signalCode && sqliteEntries(file).every((entry, i) => entry === before[i]);
  } catch {
    return unsafe();
  }
  return verified ? open() : unsafe();
}
