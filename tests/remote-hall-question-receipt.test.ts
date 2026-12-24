import {expect,test} from 'bun:test';
import {hallQuestionReceiptKey} from '../src/remoteHallQuestionReceipt';
import {remoteHistoryPairing} from '../src/workroomHistoryRemoteProtocol';

test('the hall receipt can only be recovered for the same host, QR pairing and authorized OPS target',()=>{
  const scope=(host:string,controller:string)=>'agentstoz.roomTasks.'+host+'.'+remoteHistoryPairing(controller);
  const first=scope('mac-a','controller-a'),target='ops-control-id';
  const key=hallQuestionReceiptKey(first,target);
  expect(key).toMatch(/^agentstoz\.hallQuestion\.[a-f0-9]{64}$/);
  expect(hallQuestionReceiptKey(first,target)).toBe(key);
  expect(hallQuestionReceiptKey(scope('mac-b','controller-a'),target)).not.toBe(key);
  expect(hallQuestionReceiptKey(scope('mac-a','controller-b'),target)).not.toBe(key);
  expect(hallQuestionReceiptKey(first,'different-ops')).not.toBe(key);
  expect(hallQuestionReceiptKey('',target)).toBeNull();
  expect(hallQuestionReceiptKey(first,undefined)).toBeNull();
});
