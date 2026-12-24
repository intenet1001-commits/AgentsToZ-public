import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {BRAND_MARK_DATA_URI,BRAND_MARK_ICON_DATA_URI} from '../src/brandMarkDataUri';

// 2026-11-18: the person asked for the black 「AZ」 icon on desktop and phone. The app icon had stayed the Tauri template's
// cyan and yellow rings, and fab71dbc copied those rings into the screens instead. Every place now comes from one drawing.
const root=join(import.meta.dir,'..');
const read=(path:string)=>readFileSync(join(root,path));
const generator=read('scripts/render-brand-mark.py').toString('utf8');

/** RGB of the pixel at (x, y) of an 8-bit RGB/RGBA PNG, decoding only what that needs. */
function pixel(png:Buffer,x:number,y:number):[number,number,number,number]{
 let offset=8;let width=0;let colorType=0;const idat:Buffer[]=[];
 while(offset<png.length){
  const length=png.readUInt32BE(offset);const type=png.toString('ascii',offset+4,offset+8);const data=png.subarray(offset+8,offset+8+length);
  if(type==='IHDR'){width=data.readUInt32BE(0);colorType=data[9]!;expect(data[8]).toBe(8);}
  if(type==='IDAT')idat.push(data);
  offset+=12+length;
 }
 const channels=colorType===6?4:3;const stride=width*channels;
 const raw=Bun.inflateSync(Buffer.concat(idat).subarray(2));
 const rows:Uint8Array[]=[];
 for(let row=0;row<=y;row++){
  const filter=raw[row*(stride+1)]!;const line=raw.subarray(row*(stride+1)+1,(row+1)*(stride+1));const prev=rows[row-1]??new Uint8Array(stride);const out=new Uint8Array(stride);
  for(let i=0;i<stride;i++){
   const a=i>=channels?out[i-channels]!:0;const b=prev[i]!;const c=i>=channels?prev[i-channels]!:0;
   const p=a+b-c;const pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);
   const predictor=[0,a,b,(a+b)>>1,pa<=pb&&pa<=pc?a:pb<=pc?b:c][filter]!;
   out[i]=(line[i]!+predictor)&255;
  }
  rows.push(out);
 }
 const at=rows[y]!.subarray(x*channels,x*channels+channels);
 return [at[0]!,at[1]!,at[2]!,channels===4?at[3]!:255];
}

test('the tile is the light theme --ink, the colour the old 「AZ」 sidebar tile used',()=>{
 const tokens=read('src/appearanceTokens.css').toString('utf8');
 const light=tokens.slice(tokens.indexOf(':root[data-app-theme="gray"]'));
 const ink=/--ink:#([0-9a-f]{6})/.exec(light)![1]!;
 expect(generator).toContain(`TILE = (0x${ink.slice(0,2).toUpperCase()}, 0x${ink.slice(2,4).toUpperCase()}, 0x${ink.slice(4,6).toUpperCase()})`);
});

test('the desktop and iPhone app icons are the dark AZ tile, not the Tauri rings',()=>{
 const tile:[number,number,number,number]=[0x1c,0x19,0x17,255];
 // iPhone: full bleed, no alpha (App Store refuses transparency).
 const ios=read('mobile/ios/App/Assets.xcassets/AppIcon.appiconset/AppIcon-1024.png');
 expect(ios[25]).toBe(2);
 expect(pixel(ios,8,8)).toEqual(tile);
 // macOS: the rounded 824px tile on a transparent canvas.
 const mac=read('src-tauri/icons/icon.original.png');
 expect(pixel(mac,4,4)[3]).toBe(0);
 expect(pixel(mac,512,140)).toEqual(tile);
});

test('the screens draw the same generated mark',()=>{
 for(const uri of [BRAND_MARK_DATA_URI,BRAND_MARK_ICON_DATA_URI])expect(uri.startsWith('data:image/png;base64,')).toBe(true);
 expect(pixel(read('src/assets/brand-mark.png'),2,2)).toEqual([0x1c,0x19,0x17,255]);
 expect(read('public/favicon.svg').toString('utf8')).toContain(BRAND_MARK_ICON_DATA_URI);
});

test('the bookmark portal shows the same AZ mark, not a bookmark icon tile', () => {
  const source = readFileSync(join(root, 'src/portal-main.tsx'), 'utf8');
  expect(source).toContain("import brandMarkUrl from './assets/brand-mark.png'");
  expect(source.match(/<img className="portal-brand-mark[^"]*" src=\{brandMarkUrl\}/g)?.length).toBe(2);
});
