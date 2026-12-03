import type {InferenceControls} from './contracts.ts';
import {parseInferenceControls} from './validation.ts';
export interface OllamaLimits {maxContextTokens:number;maxOutputTokens:number}
const obj=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x);
export function readDeclaredContext(show:unknown):number|null{
 if(!obj(show)||!obj(show.model_info))return null;
 const info=show.model_info,arch=info['general.architecture'];
 if(typeof arch!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(arch))return null;
 const value=info[arch+'.context_length'];return typeof value==='number'&&Number.isSafeInteger(value)&&value>0?value:null;
}
const mapping={temperature:'temperature',topK:'top_k',topP:'top_p',minP:'min_p',seed:'seed',contextTokens:'num_ctx',maxOutputTokens:'num_predict',repeatPenalty:'repeat_penalty',repeatLastN:'repeat_last_n',presencePenalty:'presence_penalty',frequencyPenalty:'frequency_penalty',stopSequences:'stop'} as const;
/** Bounds explicit overrides; omission leaves provider defaults unchanged. Not an effective resource guarantee. */
export function createOllamaOptions(limits:OllamaLimits={maxContextTokens:131072,maxOutputTokens:32768}){
 const {maxContextTokens,maxOutputTokens}=limits;
 if(!Number.isSafeInteger(maxContextTokens)||maxContextTokens<1||maxContextTokens>131072||!Number.isSafeInteger(maxOutputTokens)||maxOutputTokens<1||maxOutputTokens>32768)throw Error('invalid Ollama override limits');
 return (input:InferenceControls|undefined,declaredContext:number|null):Record<string,number|readonly string[]>|undefined=>{
  if(input===undefined)return undefined;
  const c=parseInferenceControls(input);
  if(c.contextTokens!==undefined&&(declaredContext===null||c.contextTokens>declaredContext||c.contextTokens>maxContextTokens))throw Error('unverified or excessive context override');
  if(c.maxOutputTokens!==undefined&&c.maxOutputTokens>maxOutputTokens)throw Error('output override exceeds host limit');
  if(c.repeatLastN!==undefined&&c.repeatLastN>Math.min(maxContextTokens,c.contextTokens??declaredContext??maxContextTokens))throw Error('repeat window exceeds context bound');
  const options:Record<string,number|readonly string[]>={};
  for(const key of Object.keys(mapping) as (keyof typeof mapping)[]){const value=c[key];if(value!==undefined)options[mapping[key]]=value;}
  return Object.keys(options).length?options:undefined;
 };
}
