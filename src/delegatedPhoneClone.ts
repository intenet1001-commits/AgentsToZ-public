import {execFile} from 'node:child_process';
import {createCipheriv,createDecipheriv,randomBytes,randomUUID} from 'node:crypto';
import {constants,existsSync,openSync,closeSync,writeFileSync,renameSync,unlinkSync,fsyncSync} from 'node:fs';
import {homedir} from 'node:os';
import {isAbsolute,join} from 'node:path';
import {promisify} from 'node:util';
import {createProductionPromptGuideKeyProvider,promptGuideDirectory,readPromptGuideFile,syncPromptGuideDirectory,type PromptGuideKeyProvider} from './promptGuideKeyProvider';
import {boundedVoiceResponse} from './voiceRealtimeProvider';
import {phoneWavPcm} from './delegatedPhoneNative';
import {PHONE_CONSENT_KO,PHONE_CLOUD_PROJECT_ID_HELP,PHONE_PREVIEW,validPhoneCloudProjectId} from './delegatedPhonePilotProtocol';
import {PhonePilotError} from './delegatedPhonePilotHost';

type PersonalVoice = {project:string; key:string};
const maxKeyBytes = 400_000;
const aad = 'agentstoz-delegated-phone-voice-v1';
const language = 'ko-KR';
const error = (message: string) => new PhonePilotError(message);
const cloningUnavailable = '이 Google Cloud 프로젝트에서 Instant Custom Voice API에 접근할 수 없습니다. Google의 사용 승인을 확인하세요. Gemini 기본 음성은 선택할 수 있습니다.';
const verifyRecording = (raw: unknown) => {
  if (typeof raw !== 'string' || raw.length > 427_000 || !/^[a-z0-9+/]+={0,2}$/i.test(raw)) throw error('동의와 내 목소리를 각각 녹음하세요.');
  const wave = Buffer.from(raw,'base64');
  if (phoneWavPcm(wave,16_000).length < 32_000) throw error('녹음을 1초 이상 진행하세요.');
  return raw;
};
async function googleAccessToken(signal: AbortSignal) {
  const gcloud = ['/opt/homebrew/bin/gcloud','/usr/local/bin/gcloud',join(homedir(),'google-cloud-sdk/bin/gcloud')].find(existsSync);
  if (!gcloud) throw error('Google Cloud CLI를 설치하고 Application Default Credentials를 연결하세요.');
  const configuredPython = process.env.CLOUDSDK_PYTHON;
  const uvPython = [14,13,12,11,10].map(minor =>
    join(homedir(),'.local/share/uv/python',`cpython-3.${minor}-macos-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-none/bin/python3`),
  ).find(existsSync);
  const python = configuredPython && isAbsolute(configuredPython) && existsSync(configuredPython) ? configuredPython : uvPython;
  try {
    const {stdout} = await promisify(execFile)(gcloud,['auth','application-default','print-access-token','--quiet'],
      {signal,timeout:12_000,maxBuffer:32_768,env:{
        HOME:homedir(),PATH:'/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',CLOUDSDK_CORE_DISABLE_PROMPTS:'1',
        ...(python?{CLOUDSDK_PYTHON:python}:{}),
      }});
    const token = stdout.trim();
    if (!/^[a-zA-Z0-9._~-]{20,8192}$/.test(token)) throw Error();
    return token;
  } catch (cause) {
    const stderr = (cause as {stderr?:unknown})?.stderr;
    if (typeof stderr==='string' && /python.*(no longer supported|compatible version)/is.test(stderr)) {
      throw error('Google Cloud CLI를 실행할 수 있는 Python을 설치하거나 CLOUDSDK_PYTHON을 설정하세요.');
    }
    throw error('Google Cloud CLI의 Application Default Credentials를 확인하세요.');
  }
}

export function createDelegatedPhoneClone(directory: string, options: {
  auth?: typeof googleAccessToken; request?: typeof fetch; keyProvider?: PromptGuideKeyProvider;
} = {}) {
  const file = join(directory,'delegated-phone-voice.v1.json');
  const provider = options.keyProvider ?? createProductionPromptGuideKeyProvider({appDataDir:directory,
    namespace:{keychainService:'com.agentstoz.delegated-phone-voice.v1',keychainAccount:'personal-voice',dpapiFile:'phone-voice.v1.key.dpapi',dpapiEntropy:aad}});
  let pending: {id:string; voice:PersonalVoice; expires:number} | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;

  function clearPreview() { clearTimeout(expiry); expiry=undefined; pending=undefined; }
  async function google(project:string,token:string,operation:'voices:generateVoiceCloningKey'|'text:synthesize',
    body:object,signal:AbortSignal) {
    return (options.request ?? fetch)('https://texttospeech.googleapis.com/v1beta1/'+operation,{
      method:'POST', redirect:'error',headers:{Authorization:'Bearer '+token,'x-goog-user-project':project,'Content-Type':'application/json'},
      body:JSON.stringify(body),signal:AbortSignal.any([signal,AbortSignal.timeout(18_000)]),
    }).catch(() => { throw error('Google Cloud Text-to-Speech 연결에 실패했습니다. 잠시 후 다시 시도하세요.'); });
  }
  async function googleResult(project:string,token:string,operation:'voices:generateVoiceCloningKey'|'text:synthesize',
    body:object,signal:AbortSignal) {
    const res = await google(project,token,operation,body,signal);
    if (!res.ok) {
      void res.body?.cancel().catch(()=>{});
      if (res.status===404) throw error(cloningUnavailable);
      if (res.status===401) throw error('Google Cloud CLI의 Application Default Credentials를 확인하세요.');
      if (res.status===403) throw error('Google Cloud 프로젝트의 Text-to-Speech API 권한과 Instant Custom Voice 사용 승인을 확인하세요.');
      if (res.status===429) throw error('Google Cloud 사용량 한도에 도달했습니다. 잠시 후 다시 시도하세요.');
      if (res.status===400 && operation==='voices:generateVoiceCloningKey') {
        throw error('Google Cloud가 음성 복제 요청을 거절했습니다. 표시된 동의 문장과 두 녹음을 확인하세요.');
      }
      throw error('Google Cloud가 합성 요청을 완료하지 못했습니다. 잠시 후 다시 시도하세요.');
    }
    return JSON.parse(await boundedVoiceResponse(res,900_000)) as {audioContent?:unknown;voiceCloningKey?:unknown};
  }
  async function synthesize(voice:PersonalVoice,token:string,text:string,signal:AbortSignal) {
    const result = await googleResult(voice.project,token,'text:synthesize',{
      input:{text},voice:{languageCode:language,voiceClone:{voiceCloningKey:voice.key}},
      audioConfig:{audioEncoding:'LINEAR16',sampleRateHertz:24_000},
    },signal);
    if (typeof result.audioContent !== 'string') throw error('합성 음성을 확인하지 못했습니다.');
    const wav = Buffer.from(result.audioContent,'base64');
    return {wav,pcm:phoneWavPcm(wav)};
  }
  async function read(): Promise<PersonalVoice> {
    const raw = readPromptGuideFile(file,600_000);
    if (!raw) throw error('등록된 내 목소리가 없습니다.');
    const key = await provider.read();
    if (!key) throw error('내 목소리 저장소의 Keychain 접근을 확인하세요.');
    let plaintext: Buffer | undefined;
    try {
      const stored = JSON.parse(raw.toString());
      if (stored.version !== 1) throw Error();
      const cipher = createDecipheriv('aes-256-gcm',key,Buffer.from(stored.iv,'base64'));
      cipher.setAAD(Buffer.from(aad));cipher.setAuthTag(Buffer.from(stored.tag,'base64'));
      plaintext=Buffer.concat([cipher.update(Buffer.from(stored.data,'base64')),cipher.final()]);
      const voice = JSON.parse(plaintext.toString()) as PersonalVoice;
      if (typeof voice.project!=='string' || !validPhoneCloudProjectId(voice.project) || typeof voice.key!=='string' || !voice.key || voice.key.length>maxKeyBytes) throw Error();
      return voice;
    } catch { throw error('등록된 내 목소리를 읽지 못했습니다.'); }
    finally { key.fill(0); plaintext?.fill(0); }
  }
  async function save(voice:PersonalVoice) {
    promptGuideDirectory(directory,true);
    const key = await provider.read() ?? (existsSync(file) ? null : await provider.create());
    if (!key) throw error('내 목소리 저장소의 Keychain 접근을 확인하세요.');
    const plaintext = Buffer.from(JSON.stringify(voice)), iv = randomBytes(12);
    const temp = file+'.'+randomUUID()+'.tmp';
    let fd: number | undefined;
    try {
      const cipher = createCipheriv('aes-256-gcm',key,iv);
      cipher.setAAD(Buffer.from(aad));
      const data = Buffer.concat([cipher.update(plaintext),cipher.final()]);
      fd=openSync(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
      writeFileSync(fd,JSON.stringify({version:1,iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),data:data.toString('base64')}));
      fsyncSync(fd);closeSync(fd);fd=undefined;renameSync(temp,file);syncPromptGuideDirectory(directory);
    } finally {
      key.fill(0);plaintext.fill(0);
      if(fd!==undefined)closeSync(fd);
      try{unlinkSync(temp);}catch{}
    }
  }

  return {
    hasVoice: () => existsSync(file),
    async open(signal:AbortSignal) {
      const voice = await read();
      const token = await (options.auth ?? googleAccessToken)(signal);
      signal.throwIfAborted();
      return async (text:string,turn:AbortSignal) => {
        // Keep one short utterance within the native playback budget.
        const message = text.trim();
        if (!message || Array.from(message).length > 220) throw error('합성 음성 문장이 너무 깁니다.');
        return (await synthesize(voice,token,message,AbortSignal.any([signal,turn]))).pcm;
      };
    },
    async perform(input:Record<string,unknown>) {
      if (input.action==='clone.check') {
        if (Object.keys(input).length!==2 || typeof input.project!=='string' || !validPhoneCloudProjectId(input.project)) throw error(PHONE_CLOUD_PROJECT_ID_HELP);
        const signal=AbortSignal.timeout(32_000);
        const token=await (options.auth ?? googleAccessToken)(signal);
        // A missing required payload can establish that Google routes the method.
        // It cannot establish that this account can create a clone with real audio.
        const res=await google(input.project,token,'voices:generateVoiceCloningKey',{},signal);
        void res.body?.cancel().catch(()=>{});
        if (res.status===404) throw error(cloningUnavailable);
        if (res.status===401) throw error('Google Cloud CLI의 Application Default Credentials를 확인하세요.');
        if (res.status===403) throw error('Google Cloud 프로젝트의 Text-to-Speech API 권한과 Instant Custom Voice 사용 승인을 확인하세요.');
        if (res.status===400) return {reachable:true};
        throw error('Google Cloud의 음성 복제 API 접근 상태를 확인하지 못했습니다. 잠시 후 다시 시도하세요.');
      }
      if (input.action==='clone.prepare') {
        if (Object.keys(input).length!==4 || typeof input.project!=='string' || !validPhoneCloudProjectId(input.project)) throw error(PHONE_CLOUD_PROJECT_ID_HELP);
        clearPreview();
        const signal=AbortSignal.timeout(50_000);
        const consent=verifyRecording(input.consent), reference=verifyRecording(input.reference);
        const token=await (options.auth ?? googleAccessToken)(signal);
        const project=input.project;
        const audio=(content:string)=>({audio_config:{audio_encoding:'LINEAR16'},content});
        const result=await googleResult(project,token,'voices:generateVoiceCloningKey',{
          reference_audio:audio(reference),voice_talent_consent:audio(consent),consent_script:PHONE_CONSENT_KO,language_code:language,
        },signal);
        if (typeof result.voiceCloningKey!=='string' || !result.voiceCloningKey || result.voiceCloningKey.length>maxKeyBytes) throw error('Google Cloud에서 합성 음성을 만들지 못했습니다.');
        const voice={project,key:result.voiceCloningKey};
        const {wav}=await synthesize(voice,token,PHONE_PREVIEW,signal);
        const id=randomUUID(), expires=Date.now()+5*60_000;
        pending={id,voice,expires};expiry=setTimeout(clearPreview,5*60_000);expiry.unref?.();
        return {id,wav:wav.toString('base64')};
      }
      if (input.action==='clone.approve' && Object.keys(input).length===2) {
        if (!pending || input.id!==pending.id || pending.expires<=Date.now()) throw error('합성 음성 미리듣기가 만료됐습니다.');
        await save(pending.voice);clearPreview();
        return {saved:true};
      }
      if (Object.keys(input).length!==1) throw error('내 목소리 요청을 확인하세요.');
      if (input.action==='clone.discard') {clearPreview();return {discarded:true};}
      if (input.action==='clone.delete') {
        clearPreview();
        if (existsSync(file)) {unlinkSync(file);syncPromptGuideDirectory(directory);}
        return {deleted:true};
      }
      throw error('내 목소리 요청을 확인하세요.');
    },
  };
}
