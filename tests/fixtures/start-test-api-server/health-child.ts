// A stand-in API for tests/start-test-api-server.test.ts: answers /api/health as "child" on API_PORT.
Bun.serve({hostname:'127.0.0.1',port:Number(process.env.API_PORT),fetch:request=>new URL(request.url).pathname==='/api/health'?Response.json({ok:true,who:'child'}):new Response('child')});
