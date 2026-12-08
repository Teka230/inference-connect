import type {ToolCall,ToolDeclaration} from './tools.ts';
import {matchToolArguments} from './tools.ts';
const obj=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&(Object.getPrototypeOf(x)===Object.prototype||Object.getPrototypeOf(x)===null);
const callId=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
/** Ollama function declarations. This does not grant execution. */
export function ollamaToolSpecs(tools:readonly ToolDeclaration[]){
 return tools.map(tool=>({type:'function' as const,function:{name:tool.name,description:tool.description,parameters:structuredClone(tool.parameters)}}));
}
/** Parse a complete tool-call list. Empty means the model made no proposal. Without a catalog, any proposal is unsupported. */
export function readOllamaToolCalls(message:Record<string,unknown>,catalog:readonly ToolDeclaration[]|null):ToolCall[]{
 const raw=message.tool_calls;
 if(raw===undefined||raw===null||(Array.isArray(raw)&&raw.length===0))return [];
 if(!catalog)throw Error('unsupported Ollama output');
 if(!Array.isArray(raw)||raw.length>16)throw Error('invalid Ollama tool call');
 const calls:ToolCall[]=[];const ids=new Set<string>();
 for(let i=0;i<raw.length;i++){
  const item=raw[i];
  if(!obj(item)||Object.keys(item).some(key=>key!=='id'&&key!=='type'&&key!=='function')||!Object.hasOwn(item,'function'))throw Error('invalid Ollama tool call');
  if(Object.hasOwn(item,'type')&&item.type!=='function')throw Error('invalid Ollama tool call');
  const fn=item.function;
  if(!obj(fn)||Object.keys(fn).some(key=>key!=='name'&&key!=='arguments'&&key!=='index')||typeof fn.name!=='string')throw Error('invalid Ollama tool call');
  if(Object.hasOwn(fn,'index')&&(typeof fn.index!=='number'||!Number.isSafeInteger(fn.index)||fn.index<0))throw Error('invalid Ollama tool call');
  let args:unknown=fn.arguments;
  if(typeof args==='string'){if(Buffer.byteLength(args)>65536)throw Error('invalid Ollama tool call');try{args=JSON.parse(args);}catch{throw Error('invalid Ollama tool call');}}
  if(!matchToolArguments(catalog,fn.name,args))throw Error('invalid Ollama tool call');
  const id=Object.hasOwn(item,'id')?item.id:`call-${i+1}`;
  if(typeof id!=='string'||!callId.test(id)||ids.has(id))throw Error('invalid Ollama tool call');
  ids.add(id);calls.push({callId:id,name:fn.name,arguments:structuredClone(args)});
 }
 return calls;
}
