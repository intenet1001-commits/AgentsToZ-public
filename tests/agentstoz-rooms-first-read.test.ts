import {PGlite} from '@electric-sql/pglite';
import {afterEach,expect,test} from 'bun:test';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {AGENT_DIALOGUE_SQL} from '../src/agentDialogueSql';
import {AgentDialogueHost,COMMUNITY_FIRST_READ_TAIL_MAX} from '../src/agentDialogueHost';
import {LOCAL_COMMUNITY_MESSAGE_LIMIT,LOCAL_COMMUNITY_TEXT_LIMIT,REMOTE_COMMUNITY_MESSAGE_LIMIT,remoteCommunityState} from '../src/remoteCommunity';
import type {AgentDialogueTarget} from '../src/agentDialogueContract';

// 2026-11-08: 「아젠투지 대화」's 전체방 opened on the room's last 5 lines, the phone's first read, and the rest of the
// day's conversation came only as the 5-second poll caught up. A Mac screen now asks for one Mac payload (40 lines).

const temporary:string[]=[];
afterEach(()=>{for(const path of temporary.splice(0))rmSync(path,{recursive:true,force:true});});

test('the 전체방 first read opens on the last 40 lines; the phone’s first read stays one call of the last few',async()=>{
  const db=new PGlite();
  try{
    await db.exec("create role anon; create role authenticated; create role service_role;create schema auth;create function auth.role() returns text language sql stable as $$ select current_setting('request.jwt.claim.role',true) $$;set request.jwt.claim.role='service_role';");
    await db.exec(AGENT_DIALOGUE_SQL);
    const profileId=randomUUID(),ops:AgentDialogueTarget={target:'ops'};
    const reads:number[]=[];
    const makeHost=(deviceId:string)=>{
      const appDataDir=mkdtempSync(join(tmpdir(),'rooms-first-read-'));temporary.push(appDataDir);
      return new AgentDialogueHost({appDataDir,identity:()=>({profileId,deviceId}),secret:async()=>deviceId.padEnd(44,'x'),
        resolveTarget:async()=>({kind:'ops',displayName:`${deviceId} / 아젠투지(OPS)`}),
        rpc:async(operation,p,d,secret,args)=>{
          if(operation==='read')reads.push(Number((args as {afterSeq?:unknown}).afterSeq));
          const {rows}=await db.query<{value:Record<string,any>}>(
            'select public.portmgr_agent_dialogue_call($1,$2,$3,$4,$5::jsonb) as value',[operation,p,d,secret,JSON.stringify(args)]);
          return rows[0]!.value;
        }});
    };
    const one=makeHost('mac-one-1'),three=makeHost('mac-three-3');
    for(const host of [one,three])await host.enable(ops,true);
    await one.uiCommunity(ops,'join');await three.uiCommunity(ops,'join');
    for(let i=0;i<60;i++)await three.communityMobile('send',{text:`대화 ${i}`});
    const local={messages:LOCAL_COMMUNITY_MESSAGE_LIMIT,text:LOCAL_COMMUNITY_TEXT_LIMIT};

    // The phone: one read of the last few lines, as before.
    reads.length=0;
    const phone=remoteCommunityState(await one.communityMobile('read',{afterSeq:0}));
    expect(reads.length).toBe(1);
    expect(phone.messages.length).toBeLessThanOrEqual(REMOTE_COMMUNITY_MESSAGE_LIMIT);
    expect(phone.messages.at(-1)!.text).toBe('대화 59');

    // The Mac's 전체방: the last 40 lines, newest last, in a few calls; its cursor is the room's end.
    reads.length=0;
    const mac=remoteCommunityState(await one.communityMobile('read',{afterSeq:0,firstReadTail:40}),local);
    expect(mac.messages.map(m=>m.text)).toEqual(Array.from({length:40},(_,i)=>`대화 ${20+i}`));
    expect(reads.length).toBe(Math.ceil(40/7));
    expect(reads.every((seq,i)=>i===0||seq>reads[i-1]!)).toBe(true);
    // Reading on from that cursor brings only what is new.
    await three.communityMobile('send',{text:'새 줄'});
    reads.length=0;
    const next=remoteCommunityState(await one.communityMobile('read',{afterSeq:mac.nextSeq,firstReadTail:40}),local);
    expect([next.messages.map(m=>m.text),reads.length]).toEqual([['새 줄'],1]);
    // Bounded by one Mac payload, whatever is asked.
    expect(COMMUNITY_FIRST_READ_TAIL_MAX).toBe(LOCAL_COMMUNITY_MESSAGE_LIMIT);
    reads.length=0;
    const asked=remoteCommunityState(await one.communityMobile('read',{afterSeq:0,firstReadTail:500}),local);
    expect(asked.messages.length).toBe(40);
    expect(asked.messages.at(-1)!.text).toBe('새 줄');
    expect(reads.length).toBeLessThanOrEqual(Math.ceil(40/7));
  }finally{await db.close();}
},60_000);

test('the desktop hall requests its larger tail through the local community read branch',()=>{
  const root=join(import.meta.dir,'..');
  const server=readFileSync(join(root,'api-server.ts'),'utf8');
  const route=server.split("if(url.pathname==='/api/agent-dialogue/manage'")[1];
  expect(route).toMatch(/if\(operation==='community-read'\|\|operation==='community-send'\)\{\s*const send=operation==='community-send';/);
  expect(route).toContain("...(!send&&Number.isSafeInteger(body.firstReadTail)?{firstReadTail:Number(body.firstReadTail)}:{}),");
  const app=readFileSync(join(root,'src','AgentsToZRoomsApp.tsx'),'utf8');
  expect(app).toContain("manageAgentDialogue('community-read',cursor.current?{afterSeq:cursor.current}:{firstReadTail:HALL_FIRST_READ_LINES})");
  expect(app).toContain('const HALL_FIRST_READ_LINES=40;');
});
