import {createLocalHttpTransport} from './http-transport.ts';
import {readOllamaThinking} from './ollama-thinking.ts';
import type {ReasoningControls} from './contracts.ts';
type Observation<T> = {state:'observed';value:T}|{state:'unavailable'|'invalid'|'not_requested'};
export interface OllamaModel {name:string;digest:string|null;sizeBytes:number|null;family:string|null;quantization:string|null;parameterSize:string|null;remoteHint:boolean}
export interface OllamaResident {model:OllamaModel;vramBytes:number|null;contextTokens:number|null;expiresAt:string|null}
export interface OllamaDetails {model:OllamaModel;nativeCapabilities:readonly string[];reasoning:ReasoningControls;declaredContextTokens:number|null}
export interface OllamaInventory {observedAt:string;version:Observation<string>;installed:Observation<readonly OllamaModel[]>;resident:Observation<readonly OllamaResident[]>;selected:Observation<OllamaDetails>}
const obj=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x);
const str=(v:unknown):string|null=>typeof v==='string'&&v.length>0&&v.length<=256&&!/[\x00-\x1f\x7f]/.test(v)?v:null;
const num=(v:unknown):number|null=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0?v:null;
const positive=(v:unknown):number|null=>{const n=num(v);return n!==null&&n>0?n:null;};
const digest=(v:unknown):string|null=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)?v:null;
const name=(v:unknown):string|null=>typeof v==='string'&&v.length<=256&&/^[A-Za-z0-9][A-Za-z0-9._/:+-]*$/.test(v)&&!v.includes('://')&&!v.split('/').includes('..')?v:null;
const remote=(v:Record<string,unknown>)=>Boolean(v.remote_host||v.remote_model);
function model(v:unknown):OllamaModel{
 if(!obj(v))throw Error('invalid model entry');const n=name(v.name);if(!n||(v.model!==undefined&&v.model!==n))throw Error('invalid model identity');
 const d=obj(v.details)?v.details:{};
 return {name:n,digest:digest(v.digest),sizeBytes:num(v.size),family:str(d.family),quantization:str(d.quantization_level),parameterSize:str(d.parameter_size),remoteHint:remote(v)||/(?:^|[:_-])cloud(?:$|[:_-])/i.test(n)};
}
function list<T>(v:unknown,decode:(x:unknown)=>T,key:(x:T)=>string):T[]{
 if(!obj(v)||!Array.isArray(v.models)||v.models.length>2048)throw Error('invalid inventory');const out=v.models.map(decode);if(new Set(out.map(key)).size!==out.length)throw Error('duplicate model identity');return out;
}
function resident(v:unknown):OllamaResident{
 const m=model(v);const o=v as Record<string,unknown>;const expiry=str(o.expires_at);
 return {model:m,vramBytes:num(o.size_vram),contextTokens:positive(o.context_length),expiresAt:expiry!==null&&Number.isFinite(Date.parse(expiry))?expiry:null};
}
function details(v:unknown,m:OllamaModel):OllamaDetails{
 if(!obj(v)||!Array.isArray(v.capabilities)||v.capabilities.length>128||v.capabilities.some(x=>typeof x!=='string'||!/^[a-z][a-z0-9_.-]{0,63}$/.test(x))||new Set(v.capabilities).size!==v.capabilities.length)throw Error('invalid model capabilities');
 const info=obj(v.model_info)?v.model_info:{};const arch=info['general.architecture'];
 const ctx=typeof arch==='string'&&/^[a-zA-Z0-9_-]{1,64}$/.test(arch)?positive(info[arch+'.context_length']):null;
 return {model:{...m,remoteHint:m.remoteHint||remote(v)},nativeCapabilities:[...v.capabilities],reasoning:readOllamaThinking(v),declaredContextTokens:ctx};
}
/** Passive observations only; never loads, downloads, invokes or mutates a model. */
export function createOllamaInventory(config:{port?:number;timeoutMs?:number}={}){
 const http=createLocalHttpTransport({port:config.port??11434,timeoutMs:config.timeoutMs??5000,routes:[{id:'version',method:'GET',path:'/api/version',response:'json'},{id:'tags',method:'GET',path:'/api/tags',response:'json'},{id:'ps',method:'GET',path:'/api/ps',response:'json'},{id:'show',method:'POST',path:'/api/show',response:'json'}]});
 return async function inspect(selectedModel:string|null,signal:AbortSignal):Promise<OllamaInventory>{
  if(signal.aborted||(selectedModel!==null&&!name(selectedModel)))throw Error('inventory request rejected');
  async function observe<T>(route:string,payload:unknown,decode:(v:unknown)=>T):Promise<Observation<T>>{
   let v:unknown;try{v=await http.json(route,payload,signal);}catch{if(signal.aborted)throw Error('inventory aborted');return {state:'unavailable'};}
   try{return {state:'observed',value:decode(v)};}catch{return {state:'invalid'};}
  }
  const [version,installed,running]=await Promise.all([
   observe('version',undefined,v=>{const s=obj(v)?str(v.version):null;if(!s||!/^\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.-]+)?$/.test(s))throw Error('invalid version');return s;}),
   observe('tags',undefined,v=>list(v,model,m=>m.name)),
   observe('ps',undefined,v=>list(v,resident,m=>m.model.name))
  ]);
  let selected:Observation<OllamaDetails>={state:'not_requested'};
  if(selectedModel!==null){
   const m=installed.state==='observed'?installed.value.find(x=>x.name===selectedModel):undefined;
   selected=m?await observe('show',{model:m.name},v=>details(v,m)):{state:'unavailable'};
  }
  if(signal.aborted)throw Error('inventory aborted');
  return {observedAt:new Date().toISOString(),version,installed,resident:running,selected};
 };
}
