import type {Invocation} from './contracts.ts';
import {parseInvocation} from './validation.ts';
export interface OllamaToolCall {function:{name:string;arguments:Record<string,unknown>}}
export interface OllamaMessage {role:'system'|'user'|'assistant'|'tool';content:string;images?:readonly string[];tool_calls?:readonly OllamaToolCall[];tool_name?:string}
/** Exact ordered mapping, with no hidden instructions, summarization or session creation. Tool results are host-reported transcripts, not executions. */
export function buildOllamaMessages(input:Invocation):OllamaMessage[]{
 const r=parseInvocation(input);const messages:OllamaMessage[]=[];
 if(r.conversation?.system!==undefined)messages.push({role:'system',content:r.conversation.system});
 for(const m of r.conversation?.history??[])messages.push({role:m.role,content:m.content});
 messages.push({role:'user',content:r.prompt,...(r.images?{images:r.images.map(image=>image.dataBase64)}:{})});
 const follow=r.toolFollowUp;
 if(follow){
  messages.push({role:'assistant',content:'',tool_calls:follow.calls.map(call=>({function:{name:call.name,arguments:structuredClone(call.arguments)}}))});
  for(const outcome of follow.outcomes){
   const call=follow.calls.find(item=>item.callId===outcome.callId);if(!call)throw Error('invalid tool transcript');
   const payload=outcome.status==='completed'?{callId:outcome.callId,status:outcome.status,result:outcome.result}:{callId:outcome.callId,status:outcome.status,error:outcome.error};
   messages.push({role:'tool',tool_name:call.name,content:JSON.stringify(payload)});
  }
 }
 return messages;
}
