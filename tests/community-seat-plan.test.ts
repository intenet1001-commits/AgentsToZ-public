import {expect,test} from 'bun:test';
import {addWrite,aliasWrite,assignWrite,candidateChoices,candidatesWrite,createWrites,proposeSeats,seatFromName,vacateWrite} from '../src/communitySeatPlan';

// PLAN 4-3 (2026-11-29): the seat screen's proposals and writes.
test('a seat number comes from the name people already use',()=>{
  expect(seatFromName('아젠투지 1호 / 아젠투지(OPS)')).toEqual({number:1,alias:null});
  expect(seatFromName('아젠투지3호-회사 / 아젠투지(OPS)')).toEqual({number:3,alias:'회사'});
  expect(seatFromName('아젠투지5호-집')).toEqual({number:5,alias:'집'});
  expect(seatFromName('새 Mac')).toBeNull();
  expect(seatFromName('아젠투지 100호')).toBeNull();
});
test('the first seats skip taken numbers, seated devices and two devices claiming one number',()=>{
  const m=(deviceId:string,name:string)=>({deviceId,name,canLead:true});
  const {proposals,clashes}=proposeSeats([m('a','아젠투지 1호'),m('b','아젠투지3호-회사'),m('c','아젠투지3호-집'),m('d','아젠투지4호'),m('e','새 Mac'),m('f','아젠투지 6호')],
    [{seatId:'s',number:4,alias:null,deviceId:null,assignedAt:null},{seatId:'t',number:9,alias:null,deviceId:'f',assignedAt:null}]);
  expect(proposals.map(p=>[p.number,p.alias,p.deviceId])).toEqual([[1,null,'a']]);
  expect(clashes).toEqual(['3호: 3호-회사, 3호-집']);
  expect(proposeSeats([m('a','아젠투지 1호')],[],[{deviceId:'a'}]).proposals).toEqual([]);
  expect(createWrites(proposals)).toEqual([{operation:'seat-create',args:{number:1,alias:null,deviceId:'a'}}]);
});
test('every change names who was seen in the seat; only Macs are offered as 선임',()=>{
  const seat={seatId:'s3',number:3,alias:'회사',deviceId:'b',assignedAt:null};
  expect(assignWrite(seat,'n')).toEqual({operation:'seat-assign',args:{seatId:'s3',expectedDeviceId:'b',deviceId:'n'}});
  expect(vacateWrite(seat).args).toEqual({seatId:'s3',expectedDeviceId:'b'});
  expect(aliasWrite(seat,'  ').args.alias).toBeNull();
  expect(addWrite(7,' 집 ',null).args).toEqual({number:7,alias:'집',deviceId:null});
  const reply={roomId:'r',deviceId:'a',retired:[],seats:[seat,{seatId:'s2',number:2,alias:null,deviceId:'w',assignedAt:null},{seatId:'s4',number:4,alias:null,deviceId:null,assignedAt:null}],
    senior:{candidates:[],revision:'rev',holderDeviceId:null,epoch:0,expiresAt:null}};
  expect(candidateChoices(reply,[{deviceId:'b',name:'3호',canLead:true},{deviceId:'w',name:'2호',canLead:false}]).map(s=>s.number)).toEqual([3]);
  expect(candidatesWrite(reply,['s3']).args).toEqual({expectedRevision:'rev',seatIds:['s3']});
});
