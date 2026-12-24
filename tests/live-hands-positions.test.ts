import {expect,test} from 'bun:test';
import {directCorner,parseHandsCall,parseHandsTool,validPosition} from '../src/liveHandsCommand';

const bundleId='com.agentstoz.live-hands-benchmark';
const phrases=[
  ['오른쪽 위에 있는','오른쪽 위','upperRight'],
  ['우측 상단에 있는','우측 상단','upperRight'],
  ['오른쪽 맨 위','오른쪽 위','upperRight'],
  ['왼쪽 맨 위에 있는','왼쪽 위','upperLeft'],
  ['오른편 맨 아래','오른편 아래','lowerRight'],
  ['좌측 하단에 있는','좌측 하단','lowerLeft'],
] as const;

test('spoken locators reduce to the existing closed two-axis position, with Jev only on explicit request',()=>{
  for(const [spoken,position,corner] of phrases){
    for(const prefix of ['','제브로 ','Jev로 ']){
      const request=prefix+'벤치마크에서 '+spoken+' 선택 버튼 눌러 줘';
      const expected:ReturnType<typeof parseHandsCall>={kind:'press',target:{bundleId,label:'선택',position,mode:prefix?'jev':'auto'}};
      expect(parseHandsCall(request)).toEqual(expected);
      expect(parseHandsCall(request,false)).toBeNull();
      expect(parseHandsCall('핸즈, '+request+'.',false)).toEqual(expected);
      expect(directCorner(position)).toBe(corner);
    }
  }
  expect(parseHandsCall('아젠투지, 제브로 벤치마크에서 우측 상단의 선택 버튼을 한 번 눌러 주세요.'))
    .toEqual({kind:'press',target:{bundleId,label:'선택',position:'우측 상단',mode:'jev'}});
});

test('incomplete, corrected, negated or extra words never become a press',()=>{
  for(const phrase of [
    '오른쪽에 있는 선택','맨 위에 있는 선택','위에 있는 선택','왼쪽 오른쪽 맨 위 선택',
    '오른쪽 위에 없는 선택','오른쪽 위에 있는 말고 왼쪽 아래 선택','오른쪽 맨 아래가 아닌 선택',
    '오른쪽 맨 위에 있는 승인','오른쪽 위에 있는 삭제','오른쪽 위에 있는 임의의 선택',
    '오른쪽 맨 위에 있는 선택 버튼 눌러 줘 그리고 선택','오른쪽 맨 위에 있는 선택 말고 다음',
    '오른쪽 맨 위에 있는의 선택','오른쪽 위에 있는 숨겨진 문구 선택',
  ]){
    const request='벤치마크에서 '+phrase+' 버튼 눌러 줘';
    expect(parseHandsCall(request)).toBeNull();
    expect(parseHandsCall('핸즈, 제브로 '+request)).toEqual({kind:'invalid'});
  }
  const request='벤치마크에서 오른쪽 위에 있는 선택 버튼 눌러 줘';
  for(const text of ['2호에서 '+request,'제브로 다른 맥 '+request,'@OPS '+request,'#프로젝트 '+request,
    '다른 기기에서 '+request,'3호 '+request,'“'+request+'”',request+'라고 했어',request+' 하지 마',
    request.replace('눌러 줘','누르지 마'),request+' 그리고 한 번 더 눌러 줘']){
    expect(parseHandsCall(text)).toBeNull();
  }
  expect(parseHandsCall('핸즈,\n제브로 '+request)).toEqual({kind:'invalid'});
});

test('the MCP and Jev position grammar does not accept spoken annotations',()=>{
  const press={operation:'press',bundleId,label:'선택',mode:'jev',grant:'a'.repeat(64),epoch:1,requestId:'position_1'};
  for(const [spoken,position] of phrases){
    expect(validPosition(spoken)).toBe(false);
    expect(directCorner(spoken)).toBeUndefined();
    expect(()=>parseHandsTool({...press,position:spoken})).toThrow();
    expect(parseHandsTool({...press,position})).toMatchObject({position,mode:'jev'});
  }
});
