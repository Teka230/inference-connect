import {isGenerationMode,type GenerationMode} from './generation-mode.ts';
export type GenerationContext={system?:string;history?:readonly unknown[]};
const obj=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&(Object.getPrototypeOf(x)===Object.prototype||Object.getPrototypeOf(x)===null);
export function availableGenerationModes(capabilities:readonly unknown[]):readonly GenerationMode['mode'][]{
 if(!capabilities.includes('completion'))return [];
 return capabilities.includes('insert')?['completion','raw','infill']:['completion','raw'];
}
/** Caller must already validate and authorize the invocation. No history flattening. */
export function buildOllamaGenerate(prompt:string,generation:GenerationMode,conversation:GenerationContext|undefined,capabilities:readonly unknown[]){
 if(!isGenerationMode(generation)||!availableGenerationModes(capabilities).includes(generation.mode)||typeof prompt!=='string'||!prompt.trim()||prompt.includes('\0'))throw Error('unsupported generation mode or prompt');
 const system=conversation?.system;
 if(conversation?.history?.length||system!==undefined&&(generation.mode!=='completion'||typeof system!=='string'||!system.trim()||system.includes('\0')))throw Error('generation mode cannot preserve conversation context');
 const suffix=generation.mode==='infill'?generation.suffix:undefined;
 if(Buffer.byteLength(prompt)+Buffer.byteLength(system??'')+Buffer.byteLength(suffix??'')>262144)throw Error('generation input exceeds byte limit');
 return {prompt,...(system!==undefined?{system}:{}),...(generation.mode==='raw'?{raw:true}:{}),...(suffix!==undefined?{suffix}:{})};
}
/** Translate the native generate envelope for the shared chat-frame validator. */
export function normalizeGenerateFrame(raw:unknown):unknown{
 if(!obj(raw)||raw.error!==undefined||typeof raw.response!=='string'||Object.hasOwn(raw,'message')||Object.hasOwn(raw,'tool_calls')||Object.hasOwn(raw,'images'))throw Error('invalid Ollama generate frame');
 const {response,thinking,context: _context,...metadata}=raw;
 return {...metadata,message:{role:'assistant',content:response,...(thinking!==undefined?{thinking}:{})}};
}
