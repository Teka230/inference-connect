import type {Binding,UsagePolicy,UseContext} from './contracts.ts';
import {parseBinding,parseUseContext} from './validation.ts';
/** Pinned inference-capability-taxonomy/v1 identifiers. This module does not load or contact a registry. */
const capabilityIds=new Set(`input.text input.image input.audio input.video input.document input.file_reference input.system_instruction input.context_attachment output.text output.json output.json_schema output.image output.audio output.video output.embedding output.rerank output.artifact output.citations model.select model.reasoning model.reasoning_effort model.sampling model.output_limit model.context_limit model.prompt_cache model.count_tokens execution.exact_prompt execution.streaming execution.cancel execution.timeout execution.steer execution.pause_resume execution.batch execution.concurrency execution.idempotency execution.reconcile session.create session.continue session.resume session.fork session.compact session.export session.close session.switch_model session.switch_effort session.list tool.function_call tool.parallel_calls tool.choice tool.custom tool.mcp tool.read_files tool.write_files tool.search_code tool.terminal tool.browser tool.web_search tool.computer_use agent.native agent.custom agent.subagents agent.delegate_external agent.plan_mode agent.goal_loop resource.models resource.agents resource.tools resource.skills resource.mcp resource.plugins resource.commands resource.apps resource.profiles security.tool_free security.read_only security.workspace_scope security.network_scope security.approval security.tool_allowlist security.profile_isolation security.credential_scope observability.usage observability.cost observability.quota observability.latency observability.events observability.served_model observability.tool_trace observability.errors`.split(' '));
export const registryCapabilityIds:readonly string[]=Object.freeze([...capabilityIds]);
const proofKinds=['contract_test','live_probe','observation'];
const evidenceKinds=['documentation','catalog','configuration','protocol',...proofKinds];
const resourceKinds=['models','agents','tools','skills','mcp','plugins','apps','commands','profiles'];
const useKeys=['trigger','execution','authentication','billing','integration','distribution','purpose'] as const;
const obj=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);
const ref=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=1024&&v.trim()===v&&!v.includes('\0');
const stamp=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(v)&&Number.isFinite(Date.parse(v));
const httpsRef=(v:string)=>v.length<=2048&&/^https:\/\/[^/?#\s@]+(?:[/?#][^\s@]*)?$/.test(v);
function fail(label:string):never{throw Error(label);}
function closed(o:Record<string,unknown>,required:readonly string[],optional:readonly string[],label:string){
 const allowed=new Set([...required,...optional]);
 if(Object.keys(o).some(key=>!allowed.has(key))||required.some(key=>!Object.hasOwn(o,key)))fail(label);
}
function evidenceRef(v:unknown):v is string{
 if(typeof v!=='string'||v.length===0||v.length>2048||/\s|\u0000/.test(v)||v.trim()!==v)return false;
 return v.includes('://')?httpsRef(v):!v.includes('@');
}
type Evidence={kind:string;ref:string;observedAt:string;scopeFingerprint:string;expiresAt:string|null};
type Capability={support:string;availability:string;authorization:string;qualification:string;evidence:Evidence[]};
type Profile={id:string;observedAt:string;scope:Record<string,string|null>;capabilities:Record<string,Capability>;inventories:Record<string,{state:string;evidence:Evidence[]}>};
type Entry={profile:Profile;use:UseContext};
type Catalog={entries:readonly Entry[]};
const catalogs=new WeakSet<Catalog>();
function parseEvidence(v:unknown,label:string):Evidence[]{
 if(!Array.isArray(v)||v.length>16)fail(label);
 return v.map(item=>{
  if(!obj(item))fail(label);
  closed(item,['kind','ref','observedAt','scopeFingerprint'],['expiresAt'],label);
  if(typeof item.kind!=='string'||!evidenceKinds.includes(item.kind)||!evidenceRef(item.ref)||!ref(item.scopeFingerprint)||!stamp(item.observedAt))fail(label);
  if(Object.hasOwn(item,'expiresAt')&&item.expiresAt!==null&&!(stamp(item.expiresAt)&&Date.parse(item.expiresAt)>Date.parse(item.observedAt)))fail(label);
  return {kind:item.kind,ref:item.ref,observedAt:item.observedAt,scopeFingerprint:item.scopeFingerprint,expiresAt:Object.hasOwn(item,'expiresAt')&&typeof item.expiresAt==='string'?item.expiresAt:null};
 });
}
function parseProfile(v:unknown):Profile{
 if(!obj(v))fail('invalid registry profile');
 closed(v,['schemaVersion','id','scope','observedAt','capabilities','resourceInventories'],[],'invalid registry profile');
 if(v.schemaVersion!=='inference-profile/v1'||!ref(v.id)||!stamp(v.observedAt)||!obj(v.scope)||!obj(v.capabilities)||!obj(v.resourceInventories))fail('invalid registry profile');
 const required=['engineId','connectorId','profileId','consumerRef','fingerprint'];
 const nullable=['engineVersion','protocolVersion','providerId','modelId','accountRef','workspaceRef','sessionRef'];
 closed(v.scope,[...required,...nullable],[],'invalid registry profile');
 const scope:Record<string,string|null>={};
 for(const key of required){const value=v.scope[key];if(!ref(value))fail('invalid registry profile');scope[key]=value;}
 for(const key of nullable){const value=v.scope[key];if(!(value===null||ref(value)))fail('invalid registry profile');scope[key]=value as string|null;}
 const names=Object.keys(v.capabilities);
 if(names.length>capabilityIds.size||names.some(id=>!capabilityIds.has(id)))fail('invalid registry profile');
 const capabilities:Record<string,Capability>={};
 for(const id of names){
  const item=v.capabilities[id];
  if(!obj(item))fail('invalid registry profile');
  closed(item,['support','availability','authorization','qualification','constraints','evidence'],[],'invalid registry profile');
  if(!['native','emulated','unsupported','unknown'].includes(String(item.support))||!['available','unavailable','degraded','unknown'].includes(String(item.availability))||!['allowed','denied','approval_required','unknown'].includes(String(item.authorization))||!['passed','failed','untested','stale'].includes(String(item.qualification))||!obj(item.constraints)||Object.keys(item.constraints).length>16)fail('invalid registry profile');
  for(const [key,value] of Object.entries(item.constraints)){
   if(!/^[a-z][a-z0-9._-]{0,63}$/.test(key))fail('invalid registry profile');
   if(typeof value==='string'&&(value.length>256||value.includes('\0')))fail('invalid registry profile');
   else if(typeof value==='number'&&!Number.isFinite(value))fail('invalid registry profile');
   else if(typeof value!=='string'&&typeof value!=='number'&&typeof value!=='boolean'&&value!==null)fail('invalid registry profile');
  }
  const evidence=parseEvidence(item.evidence,'invalid registry profile');
  if(['passed','failed'].includes(String(item.qualification))&&!evidence.some(entry=>proofKinds.includes(entry.kind)&&entry.scopeFingerprint===scope.fingerprint))fail('invalid registry profile');
  if(item.qualification==='passed'&&!['native','emulated'].includes(String(item.support)))fail('invalid registry profile');
  capabilities[id]={support:String(item.support),availability:String(item.availability),authorization:String(item.authorization),qualification:String(item.qualification),evidence};
 }
 const inventories:Profile['inventories']={};
 for(const [kind,item] of Object.entries(v.resourceInventories)){
  if(!resourceKinds.includes(kind)||!obj(item))fail('invalid registry profile');
  closed(item,['state','refs','evidence'],[],'invalid registry profile');
  if(!['complete','partial','unknown','unsupported','error','unauthorized'].includes(String(item.state))||!Array.isArray(item.refs)||item.refs.length>64||item.refs.some(value=>!ref(value))||new Set(item.refs).size!==item.refs.length)fail('invalid registry profile');
  const evidence=parseEvidence(item.evidence,'invalid registry profile');
  if(item.state==='complete'&&!evidence.some(entry=>entry.scopeFingerprint===scope.fingerprint))fail('invalid registry profile');
  inventories[kind]={state:String(item.state),evidence};
 }
 return {id:v.id,observedAt:v.observedAt,scope,capabilities,inventories};
}
function freshProofs(capability:Capability,fingerprint:string,now:number){
 return capability.evidence.filter(entry=>proofKinds.includes(entry.kind)&&entry.scopeFingerprint===fingerprint&&Date.parse(entry.observedAt)<=now&&entry.expiresAt!==null&&Date.parse(entry.expiresAt)>now&&httpsRef(entry.ref));
}
/** Validate fixture envelopes. The use context is host metadata stored beside the profile. */
export function loadRegistryCatalog(inputs:readonly unknown[]){
 if(!Array.isArray(inputs)||inputs.length>32)fail('invalid registry profile');
 const entries:Entry[]=inputs.map(input=>{
  if(!obj(input))fail('invalid registry profile');
  closed(input,['schemaVersion','profile','use'],[],'invalid registry profile');
  if(input.schemaVersion!=='registry-bridge/v1')fail('invalid registry profile');
  let use:UseContext;
  try{use=parseUseContext(input.use);}catch{fail('invalid registry profile');}
  return {profile:parseProfile(input.profile),use};
 });
 if(new Set(entries.map(entry=>entry.profile.id)).size!==entries.length)fail('invalid registry profile');
 const catalog:Catalog={entries:Object.freeze(entries)};
 catalogs.add(catalog);
 return Object.freeze(catalog);
}
function sameUse(left:UseContext,right:UseContext){return useKeys.every(key=>left[key]===right[key]);}
function sameScope(profile:Profile,binding:Binding){
 const scope=profile.scope;
 return scope.engineId===binding.engineId&&scope.connectorId===binding.connectorId&&scope.profileId===binding.profileRef&&scope.consumerRef===binding.consumerRef&&scope.fingerprint===binding.fingerprint&&scope.modelId===binding.modelId&&scope.accountRef===binding.accountRef&&scope.workspaceRef===binding.workspaceRef&&scope.sessionRef===binding.sessionRef;
}
/**
 * Build one policy from the single eligible fixture. Several matches stay unresolved.
 * An allowed decision records eligibility of the requested capability ids plus the host use context.
 */
export function registryPolicy(catalog:Catalog,request:unknown,now=Date.now()):UsagePolicy{
 if(!catalogs.has(catalog)||!Number.isFinite(now))fail('invalid registry request');
 if(!obj(request))fail('invalid registry request');
 closed(request,['binding','use','required'],['allowEmulated'],'invalid registry request');
 let binding:Binding;let use:UseContext;
 try{binding=parseBinding(request.binding);use=parseUseContext(request.use);}catch{fail('invalid registry request');}
 if(!Array.isArray(request.required)||request.required.length===0||request.required.length>16||request.required.some(item=>typeof item!=='string'||!capabilityIds.has(item))||new Set(request.required).size!==request.required.length)fail('invalid registry request');
 if(Object.hasOwn(request,'allowEmulated')&&typeof request.allowEmulated!=='boolean')fail('invalid registry request');
 const required=request.required as string[];
 const allowEmulated=request.allowEmulated===true;
 const scoped=catalog.entries.filter(entry=>sameScope(entry.profile,binding));
 if(scoped.length===0)fail('registry scope mismatch');
 const usable=scoped.filter(entry=>sameUse(entry.use,use));
 if(usable.length===0)fail('registry use mismatch');
 const current=usable.filter(entry=>Date.parse(entry.profile.observedAt)<=now);
 if(current.length===0)fail('registry observation rejected');
 const eligible=current.filter(entry=>required.every(id=>{
  const capability=entry.profile.capabilities[id];
  if(!capability)return false;
  if(!(capability.support==='native'||allowEmulated&&capability.support==='emulated'))return false;
  return capability.availability==='available'&&capability.authorization==='allowed'&&capability.qualification==='passed'&&freshProofs(capability,String(entry.profile.scope.fingerprint),now).length>0;
 }));
 if(eligible.length===0)fail('registry capability mismatch');
 if(eligible.length>1)fail('registry ambiguity');
 const chosen=eligible[0]!;
 const proofs=required.flatMap(id=>freshProofs(chosen.profile.capabilities[id]!,String(chosen.profile.scope.fingerprint),now));
 const source=[...new Set(proofs.map(entry=>entry.ref))].sort()[0];
 if(!source)fail('registry capability mismatch');
 const expiresAt=new Date(Math.min(...proofs.map(entry=>Date.parse(entry.expiresAt!)))).toISOString();
 return {schemaVersion:'usage-policy/v1',id:chosen.profile.id,bindingFingerprint:binding.fingerprint,context:structuredClone(use),decision:'allowed',source,reviewedAt:new Date(chosen.profile.observedAt).toISOString(),expiresAt,conditions:[]};
}
