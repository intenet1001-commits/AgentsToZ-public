// Finds an installed app whose English name sounds like the Korean one that was said: 옵시디안 → Obsidian.
// Nobody can list every app, so this compares sounds with the names that are really installed. Pure data in, scores out.

/** One sound. `k` from Hangul, `l` from Latin letters; a vowel keeps the letters it may be written with. */
type Sound={k:string;vowel?:string;coda?:boolean;free?:number}|{l:string;vowel?:true;free?:number};
const ONSETS='ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
const CODAS=['','ㄱ','ㄱ','ㄱㅅ','ㄴ','ㄴㅈ','ㄴㅎ','ㄷ','ㄹ','ㄹㄱ','ㄹㅁ','ㄹㅂ','ㄹㅅ','ㄹㅌ','ㄹㅍ','ㄹㅎ','ㅁ','ㅂ','ㅂㅅ','ㅅ','ㅅ','ㅇ','ㅈ','ㅊ','ㅋ','ㅌ','ㅍ','ㅎ'];
// Glide and the Latin vowels each Korean vowel usually stands for.
const VOWELS:[string,string][]=[['','aou'],['','ae'],['y','a'],['y','ae'],['','ouea'],['','ea'],['y','oue'],['y','e'],['','oau'],['w','aou'],['w','ae'],
  ['w','e'],['y','ou'],['','uo'],['w','oau'],['w','e'],['w','i'],['y','uo'],['','-'],['','i'],['','iey']];
const LETTERS:Record<string,string>={a:'에이',b:'비',c:'씨',d:'디',e:'이',f:'에프',g:'지',h:'에이치',i:'아이',j:'제이',k:'케이',l:'엘',m:'엠',
  n:'엔',o:'오',p:'피',q:'큐',r:'알',s:'에스',t:'티',u:'유',v:'브이',w:'더블유',x:'엑스',y:'와이',z:'제트'};

function hangul(text:string):Sound[]{
  const out:Sound[]=[];
  for(const ch of text){
    const code=ch.charCodeAt(0)-0xac00;
    if(code<0||code>=11172){if(/[0-9]/.test(ch))out.push({l:ch});continue;}
    const onset=ONSETS[Math.floor(code/588)]!,[glide,letters]=VOWELS[Math.floor(code%588/28)]!;
    const before=out.at(-1);
    // 애플리 writes one l twice; ㅇ at the start of a syllable is silent.
    if(onset!=='ㅇ'&&!(onset==='ㄹ'&&before&&'k' in before&&before.k==='ㄹ'&&before.coda))out.push({k:onset});
    if(glide)out.push({k:glide,free:.2});
    // ㅡ only carries a consonant (크래프트), and so does ㅣ after ㅅ, ㅈ, ㅊ (이미지).
    out.push({k:'v',vowel:letters,free:letters==='-'?0:letters.startsWith('i')&&/[ㅅㅈㅊ]/.test(onset)?.12:.4});
    for(const coda of CODAS[code%28]!)out.push({k:coda,coda:true});
    // 샷터, 겟처: the ㅅ only doubles the next sound.
    const next=text.charCodeAt(text.indexOf(ch)+1)-0xac00;
    if(CODAS[code%28]==='ㅅ'&&next>=0&&next<11172&&/[ㅌㅊㄸㅉ]/.test(ONSETS[Math.floor(next/588)]!))out.at(-1)!.free=.15;
  }
  return out;
}
function latin(word:string):Sound[]{
  const out:Sound[]=[];
  const text=word.toLowerCase().replace(/([b-df-hj-np-tv-xz])\1+/g,'$1').replace(/^kn/,'n').replace(/^wr/,'r').replace(/^ps/,'s');
  for(let i=0;i<text.length;){
    const rest=text.slice(i),two=rest.slice(0,2),ch=rest[0]!;
    if(/^[ts]ion/.test(rest)){out.push({l:'sh'});i+=2;continue;}
    if(/^ch[rl]/.test(rest)){out.push({l:'k'});i+=2;continue;}
    if(['ch','sh','ph','th','ck','ng','gh','qu'].includes(two)){out.push({l:two});i+=2;continue;}
    if(/[aeiou]/.test(ch)){
      // A silent e, and the second letter of ea, ou, ee.
      const silent=ch==='e'&&i===text.length-1&&out.length>1,second=i>0&&/[aeiou]/.test(text[i-1]!);
      out.push({l:ch,vowel:true,free:silent?0:second?.12:.32});
    }else if(ch==='c'||ch==='g')out.push({l:/^.[eiy]/.test(rest)?ch+'e':ch});
    else if(/[a-z0-9]/.test(ch))out.push({l:ch,...(ch==='r'?{free:.15}:ch==='s'&&i===text.length-1&&out.length>2?{free:.3}:/[hwy]/.test(ch)?{free:.2}:{})});
    i++;
  }
  return out;
}
// Which Korean consonants a Latin one is written with, and how far off each is. `c`: only at the end of a syllable.
const HEARD:Record<string,string>={b:'ㅂ0 ㅃ1 ㅍ4',p:'ㅍ0 ㅃ0 ㅂ3 ㅂc0',f:'ㅍ0 ㅎ3 ㅂ4',ph:'ㅍ0',v:'ㅂ0 ㅍ4',d:'ㄷ0 ㄸ1 ㅈ3 ㅅc2 ㅌ4',t:'ㅌ0 ㄸ1 ㅅc0 ㄷ3 ㅊ3',
  th:'ㅅ0 ㄷ1 ㅌ1 ㄸ0',g:'ㄱ0 ㄲ1 ㅈ3 ㅋ4',ge:'ㅈ0 ㄱ0 ㅅ3',gh:'ㄱ1 ㅍ1',k:'ㅋ0 ㄱc0 ㄲ1 ㄱ5',c:'ㅋ0 ㄱc0 ㄲ1 ㄱ5',ce:'ㅅ0 ㅆ0 ㅊ3 ㅋ3',ck:'ㄱc0 ㅋ0',
  ch:'ㅊ0 ㅋ2 ㅅ2 ㅈ3',q:'ㅋ0',qu:'ㅋ0',sh:'ㅅ0 ㅆ1',s:'ㅅ0 ㅆ0 ㅈ2',z:'ㅈ0 ㅅ3',j:'ㅈ0 ㅉ1',x:'ㅅ1 ㅈ1 ㄱc1',m:'ㅁ0',n:'ㄴ0 ㅇ2',ng:'ㅇ0 ㄴ2',l:'ㄹ0',r:'ㄹ0',h:'ㅎ0',w:'w0',y:'y0'};
const heard=new Map(Object.entries(HEARD).map(([letter,text])=>[letter,new Map(text.split(' ').map(x=>[x.slice(0,-1),Number(x.at(-1))/10]))]));
const cost=(sound:Sound)=>sound.free??1;
function apart(said:Sound,written:Sound):number{
  if('k' in said&&'k' in written)return said.k!==written.k?1.4:said.vowel===written.vowel?0:.45;
  if('l' in said&&'l' in written)return said.l===written.l?0:2;
  const ko=('k' in said?said:written) as Extract<Sound,{k:string}>,en=('l' in said?said:written) as Extract<Sound,{l:string}>;
  if(/[0-9]/.test(en.l))return 2;
  if(ko.vowel!==undefined)return en.vowel?(ko.vowel.includes(en.l)?0:.35):en.l==='y'&&ko.vowel.startsWith('i')?0:en.l==='w'&&ko.vowel.startsWith('u')?.1:1.4;
  if(en.vowel)return ko.k==='y'&&(en.l==='i'||en.l==='u')||ko.k==='w'&&(en.l==='u'||en.l==='o')?.1:1.4;
  const map=heard.get(en.l);
  return (ko.coda?map?.get(ko.k+'c'):undefined)??map?.get(ko.k)??1.4;
}
function distance(said:Sound[],written:Sound[]):number{
  let row=[0];for(const sound of written)row.push(row.at(-1)!+cost(sound));
  for(const sound of said){
    const next=[row[0]!+cost(sound)];
    for(let j=1;j<=written.length;j++){
      const letter=written[j-1]!;
      let best=Math.min(row[j]!+cost(sound),next[j-1]!+cost(letter),row[j-1]!+apart(sound,letter));
      // x is two sounds: 엑스, 텍스트.
      if('l' in letter&&letter.l==='x'&&'k' in sound&&sound.k==='ㅅ')best=Math.min(best,row[j]!+.05);
      next.push(best);
    }
    row=next;
  }
  return row.at(-1)!;
}
/** AppCleaner → App Cleaner, GitHub Desktop, Karabiner-Elements, zoom.us. */
export const appNameWords=(name:string)=>name.normalize('NFC').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/([A-Z])([A-Z][a-z])/g,'$1 $2')
  .split(/[^\p{L}\p{N}]+/u).filter(Boolean);
/** A word read as letters: VPN, FM, X. Any short capital word may also be read as a word: IINA. */
function readings(word:string):Sound[][]{
  if(/[가-힣]/.test(word))return [hangul(word)];
  const spelled=word.length<=5&&(word===word.toUpperCase()&&/[A-Z]/.test(word)||word.length===1||!/[aeiouy]/i.test(word))
    ?hangul([...word.toLowerCase()].map(ch=>LETTERS[ch]??ch).join('')):null;
  return spelled?(word.length===1||!/[aeiouy]/i.test(word)?[spelled]:[spelled,latin(word)]):[latin(word)];
}
const weight=(sounds:Sound[])=>sounds.reduce((sum,x)=>sum+(('k' in x?x.vowel!==undefined||x.free!==undefined:x.vowel)?.3:1),0);

/** How far the said name is from an installed one: 0 is the same sounds, above about 0.3 is another word. */
export function appSoundDistance(said:string,words:readonly string[]):number{
  const text=said.normalize('NFC').replace(/[a-z]+/gi,run=>[...run.toLowerCase()].map(ch=>LETTERS[ch]).join('')).replace(/[^가-힣0-9]/g,'');
  const sounds=hangul(text);
  let written:Sound[][]=[[]];
  for(const word of words.slice(0,6)){
    const next=readings(word);
    written=written.flatMap(head=>next.map(tail=>[...head,...tail])).slice(0,8);
  }
  return Math.min(...written.map(w=>distance(sounds,w)/Math.max(1.5,Math.min(weight(sounds),weight(w)))));
}

// Opening needs the same sounds and no rival. A short name has few sounds to compare, so it must match almost exactly.
const SURE=.2,SURE_SHORT=.08,SURE_PART=.1,RIVAL=.1,ASK=.28;
// Loanwords for things on a desk or a screen. Alone they are not the first half of an app's name.
const thing=/^(?:모니터|마켓|스토어|스크린|뷰어|플레이어|에디터|매니저|브라우저|데스크[탑톱]|메신저|노트|카드|폴더|파일|페이지|메뉴|배터리|폰트|서버|클라우드|마이크|카메라|프린터|스캐너|키보드|마우스|스피커|라디오|게임)$/;
const maker=/^(?:adobe|microsoft|google|apple|naver|hancom|jetbrains|autodesk)$/i;
export interface SoundedApp{names:readonly string[];/** Part of macOS. */system:boolean}
/**
 * The one app whose name sounds like `said`, or the few worth asking about.
 * The start of a name may open a third-party app (그록 → Grok Bot, 포토샵 → Adobe Photoshop 2026). macOS tools are named after
 * plain words (Print Center, Bluetooth File Exchange), and an app with its own Korean name is called by it: those only ask.
 */
export function soundMatchedApp(said:string,apps:readonly SoundedApp[]):{found?:number;near:number[]}{
  if(!/[가-힣]/.test(said))return {near:[]};
  const short=weight(hangul(said.normalize('NFC')))<2.6;
  const ranked=apps.map((app,index)=>{
    let whole=9,part=9,file=9;
    for(const [n,name] of app.names.slice(0,12).entries()){
      if(/[가-힣]/.test(name))continue;
      const words=appNameWords(name.replace(/\.app$/i,'')).slice(0,6);
      const from=words.length>1&&maker.test(words[0]!)?1:0;
      const distance=appSoundDistance(said,words);
      whole=Math.min(whole,distance);if(n===0)file=distance;
      for(let to=from+1;to<=words.length;to++){
        const own=words.slice(from,to);
        if(own.length<words.length&&own.join('').length>2)part=Math.min(part,appSoundDistance(said,own));
      }
    }
    return {index,whole,part,file,asks:app.system&&app.names.some(name=>/[가-힣]/.test(name)),system:app.system};
  });
  const pick=(of:'whole'|'part',sure:number)=>{
    const [first,second]=[...ranked].sort((a,b)=>a[of]-b[of]);
    return first&&first[of]<=sure&&(!second||second[of]-first[of]>=(short?RIVAL/2:RIVAL))?first:undefined;
  };
  let whole=pick('whole',short?SURE_SHORT:SURE);
  const part=thing.test(said.trim())?undefined:pick('part',short?SURE_SHORT:SURE_PART);
  // 그록 is nearer to the start of Grok Bot than to all of Clock.
  if(whole&&part&&part.part+.04<whole.whole)whole=undefined;
  const near=ranked.map(x=>({index:x.index,best:Math.min(x.whole,x.part+.02)})).filter(x=>x.best<=(short?ASK/2:ASK))
    .sort((a,b)=>a.best-b.best).slice(0,3).map(x=>x.index);
  // A long name with the same sounds is that app, even when macOS also shows a Korean name (아이폰 미러링).
  // 프리뷰 is Preview (미리보기) when its own file name sounds the same and nothing else on this Mac sounds anything like it:
  // the one app there is to ask about is that app. Other names it declares (gallery for Photos) still only ask.
  if(whole&&(!whole.asks||whole.whole<=.05&&weight(hangul(said.normalize('NFC')))>=5
    ||whole.file<=SURE_SHORT&&near.length===1&&near[0]===whole.index))return {found:whole.index,near};
  return part&&!part.system?{found:part.index,near}:{near};
}
