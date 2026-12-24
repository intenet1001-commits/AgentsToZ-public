import {createInterface} from 'node:readline';
import {createLiveHandsPreview, LIVE_HANDS_PREVIEW_PATH} from '../src/liveHandsPreviewApi';
import {LIVE_HANDS_PROTOTYPE_TOOL} from '../src/liveHandsPrototype';

// The editor is ephemeral. There is no app-data or settings write on startup.
if (process.argv[2] === '--stdio') {
  const port = Number(process.argv[3]);
  const key = process.env.AGENTSTOZ_LIVE_HANDS_CONNECTION;
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !key) {
    console.error('Set AGENTSTOZ_LIVE_HANDS_CONNECTION and pass the port printed by the preview.');
    process.exit(2);
  }
  const endpoint = `http://127.0.0.1:${port}${LIVE_HANDS_PREVIEW_PATH}/command`;
  const input = createInterface({input:process.stdin, crlfDelay:Infinity});
  async function handle(line: string) {
    let id: string | number | null = null;
    const reply = (result: unknown) => console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
    const fail = (code: number,message: string) => console.log(JSON.stringify({jsonrpc:'2.0',id,error:{code,message}}));
    try {
      if (line.length > 16_384) return fail(-32600,'Request too large');
      const message = JSON.parse(line);
      if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') return fail(-32600,'Invalid request');
      if (!Object.hasOwn(message,'id')) return;
      id = message.id;
      if (message.method === 'initialize') return reply({
        protocolVersion: ['2024-11-05','2025-03-26','2025-06-18','2025-11-25'].includes(message.params?.protocolVersion)
          ? message.params.protocolVersion : '2025-11-25',
        capabilities:{tools:{}}, serverInfo:{name:'agentstoz-live-hands-preview',version:'0.1.0'},
      });
      if (message.method === 'ping') return reply({});
      if (message.method === 'tools/list') return reply({tools:[LIVE_HANDS_PROTOTYPE_TOOL]});
      if (message.method !== 'tools/call') return fail(-32601,'Method not found');
      if (message.params?.name !== LIVE_HANDS_PROTOTYPE_TOOL.name) return fail(-32602,'Unknown tool');
      const response = await fetch(endpoint,{
        method:'POST', redirect:'error', signal:AbortSignal.timeout(3500),
        headers:{'Content-Type':'application/json','X-Live-Hands-Connection':key!},
        body:JSON.stringify(message.params.arguments ?? {}),
      });
      const value = await response.json() as {ok?:boolean};
      reply({content:[{type:'text',text:JSON.stringify(value)}],isError:value.ok!==true});
    } catch {
      fail(-32603,'Could not confirm the result. Check the practice editor before issuing another request.');
    }
  }
  // Read new calls while a previous decision is pending so stop can overtake it.
  input.on('line',line=>void handle(line));
} else {
  const preview = createLiveHandsPreview();
  const server = Bun.serve({
    hostname:'127.0.0.1',port:0,
    async fetch(request,host) {
      return await preview.route(request,new URL(request.url),host.requestIP(request)?.address)
        ?? new Response('연습 화면 주소를 확인하세요.',{status:404});
    },
  });
  console.log(preview.link(`http://127.0.0.1:${server.port}`));
}
