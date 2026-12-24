import {describe,expect,test} from 'bun:test';
import {placeTipBubble} from '../src/components/TipBubble';
import {IDENTITY_FRAME,toFrameRect} from '../src/components/fixedFrame';

// Browser-mode zoom scales #root by 1.25 and so makes it the containing block of every fixed overlay inside it
// (measured 2026-11-04 at 390px: the bubble's `top` was read as #root's own CSS px and landed under the viewport).
const viewport={width:390,height:844};
const rect=(top:number,left:number,width:number,height:number)=>({top,left,width,height,right:left+width,bottom:top+height});
const toViewport=(local:number,origin:number,scale:number)=>origin+local*scale;

describe('tip bubble placement in its containing block',()=>{
  test('the identity frame keeps the viewport placement',()=>{
    const p=placeTipBubble({rect:rect(100,20,80,30),size:{w:200,h:40},viewport,frame:IDENTITY_FRAME});
    expect(p).toMatchObject({top:138,left:8,placement:'below',arrowVisible:true});
  });
  test('the identity frame flips above near the bottom',()=>{
    const p=placeTipBubble({rect:rect(790,20,80,30),size:{w:200,h:40},viewport,frame:IDENTITY_FRAME});
    expect(p.placement).toBe('above');expect(p.top).toBe(742);
  });
  test('a scaled frame: the bubble shows just under its anchor and inside the viewport',()=>{
    const frame={x:0,y:0,scale:1.25},anchor=rect(627.2,20,330,40),size={w:229,h:36};
    const p=placeTipBubble({rect:anchor,size,viewport,frame});
    const top=toViewport(p.top,frame.y,frame.scale),bottom=toViewport(p.top+size.h,frame.y,frame.scale);
    const left=toViewport(p.left,frame.x,frame.scale),right=toViewport(p.left+size.w,frame.x,frame.scale);
    expect(p.placement).toBe('below');
    expect(Math.abs(top-(anchor.bottom+8*frame.scale))).toBeLessThan(0.5);
    expect(bottom).toBeLessThanOrEqual(viewport.height);
    expect(left).toBeGreaterThanOrEqual(0);expect(right).toBeLessThanOrEqual(viewport.width);
  });
  test('a scaled frame flips above when below would leave the viewport',()=>{
    const frame={x:0,y:0,scale:1.25},anchor=rect(790,20,80,30),size={w:200,h:36};
    const p=placeTipBubble({rect:anchor,size,viewport,frame});
    expect(p.placement).toBe('above');
    expect(toViewport(p.top+size.h,frame.y,frame.scale)).toBeLessThanOrEqual(anchor.top);
  });
  test('topBoundary is in the frame\'s own CSS px, like the guide banner beside the bubble',()=>{
    const p=placeTipBubble({rect:rect(400,20,80,20),size:{w:200,h:640},viewport,frame:{x:0,y:0,scale:1.25},topBoundary:36});
    expect(p.top).toBe(44);
  });
  test('an offset frame shifts placement by its origin',()=>{
    const frame={x:30,y:50,scale:1},p=placeTipBubble({rect:rect(100,130,80,30),size:{w:100,h:40},viewport,frame});
    expect(toViewport(p.top,frame.y,frame.scale)).toBe(138);expect(toViewport(p.left,frame.x,frame.scale)).toBe(120);
  });
});

describe('viewport rect in a frame',()=>{
  test('identity',()=>expect(toFrameRect(rect(10,20,30,40),IDENTITY_FRAME)).toEqual({top:10,left:20,width:30,height:40,right:50,bottom:50}));
  test('scaled and offset',()=>expect(toFrameRect(rect(110,70,50,25),{x:20,y:10,scale:1.25})).toEqual({top:80,left:40,width:40,height:20,right:80,bottom:100}));
});
