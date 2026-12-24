import {expect,test} from 'bun:test';
import {createWorkroomTerminalWheel} from '../src/workroomTerminalWheel';
import {createWorkroomTerminalTouchScroll,WORKROOM_TOUCH_SCROLL_SLOP} from '../src/workroomTerminalTouchScroll';

function fixture(lineHeight=15){
  const active={type:'normal',viewportY:30,baseY:60};
  const modes={mouseTrackingMode:'none'};
  const moves:number[]=[];
  const terminal={buffer:{active},modes,rows:20,scrollLines(lines:number){moves.push(lines);active.viewportY+=lines;}};
  const handle=createWorkroomTerminalWheel(terminal as Parameters<typeof createWorkroomTerminalWheel>[0],()=>lineHeight);
  const wheel=(deltaY:number,options:Partial<WheelEventInit>={})=>{
    const {cancelable=true,...fields}=options;
    const event=Object.assign(new Event('wheel',{cancelable}),{deltaX:0,deltaMode:0,deltaY},fields);
    handle(event as unknown as WheelEvent);
    return event.defaultPrevented;
  };
  return {active,modes,moves,wheel};
}

test('a desktop wheel uses CSS pixels, lines, or a page with one line of context',()=>{
  const {moves,wheel}=fixture();
  expect(wheel(-120)).toBe(true);
  expect(wheel(3,{deltaMode:1})).toBe(true);
  expect(wheel(1,{deltaMode:2})).toBe(true);
  expect(moves).toEqual([-8,3,19]);
});

test('fine wheel motion accumulates without skipping a row or reversing on direction change',()=>{
  const {moves,wheel}=fixture();
  for(let i=0;i<7;i++)expect(wheel(-2)).toBe(true);
  expect(moves).toEqual([]);
  wheel(-2);
  expect(moves).toEqual([-1]);
  wheel(14);
  wheel(-3);
  expect(moves).toEqual([-1]);
  wheel(-12);
  expect(moves).toEqual([-1,-1]);
});

test('fractional trackpad pixels reach the exact line boundary',()=>{
  const {moves,wheel}=fixture();
  for(let i=0;i<29;i++)wheel(0.5);
  expect(moves).toEqual([]);
  wheel(0.5);
  expect(moves).toEqual([1]);
});

test('the normal buffer clamps at each end and lets the containing pane scroll at the boundary',()=>{
  const {active,moves,wheel}=fixture();
  active.viewportY=2;
  expect(wheel(-120)).toBe(true);
  expect(wheel(-120)).toBe(false);
  active.viewportY=59;
  expect(wheel(120)).toBe(true);
  expect(wheel(120)).toBe(false);
  expect(moves).toEqual([-2,1]);
});

test('full-screen apps, mouse reporting, horizontal motion and system gestures still use xterm',()=>{
  const {active,modes,moves,wheel}=fixture();
  for(const options of [{altKey:true},{ctrlKey:true},{metaKey:true},{shiftKey:true},{deltaX:150},{cancelable:false}])
    expect(wheel(-120,options)).toBe(false);
  modes.mouseTrackingMode='vt200';
  expect(wheel(-120)).toBe(false);
  modes.mouseTrackingMode='none';
  active.type='alternate';
  expect(wheel(-120)).toBe(false);
  expect(moves).toEqual([]);
});

// The phone's raw terminal: xterm 6 scrolls on wheel events only, so a finger drag is turned into rows here
// (src/workroomTerminalTouchScroll.ts). Same row arithmetic as the wheel above, one decision per gesture.
function touchFixture(lineHeight=15,pageFirst?:(fingerDown:boolean)=>boolean){
  const active={type:'normal',viewportY:30,baseY:60};
  const modes={mouseTrackingMode:'none'};
  const moves:number[]=[];
  const terminal={buffer:{active},modes,scrollLines(lines:number){moves.push(lines);active.viewportY+=lines;}};
  let time=0;const frames:(()=>void)[]=[];
  const gesture=createWorkroomTerminalTouchScroll(terminal as Parameters<typeof createWorkroomTerminalTouchScroll>[0],()=>lineHeight,
    {pageFirst,now:()=>time,requestFrame:step=>frames.push(step),cancelFrame:id=>{frames[id-1]=()=>{};}});
  return {active,modes,moves,gesture,frames,advance:(ms:number)=>{time+=ms;},
    runFrame:(ms=16)=>{time+=ms;const step=frames.shift();step?.();return !!step;}};
}

test('a finger drag past the slop scrolls whole rows, without a jump and without losing part of a row',()=>{
  const {moves,gesture}=touchFixture();
  gesture.start(100,300);
  expect(gesture.move(100,300+WORKROOM_TOUCH_SCROLL_SLOP-1)).toBe(false);
  // The decision is taken here; the rows follow the finger from this point on.
  expect(gesture.move(101,308)).toBe(true);
  expect(moves).toEqual([]);
  expect(gesture.move(101,322)).toBe(true);
  expect(moves).toEqual([]);
  expect(gesture.move(101,323)).toBe(true);
  expect(moves).toEqual([-1]);
  // 45px more is exactly three rows towards earlier output; a finger moving back up shows later rows again.
  gesture.move(101,368);
  expect(moves).toEqual([-1,-3]);
  gesture.move(101,338);
  expect(moves).toEqual([-1,-3,2]);
  gesture.end();
});

test('the part of a row kept for one direction is not replayed when the finger turns round',()=>{
  const {moves,gesture}=touchFixture();
  gesture.start(0,200);gesture.move(0,210);
  gesture.move(0,224);
  expect(moves).toEqual([]);
  gesture.move(0,212);
  gesture.move(0,226);
  expect(moves).toEqual([]);
  gesture.move(0,227);
  expect(moves).toEqual([-1]);
});

test('a sideways drag, a second finger and a move the browser already took stay with the browser for the whole gesture',()=>{
  const {moves,gesture}=touchFixture();
  gesture.start(100,300);
  expect(gesture.move(120,304)).toBe(false);
  expect(gesture.move(120,400)).toBe(false);
  gesture.end();
  gesture.start(100,300,2);
  expect(gesture.move(100,400,true,2)).toBe(false);
  gesture.end();
  gesture.start(100,300);
  expect(gesture.move(100,340,false)).toBe(false);
  expect(gesture.move(100,380)).toBe(false);
  gesture.end();
  // A pinch that begins after the drag was taken ends the drag.
  gesture.start(100,300);
  expect(gesture.move(100,330)).toBe(true);
  expect(gesture.move(100,360,true,2)).toBe(false);
  expect(gesture.move(100,420)).toBe(false);
  expect(moves).toEqual([]);
});

test('at either end of the scrollback the drag belongs to the page, and a drag stops at the end it reaches',()=>{
  const {active,moves,gesture}=touchFixture();
  active.viewportY=active.baseY;
  gesture.start(0,300);
  expect(gesture.move(0,260)).toBe(false);
  gesture.end();
  gesture.start(0,300);
  expect(gesture.move(0,340)).toBe(true);
  gesture.end();
  active.viewportY=0;
  gesture.start(0,300);
  expect(gesture.move(0,340)).toBe(false);
  gesture.end();
  active.viewportY=2;
  gesture.start(0,100);
  expect(gesture.move(0,110)).toBe(true);
  expect(gesture.move(0,400)).toBe(true);
  expect(gesture.move(0,500)).toBe(true);
  expect(moves).toEqual([-2]);
  expect(active.viewportY).toBe(0);
  // Back the other way: rows are counted from the end, not from the distance spent past it.
  gesture.move(0,485);
  expect(moves).toEqual([-2,1]);
});

test('a full-screen app, mouse reporting, an unmeasured row and a terminal scrolled partly out of its page are left alone',()=>{
  const asked:boolean[]=[];
  const {active,modes,moves,gesture}=touchFixture(15,fingerDown=>{asked.push(fingerDown);return true;});
  gesture.start(0,300);
  expect(gesture.move(0,340)).toBe(false);
  gesture.end();
  gesture.start(0,300);
  expect(gesture.move(0,260)).toBe(false);
  gesture.end();
  expect(asked).toEqual([true,false]);
  const plain=touchFixture();
  plain.modes.mouseTrackingMode='vt200';
  plain.gesture.start(0,300);
  expect(plain.gesture.move(0,340)).toBe(false);
  plain.gesture.end();
  plain.modes.mouseTrackingMode='none';
  plain.active.type='alternate';
  plain.gesture.start(0,300);
  expect(plain.gesture.move(0,340)).toBe(false);
  plain.gesture.end();
  const unmeasured=touchFixture(0);
  unmeasured.gesture.start(0,300);
  expect(unmeasured.gesture.move(0,340)).toBe(true);
  unmeasured.gesture.move(0,440);
  expect([...moves,...plain.moves,...unmeasured.moves]).toEqual([]);
  expect(active.viewportY).toBe(30);expect(modes.mouseTrackingMode).toBe('none');
});

test('a quick release glides on by whole rows and stops at the end, on the next touch, or not at all after a rest',()=>{
  const quick=touchFixture();
  quick.gesture.start(0,100);quick.gesture.move(0,110);
  for(let y=140;y<=260;y+=30){quick.advance(16);quick.gesture.move(0,y);}
  const dragged=quick.active.viewportY;
  expect(dragged).toBe(20);
  quick.gesture.end();
  let frames=0;while(quick.runFrame()&&frames<2000)frames++;
  expect(quick.active.viewportY).toBeLessThan(dragged);
  expect(quick.active.viewportY).toBeGreaterThanOrEqual(0);
  expect(frames).toBeLessThan(2000);
  expect(quick.moves.every(lines=>Number.isInteger(lines)&&lines<0)).toBe(true);

  const stopped=touchFixture();
  stopped.gesture.start(0,100);stopped.gesture.move(0,110);
  for(let y=140;y<=260;y+=30){stopped.advance(16);stopped.gesture.move(0,y);}
  stopped.gesture.end();
  stopped.runFrame();
  const glided=stopped.active.viewportY;
  stopped.gesture.start(0,200);
  while(stopped.runFrame());
  expect(stopped.active.viewportY).toBe(glided);

  const rested=touchFixture();
  rested.gesture.start(0,100);rested.gesture.move(0,110);
  for(let y=140;y<=260;y+=30){rested.advance(16);rested.gesture.move(0,y);}
  rested.advance(300);
  rested.gesture.end();
  expect(rested.frames.length).toBe(0);
  expect(rested.active.viewportY).toBe(20);
});
