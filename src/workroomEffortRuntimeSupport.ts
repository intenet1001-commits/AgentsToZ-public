import {readFileSync,readSync,realpathSync,statSync} from 'node:fs';
import {basename,dirname,isAbsolute,join} from 'node:path';
import {homedir} from 'node:os';
import {readLocalMetadataFile,withLocalRegularFile} from './localMetadataFile';

function hermesSessionModelEffort(executable:string):boolean {
  try {
    let launcher=realpathSync(executable);
    const wrapper=readLocalMetadataFile(launcher,16_384);
    // The official user-level shim is a fixed exec, not a script to evaluate.
    const target=/^#!\/bin\/sh\nexec (?:"([^"\n]+)"|([^\s]+)) "\$@"\n?$/.exec(wrapper??'');
    const path=target?.[1]??target?.[2];
    if(path&&isAbsolute(path))launcher=realpathSync(path);
    const bin=dirname(launcher),runtime=dirname(bin);
    if(basename(launcher)!=='hermes'||basename(bin)!=='bin'||basename(runtime)!=='.hermes')return false;
    const parser=withLocalRegularFile(join(dirname(runtime),'hermes_cli','model_switch.py'),(fd,info)=>{
      const bytes=Buffer.alloc(Math.min(info.size,32768));
      return readSync(fd,bytes,0,bytes.length,0)===bytes.length?bytes.toString('utf8'):null;
    });
    return !!parser&&/^_BOOL_FLAGS = \{[^\n]*"--session": "is_session"/m.test(parser)
      &&/^_VALUE_FLAGS = \{[^\n]*"--reasoning": "reasoning_effort"/m.test(parser);
  }catch{return false;}
}

/**
 * npm on Windows installs `claude.cmd`/`codex.cmd` beside `node_modules`, not a link into the package, so the walk from
 * the executable below never reaches the package's own package.json. Read exactly that package, by its official name.
 */
function npmBatchShimVersion(executable: string, agent: string): string {
  const name = agent === 'claude' ? '@anthropic-ai/claude-code' : agent === 'codex' ? '@openai/codex' : null;
  if (!name || !/\.(?:cmd|ps1)$/i.test(executable)) return '';
  try {
    const file = join(dirname(executable), 'node_modules', ...name.split('/'), 'package.json');
    if (statSync(file).size > 65536) return '';
    const p = JSON.parse(readFileSync(file, 'utf8'));
    return p.name === name && /^\d+\.\d+\.\d+$/.test(p.version ?? '') ? p.version : '';
  } catch {return '';}
}

interface WorkroomRuntimeSupport {claudeSessionPicker:boolean;codexDefaultKeys:boolean;hermesSessionModelEffort?:true}
/** Metadata only. Never starts a provider or reads an authentication file. */
export function workroomEffortRuntimeSupport(executable: string, agent: string, env: Record<string,string|undefined>, cwd: string):WorkroomRuntimeSupport {
  if(agent==='hermes')return {claudeSessionPicker:false,codexDefaultKeys:false,
    ...(hermesSessionModelEffort(executable)?{hermesSessionModelEffort:true}:{})};
  let version = npmBatchShimVersion(executable, agent);
  if (!version) try {
    let path = realpathSync(executable);
    if (/^\d+\.\d+\.\d+$/.test(basename(path))) version = basename(path);
    for (let depth = 0; !version && depth < 8; depth++, path = dirname(path)) {
      for (const name of ['package.json', ...(agent === 'codex' ? ['codex-package.json'] : [])]) {
        const file = join(path,name);
        try {
          if (statSync(file).size > 65536) continue;
          const p=JSON.parse(readFileSync(file,'utf8'));
          const npm=/^@(?:openai\/codex(?:-|$)|anthropic-ai\/claude-code$)/.test(p.name??'');
          // Official standalone releases keep version + target beside bin/codex, without an npm name.
          const standalone=name==='codex-package.json' && path===dirname(dirname(realpathSync(executable))) && /^(?:aarch64|x86_64)-(?:apple-darwin|unknown-linux-(?:gnu|musl)|pc-windows-msvc)$/.test(p.target??'');
          if ((npm||standalone) && /^\d+\.\d+\.\d+$/.test(p.version??'')) version=p.version;
        } catch {}
      }
      if (dirname(path) === path) break;
    }
  } catch {}
  const parts=version.split('.').map(Number);
  const claudeSessionPicker=agent==='claude' && (parts[0]!>2 || parts[0]===2 && (parts[1]!>1 || parts[1]===1 && parts[2]!>=257));
  let codexDefaultKeys=agent==='codex' && parts[0]===0 && parts[1]!>=163;
  if(codexDefaultKeys) {
    const paths=[join(env.CODEX_HOME??join(env.HOME??homedir(),'.codex'),'config.toml'),'/etc/codex/managed_config.toml'];
    let dir=cwd;
    for(let depth=0;depth<32;depth++){paths.push(join(dir,'.codex/config.toml'));if(dirname(dir)===dir)break;dir=dirname(dir);}
    for(const file of new Set(paths))try{if(statSync(file).size>65536){codexDefaultKeys=false;break;}if(/(?:keymap|keybindings)/i.test(readFileSync(file,'utf8').replace(/^\s*#.*$/gm,''))){codexDefaultKeys=false;break;}}catch(e:any){if(e?.code!=='ENOENT'&&e?.code!=='ENOTDIR'){codexDefaultKeys=false;break;}}
  }
  return {claudeSessionPicker,codexDefaultKeys};
}
