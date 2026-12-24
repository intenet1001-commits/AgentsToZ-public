import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {networkInterfaces} from 'node:os';

/**
 * Direct (Tailscale) route under AuthenticatedCommunityTransport (2026-11-15, docs/design/tailscale-dialogue-2026-11-15/CONTRACT.md).
 *
 * A route, never an identity. Being on the same tailnet grants nothing: a direct socket is admitted only with a one-time
 * offer (its token admits one socket, then is gone) the receiving Mac sealed to that one peer over an already authenticated channel, and the same Control-signed
 * handshake, issuer directory pin, membership checks and receipt ledger then run exactly as on the relay. Tailscale's
 * own names, node keys, `Online` flag and source address are hints at most.
 */
export interface CommunityDirectSocket {
  send(text:string):void;close(code?:number,reason?:string):void;
  /** Queued bytes; a direct socket that stops draining is treated like a relay that stopped forwarding. */
  readonly bufferedAmount:number;
}
export interface CommunityDirectInbound extends CommunityDirectSocket {readonly remoteAddress:string}
export interface CommunityDirectHandlers {onMessage(text:string):void;onClose():void}
export interface CommunityDirectListener {readonly port:number;close():void}
/**
 * Liveness of an admitted direct socket. A direct socket has no relay ACK, so both sides send a `beat` frame every `beatMs`;
 * a socket that delivered nothing for `silentMs` is dead (sleep, network change) and is ended so the next channel uses the
 * relay. One that carried no data for `idleMs` and backs no channel is ended too, so it stops holding the peer's slot.
 */
export interface CommunityDirectTiming {beatMs:number;silentMs:number;idleMs:number}
export const COMMUNITY_DIRECT_TIMING:CommunityDirectTiming=Object.freeze({beatMs:10_000,silentMs:25_000,idleMs:120_000});
export interface CommunityDirectNetwork {
  /** Defaults to COMMUNITY_DIRECT_TIMING; tests shorten it. */
  readonly timing?:CommunityDirectTiming;
  /** This device's own tailnet IPv4 (100.64.0.0/10), or null when there is none or more than one to choose from. */
  localAddress():string|null;
  /** Bind only `address` (never 0.0.0.0) on an ephemeral port. */
  listen(address:string,accept:(socket:CommunityDirectInbound)=>CommunityDirectHandlers):Promise<CommunityDirectListener>;
  dial(address:string,port:number,handlers:CommunityDirectHandlers,timeoutMs:number):Promise<CommunityDirectSocket>;
}

export const COMMUNITY_DIRECT_PATH='/agentstoz/community-direct/v1';
/** One WebSocket message: a relay-sized part (16 KB → ~29 KB after two base64 layers) inside `{type:'data'}`. */
export const COMMUNITY_DIRECT_FRAME_BYTES=64*1024;
export const COMMUNITY_DIRECT_TOKEN_MS=10*60_000;

/** 100.64.0.0/10 — Tailscale's CGNAT range. Shared with other CGNAT VPNs (WARP), which is why the address is only a hint. */
export function isTailnetIpv4(value:unknown):value is string {
  if(typeof value!=='string'||!/^\d{1,3}(\.\d{1,3}){3}$/.test(value))return false;
  const parts=value.split('.').map(Number);if(parts.some(n=>n>255)||value.split('.').some(p=>p.length>1&&p.startsWith('0')))return false;
  return parts[0]===100&&parts[1]!>=64&&parts[1]!<=127;
}
/** `::ffff:100.x.y.z` as Bun reports an IPv4 peer on some sockets. */
export function tailnetRemoteIpv4(value:unknown):string|null {
  if(typeof value!=='string')return null;const plain=value.startsWith('::ffff:')?value.slice(7):value;return isTailnetIpv4(plain)?plain:null;
}
type Interfaces=ReturnType<typeof networkInterfaces>;
/**
 * The one tailnet IPv4 this device has. Interface names differ (utunN on macOS, `Tailscale` on Windows, tailscale0 on
 * Linux), so the range decides and the name only excludes loopback. Two candidates (Tailscale plus another CGNAT VPN)
 * means we cannot tell which is the tailnet: choose none, like the LAN restore refuses to pick between private addresses.
 */
export function tailnetIpv4FromInterfaces(list:Interfaces):string|null {
  const found=new Set<string>();
  for(const entries of Object.values(list))for(const entry of entries??[]){
    if(entry.internal||(entry.family!=='IPv4'&&entry.family as unknown!==4))continue;if(isTailnetIpv4(entry.address))found.add(entry.address);
  }
  return found.size===1?[...found][0]!:null;
}

const DOMAIN='agentstoz.community-direct/admit/v1';
/** HMAC over the receiver's fresh per-socket challenge: replaying an admit to a new socket fails, and the token never crosses the wire. */
export function communityDirectAdmitMac(token:Uint8Array,input:{tokenId:string;boot:string;challenge:string;connection:string}):string {
  return createHmac('sha256',token).update([DOMAIN,input.tokenId,input.boot,input.challenge,input.connection].join('\0')).digest('base64url');
}
export function communityDirectAdmitValid(token:Uint8Array,input:{tokenId:string;boot:string;challenge:string;connection:string},mac:unknown):boolean {
  if(typeof mac!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(mac))return false;
  const expected=Buffer.from(communityDirectAdmitMac(token,input),'base64url'),given=Buffer.from(mac,'base64url');
  return given.length===expected.length&&timingSafeEqual(given,expected);
}
export const directHex=()=>randomBytes(16).toString('hex');
export const isDirectHex=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{32}$/.test(value);

export interface CommunityDirectOffer {address:string;port:number;boot:string;tokenId:string;token:string;expiresAt:number}
/** A sealed `direct-offer` body (keys exact). Anything else, or an address outside the tailnet range, is ignored. */
export function parseCommunityDirectOffer(body:Record<string,unknown>,now:number):CommunityDirectOffer|null {
  const keys=Object.keys(body).sort().join(',');
  if(keys!=='address,boot,expiresAt,port,token,tokenId,type')return null;
  const {address,port,boot,tokenId,token,expiresAt}=body;
  if(!isTailnetIpv4(address)||!Number.isSafeInteger(port)||(port as number)<1||(port as number)>65_535||!isDirectHex(boot)||!isDirectHex(tokenId)
    ||typeof token!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(token)||!Number.isSafeInteger(expiresAt)
    ||(expiresAt as number)<=now||(expiresAt as number)>now+COMMUNITY_DIRECT_TOKEN_MS+5000)return null;
  return {address,port:port as number,boot,tokenId,token,expiresAt:expiresAt as number};
}

/**
 * Production network: Bun.serve bound to the tailnet IPv4 only, one WebSocket path, tailnet sources only. Plain ws:// —
 * the tailnet hop is WireGuard, and every control record above it is sealed end to end by the authenticated channel.
 */
export function createTailnetDirectNetwork():CommunityDirectNetwork {
  return {
    localAddress:()=>{try{return tailnetIpv4FromInterfaces(networkInterfaces());}catch{return null;}},
    listen:async(address,accept)=>{
      if(!isTailnetIpv4(address))throw new Error('COMMUNITY_DIRECT_ADDRESS_INVALID');
      type Data={handlers?:CommunityDirectHandlers;remoteAddress:string};
      const server=Bun.serve<Data>({hostname:address,port:0,
        fetch:(request,srv)=>{
          const url=new URL(request.url),remote=tailnetRemoteIpv4(srv.requestIP(request)?.address);
          if(!remote||url.pathname!==COMMUNITY_DIRECT_PATH||request.method!=='GET'||url.search)return new Response(null,{status:404});
          return srv.upgrade(request,{data:{remoteAddress:remote}})?undefined:new Response(null,{status:400});
        },
        websocket:{maxPayloadLength:COMMUNITY_DIRECT_FRAME_BYTES,idleTimeout:120,perMessageDeflate:false,
          open:ws=>{ws.data.handlers=accept({remoteAddress:ws.data.remoteAddress,send:text=>{ws.send(text);},close:(code,reason)=>ws.close(code,reason),
            get bufferedAmount(){return ws.getBufferedAmount();}});},
          message:(ws,raw)=>{if(typeof raw!=='string'){ws.close(1003,'Text records required');return;}ws.data.handlers?.onMessage(raw);},
          close:ws=>{ws.data.handlers?.onClose();}}});
      const port=server.port;if(typeof port!=='number'||port<1||port>65_535){server.stop(true);throw new Error('COMMUNITY_DIRECT_LISTEN_FAILED');}
      return {port,close:()=>{server.stop(true);}};
    },
    dial:(address,port,handlers,timeoutMs)=>{
      if(!isTailnetIpv4(address)||!Number.isSafeInteger(port)||port<1||port>65_535)return Promise.reject(new Error('COMMUNITY_DIRECT_ADDRESS_INVALID'));
      return dialCommunityDirectSocket(`ws://${address}:${port}${COMMUNITY_DIRECT_PATH}`,handlers,timeoutMs);
    },
  };
}
/**
 * The dialing half, after the address check (exported so a loopback test can drive it). The address in an offer is chosen
 * by a community member, so this side bounds what that endpoint can make it hold: no permessage-deflate (Bun's client
 * offers it by default and would inflate a 64 KB frame into 64 MiB — `perMessageDeflate:false` is honoured by Bun 1.4 but
 * not in its types, so a socket that negotiated an extension anyway is refused), and any text message over one frame
 * closes the socket before it reaches a handler.
 */
export function dialCommunityDirectSocket(url:string,handlers:CommunityDirectHandlers,timeoutMs:number):Promise<CommunityDirectSocket> {
  return new Promise((resolve,reject)=>{
    const socket=new (WebSocket as unknown as new(url:string,options:{perMessageDeflate:boolean})=>WebSocket)(url,{perMessageDeflate:false});let opened=false,settled=false;
    const timer=setTimeout(()=>{if(!opened){settled=true;try{socket.close();}catch{}reject(new Error('COMMUNITY_DIRECT_DIAL_TIMEOUT'));}},timeoutMs);
    socket.addEventListener('message',event=>{
      if(!opened)return;
      if(typeof event.data!=='string'){socket.close(1003,'Text records required');return;}
      if(event.data.length>COMMUNITY_DIRECT_FRAME_BYTES){socket.close(1009,'Frame too large');return;}
      handlers.onMessage(event.data);
    });
    socket.addEventListener('close',()=>{clearTimeout(timer);if(!opened&&!settled){settled=true;reject(new Error('COMMUNITY_DIRECT_REFUSED'));}if(opened)handlers.onClose();});
    socket.addEventListener('error',()=>{if(!opened&&!settled){settled=true;clearTimeout(timer);reject(new Error('COMMUNITY_DIRECT_REFUSED'));}});
    socket.addEventListener('open',()=>{if(settled){socket.close();return;}settled=true;clearTimeout(timer);
      if(socket.extensions){try{socket.close(1008,'Extensions refused');}catch{}reject(new Error('COMMUNITY_DIRECT_REFUSED'));return;}
      opened=true;resolve({send:text=>socket.send(text),close:(code,reason)=>socket.close(code,reason),get bufferedAmount(){return socket.bufferedAmount;}});});
  });
}
