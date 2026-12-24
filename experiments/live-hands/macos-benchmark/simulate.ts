// Deterministic dry run. No Microphone, network, keychain, system UI, or user data.
// Run with bun experiments/live-hands/macos-benchmark/simulate.ts
import {strict as assert} from 'node:assert';
import {LiveHands,type HandsControl,type HandsDecision} from '../../../src/liveHands';
import {corners,type Corner,type HandsMode} from '../../../src/liveHandsCommand';

const bundleId='com.agentstoz.live-hands-benchmark';
const directions=Object.keys(corners) as Corner[];
const delay={observeMs:45,decisionMs:75,pressMs:10};
async function exercise(mode:HandsMode,n:number,serial=false){
  const target=directions[n%directions.length]!;
  // Cycle the layout independently of the instruction so every target appears
  // at every index, including last. Rotate the three modes independently below.
  const rotation=Math.floor(n/directions.length)%directions.length;
  const elements=[{role:'window',name:'Fixture'},...directions.map((_,i)=>directions[(i+rotation)%directions.length]!)
    .flatMap((c,i)=>[{role:'text',value:corners[c]},{role:'button',name:'선택',ref:'e'+(i+1)}])];
  let selected=-1;
  let reads=0,decisions=0,presses=0,wrong=0;
  const requestId='trial_'+String(n).padStart(5,'0');
  const control:HandsControl={
    async observe(){
      await Bun.sleep(delay.observeMs);
      return {success:true,observationId:'observation_'+(++reads),observation:{application:{bundleId,id:'app_1'},elements}};
    },
    async press(observationId,ref,id){
      presses++;
      assert.equal(observationId,'observation_'+reads);
      assert.equal(id,requestId);
      const index=elements.findIndex(e=>'ref'in e&&e.ref===ref);
      selected=index/2;
      if((elements[index-1] as {value:string})?.value!==corners[target])wrong++;
      await Bun.sleep(delay.pressMs);
      return {success:true,receipt:{requestId:id,state:'confirmed'}};
    },
  };
  const fake:HandsDecision={ready:()=>true,async resolve(position){
    decisions++;
    await Bun.sleep(delay.decisionMs);
    return {corner:directions.find(c=>corners[c]===position)!,current:()=>true};
  }};
  const start=performance.now();
  // Same resolver and observation. Only the order of the simulated waits differs.
  const answer=serial?await fake.resolve(corners[target],new AbortController().signal,'mcp'):null;
  const hands=new LiveHands(serial?{ready:()=>true,resolve:async()=>answer}:fake);
  const result=await hands.press('fixture','mcp',{bundleId,label:'선택',mode,position:corners[target]},
    requestId,async()=>control,()=>true);
  const ms=performance.now()-start;
  assert.equal(result.state,'confirmed');
  assert.equal(presses,1);
  assert.equal(wrong,0);
  assert.equal(decisions,mode==='local'?0:1);
  assert.ok(selected>=1&&selected<=directions.length);
  return {target,selected,ms,wrong,decisions,reads,presses};
}
const trials:Record<string,Awaited<ReturnType<typeof exercise>>[]>={local:[],serial:[],parallel:[]};
for(let i=0;i<directions.length**2*3;i++){
  for(const j of [0,1,2]){
    const key=['local','serial','parallel'][(i+j)%3]!;
    trials[key]!.push(await exercise(key==='local'?'local':'jev',i,key==='serial'));
  }
}
const summary=Object.fromEntries(Object.entries(trials).map(([name,rows])=>{
  const pairs=directions.flatMap(target=>directions.map((_,i)=>
    rows.filter(r=>r.target===target&&r.selected===i+1).length));
  assert.ok(pairs.every(count=>count===3),'Each direction must appear at every index three times');
  const sorted=rows.map(r=>r.ms).sort((a,b)=>a-b);
  const pct=(p:number)=>Number(sorted[Math.ceil(p*rows.length)-1]!.toFixed(1));
  return [name,{n:rows.length,combinations:pairs.length,medianMs:pct(.5),p95Ms:pct(.95),
    decisions:rows.reduce((sum,r)=>sum+r.decisions,0),wrong:rows.reduce((sum,r)=>sum+r.wrong,0)}];
}));
console.log(JSON.stringify({mode:'simulation',delay,summary,trials},null,2));
