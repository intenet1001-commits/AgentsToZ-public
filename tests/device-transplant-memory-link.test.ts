import {afterAll,beforeAll,describe,expect,test} from 'bun:test';
import {existsSync,mkdirSync,readFileSync,readdirSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {detectProjectMemoryIdentitySync,initializeProjectMemory,linkMemoryFromManifest} from '../project-memory-server';
import {proposedMemoryIdForRepository} from '../src/projectMemoryIdentity';
import {git,removeDir,tempDir} from './helpers/deviceBackupRepos';

const ID='884575df-63c4-407c-8b43-860d1295e663';
const OTHER='11111111-2222-4333-8444-555555555555';
const CONFIG='.agent-memory/config.json',STATE='.agent-memory/state.json';

let root='';
beforeAll(()=>{root=tempDir('memory-link');});
afterAll(()=>removeDir(root));
let n=0;
function folder(label:string):string{const path=join(root,`${label}-${++n}`);mkdirSync(path,{recursive:true});return path;}
function codeOf(run:()=>unknown):string|undefined{try{run();}catch(error){return (error as {code?:string}).code;}return undefined;}

describe('기기 이식 5단계: 장기기억 연결 (linkMemoryFromManifest)',()=>{
  test('creates the config bound to the manifest ID, byte-identical to 「기존 기억에 합류」, and nothing else',()=>{
    const target=folder('fresh');
    expect(linkMemoryFromManifest(target,ID)).toEqual({state:'created',memoryId:ID,projectRoot:target});
    // Same shape and writer as the existing join path of initializeProjectMemory.
    const joined=folder('joined-by-hand');
    initializeProjectMemory({folderPath:joined,memoryId:ID});
    expect(readFileSync(join(target,CONFIG),'utf8')).toBe(readFileSync(join(joined,CONFIG),'utf8'));
    expect(JSON.parse(readFileSync(join(target,CONFIG),'utf8'))).toEqual({schemaVersion:1,memoryId:ID,memoryIdSource:'joined',sourcePath:'.agent-memory/CORE.md',agent:'claude',autoBackup:true});
    const state=JSON.parse(readFileSync(join(target,STATE),'utf8'));
    expect([state.lastPulledRevisionId,state.lastSyncedHash]).toEqual([null,null]);
    // No document, adapters or leftovers: the pull that follows initializes around this config.
    expect(readdirSync(join(target,'.agent-memory')).sort()).toEqual(['config.json','state.json']);
    expect(readdirSync(target)).toEqual(['.agent-memory']);
    const identity=detectProjectMemoryIdentitySync(target);
    expect([identity.exists,identity.config?.memoryId,identity.config?.memoryIdSource]).toEqual([false,ID,'joined']);
  });

  test('the fresh-clone initialization a pull runs keeps the linked ID instead of deriving one from the repository',()=>{
    const clone=folder('clone');
    git(clone,'init','-q');writeFileSync(join(clone,'README.md'),'hello\n');git(clone,'add','-A');git(clone,'commit','-q','-m','first');
    git(clone,'remote','add','origin','https://github.com/example/transplant-link.git');
    expect(proposedMemoryIdForRepository('github.com/example/transplant-link')).not.toBe(ID);
    expect(linkMemoryFromManifest(clone,ID).state).toBe('created');
    // pullProjectMemory calls this when the clone has no memory document yet; no network is involved here.
    const initialized=initializeProjectMemory({folderPath:clone,agent:'claude',autoBackup:true});
    expect([initialized.config?.memoryId,initialized.config?.memoryIdSource,initialized.exists]).toEqual([ID,'joined',true]);
    expect(JSON.parse(readFileSync(join(clone,CONFIG),'utf8')).memoryId).toBe(ID);
  });

  test('an existing config is never overwritten: a different ID is reported, the same ID matches',()=>{
    const other=folder('other');
    initializeProjectMemory({folderPath:other,memoryId:OTHER});
    const config=readFileSync(join(other,CONFIG)),state=readFileSync(join(other,STATE));
    expect(linkMemoryFromManifest(other,ID)).toEqual({state:'exists',memoryId:OTHER,matches:false,projectRoot:other});
    expect(readFileSync(join(other,CONFIG)).equals(config)).toBe(true);
    expect(readFileSync(join(other,STATE)).equals(state)).toBe(true);
    // A second link of the same ID is a no-op that confirms it, in whatever case the ID was written.
    const same=folder('same');
    expect(linkMemoryFromManifest(same,ID).state).toBe('created');
    const before=readFileSync(join(same,CONFIG));
    expect(linkMemoryFromManifest(same,ID.toUpperCase())).toEqual({state:'exists',memoryId:ID,matches:true,projectRoot:same});
    expect(readFileSync(join(same,CONFIG)).equals(before)).toBe(true);
  });

  test('a config that cannot be read is still not replaced',()=>{
    const broken=folder('broken');
    mkdirSync(join(broken,'.agent-memory'));writeFileSync(join(broken,CONFIG),'{not json');
    expect(linkMemoryFromManifest(broken,ID)).toEqual({state:'exists',memoryId:null,matches:false,projectRoot:broken});
    expect(readFileSync(join(broken,CONFIG),'utf8')).toBe('{not json');
    expect(existsSync(join(broken,STATE))).toBe(false);
    const noId=folder('no-id');
    mkdirSync(join(noId,'.agent-memory'));writeFileSync(join(noId,CONFIG),'{"schemaVersion":1}');
    expect(linkMemoryFromManifest(noId,ID)).toEqual({state:'exists',memoryId:null,matches:false,projectRoot:noId});
    expect(readFileSync(join(noId,CONFIG),'utf8')).toBe('{"schemaVersion":1}');
  });

  test('a symlinked config is refused and its target left alone',()=>{
    const linked=folder('symlink'),outside=join(folder('outside'),'config.json');
    writeFileSync(outside,'{"memoryId":"elsewhere"}');
    mkdirSync(join(linked,'.agent-memory'));symlinkSync(outside,join(linked,CONFIG));
    expect(codeOf(()=>linkMemoryFromManifest(linked,ID))).toBe('PROJECT_MEMORY_SYMLINK_REJECTED');
    expect(readFileSync(outside,'utf8')).toBe('{"memoryId":"elsewhere"}');
  });

  test('a tracked memory document without a config keeps its place and bytes',()=>{
    const tracked=folder('tracked');
    mkdirSync(join(tracked,'.agent-memory'));writeFileSync(join(tracked,'.agent-memory/CORE.md'),'# Memory\n\n- kept\n');
    expect(linkMemoryFromManifest(tracked,ID).state).toBe('created');
    expect(JSON.parse(readFileSync(join(tracked,CONFIG),'utf8')).sourcePath).toBe('.agent-memory/CORE.md');
    expect(readFileSync(join(tracked,'.agent-memory/CORE.md'),'utf8')).toBe('# Memory\n\n- kept\n');
    const rootMemory=folder('root-memory');
    writeFileSync(join(rootMemory,'MEMORY.md'),'# Old layout\n');
    linkMemoryFromManifest(rootMemory,ID);
    expect(JSON.parse(readFileSync(join(rootMemory,CONFIG),'utf8')).sourcePath).toBe('MEMORY.md');
  });

  test('a linked worktree binds the main worktree, the single memory root',()=>{
    const main=folder('main');
    git(main,'init','-q');writeFileSync(join(main,'README.md'),'hello\n');git(main,'add','-A');git(main,'commit','-q','-m','first');
    const linked=join(root,`linked-${++n}`);
    git(main,'worktree','add','-q','-b','side',linked);
    expect(linkMemoryFromManifest(linked,ID)).toEqual({state:'created',memoryId:ID,projectRoot:main});
    expect(JSON.parse(readFileSync(join(main,CONFIG),'utf8')).memoryId).toBe(ID);
    expect(existsSync(join(linked,'.agent-memory'))).toBe(false);
  });

  test('a malformed ID or folder writes nothing',()=>{
    const target=folder('invalid');
    expect(codeOf(()=>linkMemoryFromManifest(target,'884575df'))).toBe('MEMORY_ID_TRUNCATED');
    expect(codeOf(()=>linkMemoryFromManifest(target,'not-a-memory-id'))).toBe('MEMORY_ID_INVALID');
    expect(codeOf(()=>linkMemoryFromManifest(target,''))).toBe('MEMORY_ID_EMPTY');
    expect(existsSync(join(target,'.agent-memory'))).toBe(false);
    expect(codeOf(()=>linkMemoryFromManifest('relative/folder',ID))).toBe('PROJECT_ROOT_INVALID');
    expect(codeOf(()=>linkMemoryFromManifest(join(root,'missing-folder'),ID))).toBe('PROJECT_ROOT_MISSING');
  });
});
