import {randomBytes} from 'node:crypto';
import {LiveHandsPrototype} from './liveHandsPrototype';

export const LIVE_HANDS_PREVIEW_PATH = '/live-hands-preview';

export function createLiveHandsPreview(options?: {
  decide: NonNullable<ConstructorParameters<typeof LiveHandsPrototype>[0]>;
  voice: boolean;
  jevReady?: () => boolean;
}) {
  let providerEnabled = false;
  const editor = new LiveHandsPrototype(async (target, signal) =>
    providerEnabled && options ? await options.decide(target,signal) : target);
  const html = Bun.file(new URL('../experiments/live-hands/index.html',import.meta.url));
  let armedVoice = false;
  let voice: {owner: string; key: string} | undefined;
  const panelKey = randomBytes(32).toString('hex');
  const link = (origin: string) => origin + LIVE_HANDS_PREVIEW_PATH + '#' + panelKey;
  const headers = {
    'Cache-Control':'no-store',
    'Referrer-Policy':'no-referrer',
    'X-Content-Type-Options':'nosniff',
    'Content-Security-Policy':"default-src 'none'; connect-src 'self'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  };

  async function route(request: Request, url: URL, peer: string | undefined): Promise<Response | null> {
    if (url.pathname !== LIVE_HANDS_PREVIEW_PATH && url.pathname !== LIVE_HANDS_PREVIEW_PATH + '/command') return null;
    const json = (value: unknown, status = 200) => Response.json(value,{status,headers});
    if (peer !== '127.0.0.1' || !/^127\.0\.0\.1:\d+$/.test(url.host) || url.search) return json({ok:false}, 403);
    if (url.pathname === LIVE_HANDS_PREVIEW_PATH && request.method === 'GET') {
      return new Response(html,{headers:{...headers,'Content-Type':'text/html; charset=utf-8'}});
    }
    if (request.method !== 'POST' || request.headers.get('content-type') !== 'application/json') return json({ok:false}, 405);
    const origin = request.headers.get('origin');
    if (origin !== null && origin !== url.origin) return json({ok:false}, 403);
    try {
      const reader = request.body?.getReader();
      if (!reader) return json({ok:false},400);
      const decoder = new TextDecoder('utf-8',{fatal:true});
      let bytes = 0, data = '';
      for (;;) {
        const result = await reader.read();
        if (result.done) break;
        bytes += result.value.byteLength;
        if (bytes > 4096) {
          void reader.cancel().catch(() => {});
          return json({ok:false},413);
        }
        data += decoder.decode(result.value,{stream:true});
      }
      const body = JSON.parse(data + decoder.decode());
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ok:false},400);
      if (request.headers.get('x-live-hands-panel') === panelKey) {
        if (body.action === 'watch' && Number.isSafeInteger(body.revision)) {
          await editor.waitAfter(body.revision,request.signal);
        }
        if (body.action === 'connect' || body.action === 'disconnect' || body.action === 'arm-voice' || body.action === 'stop') {
          armedVoice = body.action === 'arm-voice' && options?.voice === true;
          voice = undefined;
          if (body.action === 'connect') return json({ok:true,key:editor.connect(),state:editor.snapshot()});
          editor.disconnect(body.action === 'stop' ? '라이브 핸즈를 종료했습니다.' : undefined);
        }
        if (body.action === 'provider' && options) {
          const next = body.enabled === true;
          if (next && options.jevReady?.() === false) {
            return json({ok:false,state:editor.snapshot(),providerEnabled,
              message:'앱 설정의 Jev 연결과 라우팅을 먼저 켜세요. 이번 회차에는 Jev를 쓰지 않았습니다.'},409);
          }
          if (providerEnabled !== next) {
            providerEnabled = next;
            armedVoice = false;
            voice = undefined;
            editor.disconnect(next
              ? 'Jev로 대상을 확인하도록 바꿨습니다. 라이브 핸즈를 다시 시작하세요.'
              : '로컬 방식으로 바꿨습니다. 라이브 핸즈를 다시 시작하세요.');
          }
        }
        if (body.action === 'take-over') editor.takeOver();
        if (body.action === 'reset') editor.reset();
        if (body.action === 'manual-paint') editor.manualPaint(body.target,body.color);
        return json({ok:true,state:editor.snapshot(),voiceAvailable:options?.voice===true,providerAvailable:!!options,providerEnabled,armedVoice});
      }
      return json(await editor.run(request.headers.get('x-live-hands-connection') ?? '',body));
    } catch (error) {
      return json({ok:false,message:error instanceof Error?error.message:'화면 지시를 처리하지 못했습니다.'},400);
    }
  }

  return {
    route,link,editor,
    async runVoice(owner: string, args: Record<string,unknown>, requestId: string) {
      if (armedVoice && args.operation === 'start' && !voice) {
        armedVoice = false;
        voice = {owner,key:editor.connect()};
      }
      if (!voice || voice.owner !== owner) throw Error('연습 화면에서 아젠투지 라이브 연결을 먼저 켜세요.');
      return editor.run(voice.key,args.operation === 'status' ? args : {...args,requestId});
    },
    endVoice(owner: string) {
      if (voice?.owner !== owner) return;
      voice = undefined;
      editor.disconnect();
    },
  };
}
