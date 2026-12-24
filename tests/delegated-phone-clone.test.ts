import {expect,test} from 'bun:test';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createDelegatedPhoneClone} from '../src/delegatedPhoneClone';
import {phonePcmWav} from '../src/delegatedPhoneNative';
import {PHONE_CONSENT_KO} from '../src/delegatedPhonePilotProtocol';

test('access check sends no audio and identifies an unavailable cloning endpoint',async()=>{
  let status=404;
  const clone=createDelegatedPhoneClone('/unused',{
    auth:async()=>'fixture',
    request:(async(url,init)=>{
      expect(String(url)).toEndWith('/v1beta1/voices:generateVoiceCloningKey');
      expect(new Headers(init?.headers).get('x-goog-user-project')).toBe('fixture-project');
      expect(JSON.parse(String(init?.body))).toEqual({});
      return Response.json({error:{message:'fixture provider error'}},{status});
    }) as typeof fetch,
  });
  const input={action:'clone.check',project:'fixture-project'};
  await expect(clone.perform(input)).rejects.toThrow('Instant Custom Voice API에 접근할 수 없습니다');
  status=400;
  expect(await clone.perform(input)).toEqual({reachable:true});
});

test('clone requires two recordings, stores a reviewed encrypted key, and keeps raw recordings out of files',async()=>{
  const directory=mkdtempSync(join(tmpdir(),'agentstoz-phone-clone-fixture-'));
  const wave=phonePcmWav(Buffer.alloc(32_000),16_000).toString('base64');
  const preview=phonePcmWav(Buffer.from([0x12,0x34])).toString('base64');
  const calls:Array<{url:string;body:any}>=[];
  try {
    const clone=createDelegatedPhoneClone(directory,{
      auth:async()=>'fixture',
      keyProvider:{read:async()=>Buffer.alloc(32,19),create:async()=>Buffer.alloc(32,19)},
      request: (async(url:string,request:RequestInit)=>{
        const body=JSON.parse(String(request.body));calls.push({url,body});
        return Response.json(url.endsWith('generateVoiceCloningKey')?{voiceCloningKey:'fixture-voice-key'}:{audioContent:preview});
      }) as typeof fetch,
    });
    const input={action:'clone.prepare',project:'fixture-project',consent:wave,reference:wave};
    await expect(clone.perform({...input,consent:''})).rejects.toThrow();
    await expect(clone.perform({...input,project:'415104041262'})).rejects.toThrow('프로젝트 번호 대신');
    expect(calls).toHaveLength(0);
    const result=await clone.perform(input) as {id:string;wav:string};
    expect(result.wav).toBe(preview);
    expect(calls[0]?.body).toMatchObject({consent_script:PHONE_CONSENT_KO,language_code:'ko-KR'});
    expect(clone.hasVoice()).toBe(false);
    await expect(clone.perform({action:'clone.approve',id:'wrong'})).rejects.toThrow();
    await clone.perform({action:'clone.approve',id:result.id});
    const stored=readFileSync(join(directory,'delegated-phone-voice.v1.json'),'utf8');
    expect(stored).not.toContain('fixture-voice-key');
    expect(stored).not.toContain(wave);
    const speak=await clone.open(new AbortController().signal);
    expect(Buffer.from(await speak('연결 확인',new AbortController().signal)).toString('hex')).toBe('1234');
    await clone.perform({action:'clone.delete'});
    expect(clone.hasVoice()).toBe(false);
  }finally{rmSync(directory,{recursive:true,force:true});}
});
