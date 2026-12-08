import type {Conversation} from './contracts.ts';
const roles=['user','assistant','tool','system'] as const;
const obj=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&(Object.getPrototypeOf(x)===Object.prototype||Object.getPrototypeOf(x)===null);
const ref=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=1024&&!v.includes('\0');
const date=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
const text=(v:unknown):v is string=>typeof v==='string'&&v.trim().length>0&&!v.includes('\0')&&Buffer.byteLength(v)<=65536;
const keys=(o:Record<string,unknown>,allowed:readonly string[])=>Object.keys(o).every(key=>allowed.includes(key));
function parseMessage(v:unknown):Conversation['messages'][number]{
 if(!obj(v)||!keys(v,['id','role','text'])||!ref(v.id)||typeof v.role!=='string'||!roles.includes(v.role as typeof roles[number])||!text(v.text))throw Error('invalid conversation');
 return {id:v.id,role:v.role as typeof roles[number],text:v.text};
}
/** Strict observation parser. It does not fill in messages the observation omitted. */
export function parseConversation(v:unknown):Conversation{
 if(!obj(v)||!keys(v,['schemaVersion','bindingId','externalSessionId','revision','observedAt','completeness','messages'])||v.schemaVersion!=='conversation/v1'||!ref(v.bindingId)||!ref(v.externalSessionId)||!(v.revision===null||ref(v.revision))||!date(v.observedAt)||(v.completeness!=='complete'&&v.completeness!=='partial'&&v.completeness!=='unknown')||!Array.isArray(v.messages)||v.messages.length>128)throw Error('invalid conversation');
 const messages=v.messages.map(parseMessage);
 if(new Set(messages.map(message=>message.id)).size!==messages.length)throw Error('invalid conversation');
 if(messages.reduce((sum,message)=>sum+Buffer.byteLength(message.text),0)>262144)throw Error('invalid conversation');
 return {schemaVersion:'conversation/v1',bindingId:v.bindingId,externalSessionId:v.externalSessionId,revision:v.revision,observedAt:v.observedAt,completeness:v.completeness,messages};
}
function sameBody(a:Conversation,b:Conversation){
 return a.bindingId===b.bindingId&&a.externalSessionId===b.externalSessionId&&a.revision===b.revision&&a.completeness===b.completeness&&a.messages.length===b.messages.length&&a.messages.every((message,index)=>message.id===b.messages[index]?.id&&message.role===b.messages[index]?.role&&message.text===b.messages[index]?.text);
}
/**
 * Read-only record of observed sessions. A new revision replaces the visible
 * messages; it does not merge them. Reading a missing session fails.
 */
export function createConversationMirror(){
 const entries=new Map<string,Conversation>();
 return {
  observe(input:unknown):Conversation{
   const next=parseConversation(input);
   const key=next.bindingId+'\0'+next.externalSessionId;
   const stored=entries.get(key);
   if(!stored){const saved=structuredClone(next);entries.set(key,saved);return structuredClone(saved);}
   if(stored.revision===next.revision){if(!sameBody(stored,next))throw Error('mirror conflict');return structuredClone(stored);}
   if(stored.revision!==null&&next.revision===null)throw Error('mirror revision missing');
   const saved=structuredClone(next);entries.set(key,saved);return structuredClone(saved);
  },
  read(bindingId:string,externalSessionId:string):Conversation{
   if(!ref(bindingId)||!ref(externalSessionId))throw Error('mirror miss');
   const stored=entries.get(bindingId+'\0'+externalSessionId);
   if(!stored)throw Error('mirror miss');
   return structuredClone(stored);
  }
 };
}
