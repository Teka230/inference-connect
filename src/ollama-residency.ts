import {createLocalHttpTransport} from './http-transport.ts';
/** Explicit residency for an already installed local model. Never pulls, deletes, or stops the daemon. */
const modelName=/^[a-zA-Z0-9._/-]+:[a-zA-Z0-9._-]+$/;
const cloudName=/(?:^|[:_-])cloud(?:$|[:_-])/i;
const durations={ '5m':'5m','30m':'30m','1h':'1h',indefinite:-1 } as const;
const obj=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);
const keys=(v:Record<string,unknown>)=>Object.keys(v).sort().join();
export type ResidencyKeepAlive='5m'|'30m'|'1h'|'indefinite';
export type ResidencyRequest={action:'load';keepAlive:ResidencyKeepAlive}|{action:'unload'};
export type ResidencyGrant={decision:'allow'|'deny';action:'load'|'unload'};
export interface OllamaResidencyReceipt { schemaVersion:'ollama-residency/v1'; model:string; action:'load'|'unload'; keepAlive:ResidencyKeepAlive|'0'; request:'sent'|'skipped'; generation:'none'; resident:'observed'|'absent'|'unknown' }
function localName(name:string){return name.length<=256&&modelName.test(name)&&!name.split('/').includes('..')&&!cloudName.test(name);}
export function classifyOllamaActivation(model:{name:string;remoteHint:boolean}){
 if(!obj(model)||keys(model)!=='name,remoteHint'||typeof model.name!=='string'||typeof model.remoteHint!=='boolean')throw Error('invalid activation offer');
 if(model.remoteHint||cloudName.test(model.name))return {scope:'cloud' as const,protocol:'ollama-cloud' as const,activation:'refused' as const,reason:'distinct_policy_required' as const};
 if(!localName(model.name))throw Error('invalid activation offer');
 return {scope:'local' as const,protocol:'ollama-http' as const,activation:'attach' as const};
}
function requestOk(v:unknown):v is ResidencyRequest{
 if(!obj(v))return false;
 if(v.action==='unload')return keys(v)==='action';
 return v.action==='load'&&keys(v)==='action,keepAlive'&&typeof v.keepAlive==='string'&&Object.hasOwn(durations,v.keepAlive);
}
function grantOk(v:unknown):v is ResidencyGrant{
 return obj(v)&&keys(v)==='action,decision'&&(v.decision==='allow'||v.decision==='deny')&&(v.action==='load'||v.action==='unload');
}
function installed(v:unknown,model:string){
 if(!obj(v)||!Array.isArray(v.models)||v.models.length>2048)throw Error('invalid model inventory');
 const matches=v.models.filter(item=>obj(item)&&item.name===model);
 if(matches.length>1)throw Error('duplicate model identity');
 if(matches.length===0)return false;
 const entry=matches[0] as Record<string,unknown>;
 if(entry.model!==model||entry.remote_host||entry.remote_model||cloudName.test(String(entry.name)))throw Error('cloud residency refused');
 return true;
}
function residence(v:unknown,model:string):OllamaResidencyReceipt['resident']{
 if(!obj(v)||!Array.isArray(v.models)||v.models.length>2048)return 'unknown';
 const names:string[]=[];
 for(const item of v.models){if(!obj(item)||typeof item.name!=='string')return 'unknown';names.push(item.name);}
 if(new Set(names).size!==names.length)return 'unknown';
 return names.includes(model)?'observed':'absent';
}
function assertIdle(v:unknown,model:string){
 if(!obj(v)||v.error!==undefined||v.model!==model||v.done!==true||typeof v.response!=='string')throw Error('invalid residency response');
 if(v.response!=='')throw Error('residency produced text');
}
function receipt(model:string,action:'load'|'unload',keepAlive:OllamaResidencyReceipt['keepAlive'],request:OllamaResidencyReceipt['request'],resident:OllamaResidencyReceipt['resident']):OllamaResidencyReceipt{
 return {schemaVersion:'ollama-residency/v1',model,action,keepAlive,request,generation:'none',resident};
}
export function createOllamaResidency(config:{port?:number;timeoutMs?:number;localOnlyConfirmed:true}){
 if(config.localOnlyConfirmed!==true)throw Error('local residency confirmation required');
 const http=createLocalHttpTransport({port:config.port??11434,timeoutMs:config.timeoutMs??30000,routes:[
  {id:'tags',method:'GET',path:'/api/tags',response:'json'},
  {id:'ps',method:'GET',path:'/api/ps',response:'json'},
  {id:'generate',method:'POST',path:'/api/generate',response:'json'}
 ]});
 return async function apply(model:string,request:ResidencyRequest,grant:ResidencyGrant,signal:AbortSignal):Promise<OllamaResidencyReceipt>{
  if(signal.aborted)throw Error('residency aborted');
  if(!requestOk(request)||!grantOk(grant))throw Error('invalid residency request');
  if(grant.decision!=='allow'||grant.action!==request.action)throw Error('residency denied');
  if(typeof model!=='string'||cloudName.test(model))throw Error('cloud residency refused');
  if(!localName(model))throw Error('invalid residency request');
  if(!installed(await http.json('tags',undefined,signal),model))throw Error('model not installed');
  if(signal.aborted)throw Error('residency aborted');
  if(request.action==='unload'){
   const before=residence(await http.json('ps',undefined,signal),model);
   if(before==='unknown')throw Error('residency unconfirmed');
   if(before==='absent')return receipt(model,'unload','0','skipped','absent');
  }
  const keepAlive=request.action==='load'?request.keepAlive:'0';
  const payload={model,prompt:'',stream:false,keep_alive:request.action==='load'?durations[request.keepAlive]:0};
  assertIdle(await http.json('generate',payload,signal),model);
  if(signal.aborted)throw Error('residency aborted');
  return receipt(model,request.action,keepAlive,'sent',residence(await http.json('ps',undefined,signal),model));
 };
}
