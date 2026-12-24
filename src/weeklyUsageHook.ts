/** Hook script revision. The file keeps its installed name (`statusline-v1.py`), so the CLI setting never changes on an
 *  upgrade: WeeklyUsageHost replaces an older app-written copy in place (RELEASED_WEEKLY_USAGE_HOOK_SHA256). */
export const WEEKLY_USAGE_HOOK_VERSION=6;
/** sha256 of every hook the app has written before, so only an unmodified app copy is ever replaced. Add the previous
 *  hash here whenever WEEKLY_USAGE_HOOK changes. */
export const RELEASED_WEEKLY_USAGE_HOOK_SHA256:readonly string[]=[
 '8fb5e5b54672dd7f34eee11a75b6f6e619bc63afd87ba61ec65777bfec1ffc27', // v1 (a0c1fda6): weekly quota only
 'bb1178c114f8c156e164a37c09119ac5a4516d8ac0dd7bb32351216fa0c5fd73', // v2: quota and context
 '2d39e1d3c8a89d59027991ba962df920e4c9bfd785bd5e56ab919dc66af9be8c', // v3: + Workroom observations
 '120dc67c5910d8e4f1b571213d821705e8125e30348f25317b3a92b33096e9de', // v4: + Claude account observations
 'f624b53c69e41fbac148046c2d4d2cc1fe14b2b344e7c0e32aadc2e0a13c07a5', // v5: + Antigravity account observations
];
/**
 * Runs only on the provider's native statusline event; never reads a transcript or credentials.
 * v2 also writes Claude's context snapshot `<appData>/context/<session_id>.json` for 「최근 AI 세션」 (api-server
 * `/api/context-usage`, the dock's Compact·Clear): numbers, folders, model and the terminal identifiers below only.
 * The snapshot is a disposable UI file: atomic replace, 0600, no fsync, at most one write per 15 s while unchanged,
 * and any failure is ignored so the original statusline still runs with the same input and output.
 * v4 also leaves Claude's weekly figure per CLI setup folder (`<root>/accounts/<sha256 of the folder>.json`), wherever that
 * Claude runs — a terminal, an IDE, a Workroom — so an account's figure is not limited to Workrooms
 * (src/claudeAccountWeeklyUsage.ts reads it). The folder is the account: CLAUDE_CONFIG_DIR, or ~/.claude for this Mac's
 * own login. A session whose environment replaces the login (API key, token, another provider) leaves nothing.
 * v6 also keeps Claude's five-hour window as `session` ({remainingPercent, resetsAt} or null) next to `buckets` in the
 * same three files, for the phone's 사용량 tab (src/usageLimits.ts). `buckets` stays weekly-only: an older reader never
 * sees a key it does not read, and a five-hour figure is never a weekly one.
 */
export const WEEKLY_USAGE_HOOK=String.raw`# AgentsToZ statusline hook v6 (weekly quota, five-hour window and per-account observations)
import sys,json,os,re,stat,tempfile,datetime,subprocess,math,signal,time
provider,root=sys.argv[1:3]
agy_home=sys.argv[3] if provider=='agy' and len(sys.argv)==4 else None
agy_settings_dir=os.path.join(agy_home,'.gemini','antigravity-cli') if agy_home else None
previous_path=os.path.join(agy_settings_dir,'.agentstoz-weekly-previous.json') if agy_settings_dir else os.path.join(root,provider+'-previous.json')
if agy_home and os.path.realpath(os.environ.get('HOME') or '')!=agy_home: sys.exit(0)
active=os.environ.get('AGENTSTOZ_WEEKLY_HOOK_ACTIVE','').split(',')
if provider in active: sys.exit(0)
raw=sys.stdin.buffer.read(1048577)
captured_at=datetime.datetime.now(datetime.timezone.utc)
def safe_file(path):
 s=os.lstat(path)
 if not stat.S_ISREG(s.st_mode) or s.st_nlink!=1 or s.st_uid!=os.getuid(): raise ValueError('unsafe file')
 return path
def numeric(n): return isinstance(n,(int,float)) and not isinstance(n,bool) and math.isfinite(n)
d={}
session=None
try:
 d=json.loads(raw) if len(raw)<=1048576 else {}
 entries=[]
 if provider=='claude':
  w=(d.get('rate_limits') or {}).get('seven_day') or {}
  p=w.get('used_percentage')
  at=w.get('resets_at')
  if numeric(p) and 0<=p<=100: entries.append({'label':'주간','remainingPercent':round(100-p,1),'resetsAt':at if numeric(at) and at>0 else None})
  h=(d.get('rate_limits') or {}).get('five_hour') or {}
  hp=h.get('used_percentage'); hat=h.get('resets_at')
  if entries and numeric(hp) and 0<=hp<=100: session={'remainingPercent':round(100-hp,1),'resetsAt':hat if numeric(hat) and hat>0 else None}
 elif provider=='agy':
  for key,w in (d.get('quota') or {}).items():
   if len(entries)>=8: break
   if 'weekly' not in key.lower().replace('_','-').split('-') or not isinstance(w,dict) or w.get('disabled'): continue
   p=w.get('remaining_fraction')
   if not numeric(p) or not 0<=p<=1: continue
   at=w.get('reset_time'); timestamp=None
   try: timestamp=datetime.datetime.fromisoformat(at.replace('Z','+00:00')).timestamp() if isinstance(at,str) else None
   except Exception: pass
   label='Gemini' if 'gemini' in key.lower() else 'Claude/GPT' if any(x in key.lower() for x in ('claude','gpt')) else '추가 한도'
   entries.append({'label':label,'remainingPercent':round(p*100,1),'resetsAt':timestamp})
 if not agy_home and (entries or (any(k in d for k in ('context_window','rate_limits','quota')) and not os.path.exists(os.path.join(root,provider+'.json')))):
  s=os.lstat(root)
  if not stat.S_ISDIR(s.st_mode) or stat.S_ISLNK(s.st_mode) or s.st_uid!=os.getuid() or s.st_mode&0o077: raise ValueError('unsafe root')
  now=datetime.datetime.now(datetime.timezone.utc);write=True
  try:
   with open(safe_file(os.path.join(root,provider+'.json')),encoding='utf-8') as f: old=json.loads(f.read(16384))
   age=(now-datetime.datetime.fromisoformat(old['checkedAt'])).total_seconds()
   if old.get('buckets')==entries and old.get('session')==session and 0<=age<30: write=False
  except Exception: pass
  if write:
   payload={'version':1,'provider':provider,'checkedAt':now.isoformat(),'buckets':entries}
   if provider=='claude': payload['session']=session
   fd,path=tempfile.mkstemp(prefix='.quota-',dir=root)
   try:
    with os.fdopen(fd,'w',encoding='utf-8') as f: json.dump(payload,f,ensure_ascii=False);f.flush();os.fsync(f.fileno())
    os.replace(path,os.path.join(root,provider+'.json'))
   finally:
    if os.path.exists(path): os.unlink(path)
except Exception: pass
# Account reads are bound to the actual CLI HOME. Only Keychain file metadata is read; neither the statusline payload
# nor Keychain contents are stored. Managed observations never feed the original login's aggregate or stop rules.
try:
 override=('GEMINI_API_KEY','GOOGLE_API_KEY','GOOGLE_APPLICATION_CREDENTIALS','GOOGLE_GENAI_USE_VERTEXAI','AGY_ADC_AUTH','ANTIGRAVITY_APP_DATA_DIR','ANTIGRAVITY_CONFIG_REL_DIR','ANTIGRAVITY_GEMINI_DIR')
 home=os.environ.get('HOME')
 if provider=='agy' and entries and home and not any(os.environ.get(k) for k in override):
  home=os.path.realpath(home)
  if agy_home and home!=agy_home: raise ValueError('different account home')
  directory=agy_settings_dir or root
  folder=os.lstat(directory)
  if not stat.S_ISDIR(folder.st_mode) or folder.st_uid!=os.getuid() or folder.st_mode&0o022: raise ValueError('unsafe directory')
  keychain=os.path.join(home,'Library','Keychains','login.keychain-db')
  if agy_home and os.readlink(keychain)!='agentstoz-agy.keychain-db': raise ValueError('different account keychain')
  key=os.stat(keychain)
  if not stat.S_ISREG(key.st_mode) or key.st_uid!=os.getuid() or key.st_mode&0o022: raise ValueError('unsafe keychain')
  stamp=':'.join(str(v) for v in (key.st_dev,key.st_ino,key.st_mtime_ns//1000000,key.st_ctime_ns//1000000,key.st_size))
  target=os.path.join(directory,'.agentstoz-weekly-usage.json' if agy_home else 'agy-account.json'); write=True
  try:
   with open(safe_file(target),encoding='utf-8') as f: old=json.loads(f.read(4096))
   old_at=datetime.datetime.fromisoformat(old['checkedAt'].replace('Z','+00:00'))
   if old_at>=captured_at or old.get('epoch')==stamp and old.get('home')==home and old.get('buckets')==entries and (captured_at-old_at).total_seconds()<30: write=False
  except Exception: pass
  if write:
   payload={'version':1,'home':home,'epoch':stamp,'checkedAt':captured_at.isoformat(),'buckets':entries}
   fd,path=tempfile.mkstemp(prefix='.agy-usage-',dir=directory)
   try:
    with os.fdopen(fd,'w',encoding='utf-8') as f: json.dump(payload,f,ensure_ascii=False)
    os.replace(path,target)
   finally:
    if os.path.exists(path): os.unlink(path)
except Exception: pass
# Per-account observation: the CLI setup folder this Claude runs with names the account (its own folder for an added
# account, ~/.claude for this Mac's login). Not written when the environment replaces that folder's login. At most 64
# files of 4 KB; one write per 30 s while unchanged. The host checks the folder, its hook and its login before showing it.
try:
 import hashlib
 override=('CLAUDE_CODE_OAUTH_TOKEN','ANTHROPIC_API_KEY','ANTHROPIC_AUTH_TOKEN','ANTHROPIC_CUSTOM_HEADERS','CLAUDE_CODE_USE_BEDROCK','CLAUDE_CODE_USE_VERTEX','CLAUDE_CODE_USE_FOUNDRY','ANTHROPIC_BASE_URL')
 if provider=='claude' and entries and not any(os.environ.get(k) for k in override):
  config=os.environ.get('CLAUDE_CONFIG_DIR') or os.path.join(os.environ.get('HOME') or os.path.expanduser('~'),'.claude')
  if not os.path.isabs(config) or len(config)>1024 or any(c in config for c in '\0\r\n'): raise ValueError('unsafe setup folder')
  config=os.path.realpath(config)
  s=os.lstat(root)
  if not stat.S_ISDIR(s.st_mode) or stat.S_ISLNK(s.st_mode) or s.st_uid!=os.getuid() or s.st_mode&0o077: raise ValueError('unsafe root')
  directory=os.path.join(root,'accounts')
  try: os.mkdir(directory,0o700)
  except FileExistsError: pass
  s=os.lstat(directory)
  if not stat.S_ISDIR(s.st_mode) or stat.S_ISLNK(s.st_mode) or s.st_uid!=os.getuid() or s.st_mode&0o077: raise ValueError('unsafe directory')
  target=os.path.join(directory,hashlib.sha256(config.encode('utf-8')).hexdigest()+'.json'); write=True
  try:
   with open(safe_file(target),encoding='utf-8') as f: old=json.loads(f.read(4096))
   old_at=datetime.datetime.fromisoformat(old['checkedAt'].replace('Z','+00:00'))
   if old_at>=captured_at or old.get('buckets')==entries and old.get('session')==session and (captured_at-old_at).total_seconds()<30: write=False
  except Exception: pass
  if write and not os.path.lexists(target):
   names=[]
   with os.scandir(directory) as items:
    for i,item in enumerate(items):
     if i>=1024: write=False; break
     if re.fullmatch(r'[0-9a-f]{64}\.json',item.name):
      st=item.stat(follow_symlinks=False)
      if stat.S_ISREG(st.st_mode) and st.st_uid==os.getuid(): names.append((st.st_mtime_ns,item.path))
   if write and len(names)>=64:
    for _,path in sorted(names)[:len(names)-63]: os.unlink(path)
  if write:
   payload={'version':1,'provider':'claude','configDirectory':config,'checkedAt':captured_at.isoformat(),'buckets':entries,'session':session}
   fd,path=tempfile.mkstemp(prefix='.account-',dir=directory)
   try:
    with os.fdopen(fd,'w',encoding='utf-8') as f: json.dump(payload,f,ensure_ascii=False)
    os.replace(path,target)
   finally:
    if os.path.exists(path): os.unlink(path)
except Exception: pass
# Only a Claude Workroom with a per-PTY generation may leave this additional observation. The host independently
# checks that both IDs and the generation still belong to the live session before it displays a profile's value.
try:
 import fcntl # Workroom captures require Unix locking; without it only the original statusline continues.
 uid=re.compile(r'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}')
 workroom=os.environ.get('AGENTSTOZ_WORKROOM_SESSION_ID',''); generation=os.environ.get('AGENTSTOZ_WEEKLY_USAGE_GENERATION','')
 owner=int(os.environ.get('AGENTSTOZ_WEEKLY_USAGE_OWNER_PID','0'))
 sid=d.get('session_id') if isinstance(d,dict) else None
 if provider=='claude' and uid.fullmatch(workroom) and uid.fullmatch(generation) and owner>1 and isinstance(sid,str) and uid.fullmatch(sid) and entries:
  s=os.lstat(root)
  if not stat.S_ISDIR(s.st_mode) or stat.S_ISLNK(s.st_mode) or s.st_uid!=os.getuid() or s.st_mode&0o077: raise ValueError('unsafe root')
  directory=os.path.join(root,'workrooms')
  try: os.mkdir(directory,0o700)
  except FileExistsError: pass
  s=os.lstat(directory)
  if not stat.S_ISDIR(s.st_mode) or stat.S_ISLNK(s.st_mode) or s.st_uid!=os.getuid() or s.st_mode&0o077: raise ValueError('unsafe directory')
  stem=workroom+'.'+generation
  lockpath=os.path.join(directory,'.capture.lock'); lockfd=os.open(lockpath,os.O_CREAT|os.O_RDWR|getattr(os,'O_NOFOLLOW',0),0o600)
  try:
   ls=os.fstat(lockfd)
   if not stat.S_ISREG(ls.st_mode) or ls.st_nlink!=1 or ls.st_uid!=os.getuid() or ls.st_mode&0o077: raise ValueError('unsafe lock')
   fcntl.flock(lockfd,fcntl.LOCK_EX|fcntl.LOCK_NB)
   target=os.path.join(directory,stem+'.json'); write=True
   # 256 disposable observations maximum, shared across sidecars under one lock. A full cache evicts only the
   # oldest validated observation, never a session or any other file; the affected session waits for its next event.
   if not os.path.lexists(target):
    count=0; scan_complete=True; candidates=[]
    with os.scandir(directory) as items:
     for i,item in enumerate(items):
      if i>=4096: scan_complete=False; break
      parts=item.name.rsplit('.',2)
      if len(parts)!=3 or not uid.fullmatch(parts[0]) or not uid.fullmatch(parts[1]) or parts[2]!='json': continue
      count+=1
      try:
       st=item.stat(follow_symlinks=False)
       if stat.S_ISREG(st.st_mode) and st.st_uid==os.getuid() and st.st_nlink==1 and not st.st_mode&0o077 and st.st_size<=16384:
        with open(safe_file(item.path),encoding='utf-8') as f: previous=json.loads(f.read(16384))
        if previous.get('version')==1 and previous.get('sessionId')==parts[0] and previous.get('generation')==parts[1]: candidates.append((st.st_mtime_ns,item.path))
      except Exception: pass
    if not scan_complete: write=False
    elif count>=256:
     if count==256 and candidates:
      try: os.unlink(min(candidates)[1])
      except Exception: write=False
     else: write=False
   else:
    try:
     existing=os.lstat(target)
     if not stat.S_ISREG(existing.st_mode) or existing.st_nlink!=1 or existing.st_uid!=os.getuid() or existing.st_mode&0o077 or existing.st_size>16384: write=False
    except Exception: write=False
   try:
    with open(safe_file(target),encoding='utf-8') as f: old=json.loads(f.read(16384))
    old_at=datetime.datetime.fromisoformat(old['checkedAt'].replace('Z','+00:00'))
    if old_at>=captured_at: write=False
    elif old.get('generation')==generation and old.get('providerSessionId')==sid and old.get('buckets')==entries and old.get('session')==session and (captured_at-old_at).total_seconds()<30: write=False
   except Exception: pass
   if write:
    payload={'version':1,'sessionId':workroom,'providerSessionId':sid,'generation':generation,'ownerPid':owner,'checkedAt':captured_at.isoformat(),'buckets':entries,'session':session}
    fd,path=tempfile.mkstemp(prefix='.weekly-',dir=directory)
    try:
     with os.fdopen(fd,'w',encoding='utf-8') as f: json.dump(payload,f,ensure_ascii=False)
     os.replace(path,target)
    finally:
     if os.path.exists(path): os.unlink(path)
  finally: os.close(lockfd)
except Exception: pass
# Claude context snapshot. The file name is the Claude session id, exactly as /api/context-usage reads it.
UUID=re.compile(r'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}')
def text(v,n):
 return v if isinstance(v,str) and 0<len(v)<=n and not any(c in v for c in '\0\r\n') else None
def number(v): return v if numeric(v) else None
try:
 sid=d.get('session_id') if provider=='claude' and isinstance(d,dict) else None
 window=d.get('context_window') if isinstance(sid,str) else None
 if isinstance(sid,str) and UUID.fullmatch(sid) and isinstance(window,dict):
  workspace=d.get('workspace') if isinstance(d.get('workspace'),dict) else {}
  model=d.get('model') if isinstance(d.get('model'),dict) else {}
  cost=d.get('cost') if isinstance(d.get('cost'),dict) else {}
  usage=window.get('current_usage') if isinstance(window.get('current_usage'),dict) else None
  context={k:number(window.get(k)) for k in ('context_window_size','used_percentage','remaining_percentage','total_input_tokens','total_output_tokens')}
  context['current_usage']={k:number(usage.get(k)) for k in ('input_tokens','output_tokens','cache_creation_input_tokens','cache_read_input_tokens')} if usage is not None else None
  # Where this Claude runs (src/sessionOrigin.ts). A Workroom is its own surface: Orca/cmux identifiers it inherited
  # from whatever opened this app are not its terminal. The Orca hook token is never read.
  env=os.environ;launch={}
  workroom=env.get('AGENTSTOZ_WORKROOM_SESSION_ID','')
  if UUID.fullmatch(workroom): launch['agentstozWorkroomSessionId']=workroom
  else:
   for key,name in (('orcaWorktreeId','ORCA_WORKTREE_ID'),('orcaPaneKey','ORCA_PANE_KEY'),('cmuxWorkspaceId','CMUX_WORKSPACE_ID'),('cmuxSurfaceId','CMUX_SURFACE_ID')):
    v=text(env.get(name),4096)
    if v: launch[key]=v
   launcher=env.get('AGENTSTOZ_EXTERNAL_CLAUDE_ID','')
   launcher_pid=env.get('AGENTSTOZ_EXTERNAL_CLAUDE_PID','')
   if UUID.fullmatch(launcher) and re.fullmatch(r'[1-9][0-9]{0,9}',launcher_pid):
    launch['agentstozExternalClaude']={'id':launcher,'pid':int(launcher_pid)}
  for key,name in (('termProgram','TERM_PROGRAM'),('termProgramVersion','TERM_PROGRAM_VERSION'),('claudeCodeEntrypoint','CLAUDE_CODE_ENTRYPOINT')):
   v=text(env.get(name),200)
   if v: launch[key]=v
  snapshot={'version':1,'sessionId':sid,'cwd':text(d.get('cwd'),4096) or text(workspace.get('current_dir'),4096),'projectDir':text(workspace.get('project_dir'),4096),
   'model':{'id':text(model.get('id'),200),'display_name':text(model.get('display_name'),200)},'contextWindow':context,
   'cost':{'total_cost_usd':number(cost.get('total_cost_usd'))},'launchContext':launch}
  directory=os.path.join(os.path.dirname(os.path.abspath(root)),'context')
  try: os.mkdir(directory,0o700)
  except FileExistsError: pass
  s=os.lstat(directory)
  if not stat.S_ISDIR(s.st_mode) or s.st_uid!=os.getuid() or s.st_mode&0o022: raise ValueError('unsafe context directory')
  target=os.path.join(directory,sid+'.json');existed=os.path.lexists(target);write=True
  if existed:
   try:
    with open(safe_file(target),encoding='utf-8') as f: old=json.loads(f.read(65536))
    age=time.time()-datetime.datetime.fromisoformat(old.pop('capturedAt')).timestamp()
    if old==snapshot and 0<=age<15: write=False
   except Exception: pass
  if write:
   snapshot['capturedAt']=datetime.datetime.now(datetime.timezone.utc).isoformat(timespec='milliseconds')
   fd,path=tempfile.mkstemp(prefix='.context-',dir=directory)
   try:
    with os.fdopen(fd,'w',encoding='utf-8') as f: json.dump(snapshot,f,ensure_ascii=False)
    os.replace(path,target)
   finally:
    if os.path.exists(path): os.unlink(path)
  if not existed:
   # A new conversation: drop this folder's own snapshots older than 30 days so the 5 s list read stays small.
   cutoff=time.time()-30*86400
   with os.scandir(directory) as items:
    for i,item in enumerate(items):
     if i>=4096: break
     name=item.name
     if not (name.endswith('.json') and UUID.fullmatch(name[:-5]) or name.startswith('.context-')): continue
     st=item.stat(follow_symlinks=False)
     if stat.S_ISREG(st.st_mode) and st.st_uid==os.getuid() and st.st_mtime<(cutoff if name.endswith('.json') else time.time()-86400): os.unlink(item.path)
except Exception: pass
# Preserve the original statusline's input/output. The private backup contains only that setting.
try:
 with open(safe_file(previous_path),encoding='utf-8') as f: previous=json.loads(f.read(65536))
 line=previous.get('statusLine') or {};command=line.get('command')
 if line.get('enabled') is not False and isinstance(command,str) and command:
  env=dict(os.environ);env['AGENTSTOZ_WEEKLY_HOOK_ACTIVE']=','.join([x for x in active if x in ('claude','agy')]+[provider])
  p=subprocess.Popen(command,shell=True,stdin=subprocess.PIPE,start_new_session=True,env=env)
  try: p.communicate(raw,timeout=3)
  except subprocess.TimeoutExpired:
   try: os.killpg(p.pid,signal.SIGKILL)
   except ProcessLookupError: pass
   p.communicate(timeout=1)
except Exception: pass
`;
