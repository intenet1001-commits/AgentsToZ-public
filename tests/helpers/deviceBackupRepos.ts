import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,relative,sep} from 'node:path';

/**
 * Temporary local repositories for the device backup tests. Setup git never reads the person's global or system
 * config, never touches the network, and every remote is a local bare repository reached through file://.
 */
export const GIT=['/usr/bin/git','/opt/homebrew/bin/git','/usr/local/bin/git'].find(p=>{try{return statSync(p).isFile();}catch{return false;}})??'git';
const ENV={...Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('GIT_'))),
  GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_TERMINAL_PROMPT:'0',
  GIT_AUTHOR_NAME:'Test',GIT_AUTHOR_EMAIL:'test@example.com',GIT_COMMITTER_NAME:'Test',GIT_COMMITTER_EMAIL:'test@example.com'};

export function git(cwd:string,...args:string[]):string{
  const r=spawnSync(GIT,['-c','init.defaultBranch=main','-c','commit.gpgsign=false','-c','protocol.file.allow=always',...args],{cwd,env:ENV,encoding:'utf8'});
  if(r.status!==0)throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout.trim();
}

export function tempDir(label:string):string{return realpathSync(mkdtempSync(join(tmpdir(),`atz-device-backup-${label}-`)));}
export function removeDir(path:string){rmSync(path,{recursive:true,force:true});}

/** A repository with one commit on main, optionally cloned from a new bare remote. */
export function makeRepo(parent:string,name='project',options:{remote?:boolean}={}):{repo:string;bare:string|null}{
  let bare:string|null=null;
  const repo=join(parent,name);
  if(options.remote){
    bare=join(parent,`${name}-remote.git`);
    git(parent,'init','--bare','-q',bare);
  }
  mkdirSync(repo,{recursive:true});
  git(repo,'init','-q');
  writeFileSync(join(repo,'README.md'),'hello\n');
  writeFileSync(join(repo,'.gitignore'),'.env\n.env.local\nkeys/\nnode_modules/\n*.pem\n');
  git(repo,'add','-A');git(repo,'commit','-q','-m','first');
  if(bare){git(repo,'remote','add','origin',`file://${bare}`);git(repo,'push','-q','origin','main');git(repo,'fetch','-q','origin');git(repo,'branch','-q','--set-upstream-to=origin/main','main');}
  return {repo,bare};
}

/** Byte-level fingerprint of everything a backup must not change: index, HEAD, refs, config, work tree files. */
export function repositoryFingerprint(repo:string):Record<string,string>{
  const hash=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex');
  const gitDir=join(repo,'.git');
  const out:Record<string,string>={};
  const read=(p:string)=>{try{return hash(readFileSync(p));}catch{return 'absent';}};
  out.index=read(join(gitDir,'index'));
  out.HEAD=read(join(gitDir,'HEAD'));
  out.config=read(join(gitDir,'config'));
  out.packedRefs=read(join(gitDir,'packed-refs'));
  // The observer itself must not write the index or run a hook (git status refreshes the index otherwise).
  const observe=(...args:string[])=>spawnSync(GIT,['--no-optional-locks','-c','core.hooksPath=/dev/null',...args],{cwd:repo,env:ENV,encoding:'utf8'}).stdout.trim();
  out.refs=observe('for-each-ref','--format=%(refname) %(objectname)');
  out.status=observe('status','--porcelain=v2','--branch','--untracked-files=all');
  out.symbolicRef=observe('symbolic-ref','-q','HEAD');
  const files:string[]=[];
  const walk=(dir:string)=>{for(const entry of readdirSync(dir,{withFileTypes:true})){
    const full=join(dir,entry.name);
    if(entry.name==='.git')continue;
    if(entry.isDirectory())walk(full);else files.push(relative(repo,full).split(sep).join('/')+':'+read(full));
  }};
  walk(repo);out.workTree=hash(files.sort().join('\n'));
  // Everything under .git except the object store (a snapshot may add loose objects; nothing else may change).
  const meta:string[]=[];
  const walkGit=(dir:string)=>{for(const entry of readdirSync(dir,{withFileTypes:true})){
    const full=join(dir,entry.name);
    if(full===join(gitDir,'objects'))continue;
    if(entry.isDirectory())walkGit(full);else meta.push(relative(gitDir,full)+':'+read(full));
  }};
  walkGit(gitDir);out.gitMeta=hash(meta.sort().join('\n'));
  return out;
}
