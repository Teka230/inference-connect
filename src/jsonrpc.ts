import type {Readable,Writable} from 'node:stream';
import {readJsonLines} from './jsonl.ts';
type Id=string|number;
type Pending={resolve:(value:unknown)=>void;reject:(reason:Error)=>void;cleanup:()=>void};
type Handler=(method:string,params:unknown,id?:Id)=>unknown|Promise<unknown>;
const obj=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const id=(x:unknown):x is Id=>typeof x==='string'||typeof x==='number'&&Number.isSafeInteger(x);
const has=(x:object,k:string)=>Object.hasOwn(x,k);
const validParams=(x:unknown)=>x===undefined||obj(x)||Array.isArray(x);
export class RpcRemoteError extends Error{readonly code:number;constructor(code:number){super('remote RPC error '+code);this.code=code;}}
/** Owns the supplied streams. Bidirectional newline-delimited JSON-RPC 2.0 subset. */
export function createJsonRpc(input:Readable,output:Writable,options:{onRequest?:Handler;onNotification?:Handler;maxFrameBytes?:number;maxPending?:number;timeoutMs?:number;requireJsonRpcVersion?:boolean}={}){
 const limit=options.maxFrameBytes??65536,max=options.maxPending??32,timeout=options.timeoutMs??10000,requireVersion=options.requireJsonRpcVersion!==false;
 if(!Number.isSafeInteger(limit)||limit<1||limit>8388608||!Number.isSafeInteger(max)||max<1||max>256||!Number.isSafeInteger(timeout)||timeout<1||timeout>600000)throw Error('invalid RPC limits');
 const pending=new Map<string,Pending>(),incoming=new Set<Id>();let counter=0,closed=false;
 function close(){if(closed)return;closed=true;for(const p of pending.values()){p.cleanup();p.reject(Error('RPC connection closed'));}pending.clear();input.destroy();output.destroy();}
 function send(value:unknown){
  if(closed)throw Error('RPC connection closed');const frame=Buffer.from(JSON.stringify(value)+'\n');
  if(frame.length-1>limit||output.writableLength+frame.length>(limit+1)*max)throw Error('RPC write limit');
  output.write(frame,(err)=>{if(err)close();});
 }
 function respond(i:Id,result:unknown){try{send({jsonrpc:'2.0',id:i,result:result===undefined?null:result});}catch{close();}}
 function error(i:Id,code:number){try{send({jsonrpc:'2.0',id:i,error:{code,message:'Request rejected'}});}catch{close();}}
 function receive(v:unknown){
  if(!obj(v)||(requireVersion?v.jsonrpc!=='2.0':(v.jsonrpc!==undefined&&v.jsonrpc!=='2.0')))throw Error('invalid RPC envelope');
  if(has(v,'method')){
   if(typeof v.method!=='string'||!v.method||has(v,'result')||has(v,'error')||!validParams(v.params))throw Error('invalid RPC request');
   const method=v.method,params=v.params;
   if(!has(v,'id')){try{const p=options.onNotification?.(method,params);if(p&&typeof (p as Promise<unknown>).then==='function'){void Promise.resolve(p).catch(()=>{});close();}}catch{close();}return;}
   if(!id(v.id)||incoming.has(v.id))throw Error('invalid or duplicate inbound ID');
   const i=v.id;if(!options.onRequest){error(i,-32601);return;}if(incoming.size>=max){error(i,-32000);return;}incoming.add(i);
   void Promise.resolve().then(()=>options.onRequest!(method,params,i)).then(r=>respond(i,r),()=>error(i,-32000)).finally(()=>incoming.delete(i));return;
  }
  if(typeof v.id!=='string'||has(v,'result')===has(v,'error'))throw Error('invalid RPC response');
  if(has(v,'error')&&(!obj(v.error)||!Number.isSafeInteger(v.error.code)||typeof v.error.message!=='string'))throw Error('invalid RPC error');
  const p=pending.get(v.id);if(!p)return;pending.delete(v.id);p.cleanup();
  if(has(v,'error'))p.reject(new RpcRemoteError((v.error as {code:number}).code));else p.resolve(v.result);
 }
 input.on('error',close);output.on('error',close);output.on('close',close);
 void (async()=>{try{for await(const v of readJsonLines(input,limit)){receive(v);if(closed)break;}}catch{}finally{close();}})();
 return Object.freeze({
  request(method:string,params:unknown,signal:AbortSignal):Promise<unknown>{
   if(closed||signal.aborted||typeof method!=='string'||!method||!validParams(params)||pending.size>=max||counter===Number.MAX_SAFE_INTEGER)return Promise.reject(Error('RPC request rejected'));
   const i=String(++counter);
   return new Promise((resolve,reject)=>{
    const abort=()=>fail('RPC request aborted');const timer=setTimeout(()=>fail('RPC request timeout'),timeout);
    function cleanup(){clearTimeout(timer);signal.removeEventListener('abort',abort);}
    function fail(message:string){pending.delete(i);cleanup();reject(Error(message));}
    pending.set(i,{resolve,reject,cleanup});signal.addEventListener('abort',abort,{once:true});
    try{send({jsonrpc:'2.0',id:i,method,params});}catch{fail('RPC send failed');}
    if(signal.aborted)abort();
   });
  },
  notify(method:string,params:unknown){if(typeof method!=='string'||!method||!validParams(params))throw Error('invalid method or params');send({jsonrpc:'2.0',method,params});},
  close,
  get closed(){return closed;}
 });
}
