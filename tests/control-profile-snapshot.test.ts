import {afterEach,expect,test} from 'bun:test';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,readFileSync,readdirSync,realpathSync,chmodSync} from 'node:fs';
import {join} from 'node:path';import {tmpdir} from 'node:os';import {randomUUID,createHash} from 'node:crypto';
import {readProjectMemorySnapshot,readProjectMemorySnapshotAsync} from '../project-memory-server';
const roots:string[]=[];afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
test('Control snapshot reads current canonical memory without writing activity metadata',()=>{
 const root=mkdtempSync(join(tmpdir(),'control-memory-snapshot-'));roots.push(root);mkdirSync(join(root,'.agent-memory'));
 const memoryId=randomUUID();writeFileSync(join(root,'.agent-memory','config.json'),JSON.stringify({version:1,memoryId,sourcePath:'.agent-memory/CORE.md',agent:'codex',autoBackup:false}));
 const path=join(root,'.agent-memory','CORE.md');writeFileSync(path,'# OPS memory\n\n### Current rule\nUse verified evidence.\n');
 const before=readFileSync(path,'utf8');const snapshot=readProjectMemorySnapshot(root);
 expect(snapshot.memoryId).toBe(memoryId);expect(snapshot.root).toBe(realpathSync(root));expect(snapshot.document).toBe(before);expect(readFileSync(path,'utf8')).toBe(before);
 expect(readdirSync(join(root,'.agent-memory')).sort()).toEqual(['CORE.md','config.json']);
 writeFileSync(path,before+'New evidence.\n');expect(readProjectMemorySnapshot(root).document).toContain('New evidence.');
 rmSync(path);expect(()=>readProjectMemorySnapshot(root)).toThrow();
});
test('Control snapshot resolves a linked checkout to the current primary memory',()=>{
 const root=mkdtempSync(join(tmpdir(),'control-canonical-snapshot-'));roots.push(root);const main=join(root,'main'),linked=join(root,'linked');mkdirSync(main);
 const git=(args:string[])=>{const result=Bun.spawnSync(['git',...args],{cwd:main,stdout:'pipe',stderr:'pipe'});if(result.exitCode!==0)throw Error(result.stderr.toString());};
 git(['init','-q']);mkdirSync(join(main,'.agent-memory'));const memoryId=randomUUID();
 writeFileSync(join(main,'.agent-memory/config.json'),JSON.stringify({memoryId,sourcePath:'.agent-memory/CORE.md'}));writeFileSync(join(main,'.agent-memory/CORE.md'),'# Current canonical OPS\n');
 git(['add','.']);git(['-c','user.name=Test','-c','user.email=test@example.com','commit','-qm','fixture']);git(['worktree','add','-qb','linked',linked]);
 writeFileSync(join(linked,'.agent-memory/config.json'),JSON.stringify({memoryId:randomUUID(),sourcePath:'.agent-memory/CORE.md'}));writeFileSync(join(linked,'.agent-memory/CORE.md'),'# Stale linked copy\n');
 const snapshot=readProjectMemorySnapshot(linked);expect(snapshot.root).toBe(realpathSync(main));expect(snapshot.memoryId).toBe(memoryId);expect(snapshot.document).toBe('# Current canonical OPS\n');
});

// The delayed /bin/sh Git shim is POSIX-only; portable store and voice authority cases run everywhere.
test.skipIf(process.platform==='win32')('async Control snapshot yields during Git and reads only current canonical memory',async()=>{
 const root=mkdtempSync(join(tmpdir(),'control-async-snapshot-'));roots.push(root);const linked=join(root,'linked'),main=join(root,'main');mkdirSync(main);mkdirSync(join(main,'.agent-memory'));
 const git=(args:string[])=>{const result=Bun.spawnSync(['/usr/bin/git',...args],{cwd:main,stdout:'pipe',stderr:'pipe'});if(result.exitCode!==0)throw Error(result.stderr.toString());};
 git(['init','-q']);const memoryId=randomUUID();writeFileSync(join(main,'.agent-memory/config.json'),JSON.stringify({memoryId,sourcePath:'.agent-memory/CORE.md'}));writeFileSync(join(main,'.agent-memory/CORE.md'),'# Canonical current OPS\n');
 git(['add','.']);git(['-c','user.name=Test','-c','user.email=test@example.com','commit','-qm','fixture']);git(['worktree','add','-qb','linked',linked]);writeFileSync(join(linked,'.agent-memory/CORE.md'),'# Stale linked copy\n');
 const bin=join(root,'bin');mkdirSync(bin);const shim=join(bin,'git');writeFileSync(shim,'#!/bin/sh\nif [ "$#" -eq 1 ] && [ "$1" = "--agentstoz-fixture-prepare-only" ]; then exit 0; fi\nsleep 0.1\nexec /usr/bin/git "$@"\n');chmodSync(shim,0o700);
 // Prepare this exact final shim once, before its delay or any actual Git call.
 // The snapshot child's production 3s Git timeout and 25ms yield proof are unchanged.
 const canonical=realpathSync(shim),ownedRoot=realpathSync(root);
 expect(ownedRoot.startsWith(join(realpathSync(tmpdir()),'control-async-snapshot-'))).toBe(true);
 expect(canonical).toBe(join(ownedRoot,'bin','git'));
 const digest=()=>createHash('sha256').update(readFileSync(canonical)).digest('hex');
 const before=digest(),entries=readdirSync(root).sort();expect(readdirSync(bin)).toEqual(['git']);
 const prepared=Bun.spawn([canonical,'--agentstoz-fixture-prepare-only'],{cwd:bin,env:{PATH:'/usr/bin:/bin',HOME:ownedRoot,TMPDIR:ownedRoot},stdin:'ignore',stdout:'pipe',stderr:'pipe'});
 let expired=false;const timer=setTimeout(()=>{expired=true;prepared.kill('SIGKILL');},5000);
 try{
  const [exit,out,err]=await Promise.all([prepared.exited,new Response(prepared.stdout).text(),new Response(prepared.stderr).text()]);
  expect(expired).toBe(false);expect(exit).toBe(0);expect(out).toBe('');expect(err).toBe('');
  expect(realpathSync(shim)).toBe(canonical);expect(digest()).toBe(before);expect(readdirSync(root).sort()).toEqual(entries);expect(readdirSync(bin)).toEqual(['git']);
 }finally{clearTimeout(timer);if(prepared.exitCode===null)prepared.kill('SIGKILL');await prepared.exited;}
 // A separate process keeps this intentionally slow Git out of other tests' PATH.
 const code=`import {readProjectMemorySnapshotAsync} from ${JSON.stringify(new URL('../project-memory-server.ts',import.meta.url).pathname)};let yielded=false;setTimeout(()=>{yielded=true;},25);const value=await readProjectMemorySnapshotAsync(${JSON.stringify(linked)});console.log(JSON.stringify({yielded,root:value.root,memoryId:value.memoryId,document:value.document}));`;
 const child=Bun.spawn([process.execPath,'--eval',code],{cwd:root,env:{...process.env,PATH:bin+':'+process.env.PATH},stdout:'pipe',stderr:'pipe'});const [output,error,exit]=await Promise.all([new Response(child.stdout).text(),new Response(child.stderr).text(),child.exited]);if(exit)throw Error(error);
 const value=JSON.parse(output.trim());expect(value.yielded).toBe(true);expect(value.root).toBe(realpathSync(main));expect(value.memoryId).toBe(memoryId);expect(value.document).toBe('# Canonical current OPS\n');
 writeFileSync(join(main,'.agent-memory/CORE.md'),'# New current OPS\n');expect((await readProjectMemorySnapshotAsync(linked)).document).toBe('# New current OPS\n');rmSync(join(main,'.agent-memory/CORE.md'));await expect(readProjectMemorySnapshotAsync(linked)).rejects.toThrow();
},15_000);
