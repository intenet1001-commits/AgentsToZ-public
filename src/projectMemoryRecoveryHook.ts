import {generatedHookSubpath,unixActivityHookCommand} from './projectMemoryActivityHook';
import {AGY_EXTERNAL_CAPABILITY_ENV,AGY_EXTERNAL_PID_ENV,AGY_OBSERVATION_CAPABILITY_ENV,AGY_OBSERVATION_HEADER} from './preCompactionBridge';
export const RECOVERY_HOOK_MARKER='AGENTSTOZ_PRECOMPACTION_RECOVERY';
export const RECOVERY_HOOK_REL='.agent-memory/recovery-hook.py';
type RecoveryHookPhase='pre-compaction'|'periodic'|'stop';
/** Send metadata and a local Workroom proof without sending provider output,
 * prompts, tool results, or credentials. Failure never restarts the agent. */
export function recoveryHookScript(){return `#!/usr/bin/env python3
# ${RECOVERY_HOOK_MARKER}
import hashlib, json, os, stat, sys, time, urllib.request, urllib.error
agy_stop = sys.argv[1:3] == ['agy', 'stop']
def agy_desktop_completed_range(directory, session):
    root = os.path.realpath(os.path.expanduser('~/.gemini/antigravity/brain'))
    if not isinstance(session, str) or not session or session in ('.', '..') or os.sep in session:
        return None
    if directory != os.path.join(root, session, '.system_generated', 'logs'):
        return None
    path = os.path.join(directory, 'transcript.jsonl')
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        before = os.fstat(fd)
        if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or before.st_size <= 0:
            return None
        limit = max(0, before.st_size - 32000)
        start = max(0, limit - 1)
        tail = os.pread(fd, before.st_size - start, start)
        after = os.stat(path, follow_symlinks=False)
        stamp = lambda v: (v.st_dev, v.st_ino, v.st_size, v.st_mtime_ns, v.st_ctime_ns)
        if len(tail) != before.st_size - start or not tail.endswith(b'\\n') or stamp(before) != stamp(after):
            return None
        # Align the same bounded tail the host selects, including the user input before the final reply.
        if limit:
            boundary = tail.find(b'\\n') + 1
            if not boundary or boundary == len(tail):
                return None
            tail = tail[boundary:]
            start += boundary
        row = tail[tail.rfind(b'\\n', 0, len(tail) - 1) + 1:]
        value = json.loads(row)
        if value.get('type') != 'PLANNER_RESPONSE' or value.get('source') != 'MODEL' or value.get('status') != 'DONE':
            return None
        return dict(startByte=start, endByte=before.st_size, digest=hashlib.sha256(tail).hexdigest())
    finally:
        os.close(fd)
def capture():
    raw = sys.stdin.buffer.read(65537)
    if len(raw) > 65536:
        raise ValueError('hook metadata too large')
    value = json.loads(raw)
    agent, event = sys.argv[1:3]
    headers = {'Content-Type': 'application/json'}
    if agent == 'agy':
        workroom = os.environ.get('AGENTSTOZ_WORKROOM_SESSION_ID')
        capability = os.environ.get('${AGY_OBSERVATION_CAPABILITY_ENV}')
        # Restricted Workrooms have an ID but no observation capability.
        if workroom and (not agy_stop or not capability):
            return
        if agy_stop and (value.get('fullyIdle') is not True
            or value.get('terminationReason') not in ('NO_TOOL_CALL', 'model_stop')
            or value.get('error') not in (None, '')):
            return
        roots = value.get('workspacePaths')
        if not isinstance(roots, list) or len(roots) != 1:
            raise ValueError('ambiguous workspace')
        payload = dict(agent=agent, event='periodic', cwd=roots[0], sessionId=value.get('conversationId'), workspacePaths=roots)
        if agy_stop:
            transcript = value.get('transcriptPath')
            if not isinstance(transcript, str) or len(transcript) > 4096:
                raise ValueError('missing provider transcript')
            transcript = os.path.expanduser(transcript)
            parts = transcript.split(os.sep)
            if (not os.path.isabs(transcript) or len(parts) < 5
                or parts[-4:-1] != [payload['sessionId'], '.system_generated', 'logs']
                or parts[-1] not in ('transcript.jsonl', 'transcript_full.jsonl')):
                raise ValueError('unexpected provider transcript')
            directory = os.path.realpath(os.path.dirname(transcript))
            payload['agyTranscriptDirDigest'] = hashlib.sha256(directory.encode('utf-8')).hexdigest()
            prompt = value.get('lastUserInput')
            workspace = os.path.realpath(roots[0])
            # Native Antigravity CLI runs workspace hooks beside hooks.json, under .agents.
            if os.getcwd() in (workspace, os.path.join(workspace, '.agents')):
                if isinstance(prompt, str) and prompt.strip():
                    payload['agyPromptDigest'] = hashlib.sha256(prompt.strip().encode('utf-8')).hexdigest()
                elif not workroom:
                    # Desktop can omit lastUserInput even after persisting the finished reply.
                    try:
                        completed = agy_desktop_completed_range(directory, payload['sessionId'])
                        if completed:
                            payload['agyCompletedRange'] = completed
                    except (OSError, ValueError, AttributeError):
                        pass
            if workroom:
                if 'agyPromptDigest' not in payload:
                    return
                payload['agyWorkroom'] = dict(id=workroom, processId=os.getpid(), capturedAt=time.time_ns() // 1000000)
                headers['${AGY_OBSERVATION_HEADER}'] = capability
            elif 'agyPromptDigest' in payload:
                pid = os.environ.get('${AGY_EXTERNAL_PID_ENV}', '')
                external = os.environ.get('${AGY_EXTERNAL_CAPABILITY_ENV}')
                if external and pid.isascii() and pid.isdigit() and len(pid) <= 10 and int(pid) > 1:
                    payload['agyExternal'] = dict(pid=int(pid), capturedAt=time.time_ns() // 1000000)
                    headers['${AGY_OBSERVATION_HEADER}'] = external
    else:
        payload = dict(agent=agent, event=event, cwd=value.get('cwd'), sessionId=value.get('session_id'))
    request = urllib.request.Request('http://127.0.0.1:3001/api/project-memory/pre-compaction',
        data=json.dumps(payload).encode('utf-8'), headers=headers, method='POST')
    # Do not inherit system HTTP proxies or follow redirects with local metadata.
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs): return None
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    with opener.open(request, timeout=1 if payload['event'] == 'periodic' else 8) as response:
        receipt = json.loads(response.read(16385))
        if event == 'pre-compaction' and receipt.get('localCheckpointSaved') is True:
            print('AgentsToZ: encrypted recovery fragment saved; project memory and cloud backup are separate.', file=sys.stderr)
try:
    capture()
except Exception:
    print('AgentsToZ: recovery checkpoint not confirmed; check the local saving status.', file=sys.stderr)
finally:
    if agy_stop:
        print(json.dumps({'decision': 'stop'}))
`;
}
export function recoveryHookCommand(agent:'codex'|'claude'|'agy',subpath:string,event:RecoveryHookPhase){
  const command=unixActivityHookCommand(agent,subpath)
    .replaceAll('AGENTSTOZ_PROJECT_MEMORY_ACTIVITY',RECOVERY_HOOK_MARKER)
    .replaceAll('.agent-memory/activity-hook.sh',RECOVERY_HOOK_REL)
    .replace(`/bin/sh "$hook" ${agent}`,`python3 "$hook" ${agent} ${event}`);
  // Normalize the native workspace hook directory before the usual portable Git/worktree lookup.
  return agent==='agy'?command.replace('WORKING_ROOT="$(pwd -P)";',
    'WORKING_ROOT="$(pwd -P)"; case "$WORKING_ROOT" in */.agents) if [ -f "$WORKING_ROOT/hooks.json" ]; then WORKING_ROOT="${WORKING_ROOT%/.agents}"; fi;; esac;'):command;
}
/** True only for a command recoveryHookCommand would have generated, byte for byte (any subpath). */
export function isAgentsToZRecoveryHookCommand(command:string,agent:'codex'|'claude'|'agy',event:RecoveryHookPhase){
  const subpath=generatedHookSubpath(command);
  return subpath!==null&&command===recoveryHookCommand(agent,subpath,event);
}

export function withRecoveryHook(existing:Record<string,any>,agent:'codex'|'claude'|'agy',subpath:string):Record<string,any>{
  if(agent==='agy'){
    const prior=existing['agentstoz-recovery'];
    if(prior!==undefined&&(!prior||typeof prior!=='object'||Array.isArray(prior)))throw Error('기존 Antigravity 복구 훅 설정을 확인하세요.');
    const preserved=(event:'PreInvocation'|'Stop')=>{
      const rows=prior?.[event];
      if(rows!==undefined&&!Array.isArray(rows))throw Error('기존 Antigravity 복구 훅 설정을 확인하세요.');
      return (rows??[]).filter((hook:any)=>typeof hook?.command!=='string'||!hook.command.includes(RECOVERY_HOOK_MARKER));
    };
    const preInvocation=preserved('PreInvocation');
    const installed={...prior,Stop:[...preserved('Stop'),{type:'command',command:recoveryHookCommand(agent,subpath,'stop'),timeout:10}]};
    if(preInvocation.length)installed.PreInvocation=preInvocation;
    else delete installed.PreInvocation;
    return {...existing,'agentstoz-recovery':installed};
  }
  const hooks={...existing.hooks};
  for(const [event,phase] of [['PreCompact','pre-compaction'],['Stop','periodic']] as const){
    const rows=Array.isArray(hooks[event])?hooks[event]:[];
    const preserved=rows.flatMap((entry:any)=>{
      if(!entry||typeof entry!=='object'||!Array.isArray(entry.hooks))return [entry];
      const handlers=entry.hooks.filter((h:any)=>typeof h?.command!=='string'||!h.command.includes(RECOVERY_HOOK_MARKER));
      return handlers.length?[{...entry,hooks:handlers}]:[];
    });
    hooks[event]=[...preserved,{hooks:[{type:'command',command:recoveryHookCommand(agent,subpath,phase),timeout:10}]}];
  }
  return {...existing,hooks};
}
