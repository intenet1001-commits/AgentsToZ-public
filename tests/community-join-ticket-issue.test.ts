import {describe,test,expect} from 'bun:test';
import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {COMMUNITY_JOIN_TICKET_PATH,issueCommunityJoinTicket,parseCommunityJoinTicketIssue} from '../src/communityJoinTicketIssue';

// Revision 6 auto-join: the main app writes one ticket with this Mac's backend key; only its id leaves.
const root=resolve(import.meta.dir,'..');
const request={profileId:'11111111-1111-4111-8111-111111111111',deviceId:'22222222-2222-4222-8222-222222222222',digest:'b'.repeat(64)};
const target={url:'https://ref.supabase.co',serviceRoleKey:'sb_secret_fixtureOnly'};
describe('the main app issues an auto-join ticket and nothing else',()=>{
  test('the request is exactly a lowercase profile, device and plan digest',()=>{
    expect(parseCommunityJoinTicketIssue(request)).toEqual(request);
    for(const bad of [{...request,extra:1},{...request,profileId:request.profileId.toUpperCase().replace(/1/g,'A')},{...request,digest:'B'.repeat(64)},{...request,digest:'b'.repeat(63)},
      {profileId:request.profileId,deviceId:request.deviceId},null,[request],'x'])expect(parseCommunityJoinTicketIssue(bad)).toBeNull();
  });
  test('the issue RPC gets the exact triple with the key in headers, and only a uuid answer is a ticket',async()=>{
    const seen:{input:string;init:RequestInit}[]=[];
    const answer=(body:string,status=200)=>async(input:string,init:RequestInit)=>{seen.push({input,init});return new Response(body,{status});};
    expect(await issueCommunityJoinTicket(target,request,answer(JSON.stringify(request.deviceId)))).toEqual({success:true,ticketId:request.deviceId});
    expect(seen[0]!.input).toBe('https://ref.supabase.co/rest/v1/rpc/portmgr_issue_community_join_ticket');
    expect(JSON.parse(String(seen[0]!.init.body))).toEqual({p_profile:request.profileId,p_device:request.deviceId,p_digest:request.digest});
    expect((seen[0]!.init.headers as Record<string,string>).apikey).toBe(target.serviceRoleKey);
    for(const body of ['"not-a-uuid"','true','null','not json'])expect(await issueCommunityJoinTicket(target,request,answer(body))).toEqual({success:false,code:'backend-unavailable'});
  });
  test('backend refusals map to the few words the Viewer acts on',async()=>{
    const answer=(body:string,status:number)=>async()=>new Response(body,{status});
    expect(await issueCommunityJoinTicket(target,request,answer('{"code":"PGRST202","message":"Could not find the function public.portmgr_issue_community_join_ticket"}',404))).toEqual({success:false,code:'backend-missing'});
    expect(await issueCommunityJoinTicket(target,request,answer('{"code":"P0001","message":"COMMUNITY_JOIN_RATE_LIMITED"}',400))).toEqual({success:false,code:'rate-limited'});
    expect(await issueCommunityJoinTicket(target,request,answer('{"code":"P0001","message":"COMMUNITY_JOIN_INVALID"}',400))).toEqual({success:false,code:'invalid-request'});
    expect(await issueCommunityJoinTicket(target,request,answer('{"code":"42501","message":"COMMUNITY_JOIN_FORBIDDEN"}',403))).toEqual({success:false,code:'forbidden'});
    expect(await issueCommunityJoinTicket(target,request,answer('{}',500))).toEqual({success:false,code:'backend-unavailable'});
    expect(await issueCommunityJoinTicket(target,request,async()=>{throw Error('offline');})).toEqual({success:false,code:'backend-unavailable'});
    expect(await issueCommunityJoinTicket(null,request,async()=>{throw Error('never');})).toEqual({success:false,code:'not-configured'});
  });
  test('the sidecar route answers only the remote-control capability holder',()=>{
    const source=readFileSync(resolve(root,'api-server.ts'),'utf8'),start=source.indexOf('if (url.pathname === COMMUNITY_JOIN_TICKET_PATH) {');
    expect(start).toBeGreaterThan(0);
    const block=source.slice(start,source.indexOf("if (url.pathname.startsWith('/api/control-profile/')) {",start));
    expect(block).toContain("if(req.method!=='POST'||url.search||!isRemoteControlManagementRequest(req,requestOrigin))");
    // Only the issue answer, a forbidden or an invalid-request object is ever answered: never the backend target.
    expect(block.match(/Response\.json\(([a-z{]+)/g)).toEqual(['Response.json({success','Response.json({success','Response.json(answer']);expect(COMMUNITY_JOIN_TICKET_PATH).toBe('/api/community/join-ticket');
    // The webview's generic management command cannot reach it; only the enrollment bridge's export can.
    const rust=readFileSync(resolve(root,'src-tauri/src/lib.rs'),'utf8');
    const proxyStart=rust.indexOf('fn authenticated_remote_control_management_request(');
    expect(proxyStart).toBeGreaterThan(0);
    const proxy=rust.slice(proxyStart,rust.indexOf('authenticated_remote_control_management_request_with_limits(',proxyStart));
    expect(proxy).toMatch(/matches!\(path, [^)]+\bCOMMUNITY_JOIN_TICKET_PATH\b[^)]*\)\s*\{\s*return Err\(/);
    const bridge=readFileSync(resolve(root,'src-tauri/native/community-enrollment/CommunityEnrollmentBridge.m'),'utf8');
    const serve=bridge.slice(bridge.indexOf('static void ATZServe('));
    expect(serve.indexOf('if (!ATZValidViewer(client))')).toBeGreaterThanOrEqual(0);
    expect(serve.indexOf('if (!ATZValidViewer(client))')).toBeLessThan(serve.indexOf('agentstoz_community_join_ticket('));
    expect(serve).toContain('ATZCommunityJoinTicketRequest(request)');
    expect(serve).toContain('agentstoz_community_join_ticket(body.bytes, body.length, answer, sizeof(answer), &written)');
  });
});
