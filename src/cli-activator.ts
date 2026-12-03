import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';
export interface CliConfig {
 id:string; executable:string; args:readonly string[]; cwd:string; env:Readonly<Record<string,string>>;
 timeoutMs:number; maxOutputBytes:number; graceMs:number;
}
export interface CliResult {
 status:'exited'|'aborted'|'timeout'|'output_limit'|'spawn_failed'|'io_error'|'termination_unknown';
 exitCode:number|null; signal:string|null; stdout:string; stderr:string; capturedBytes:number; childClosed:boolean;
}
const bounded=(n:number,min:number,max:number)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
/** Trusted host config only. Prompt is stdin data, not a command or argv. */
export function createCliActivator(configs:readonly CliConfig[]) {
 const allowed=new Map<string,CliConfig>();const busy=new Set<string>();const quarantined=new Set<string>();
 for(const c of configs){
  if(!/^[a-zA-Z0-9._-]{1,128}$/.test(c.id)||allowed.has(c.id)||!isAbsolute(c.executable)||!isAbsolute(c.cwd)||!Array.isArray(c.args)||c.args.length>128||c.args.some(x=>typeof x!=='string'||x.includes('\0')||x.length>8192)||!c.env||Object.entries(c.env).some(([k,v])=>!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)||typeof v!=='string'||v.includes('\0'))||!bounded(c.timeoutMs,1,600000)||!bounded(c.maxOutputBytes,1,8388608)||!bounded(c.graceMs,1,10000))throw Error('invalid CLI config');
  allowed.set(c.id,structuredClone(c));
 }
 return Object.freeze({async run(id:string,prompt:string,signal:AbortSignal):Promise<CliResult>{
  const c=allowed.get(id);
  if(!c||busy.has(id)||quarantined.has(id)||signal.aborted||typeof prompt!=='string'||!prompt.trim()||Buffer.byteLength(prompt)>262144)throw Error('CLI run rejected');
  busy.add(id);
  try{return await new Promise<CliResult>(resolve=>{
   const child=spawn(c.executable,[...c.args],{cwd:c.cwd,env:{...c.env},shell:false,stdio:['pipe','pipe','pipe'],windowsHide:true});
   const out:Buffer[]=[],err:Buffer[]=[];let total=0,done=false;
   let reason:CliResult['status']='exited';
   let deadline:ReturnType<typeof setTimeout>|undefined,soft:ReturnType<typeof setTimeout>|undefined,hard:ReturnType<typeof setTimeout>|undefined;
   function finish(closed:boolean,code:number|null,sig:string|null){
    if(done)return;done=true;
    if(deadline)clearTimeout(deadline);if(soft)clearTimeout(soft);if(hard)clearTimeout(hard);
    signal.removeEventListener('abort',abort);
    if(!closed){quarantined.add(id);child.stdin.destroy();child.stdout.destroy();child.stderr.destroy();child.unref();}
    resolve({status:closed?reason:'termination_unknown',exitCode:code,signal:sig,stdout:Buffer.concat(out).toString('utf8'),stderr:Buffer.concat(err).toString('utf8'),capturedBytes:total,childClosed:closed});
   }
   function kill(sig:NodeJS.Signals){if(child.exitCode===null&&child.signalCode===null)child.kill(sig);}
   function stop(why:CliResult['status']){
    if(done||reason!=='exited')return;
    reason=why;child.stdin.destroy();kill('SIGTERM');
    soft=setTimeout(()=>{kill('SIGKILL');hard=setTimeout(()=>finish(false,null,null),c!.graceMs);},c!.graceMs);
   }
   function abort(){stop('aborted');}
   function collect(chunk:Buffer,target:Buffer[]){
    if(done)return;const keep=Math.min(chunk.length,c!.maxOutputBytes-total);
    if(keep>0){target.push(Buffer.from(chunk.subarray(0,keep)));total+=keep;}
    if(keep<chunk.length)stop('output_limit');
   }
   child.stdout.on('data',(b:Buffer)=>collect(b,out));child.stderr.on('data',(b:Buffer)=>collect(b,err));
   child.stdout.on('error',()=>stop('io_error'));child.stderr.on('error',()=>stop('io_error'));child.stdin.on('error',()=>stop('io_error'));
   child.on('error',()=>stop('spawn_failed'));child.once('close',(code,sig)=>finish(true,code,sig));
   child.once('spawn',()=>{if(reason==='exited'&&!signal.aborted)child.stdin.end(prompt,'utf8');else kill('SIGTERM');});
   signal.addEventListener('abort',abort,{once:true});deadline=setTimeout(()=>stop('timeout'),c.timeoutMs);
   if(signal.aborted)abort();
  });}finally{busy.delete(id);}
 }});
}
