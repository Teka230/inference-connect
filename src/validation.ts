import type { Invocation, UsagePolicy, Event, Approval, Artifact, Binding, UseContext, ReasoningValue, InferenceControls, ConversationContext } from './contracts.ts';
import {isEmbeddingOptions,isEmbeddingBatch,embeddingInputs} from './embedding.ts';
import {isImageInputs} from './image-input.ts';
import {isGenerationMode} from './generation-mode.ts';
import {isOutputFormat} from './structured-output.ts';
import {isToolCallList,isToolCatalog,isToolTranscript,toolTranscriptMatches} from './tools.ts';
type Check = (v:unknown)=>boolean;
const str:Check=v=>typeof v==='string'&&v.length>0&&v.length<=1024;
const txt:Check=v=>typeof v==='string'&&v.length<=262144;
const one=(...values:string[]):Check=>v=>typeof v==='string'&&values.includes(v);
const nullable=(c:Check):Check=>v=>v===null||c(v);
const arr=(c:Check,max=256):Check=>v=>Array.isArray(v)&&v.length<=max&&v.every(c);
const integer:Check=v=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
const date:Check=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const shape=(fields:Record<string,Check>,optional:Record<string,Check>={}):Check=>v=>{
 if(!v||typeof v!=='object'||Array.isArray(v))return false;
 const o=v as Record<string,unknown>;
 return Object.keys(o).every(k=>Object.hasOwn(fields,k)||Object.hasOwn(optional,k))&&Object.entries(fields).every(([k,c])=>Object.hasOwn(o,k)&&c(o[k]))&&Object.entries(optional).every(([k,c])=>!Object.hasOwn(o,k)||c(o[k]));
};
const use=shape({trigger:one('user','programmatic','scheduled','event'),execution:one('interactive','headless','batch'),authentication:one('native','api-key','oauth','none'),billing:one('subscription','metered-api','local'),integration:one('personal','third-party','shared-service'),distribution:one('private','open-source','commercial'),purpose:one('agent-task','model-inference')});
const binding=shape({schemaVersion:one('execution-binding/v1'),id:str,consumerRef:str,connectorId:str,activationId:str,engineId:str,modelId:nullable(str),accountRef:nullable(str),profileRef:str,workspaceRef:nullable(str),sessionRef:nullable(str),fingerprint:str});
export const isReasoningValue=(v:unknown):v is ReasoningValue=>v===null||typeof v==='boolean'||typeof v==='string'&&v.length>0&&v.length<=64&&v.trim()===v&&!/[\x00-\x1f\x7f]/.test(v);
const range=(min:number,max:number,whole=false):Check=>v=>typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max&&(!whole||Number.isSafeInteger(v));
const controls=shape({},{reasoning:isReasoningValue,temperature:range(0,2),topK:range(0,1024,true),topP:range(0,1),minP:range(0,1),seed:range(0,2147483647,true),contextTokens:range(1,131072,true),maxOutputTokens:range(1,32768,true),repeatPenalty:range(0.01,4),repeatLastN:range(-1,131072,true),presencePenalty:range(-2,2),frequencyPenalty:range(-2,2),stopSequences:v=>Array.isArray(v)&&v.length<=16&&Array.from(v).every(s=>typeof s==='string'&&s.length>0&&Buffer.byteLength(s)<=1024&&!s.includes('\0'))});
const generationUsage=shape({},{inputTokens:integer,cachedInputTokens:integer,outputTokens:integer,totalDurationNs:integer,loadDurationNs:integer,inputDurationNs:integer,outputDurationNs:integer});
const generationResult=shape({servedModel:str,finishReason:nullable(str),usage:generationUsage,reasoningTraceObserved:v=>typeof v==='boolean'},{outputValidation:one('valid','invalid_json','schema_mismatch','incomplete','too_large')});
const messageText:Check=v=>typeof v==='string'&&v.trim().length>0&&Buffer.byteLength(v)<=262144&&!v.includes('\0');
const historyItem=shape({role:one('user','assistant'),content:messageText});
const conversation=shape({},{system:messageText,history:v=>Array.isArray(v)&&v.length<=128&&v.length%2===0&&Array.from(v).every((m,i)=>historyItem(m)&&m.role===(i%2===0?'user':'assistant'))});
const invocationShape=shape({schemaVersion:one('invocation/v1'),id:str,binding,prompt:v=>txt(v)&&typeof v==='string'&&v.trim().length>0,contextRefs:arr(str),requiredCapabilities:arr(str),use},{controls,conversation,outputFormat:isOutputFormat,generation:isGenerationMode,images:isImageInputs,embedding:isEmbeddingOptions,tools:isToolCatalog,toolFollowUp:isToolTranscript});
const invocation:Check=v=>{
 if(!invocationShape(v))return false;
 const r=v as Invocation;
 if(r.embedding){if(r.controls||r.conversation||r.outputFormat||r.generation||r.images||r.contextRefs.length||r.tools||r.toolFollowUp)return false;try{embeddingInputs(r.prompt,r.embedding);}catch{return false;}}
 if(r.images&&r.generation&&r.generation.mode!=='completion')return false;
 if(r.generation&&(r.conversation?.history?.length||r.conversation?.system!==undefined&&r.generation.mode!=='completion'||r.prompt.includes('\0')))return false;
 if(r.requiredCapabilities.includes('tool.function_call')!==(r.tools!==undefined))return false;
 if(r.toolFollowUp&&(!r.tools||!toolTranscriptMatches(r.tools,r.toolFollowUp)))return false;
 if(r.tools&&(r.outputFormat||r.generation||r.images))return false;
 const toolBytes=(r.tools?Buffer.byteLength(JSON.stringify(r.tools)):0)+(r.toolFollowUp?Buffer.byteLength(JSON.stringify(r.toolFollowUp)):0);
 return (r.generation?.mode==='infill'?Buffer.byteLength(r.generation.suffix):0)+Buffer.byteLength(r.prompt)+(r.conversation?.system?Buffer.byteLength(r.conversation.system):0)+(r.conversation?.history??[]).reduce((sum,m)=>sum+Buffer.byteLength(m.content),0)+toolBytes<=262144;
};
const policy=shape({schemaVersion:one('usage-policy/v1'),id:str,bindingFingerprint:str,context:use,decision:one('allowed','conditional','denied','unverified'),source:v=>typeof v==='string'&&v.length<=2048&&/^https:\/\/[^\s]+$/.test(v),reviewedAt:date,expiresAt:date,conditions:arr(str)});
const approval=shape({schemaVersion:one('approval/v1'),id:str,executionId:str,nativeRequestRef:str,description:txt,expiresAt:date,options:v=>arr(one('approve','reject'),2)(v)&&Array.isArray(v)&&v.length>0&&new Set(v).size===v.length});
const artifact=shape({schemaVersion:one('artifact/v1'),id:str,executionId:str,nativeTurnRef:nullable(str),mediaType:str,bytes:(v:unknown)=>integer(v)&&typeof v==='number'&&v<=1048576,sha256:v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v),origin:one('native-event','download','workspace','response'),attribution:one('verified','unverified'),contentRef:str});
const base={schemaVersion:one('execution-event/v1'),executionId:str,seq:(v:unknown)=>integer(v)&&v!==0,at:date};
const variants:Record<string,Record<string,Check>>={authorizing:{},started:{},disconnected:{},cancel_requested:{},completed:{},failed:{},cancelled:{},approval_required:{approval},approval_decided:{approvalId:str,decision:one('approve','reject')},reconciled:{remoteState:one('running','awaiting_approval','cancelling','completed','failed','cancelled')},text_delta:{text:txt},reasoning_delta:{text:txt},tool_calls:{calls:isToolCallList},artifact:{artifact}};
const event:Check=v=>{
 if(!v||typeof v!=='object')return false;
 const o=v as Record<string,unknown>;const k=o.kind;
 if(k==='completed'&&Object.hasOwn(o,'result')&&Object.hasOwn(o,'embedding'))return false;
 if(k==='reconciled'&&(o.remoteState==='awaiting_approval')!==Object.hasOwn(o,'approval'))return false;
 if(k==='artifact'&&(o.artifact===null||typeof o.artifact!=='object'||(o.artifact as {attribution?:unknown}).attribution!=='unverified'))return false;
 return typeof k==='string'&&Object.hasOwn(variants,k)&&shape({...base,kind:one(k),...variants[k]},{nativeRef:str,nativeSessionRef:nullable(str),nativeTurnRef:nullable(str),nativeItemRef:nullable(str),...(k==='completed'?{result:generationResult,embedding:isEmbeddingBatch}:{}),...(k==='reconciled'?{approval}:{})})(v);
};
/** JSON boundary validation, not authentication or semantic authorization. Returns a detached copy. */
function parse<T>(v:unknown,check:Check,label:string):T{
 if(!check(v))throw Error('invalid '+label);
 return structuredClone(v) as T;
}
export const parseConversationContext=(v:unknown)=>parse<ConversationContext>(v,conversation,'conversation context');
export const parseInferenceControls=(v:unknown)=>parse<InferenceControls>(v,controls,'inference controls');
export const parseBinding=(v:unknown)=>parse<Binding>(v,binding,'binding');
export const parseUseContext=(v:unknown)=>parse<UseContext>(v,use,'use context');
export const parseInvocation=(v:unknown)=>parse<Invocation>(v,invocation,'invocation');
export const parseUsagePolicy=(v:unknown)=>parse<UsagePolicy>(v,policy,'policy');
export const parseApproval=(v:unknown)=>parse<Approval>(v,approval,'approval');
export const parseArtifact=(v:unknown)=>parse<Artifact>(v,artifact,'artifact');
export const parseEvent=(v:unknown)=>parse<Event>(v,event,'event');
