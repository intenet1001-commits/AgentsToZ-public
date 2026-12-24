// Minimal MCP stdio client (newline-delimited JSON-RPC) for the computer-use benchmark. Lab use only.
import {spawn, type ChildProcessWithoutNullStreams} from 'node:child_process';

export interface ToolCall {ms:number;text:string;images:{mime:string;b64len:number}[];isError:boolean;raw:any}

export class McpClient {
  private proc:ChildProcessWithoutNullStreams;
  private buf='';
  private nextId=1;
  private waiters=new Map<number,(msg:any)=>void>();
  stderr='';

  constructor(command:string,args:string[],cwd:string){
    this.proc=spawn(command,args,{cwd,stdio:['pipe','pipe','pipe']});
    this.proc.stdout.setEncoding('utf8');
    this.proc.stdout.on('data',(chunk:string)=>{
      this.buf+=chunk;
      let nl:number;
      while((nl=this.buf.indexOf('\n'))>=0){
        const line=this.buf.slice(0,nl).trim();this.buf=this.buf.slice(nl+1);
        if(!line)continue;
        let msg:any;try{msg=JSON.parse(line);}catch{continue;}
        if(typeof msg.id==='number'&&this.waiters.has(msg.id)){this.waiters.get(msg.id)!(msg);this.waiters.delete(msg.id);}
      }
    });
    this.proc.stderr.setEncoding('utf8');
    this.proc.stderr.on('data',(c:string)=>{this.stderr=(this.stderr+c).slice(-4000);});
  }

  request(method:string,params:unknown,timeoutMs=60_000):Promise<any>{
    const id=this.nextId++;
    return new Promise((resolve,reject)=>{
      const t=setTimeout(()=>{this.waiters.delete(id);reject(new Error(`timeout ${method}`));},timeoutMs);
      this.waiters.set(id,msg=>{clearTimeout(t);resolve(msg);});
      this.proc.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
    });
  }

  async init(clientName:string){
    const r=await this.request('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:clientName,version:'0.1'}});
    this.proc.stdin.write(JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized',params:{}})+'\n');
    return r;
  }

  async tools():Promise<any[]>{return (await this.request('tools/list',{})).result?.tools??[];}

  async call(name:string,args:Record<string,unknown>):Promise<ToolCall>{
    const t0=performance.now();
    const msg=await this.request('tools/call',{name,arguments:args});
    const ms=performance.now()-t0;
    const content:any[]=msg.result?.content??[];
    const text=content.filter(c=>c.type==='text').map(c=>c.text).join('\n');
    // Image bytes are measured and dropped: the benchmark never keeps a screen image.
    const images=content.filter(c=>c.type==='image').map(c=>({mime:String(c.mimeType),b64len:String(c.data??'').length}));
    for(const c of content)if(c.type==='image')c.data='';
    return {ms,text,images,isError:!!msg.result?.isError||!!msg.error,raw:msg};
  }

  close(){try{this.proc.stdin.end();}catch{}setTimeout(()=>this.proc.kill('SIGTERM'),500);}
}
