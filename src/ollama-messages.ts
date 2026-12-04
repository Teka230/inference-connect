import type {Invocation} from './contracts.ts';
import {parseInvocation} from './validation.ts';
export interface OllamaMessage {role:'system'|'user'|'assistant';content:string;images?:readonly string[]}
/** Exact ordered mapping, with no hidden instructions, summarization or session creation. */
export function buildOllamaMessages(input:Invocation):OllamaMessage[]{
 const r=parseInvocation(input);const messages:OllamaMessage[]=[];
 if(r.conversation?.system!==undefined)messages.push({role:'system',content:r.conversation.system});
 for(const m of r.conversation?.history??[])messages.push({role:m.role,content:m.content});
 messages.push({role:'user',content:r.prompt,...(r.images?{images:r.images.map(image=>image.dataBase64)}:{})});return messages;
}
