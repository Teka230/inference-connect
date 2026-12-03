import {readJsonLines} from './jsonl.ts';
export interface LocalHttpRoute {id:string;path:string;method:'GET'|'POST';response:'json'|'ndjson'}
export interface LocalHttpConfig {port:number;routes:readonly LocalHttpRoute[];timeoutMs?:number;maxRequestBytes?:number;maxResponseBytes?:number;maxFrameBytes?:number;maxConcurrent?:number}
const bounded=(n:number,min:number,max:number)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
export class HttpStatusError extends Error{readonly status:number;constructor(status:number){super('HTTP status '+status);this.status=status;}}
/** Host-configured local HTTP routes only. No redirects, credentials or automatic retries. */
export function createLocalHttpTransport(config:LocalHttpConfig){
 const {port}=config,timeout=config.timeoutMs??30000,requestLimit=config.maxRequestBytes??1048576,responseLimit=config.maxResponseBytes??8388608,frameLimit=config.maxFrameBytes??65536,max=config.maxConcurrent??4;
 if(!bounded(port,1,65535)||!bounded(timeout,1,600000)||!bounded(requestLimit,1,8388608)||!bounded(responseLimit,1,67108864)||!bounded(frameLimit,1,8388608)||!bounded(max,1,32)||!Array.isArray(config.routes)||config.routes.length>128)throw Error('invalid HTTP config');
 const routes=new Map<string,LocalHttpRoute>();let active=0;
 for(const r of config.routes as readonly LocalHttpRoute[]){
  if(!/^[a-zA-Z0-9._-]{1,128}$/.test(r.id)||routes.has(r.id)||!/^\/[A-Za-z0-9._/-]{1,255}$/.test(r.path)||r.path.includes('//')||r.path.split('/').some(s=>s==='.'||s==='..')||!['GET','POST'].includes(r.method)||!['json','ndjson'].includes(r.response))throw Error('invalid HTTP route');
  routes.set(r.id,{...r});
 }
 async function* body(id:string,kind:'json'|'ndjson',payload:unknown,signal:AbortSignal):AsyncGenerator<Uint8Array>{
  const route=routes.get(id);
  if(!route||route.response!==kind||signal.aborted||active>=max)throw Error('HTTP request rejected');
  let encoded:string|undefined;
  if(route.method==='POST'){encoded=JSON.stringify(payload);if(encoded===undefined||Buffer.byteLength(encoded)>requestLimit)throw Error('invalid HTTP payload');}
  else if(payload!==undefined)throw Error('GET payload rejected');
  active++;const local=new AbortController();let reader:ReadableStreamDefaultReader<Uint8Array>|undefined;
  try{
   const response=await fetch('http://127.0.0.1:'+port+route.path,{method:route.method,body:encoded,headers:{accept:kind==='json'?'application/json':'application/x-ndjson',...(encoded!==undefined?{'content-type':'application/json'}:{})},redirect:'error',signal:AbortSignal.any([signal,local.signal,AbortSignal.timeout(timeout)])});
   if(!response.ok)throw new HttpStatusError(response.status);
   const type=response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
   if(type!==(kind==='json'?'application/json':'application/x-ndjson')||!response.body)throw Error('unexpected HTTP content type');
   reader=response.body.getReader();let total=0;
   while(true){const next=await reader.read();if(next.done)break;total+=next.value.byteLength;if(total>responseLimit)throw Error('HTTP response limit');yield next.value;}
  }finally{local.abort();if(reader){await reader.cancel().catch(()=>{});reader.releaseLock();}active--;}
 }
 return Object.freeze({
  async json(id:string,payload:unknown,signal:AbortSignal):Promise<unknown>{const chunks:Buffer[]=[];for await(const b of body(id,'json',payload,signal))chunks.push(Buffer.from(b));return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));},
  ndjson(id:string,payload:unknown,signal:AbortSignal):AsyncGenerator<unknown>{return readJsonLines(body(id,'ndjson',payload,signal),frameLimit);}
 });
}
