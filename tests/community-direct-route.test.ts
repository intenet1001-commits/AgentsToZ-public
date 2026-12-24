import {test,expect} from 'bun:test';
import {communityDirectAdmitMac,communityDirectAdmitValid,dialCommunityDirectSocket,COMMUNITY_DIRECT_FRAME_BYTES,isTailnetIpv4,parseCommunityDirectOffer,tailnetIpv4FromInterfaces,tailnetRemoteIpv4,COMMUNITY_DIRECT_TOKEN_MS} from '../src/communityDirectRoute';

test('only 100.64.0.0/10 counts as a tailnet IPv4',()=>{
  for(const ok of ['100.64.0.1','100.109.89.119','100.127.255.254'])expect(isTailnetIpv4(ok)).toBe(true);
  for(const no of ['100.63.255.255','100.128.0.1','10.0.0.1','192.168.0.2','100.064.0.1','100.64.0','::1','fd7a:115c:a1e0::1',' 100.64.0.1',100])expect(isTailnetIpv4(no)).toBe(false);
  expect(tailnetRemoteIpv4('::ffff:100.82.79.58')).toBe('100.82.79.58');expect(tailnetRemoteIpv4('::ffff:192.168.0.2')).toBeNull();
});
test('one tailnet IPv4 is chosen; none or two (another CGNAT VPN) choose nothing',()=>{
  const e=(address:string,internal=false)=>({address,netmask:'255.192.0.0',family:'IPv4' as const,mac:'00:00:00:00:00:00',internal,cidr:null});
  expect(tailnetIpv4FromInterfaces({lo0:[e('127.0.0.1',true)],en0:[e('192.168.0.5')],utun8:[e('100.109.89.119')]})).toBe('100.109.89.119');
  expect(tailnetIpv4FromInterfaces({en0:[e('192.168.0.5')]})).toBeNull();
  expect(tailnetIpv4FromInterfaces({utun8:[e('100.109.89.119')],utun9:[e('100.96.0.2')]})).toBeNull();
});
test('an admit MAC binds the token, the listener boot, the fresh challenge and the connection',()=>{
  const token=Buffer.alloc(32,7),input={tokenId:'a'.repeat(32),boot:'b'.repeat(32),challenge:'c'.repeat(43),connection:'d'.repeat(32)};
  const mac=communityDirectAdmitMac(token,input);expect(communityDirectAdmitValid(token,input,mac)).toBe(true);
  for(const changed of [{...input,boot:'e'.repeat(32)},{...input,challenge:'f'.repeat(43)},{...input,connection:'0'.repeat(32)}])expect(communityDirectAdmitValid(token,changed,mac)).toBe(false);
  expect(communityDirectAdmitValid(Buffer.alloc(32,8),input,mac)).toBe(false);expect(communityDirectAdmitValid(token,input,'x')).toBe(false);
});
test('a sealed offer is taken only with exact keys, a tailnet address and a bounded expiry',()=>{
  const now=1_800_000_000_000,offer={type:'direct-offer',address:'100.82.79.58',port:41641,boot:'a'.repeat(32),tokenId:'b'.repeat(32),token:'c'.repeat(43),expiresAt:now+60_000};
  expect(parseCommunityDirectOffer(offer,now)).toEqual({address:offer.address,port:offer.port,boot:offer.boot,tokenId:offer.tokenId,token:offer.token,expiresAt:offer.expiresAt});
  for(const bad of [{...offer,address:'192.168.0.2'},{...offer,port:0},{...offer,expiresAt:now},{...offer,expiresAt:now+COMMUNITY_DIRECT_TOKEN_MS+60_000},{...offer,extra:1},{...offer,boot:'xyz'}])
    expect(parseCommunityDirectOffer(bad as Record<string,unknown>,now)).toBeNull();
});

test('the dialing side offers no compression and closes on a message over one frame, before any handler sees it',async()=>{
  let offered:string|null|undefined;const big='x'.repeat(COMMUNITY_DIRECT_FRAME_BYTES+1);
  const server=Bun.serve<{ext:string|null}>({hostname:'127.0.0.1',port:0,
    fetch:(request,srv)=>srv.upgrade(request,{data:{ext:request.headers.get('sec-websocket-extensions')}})?undefined:new Response(null,{status:400}),
    websocket:{perMessageDeflate:true,open(ws){offered=ws.data.ext;ws.send('small');ws.send(big);},message(){}}});
  try {
    const seen:string[]=[];let closed!:()=>void;const ended=new Promise<void>(r=>{closed=r;});
    await dialCommunityDirectSocket(`ws://127.0.0.1:${server.port}/`,{onMessage:t=>seen.push(t),onClose:()=>closed()},2000);
    await ended;
    expect(offered).toBeNull();// no permessage-deflate offer, so a member's endpoint cannot inflate 64 KB into 64 MiB
    expect(seen).toEqual(['small']);
  }finally{server.stop(true);}
});
