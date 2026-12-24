import { existsSync, lstatSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { agySettingsPath } from './agyEffortSettings';
import { readLocalMetadataFile } from './localMetadataFile';
import { saveToken } from './memorySaveContract';
import {macStubIsSafeToRunSync} from './macDeveloperToolsGuard';

export interface AgyWorkroomContextReading {
  sessionId: string;
  transcriptDirDigest: string;
  capturedAt: number;
  usedPercent: number;
  modelWindowKey?: string;
  usageKey?: string;
}

export interface AgyWorkroomContext {
  args: string[];
  read: () => AgyWorkroomContextReading | null;
  close: () => void;
}

export function saveAgyContextReadingMatches(reading:AgyWorkroomContextReading|null,sessionId:string,digest:string,now:number):boolean{
  return !!reading&&reading.sessionId===sessionId&&reading.transcriptDirDigest===digest
    &&reading.usedPercent>=80&&reading.capturedAt<=now&&now-reading.capturedAt<=5*60_000;
}

/** Compare native readings only when both describe the same model, effort and window. */
export function compareAgyContextReadings(before:AgyWorkroomContextReading,after:AgyWorkroomContextReading,completedAt:number,now:number){
  if(after.sessionId!==before.sessionId||after.transcriptDirDigest!==before.transcriptDirDigest
    ||!before.modelWindowKey||before.modelWindowKey!==after.modelWindowKey
    ||!before.usageKey||!after.usageKey||before.usageKey===after.usageKey
    ||!(after.capturedAt>=completedAt&&after.capturedAt>before.capturedAt&&after.capturedAt<=now))return;
  return {beforePercent:before.usedPercent,afterPercent:after.usedPercent};
}

const script = `import hashlib, json, os, re, sys, tempfile, time
destination = sys.argv[1]
reading = None
def transcript_directory(event):
    session = event.get('conversation_id')
    if not isinstance(session,str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,160}',session):
        return None
    source = os.path.expanduser(event.get('transcript_path') or '')
    if not os.path.isabs(source) or os.path.basename(source) not in ('transcript.jsonl','transcript_full.jsonl'):
        return None
    tail = (session,'.system_generated','logs')
    desktop = os.path.join(os.path.realpath(os.path.expanduser('~/.gemini/antigravity/brain')),*tail)
    cli = os.path.join(os.path.realpath(os.path.expanduser('~/.gemini/antigravity-cli/brain')),*tail)
    directory = os.path.realpath(os.path.dirname(source))
    if directory in (cli,desktop) and os.path.isfile(os.path.join(directory,'transcript.jsonl')):
        return directory
    # The CLI status line can advertise the desktop path even when only the CLI log exists.
    if directory == desktop and not os.path.lexists(source) and os.path.realpath(cli) == cli and os.path.isfile(os.path.join(cli,'transcript.jsonl')):
        return cli
    return None
try:
    data = sys.stdin.buffer.read(65537)
    if len(data) <= 65536:
        event = json.loads(data)
        version = [int(x) for x in event.get('version','').split('.')]
        window = event.get('context_window') or {}
        if (event.get('product') == 'antigravity' and len(version) == 3 and version >= [1,5,18]
            and event.get('agent_state') == 'idle'
            and event.get('pending_input_count',0) == 0 and not event.get('tool_confirmation_pending')
            and event.get('task_count',0) == 0 and not any(a.get('status') != 'completed' for a in event.get('subagents',[]))
            and window.get('context_window_size',0) > 0 and isinstance(window.get('current_usage'),dict)):
            directory = transcript_directory(event)
            if directory:
                reading = dict(sessionId=event.get('conversation_id'), transcriptDirDigest=hashlib.sha256(directory.encode()).hexdigest(),
                    capturedAt=time.time_ns() // 1000000, usedPercent=window.get('used_percentage'))
                model = event.get('model') or {}
                model_id, effort = model.get('id'), model.get('effort')
                size = window.get('context_window_size')
                usage = window['current_usage']
                counts = [usage.get(key) for key in ('input_tokens','output_tokens','cache_creation_input_tokens','cache_read_input_tokens')]
                if (isinstance(model_id,str) and 0 < len(model_id) <= 256 and type(size) is int and size > 0
                        and (effort is None or isinstance(effort,str) and 0 < len(effort) <= 32)
                        and any(type(value) is int and value > 0 for value in counts)
                        and all(value is None or type(value) is int and value >= 0 for value in counts)):
                    reading['modelWindowKey'] = hashlib.sha256(json.dumps([model_id,effort,size]).encode()).hexdigest()
                    reading['usageKey'] = hashlib.sha256(json.dumps(counts).encode()).hexdigest()
except (AttributeError, TypeError, ValueError, OSError):
    pass
temp = None
try:
    fd, temp = tempfile.mkstemp(dir=os.path.dirname(destination))
    with os.fdopen(fd,'w') as output:
        json.dump(reading,output,allow_nan=False)
    os.replace(temp,destination)
except (OSError, ValueError):
    if temp:
        try: os.unlink(temp)
        except OSError: pass
`;

function settingsObject(text: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch { return null; }
}

const quote = (text: string) => "'" + text.replaceAll("'", "'\"'\"'") + "'";

/** Use the provider's session-only status line and leave the account's configured status line intact. */
export function createAgyWorkroomContext(accountArgs: readonly string[], env: Record<string, string | undefined>,
  host: {platform?: NodeJS.Platform; developerToolsPresent?: () => boolean} = {}): AgyWorkroomContext | null {
  const settingsPath = agySettingsPath(env);
  if (!settingsPath || !existsSync('/usr/bin/python3')) return null;
  // On a Mac without Apple developer tools /usr/bin/python3 is a stub that opens an installer window on every status-line
  // refresh. The session then simply runs without this context line (src/macDeveloperToolsGuard.ts).
  if (!macStubIsSafeToRunSync(host.platform ?? process.platform, '/usr/bin/python3', host.developerToolsPresent)) return null;
  try {
    lstatSync(settingsPath);
    const text = readLocalMetadataFile(settingsPath, 65536);
    const settings = text === null ? null : settingsObject(text);
    if (!settings || 'statusLine' in settings) return null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return null;
  }
  const index = accountArgs.indexOf('--settings');
  const options = index === -1 ? {} : settingsObject(accountArgs[index + 1] ?? '');
  if (!options || 'statusLine' in options || accountArgs.some((arg, i) => arg.startsWith('--settings=') || arg === '--settings' && i !== index))
    return null;

  const directory = mkdtempSync(join(tmpdir(), 'agentstoz-agy-context-'));
  const sample = join(directory, 'status.json');
  const statusLine = {type: 'command', stack_with_default: true, command: '/usr/bin/python3 -c ' + quote(script) + ' ' + quote(sample)};
  const args = [...accountArgs];
  args.splice(index === -1 ? args.length : index, index === -1 ? 0 : 2, '--settings', JSON.stringify({...options, statusLine}));
  return {
    args,
    read: () => {
      const text = readLocalMetadataFile(sample, 512);
      const value = text === null ? null : settingsObject(text);
      if (!value || !saveToken(value.sessionId) || typeof value.transcriptDirDigest !== 'string' || !/^[a-f0-9]{64}$/.test(value.transcriptDirDigest)
        || typeof value.capturedAt !== 'number' || !Number.isSafeInteger(value.capturedAt)
        || typeof value.usedPercent !== 'number' || !Number.isFinite(value.usedPercent) || value.usedPercent < 0 || value.usedPercent > 100)
        return null;
      const {modelWindowKey,usageKey}=value;
      const bound=typeof modelWindowKey==='string'&&/^[a-f0-9]{64}$/.test(modelWindowKey)
        &&typeof usageKey==='string'&&/^[a-f0-9]{64}$/.test(usageKey);
      return {sessionId:value.sessionId,transcriptDirDigest:value.transcriptDirDigest,capturedAt:value.capturedAt,usedPercent:value.usedPercent,
        ...(bound?{modelWindowKey,usageKey}:{})};
    },
    close: () => { try { rmSync(directory, {recursive: true, force: true}); } catch { /* No reading survives a closed session. */ } },
  };
}
