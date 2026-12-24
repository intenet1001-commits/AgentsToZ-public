import {expect,test} from 'bun:test';
import {existsSync,mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

// Execute the actual install helper against disposable bundles and fake process commands: never signal a real app.
function exercise(exitAfter:number, options:{dropStagedOnQuit?:boolean;failOpen?:boolean;missingAtStart?:boolean}={}){
 const root=mkdtempSync(join(tmpdir(),'atz-install-shutdown-'));
 try{
  const calls=join(root,'calls'),signal=join(root,'signal'),reopen=join(root,'reopen'),quit=join(root,'quit');
  writeFileSync(calls,'0\n');
  // An unresponsive app exercises all 150 polls. Keep the fake commands in the shell
  // so the test measures the install helper rather than hundreds of mock executables.
  const mocks=String.raw`
calls_file=$1
signal_file=$2
exit_after=$3
reopen_file=$4
quit_file=$5
drop_staged=$6
fail_open=$7
shift 7
fake_ps() {
  read -r poll < "$calls_file"
  poll=$((poll+1))
  printf '%s\n' "$poll" > "$calls_file"
  [ "$poll" -gt "$exit_after" ] || echo '/Applications/AgentsToZ_byCS.app/Contents/MacOS/app'
}
fake_kill() {
  : > "$signal_file"
}
fake_quit() {
  : > "$quit_file"
  if [ "$drop_staged" -eq 1 ]; then /bin/mv "$staged_path" "$staged_path.unavailable"; fi
}
fake_open() {
  printf '%s\n' "$2" >> "$reopen_file"
  [ "$fail_open" -eq 0 ]
}
`;
  const source=readFileSync(join(import.meta.dir,'../api-server.ts'),'utf8');
  const helper=source.split('const MACOS_APP_INSTALL_HELPER = String.raw`')[1]?.split('`;',1)[0];
  if(!helper)throw Error('Install helper not found');
  const script=mocks+helper.replaceAll('/bin/ps','fake_ps').replaceAll('/usr/bin/osascript','fake_quit')
    .replaceAll('/bin/sleep',':').replaceAll('/usr/bin/open','fake_open').replaceAll('/bin/kill','fake_kill');
  const dest=join(root,'current.app'),staged=join(root,'staged.app'),backup=join(root,'backup.app'),log=join(root,'install.log');
  mkdirSync(join(dest,'Contents','MacOS'),{recursive:true});
  writeFileSync(join(dest,'Contents','MacOS','app'),'old executable',{mode:0o700});
  writeFileSync(join(dest,'old'),'old');
  if(!options.missingAtStart){
   mkdirSync(join(staged,'Contents','MacOS'),{recursive:true});
   writeFileSync(join(staged,'Contents','MacOS','app'),'new executable',{mode:0o700});
   writeFileSync(join(staged,'new'),'new');
  }
  const result=Bun.spawnSync(['/bin/sh','-c',script,'install-test',calls,signal,String(exitAfter),reopen,quit,
   options.dropStagedOnQuit?'1':'0',options.failOpen?'1':'0',dest,staged,backup,log,'1234'],{stdout:'pipe',stderr:'pipe'});
  const reopened=existsSync(reopen)?readFileSync(reopen,'utf8').trim().split('\n'):[];
  return {exit:result.exitCode,old:existsSync(join(dest,'old')),new:existsSync(join(dest,'new')),backup:existsSync(join(backup,'old')),
   quit:existsSync(quit),signalled:existsSync(signal),checks:Number(readFileSync(calls,'utf8')),reopened,dest,log:readFileSync(log,'utf8')};
 }finally{rmSync(root,{recursive:true,force:true});}
}
test('the installer waits for a slow graceful exit before replacing the app',()=>{
 const result=exercise(8);expect(result.exit).toBe(0);expect(result.checks).toBeGreaterThan(8);expect(result.signalled).toBe(false);expect(result.new).toBe(true);expect(result.backup).toBe(true);
});
test('a browser that does not exit is not killed and the old app stays installed',()=>{
 const result=exercise(1000);expect(result.exit).toBe(20);expect(result.signalled).toBe(false);expect(result.old).toBe(true);expect(result.new).toBe(false);expect(result.backup).toBe(false);
});

test('a staged bundle missing before shutdown leaves the old app running',()=>{
 const result=exercise(0,{missingAtStart:true});
 expect(result).toMatchObject({exit:22,old:true,new:false,backup:false,quit:false,reopened:[]});
});
test('a failure to activate the new bundle restores and reopens the old app at its installed path',()=>{
 const result=exercise(0,{dropStagedOnQuit:true});
 expect(result).toMatchObject({exit:40,old:true,new:false,backup:false,quit:true,reopened:[result.dest]});
 expect(result.log).toContain('Rollback complete.');
});
test('launch failure keeps the installed bundle and leaves a diagnostic',()=>{
 const result=exercise(0,{failOpen:true});
 expect(result).toMatchObject({exit:31,old:false,new:true,backup:true,reopened:[result.dest]});
 expect(result.log).toContain('Reopen failed');
});
test('launch failure after rollback leaves the previous bundle at its installed path',()=>{
 const result=exercise(0,{dropStagedOnQuit:true,failOpen:true});
 expect(result).toMatchObject({exit:41,old:true,new:false,backup:false,reopened:[result.dest]});
 expect(result.log).toContain('Reopen failed');
});
