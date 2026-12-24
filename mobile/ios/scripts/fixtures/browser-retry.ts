import { createFixtureCa, removeFixtureCa } from '../../../../scripts/emulator-e2e/fixtureCa';

const scratch = Bun.argv[2];
if (!scratch) throw new Error('Browser retry fixture needs an ephemeral certificate directory.');

const host = '127.0.0.1';
const path = '/browser-retry';
const headers = { 'Cache-Control': 'no-store' };
const privateTabCookie = 'atz-qa-tab=private-a';
const html = (body: string, extraHeaders: Record<string, string> = {}) => new Response(`<!doctype html>${body}`, {
  headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8', ...extraHeaders },
});
const ca = createFixtureCa({ dir: scratch, label: 'AZ Browser Retry', validityDays: 1, ipAddresses: [host] });
let firstRequest = false;
let recovered = false;
let pausedRequests = 0;
let pausedReady = false;

const handshakeFailure = Bun.listen({
  hostname: host,
  port: 0,
  socket: {
    // Accept TCP, then close before any TLS response.
    open(socket) { socket.end(); },
    data() {},
  },
});

try {
  const server = Bun.serve({
    hostname: host,
    port: 0,
    tls: { cert: ca.serverCertPem, key: ca.serverKeyPem },
    fetch(request, server) {
      const url = new URL(request.url);
      if (request.headers.get('host') !== `${host}:${server.port}` || url.search) {
        return new Response(null, { status: 404, headers });
      }
      if (request.method === 'GET') {
        const hasPrivateTabCookie = request.headers.get('Cookie')?.split(/;\s*/u).includes(privateTabCookie);
        switch (url.pathname) {
          case '/history/first': return html('<a href="/history/second">Next fixture</a>');
          case '/history/second': return html('<h1>Second fixture</h1>');
          case '/policy': return html(`<a href="http://${host}:${server.port}/blocked">Blocked fixture link</a>`);
          case '/tabs/first':
            return html('<a href="/tabs/second">Next tab A page</a>', {
              'Set-Cookie': `${privateTabCookie}; Path=/tabs; HttpOnly; Secure; SameSite=Strict`,
            });
          case '/tabs/second':
            return hasPrivateTabCookie
              ? html('<h1>Tab A kept its cookie</h1><a href="/tabs/check">Check A after switching</a>')
              : html('<h1>Tab A lost its cookie</h1>');
          case '/tabs/check':
            return html(hasPrivateTabCookie ? '<h1>Tab A still owns its cookie</h1>' : '<h1>Tab A lost its cookie</h1>');
          case '/tabs/other':
            return html(hasPrivateTabCookie ? '<h1>Tab B received Tab A’s cookie</h1>' : '<h1>Tab B started with an empty store</h1>');
        }
      }
      if (request.method === 'GET' && url.pathname === path) {
        firstRequest = true;
        if (!recovered) {
          console.error('GET /browser-retry 302');
          return new Response(null, {
            status: 302,
            headers: { ...headers, Location: `https://${host}:${handshakeFailure.port}/provisional-failure` },
          });
        }
        console.error('GET /browser-retry 200');
        return new Response('<!doctype html><h1>Recovered exact HTTPS address</h1>', {
          headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' },
        });
      }
      if (request.method === 'POST' && url.pathname === `${path}/ready`) {
        if (!firstRequest) return new Response(null, { status: 409, headers });
        recovered = true;
        console.error('POST /browser-retry/ready 204');
        return new Response(null, { status: 204, headers });
      }
      if (request.method === 'GET' && url.pathname === `${path}/pause/status`) {
        return Response.json({ requests: pausedRequests }, { headers });
      }
      if (request.method === 'POST' && url.pathname === `${path}/pause/ready`) {
        if (pausedRequests !== 1) return new Response(null, { status: 409, headers });
        pausedReady = true;
        return new Response(null, { status: 204, headers });
      }
      if (request.method === 'GET' && url.pathname === `${path}/pause`) {
        pausedRequests++;
        if (pausedReady) {
          return new Response('<!doctype html><h1>Opened the paused address</h1>', {
            headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' },
          });
        }
        // Withhold the first response so the test can leave the tab before WebKit commits the document.
        return new Promise<Response>(resolve => {
          const finish = () => {
            clearTimeout(timer);
            request.signal.removeEventListener('abort', finish);
            resolve(new Response(null, { status: 503, headers }));
          };
          const timer = setTimeout(finish, 30_000);
          request.signal.addEventListener('abort', finish, { once: true });
        });
      }
      return new Response(null, { status: 404, headers });
    },
  });
  try {
    console.log(`https://${host}:${server.port}${path}`);
    for await (const _ of Bun.stdin.stream()) {
      // The runner owns the fixture's lifetime through its stdin pipe.
    }
  } finally {
    server.stop(true);
  }
} finally {
  handshakeFailure.stop(true);
  removeFixtureCa(ca);
}
