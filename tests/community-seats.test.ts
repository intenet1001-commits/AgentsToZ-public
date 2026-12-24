import {PGlite} from '@electric-sql/pglite';
import {expect,test} from 'bun:test';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AgentDialogueHost} from '../src/agentDialogueHost';
import {AGENT_DIALOGUE_SQL} from '../src/agentDialogueSql';
import {COMMUNITY_SEAT_SQL} from '../src/communitySeatSql';
import {HALL_REPORT_SCHEDULE_SQL} from '../src/hallReportScheduleSql';
import {MIGRATION_SQL} from '../src/schemaSql';

// PLAN 4-1 / 4-3 (2026-11-29): seats (「호」) and the 선임 lease on the real SQL, through the same host path the sidecar uses.

test('fresh installs and upgrades use the same additive seat migration',()=>{
  const migration=readFileSync(join(import.meta.dir,'../supabase/migrations/20261129010000_community_seats.sql'),'utf8');
  expect(COMMUNITY_SEAT_SQL.trim()).toBe(migration.trim());
  expect(MIGRATION_SQL).toContain(COMMUNITY_SEAT_SQL);
  const scheduleMigration=readFileSync(join(import.meta.dir,'../supabase/migrations/20261211021839_hall_report_schedule.sql'),'utf8');
  expect(HALL_REPORT_SCHEDULE_SQL.trim()).toBe(scheduleMigration.trim());
  expect(MIGRATION_SQL).toContain(HALL_REPORT_SCHEDULE_SQL);
});

type Seat={seatId:string;number:number;alias:string|null;deviceId:string|null};
type Reply={seats:Seat[];retired:{deviceId:string;number:number}[];senior:{candidates:string[];revision:string;holderDeviceId:string|null;epoch:number;expiresAt:string|null}};

async function withCommunity(run:(c:Awaited<ReturnType<typeof community>>)=>Promise<void>){
  const db=new PGlite(),root=mkdtempSync(join(tmpdir(),'atz-seats-'));
  try{await run(await community(db,root));}finally{await db.close();rmSync(root,{recursive:true,force:true});}
}
async function community(db:PGlite,root:string){
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create function auth.role() returns text language sql stable
    as $$select current_setting('request.jwt.claim.role',true)$$;
    set request.jwt.claim.role='service_role';`);
  await db.exec(AGENT_DIALOGUE_SQL);
  await db.exec(COMMUNITY_SEAT_SQL);
  await db.exec(HALL_REPORT_SCHEDULE_SQL);
  const rpc=async(operation:string,profileId:string,deviceId:string,secret:string,args:Record<string,unknown>)=>{
    const seat=operation.startsWith('seat:'),hall=operation.startsWith('hall-schedule:');
    return db.transaction(async tx=>{
      await tx.exec('set local role service_role');
      const reply=await tx.query<{result:Record<string,unknown>}>(
        `select public.${seat?'portmgr_community_seat_call':hall?'portmgr_hall_report_schedule_call':'portmgr_agent_dialogue_call'}($1,$2,$3,$4,$5::jsonb) as result`,
        [seat?operation.slice('seat:'.length):hall?operation.slice('hall-schedule:'.length):operation,profileId,deviceId,secret,JSON.stringify(args)]);
      return reply.rows[0]!.result;
    });
  };
  const profileId=randomUUID();
  const device=async(name:string,platform:'darwin'|'win32'='darwin',owner=profileId)=>{
    const deviceId=randomUUID(),secret=deviceId.padEnd(44,'x');
    let authenticatedArgs:Record<string,unknown>={};
    const host=new AgentDialogueHost({appDataDir:join(root,deviceId),identity:()=>({profileId:owner,deviceId}),secret:async()=>secret,platform,
      resolveTarget:async()=>({kind:'ops',displayName:name}),registeredProjectIds:async()=>new Set<string>(),rpc:async(operation,profile,device,key,args)=>{
        if(operation==='seat:read')authenticatedArgs=args;
        return rpc(operation,profile,device,key,args);
      }});
    await host.enable({target:'ops'},true);
    await host.uiCommunity({target:'ops'},'join');
    const seat=async(operation:Parameters<AgentDialogueHost['communitySeat']>[0],args:Record<string,unknown>={})=>
      (await host.communitySeat(operation,args)) as unknown as Reply;
    const schedule=(operation:'read'|'save',args:Record<string,unknown>={})=>host.communityHallReportSchedule(operation,args);
    const readAnotherRoom=async(roomId:string)=>{
      await seat('read');
      return rpc('hall-schedule:read',owner,deviceId,secret,{...authenticatedArgs,expectedRoomId:roomId});
    };
    return {host,deviceId,seat,schedule,readAnotherRoom};
  };
  // Move a candidate's last lease attempt back in time: that Mac went quiet.
  const quiet=(deviceId:string,seconds:number)=>db.query(
    `update public.portmgr_community_senior_seen set seen_at=now()-make_interval(secs=>$2) where device_id=$1`,[deviceId,seconds]);
  const expire=()=>db.query(`update public.portmgr_community_senior set expires_at=now()-interval '1 second' where holder_device_id is not null`);
  return {db,device,quiet,expire};
}

// The sidecar turns a raised COMMUNITY_SEAT_* into its error code (api-server.ts); PGlite reports it as the message.
const code=(p:Promise<unknown>)=>p.then(()=>'ok',(e:{code?:string;message?:string})=>/^COMMUNITY_SEAT_/.test(e.message??'')?e.message:e.code);

test('seats: numbers are unique, a device sits in one seat, and a move is compare-then-swap that leaves 「옛 3호 기기」 behind',()=>withCommunity(async ({device})=>{
  const one=await device('아젠투지 1호'),three=await device('아젠투지3호-회사'),fresh=await device('새 Mac');
  let r=await one.seat('seat-create',{number:1,deviceId:one.deviceId});
  r=await one.seat('seat-create',{number:3,alias:'회사',deviceId:three.deviceId});
  expect(r.seats.map(s=>[s.number,s.alias,s.deviceId])).toEqual([[1,null,one.deviceId],[3,'회사',three.deviceId]]);
  expect(await code(one.seat('seat-create',{number:3}))).toBe('COMMUNITY_SEAT_NUMBER_TAKEN');
  expect(await code(one.seat('seat-create',{number:4,deviceId:three.deviceId}))).toBe('COMMUNITY_SEAT_DEVICE_SEATED');
  expect(await code(one.seat('seat-create',{number:100}))).toBe('COMMUNITY_SEAT_INVALID_INPUT');
  const seat3=r.seats.find(s=>s.number===3)!;
  // The person saw 3호 on three: a stale expectation is refused, the right one moves the seat.
  expect(await code(one.seat('seat-assign',{seatId:seat3.seatId,expectedDeviceId:null,deviceId:fresh.deviceId}))).toBe('COMMUNITY_SEAT_CONFLICT');
  r=await one.seat('seat-assign',{seatId:seat3.seatId,expectedDeviceId:three.deviceId,deviceId:fresh.deviceId});
  expect(r.seats.find(s=>s.number===3)).toMatchObject({seatId:seat3.seatId,alias:'회사',deviceId:fresh.deviceId});
  expect(r.retired).toMatchObject([{deviceId:three.deviceId,number:3}]);
  // An occupied seat cannot be removed; once vacant it can, and its number is free again.
  expect(await code(one.seat('seat-remove',{seatId:seat3.seatId,expectedDeviceId:fresh.deviceId}))).toBe('COMMUNITY_SEAT_OCCUPIED');
  await one.seat('seat-vacate',{seatId:seat3.seatId,expectedDeviceId:fresh.deviceId});
  r=await one.seat('seat-remove',{seatId:seat3.seatId,expectedDeviceId:null});
  expect(r.seats.map(s=>s.number)).toEqual([1]);
  r=await one.seat('seat-create',{number:3,deviceId:three.deviceId});
  expect(r.seats.map(s=>s.number)).toEqual([1,3]);
}),30_000);

test('a device outside this community never takes a seat or reads one',()=>withCommunity(async ({device})=>{
  const one=await device('아젠투지 1호'),stranger=await device('다른 커뮤니티','darwin',randomUUID());
  expect(await code(one.seat('seat-create',{number:2,deviceId:stranger.deviceId}))).toBe('COMMUNITY_SEAT_DEVICE_NOT_MEMBER');
  await one.seat('seat-create',{number:1,deviceId:one.deviceId});
  expect((await stranger.seat('read')).seats).toEqual([]);
}),30_000);

test('선임 lease: one holder at a time, the first live candidate leads, a quiet holder is replaced and the lease comes back',()=>withCommunity(async ({device,quiet,expire})=>{
  const one=await device('아젠투지 1호'),three=await device('아젠투지3호-회사'),win=await device('아젠투지2호','win32');
  let r=await one.seat('seat-create',{number:1,deviceId:one.deviceId});
  r=await one.seat('seat-create',{number:2,deviceId:win.deviceId});
  r=await one.seat('seat-create',{number:3,deviceId:three.deviceId});
  const id=(n:number)=>r.seats.find(s=>s.number===n)!.seatId;
  // No candidates yet: nobody leads.
  expect((await one.seat('lease-renew')).senior.holderDeviceId).toBeNull();
  r=await one.seat('senior-candidates',{expectedRevision:r.senior.revision,seatIds:[id(1),id(2),id(3)]});
  expect(await code(one.seat('senior-candidates',{expectedRevision:randomUUID(),seatIds:[]}))).toBe('COMMUNITY_SEAT_CONFLICT');
  // Windows never leads, even listed.
  expect((await win.seat('lease-renew')).senior.holderDeviceId).toBeNull();
  // Both Macs ask at once: exactly one leads, and it is 1호.
  const [a,b]=await Promise.all([one.seat('lease-renew'),three.seat('lease-renew')]);
  const holder=(await one.seat('read')).senior;
  expect(holder.holderDeviceId).toBe(one.deviceId);
  expect([a.senior.holderDeviceId,b.senior.holderDeviceId].filter(Boolean).every(h=>h===one.deviceId)).toBe(true);
  // 3호 keeps asking while 1호 leads: nothing changes, the epoch holds.
  expect((await three.seat('lease-renew')).senior).toMatchObject({holderDeviceId:one.deviceId,epoch:holder.epoch});
  expect((await one.seat('lease-renew')).senior.epoch).toBe(holder.epoch);
  // 1호 goes quiet and its lease runs out: 3호 stands in, with a new epoch.
  await quiet(one.deviceId,120);await expire();
  const standIn=(await three.seat('lease-renew')).senior;
  expect(standIn.holderDeviceId).toBe(three.deviceId);
  expect(standIn.epoch).toBeGreaterThan(holder.epoch);
  // 1호 comes back: it waits while 3호 holds, 3호 steps down at its next renewal, and 1호 takes it.
  expect((await one.seat('lease-renew')).senior.holderDeviceId).toBe(three.deviceId);
  expect((await three.seat('lease-renew')).senior.holderDeviceId).toBeNull();
  const back=(await one.seat('lease-renew')).senior;
  expect(back).toMatchObject({holderDeviceId:one.deviceId});
  expect(back.epoch).toBeGreaterThan(standIn.epoch);
  // Releasing hands it on; a device moved out of its seat loses the lease at once.
  r=await one.seat('read');
  await one.seat('seat-vacate',{seatId:id(1),expectedDeviceId:one.deviceId});
  expect((await one.seat('read')).senior.holderDeviceId).toBeNull();
  await quiet(one.deviceId,120);
  expect((await three.seat('lease-renew')).senior.holderDeviceId).toBe(three.deviceId);
  expect((await three.seat('lease-release')).senior.holderDeviceId).toBeNull();
}),30_000);

test('a Hall report schedule is shared by the community, guards revisions, and is inaccessible outside the room',()=>withCommunity(async ({device,db})=>{
  const one=await device('아젠투지 1호'),three=await device('아젠투지 3호');
  const other=await device('다른 커뮤니티','darwin',randomUUID());
  const before=await one.schedule('read');
  expect(before.schedule).toBeNull();

  const oneSeats=await one.seat('seat-create',{number:1,deviceId:one.deviceId});
  const bothSeats=await three.seat('seat-create',{number:3,deviceId:three.deviceId});
  await one.seat('senior-candidates',{expectedRevision:oneSeats.senior.revision,seatIds:bothSeats.seats.map(s=>s.seatId)});
  const legacy=await one.seat('lease-renew');
  expect(legacy.senior.holderDeviceId).toBe(one.deviceId);

  const settings={timeZone:'Asia/Seoul',reportMinutes:[1080,387,720],expectedRevision:null};
  for(const reportMinutes of [[],[6,6],[-1],[1440],[1.1],['60']])
    await expect(one.schedule('save',{...settings,reportMinutes})).rejects.toThrow('HALL_REPORT_SCHEDULE_INVALID');
  await expect(one.schedule('save',{...settings,timeZone:'Mars/Olympus'})).rejects.toThrow('HALL_REPORT_SCHEDULE_INVALID');
  await expect(one.schedule('save',{...settings,expectedRevision:undefined})).rejects.toThrow('HALL_REPORT_SCHEDULE_INVALID');
  const saved=(await one.schedule('save',settings)).schedule!;
  expect(saved).toMatchObject({timeZone:'Asia/Seoul',reportMinutes:[387,720,1080],lastAt:null});
  expect(saved.nextAt).toBeGreaterThan(saved.startsAt);
  expect((await three.schedule('read')).schedule).toEqual(saved);
  expect((await other.schedule('read')).schedule).toBeNull();
  await expect(other.readAnotherRoom(before.roomId)).rejects.toThrow('COMMUNITY_SEAT_DENIED');
  await expect(three.schedule('save',settings)).rejects.toThrow('HALL_REPORT_SCHEDULE_CONFLICT');

  expect(saved.startsAt).toBe(Date.parse(legacy.senior.expiresAt!));
  expect((await one.seat('lease-renew')).senior.holderDeviceId).toBeNull();
  expect((await three.seat('lease-renew',{hallScheduleVersion:1})).senior.holderDeviceId).toBe(three.deviceId);
  expect((await one.seat('lease-renew')).senior.holderDeviceId).toBe(three.deviceId);
  expect((await three.schedule('read')).schedule).toEqual(saved);
  // App schema reconciliation can reissue the old SQL and the new migration in the same installer.
  await db.exec(COMMUNITY_SEAT_SQL);
  await db.exec(HALL_REPORT_SCHEDULE_SQL);
  expect((await one.seat('lease-renew')).senior.holderDeviceId).toBe(three.deviceId);
  expect((await one.schedule('read')).schedule).toEqual(saved);
  const resaved=(await three.schedule('save',{...settings,expectedRevision:saved.revision})).schedule!;
  expect(resaved).toEqual(saved);
  const changed=(await three.schedule('save',{...settings,expectedRevision:saved.revision,reportMinutes:[600]})).schedule!;
  expect(changed.revision).not.toBe(saved.revision);
  expect((await one.schedule('read')).schedule).toEqual(changed);
  await expect(one.schedule('save',{...settings,expectedRevision:saved.revision})).rejects.toThrow('HALL_REPORT_SCHEDULE_CONFLICT');

  await expect(db.transaction(async tx=>{
    await tx.exec('set local role authenticated');
    return tx.query("select public.portmgr_hall_report_schedule_call('read','x','y','z')");
  })).rejects.toThrow('permission denied');
}),30_000);

test('a configured Hall report reservation moves before dispatch but keeps one sender after dispatch begins',()=>withCommunity(async ({device,db,quiet})=>{
  const one=await device('아젠투지 1호'),three=await device('아젠투지 3호');
  await one.seat('seat-create',{number:1,deviceId:one.deviceId});
  const seats=await three.seat('seat-create',{number:3,deviceId:three.deviceId});
  await one.seat('senior-candidates',{expectedRevision:seats.senior.revision,seatIds:seats.seats.map(s=>s.seatId)});

  const clock=await db.query<{minute:number}>(
    "select mod(extract(hour from timezone('UTC',now()))::integer*60+extract(minute from timezone('UTC',now()))::integer+1439,1440) as minute");
  const {roomId}=await one.schedule('save',{timeZone:'UTC',reportMinutes:[clock.rows[0]!.minute],expectedRevision:null});
  // Move the test configuration's activation earlier; no production clock or system time is changed.
  await db.query("update public.portmgr_hall_report_schedule set starts_at=now()-interval '2 hours' where room_id=$1",[roomId]);
  const {schedule}=await one.schedule('read');
  expect(schedule?.lastAt).not.toBeNull();
  const slot={at:new Date(schedule!.lastAt!).toISOString(),revision:schedule!.revision};

  const lead=await one.seat('lease-renew',{hallScheduleVersion:1});
  const original={...slot,epoch:lead.senior.epoch};
  expect(await one.host.communityHallReportDispatch('reserve',original)).toBe('owned');
  expect(await three.host.communityHallReportDispatch('reserve',original)).toBe('stale');
  await one.seat('lease-release');
  await quiet(one.deviceId,60);
  const successor=await three.seat('lease-renew',{hallScheduleVersion:1});
  const transferred={...slot,epoch:successor.senior.epoch};
  expect(await one.host.communityHallReportDispatch('start-dispatch',original)).toBe('stale');
  expect(await three.host.communityHallReportDispatch('reserve',transferred)).toBe('owned');
  expect(await three.host.communityHallReportDispatch('start-dispatch',transferred)).toBe('owned');
  expect(await three.host.communityHallReportDispatch('start-dispatch',transferred)).toBe('owned');

  await three.seat('lease-release');
  const returned=await one.seat('lease-renew',{hallScheduleVersion:1});
  const afterDispatch={...slot,epoch:returned.senior.epoch};
  expect(await one.host.communityHallReportDispatch('reserve',afterDispatch)).toBe('other');
  expect(await one.host.communityHallReportDispatch('start-dispatch',afterDispatch)).toBe('other');
  expect((await one.schedule('read')).schedule?.previousLeadDispatched).toBe(true);
  expect((await three.schedule('read')).schedule?.previousLeadDispatched).toBeUndefined();
  const rows=await db.query("select device_id,started from public.portmgr_hall_report_dispatch where room_id=$1",[roomId]);
  expect(rows.rows).toEqual([{device_id:three.deviceId,started:true}]);
}),30_000);

test('Hall report wall times use the configured zone, skip DST gaps, and run once on a fold',()=>withCommunity(async ({db})=>{
  const slots=async(now:string,start:string,zone:string,minutes:number[])=>{
    const {rows}=await db.query<{result:{lastAt:string|null;nextAt:string}}>(
      'select public.portmgr_hall_report_slots($1::timestamptz,$2::timestamptz,$3,$4::integer[]) as result',[now,start,zone,minutes]);
    const r=rows[0]!.result;
    return [r.lastAt&&new Date(r.lastAt).toISOString(),new Date(r.nextAt).toISOString()];
  };
  const start='2026-01-01T00:00:00Z';
  expect(await slots('2026-12-11T22:00:00Z',start,'Asia/Seoul',[387,720]))
    .toEqual(['2026-12-11T21:27:00.000Z','2026-12-12T03:00:00.000Z']);
  expect(await slots('2026-03-08T10:00:00Z',start,'America/Los_Angeles',[150]))
    .toEqual(['2026-03-07T10:30:00.000Z','2026-03-09T09:30:00.000Z']);
  expect(await slots('2026-11-01T08:40:00Z',start,'America/Los_Angeles',[90]))
    .toEqual(['2026-10-31T08:30:00.000Z','2026-11-01T09:30:00.000Z']);
  expect(await slots('2026-12-11T22:00:00Z','2026-12-11T21:30:00Z','Asia/Seoul',[387,720]))
    .toEqual([null,'2026-12-12T03:00:00.000Z']);
}),30_000);
