import {spawn,type ChildProcess} from 'node:child_process';
import {isAbsolute} from 'node:path';
import type {Activation,ActivationPort} from './contracts.ts';
export interface ProcessConfig {id:string;connectorId:string;executable:string;args:readonly string[];cwd:string;env:Readonly<Record<string,string>>}
type Entry={child:ChildProcess;closed:Promise<void>;exited:boolean};
function checked(c:ProcessConfig):ProcessConfig{
 if(!/^[a-zA-Z0-9._-]{1,128}$/.test(c.id)||!c.connectorId||!isAbsolute(c.executable)||!isAbsolute(c.cwd)||!Array.isArray(c.args)||c.args.length>128||c.args.some(x=>typeof x!=='string'||x.includes('\0')||x.length>8192)||!c.env||Object.entries(c.env).some(([k,v])=>!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)||typeof v!=='string'||v.includes('\0')))throw Error('invalid process config');
 return structuredClone(c);
}
/** Only trusted host configuration may select executable, argv, cwd or environment.
 * Owns direct child processes, not their descendants. No shell, no inherited environment.
 * A spawn acknowledgment does not establish protocol readiness.
 */
export function createProcessActivator(configs:readonly ProcessConfig[],graceMs=1000):ActivationPort & {child(ref:string):ChildProcess;status(ref:string):'running'|'exited'|'unknown'}{
 if(!Number.isSafeInteger(graceMs)||graceMs<1||graceMs>10000)throw Error('invalid grace period');
 const allowed=new Map<string,ProcessConfig>();for(const raw of configs){const c=checked(raw);if(allowed.has(c.id))throw Error('duplicate config');allowed.set(c.id,c);}
 const entries=new Map<string,Entry>();const pending=new Set<string>();
 async function stop(e:Entry){
  if(e.exited)return;
  e.child.kill('SIGTERM');
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{await Promise.race([e.closed,new Promise<void>(resolve=>{timer=setTimeout(resolve,graceMs);})]);}finally{if(timer)clearTimeout(timer);}
  if(!e.exited){e.child.kill('SIGKILL');let hard:ReturnType<typeof setTimeout>|undefined;try{await Promise.race([e.closed,new Promise<void>((_,reject)=>{hard=setTimeout(()=>reject(Error('process termination unconfirmed')),graceMs);})]);}finally{if(hard)clearTimeout(hard);}}
 }
 return {
  async activate(a:Activation,signal:AbortSignal){
   const c=allowed.get(a.id);
   if(a.schemaVersion!=='activation/v1'||!c||a.connectorId!==c.connectorId||a.kind!=='spawn'||a.ownership!=='owned'||a.transport!=='stdio'||signal.aborted||pending.has(a.id)||entries.has(a.id))throw Error('activation rejected');
   pending.add(a.id);
   try{
    const child=spawn(c.executable,[...c.args],{cwd:c.cwd,env:{...c.env},shell:false,stdio:['pipe','pipe','pipe'],windowsHide:true});
    const e:Entry={child,exited:false,closed:Promise.resolve()};
    e.closed=new Promise<void>(resolve=>child.once('close',()=>{e.exited=true;resolve();}));
    child.on('error',()=>{});
    entries.set(a.id,e);
    const abort=()=>{child.kill('SIGTERM');};
    signal.addEventListener('abort',abort,{once:true});
    try{
     await new Promise<void>((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
     if(signal.aborted)throw Error('activation aborted');
     return {connectionRef:a.id};
    }catch(err){
     await stop(e);entries.delete(a.id);throw err;
    }finally{signal.removeEventListener('abort',abort);}
   }finally{pending.delete(a.id);}
  },
  child(ref){const e=entries.get(ref);if(!e||e.exited)throw Error('no running child');return e.child;},
  status(ref){const e=entries.get(ref);return !e?'unknown':e.exited?'exited':'running';},
  async release(ref){const e=entries.get(ref);if(!e)return;await stop(e);entries.delete(ref);}
 };
}
