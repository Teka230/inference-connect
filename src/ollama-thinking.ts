import type {ReasoningControls,ReasoningValue} from './contracts.ts';
import {isReasoningValue} from './validation.ts';
const object=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v);
/** Decode only explicit native metadata. Missing is unknown; malformed is not a default. */
export function readOllamaThinking(info:unknown):ReasoningControls{
 if(!object(info))return {state:'invalid'};
 if(!Object.hasOwn(info,'thinking'))return {state:'unknown'};
 const t=info.thinking;
 if(!object(t)||!Array.isArray(t.values)||t.values.length===0||t.values.length>32||!t.values.every(v=>v!==null&&isReasoningValue(v))||new Set(t.values).size!==t.values.length||!t.values.includes(t.default))return {state:'invalid'};
 return {state:'known',values:[...t.values],default:t.default as boolean|string};
}
/** An explicit non-default request must match an advertised value exactly. */
export function requireOllamaThinking(controls:ReasoningControls,requested:ReasoningValue):void{
 if(requested===null)return;
 if(!isReasoningValue(requested)||controls.state!=='known'||!controls.values?.includes(requested))throw Error('unverified or unsupported Ollama thinking control');
}
