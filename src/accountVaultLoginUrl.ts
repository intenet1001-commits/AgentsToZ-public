import {loginUrlFromOutput} from './accountVault';
import type {CliAccountAgent} from './cliAccountProtocol';

/**
 * A CLI can split an OAuth URL anywhere in its stdout. Never publish a partial URL, stderr, or unbounded output.
 * This object is transient: the caller must not log, persist, or expose the authorization URL to the AI.
 */
export class AccountLoginUrlCapture {
  private readonly decoder=new TextDecoder();
  private text='';
  private bytes=0;
  private found=false;
  constructor(private readonly agent:CliAccountAgent,private readonly onUrl:(url:string)=>void) {}
  push(chunk:Uint8Array):void {
    if(this.found || this.bytes>65536)return;
    this.bytes+=chunk.byteLength;
    if(this.bytes>65536){this.text='';return;}
    this.text+=this.decoder.decode(chunk,{stream:true});
    this.scan(false);
  }
  finish():void {
    if(this.found || this.bytes>65536)return;
    this.text+=this.decoder.decode();this.scan(true);this.text='';
  }
  private scan(eof:boolean):void {
    // A URL ending at the current chunk boundary may still have a query/state in the next chunk.
    const end=eof?this.text.length:Math.max(this.text.lastIndexOf('\n'),this.text.lastIndexOf('\r'),this.text.lastIndexOf(' '),this.text.lastIndexOf('\t'))+1;
    if(end===0)return;
    const complete=this.text.slice(0,end).replace(/\x1b\[[0-?]*[ -/]*[@-~]/g,'');
    this.text=this.text.slice(end);
    const url=loginUrlFromOutput(this.agent,complete);
    if(url){this.found=true;this.text='';this.onUrl(url);}
  }
}
