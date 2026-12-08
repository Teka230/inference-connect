import {createOutputVerifier, isOutputFormat, type JsonSchema} from './structured-output.ts';
/** Provider-neutral tool contracts. The host authorizes and executes; nothing here invokes a tool. */
export interface ToolDeclaration { name:string; description:string; parameters:JsonSchema }
export interface ToolCall { callId:string; name:string; arguments:Record<string,unknown> }
export interface ToolProposal extends ToolCall { dependsOn?:readonly string[] }
export interface ToolOutcome { callId:string; status:'completed'|'failed'|'rejected'|'cancelled'; result?:unknown; error?:string }
export interface ToolFollowUp { calls:readonly ToolCall[]; outcomes:readonly ToolOutcome[] }
export interface ToolGrant { policy:'always_ask'|'preauthorized'|'deny'; preauthorized?:readonly string[] }
export interface ToolLimits { maxCalls:number; maxIterations:number; allowParallel:boolean }
export type ToolCallStatus='proposed'|'rejected'|'awaiting_approval'|'authorized'|'executing'|'completed'|'failed'|'cancelled';
export interface ToolCallRecord extends ToolCall { dependsOn:readonly string[]; status:ToolCallStatus; result?:unknown; error?:string }
type Obj=Record<string,unknown>;
const plain=(v:unknown):v is Obj=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);
const keys=(o:Obj)=>Object.keys(o).sort().join();
const nameOk=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(v);
const callOk=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/.test(v);
const terminal=new Set(['rejected','completed','failed','cancelled']);
function jsonValue(v:unknown,depth=0,nodes={n:0}):boolean{
 if(++nodes.n>20000||depth>32)return false;
 if(v===null||typeof v==='boolean')return true;
 if(typeof v==='string')return !v.includes('\0');
 if(typeof v==='number')return Number.isFinite(v);
 if(Array.isArray(v))return v.every(item=>jsonValue(item,depth+1,nodes));
 return plain(v)&&Object.values(v).every(item=>jsonValue(item,depth+1,nodes));
}
function encoded(v:unknown,max:number){let text:string;try{text=JSON.stringify(v);}catch{return false;}return text!==undefined&&Buffer.byteLength(text)<=max;}
export function matchToolArguments(catalog:readonly ToolDeclaration[],name:string,value:unknown):value is Record<string,unknown>{
 const tool=catalog.find(item=>item.name===name);
 if(!tool||!plain(value)||!jsonValue(value)||!encoded(value,65536))return false;
 const verifier=createOutputVerifier({kind:'json_schema',schema:tool.parameters});verifier.push(JSON.stringify(value));return verifier.finish('stop')==='valid';
}
export function isToolCatalog(v:unknown):v is ToolDeclaration[]{
 if(!Array.isArray(v)||v.length<1||v.length>32||!encoded(v,65536))return false;
 const names=new Set<string>();
 for(const tool of v){
  if(!plain(tool)||keys(tool)!=='description,name,parameters'||!nameOk(tool.name)||names.has(tool.name))return false;
  names.add(tool.name);
  if(typeof tool.description!=='string'||!tool.description.trim()||tool.description.length>1024||tool.description.includes('\0'))return false;
  if(!plain(tool.parameters)||tool.parameters.type!=='object'||!isOutputFormat({kind:'json_schema',schema:tool.parameters as JsonSchema}))return false;
 }
 return true;
}
export function isToolCallList(v:unknown):v is ToolCall[]{
 if(!Array.isArray(v)||v.length<1||v.length>16)return false;
 const ids=new Set<string>();
 for(const call of v){
  if(!plain(call)||keys(call)!=='arguments,callId,name'||!callOk(call.callId)||ids.has(call.callId)||!nameOk(call.name)||!plain(call.arguments)||!jsonValue(call.arguments)||!encoded(call.arguments,65536))return false;
  ids.add(call.callId);
 }
 return true;
}
export function isToolTranscript(v:unknown):v is ToolFollowUp{
 if(!plain(v)||keys(v)!=='calls,outcomes'||!Array.isArray(v.calls)||!Array.isArray(v.outcomes)||v.calls.length<1||v.calls.length>16||v.calls.length!==v.outcomes.length||!encoded(v,262144))return false;
 const ids=new Set<string>();
 for(let i=0;i<v.calls.length;i++){
  const call=v.calls[i],outcome=v.outcomes[i];
  if(!plain(call)||keys(call)!=='arguments,callId,name'||!callOk(call.callId)||ids.has(call.callId)||!nameOk(call.name)||!plain(call.arguments)||!jsonValue(call.arguments)||!encoded(call.arguments,65536))return false;
  ids.add(call.callId as string);
  if(!plain(outcome)||outcome.callId!==call.callId||typeof outcome.status!=='string'||!terminal.has(outcome.status))return false;
  const shape=keys(outcome);
  if(outcome.status==='completed'){if(shape!=='callId,result,status'||!jsonValue(outcome.result)||!encoded(outcome.result,65536))return false;}
  else if(shape!=='callId,error,status'||typeof outcome.error!=='string'||!outcome.error.trim()||outcome.error.length>1024||outcome.error.includes('\0'))return false;
 }
 return true;
}
export function toolTranscriptMatches(catalog:readonly ToolDeclaration[],v:unknown):v is ToolFollowUp{
 return isToolCatalog(catalog)&&isToolTranscript(v)&&v.calls.every(call=>matchToolArguments(catalog,call.name,call.arguments));
}
type Mutable=ToolCallRecord&{dependsOn:string[]};
/** Sequences proposals, grants and host-reported results. begin records a host start; it does not run the tool. */
export function createToolExchange(catalogInput:unknown,grantInput:unknown,limitsInput:unknown){
 if(!isToolCatalog(catalogInput))throw Error('invalid tool catalog');
 const catalog=structuredClone(catalogInput);
 const grant=parseGrant(grantInput,catalog);
 const limits=parseLimits(limitsInput);
 let iteration=1,ready=false,records:Mutable[]=[];
 const view=()=>structuredClone(records) as readonly ToolCallRecord[];
 const find=(id:string)=>{const call=records.find(item=>item.callId===id);if(!call)throw Error('unknown tool call');return call;};
 function cascade(){
  let changed=true;
  while(changed){
   changed=false;
   for(const call of records){
    if(terminal.has(call.status)||call.status==='executing')continue;
    if(call.dependsOn.some(id=>{const dep=records.find(item=>item.callId===id)!;return terminal.has(dep.status)&&dep.status!=='completed';})){call.status='cancelled';call.error='dependency_failed';changed=true;}
   }
  }
 }
 function transcript():ToolFollowUp{
  return {calls:records.map(call=>({callId:call.callId,name:call.name,arguments:structuredClone(call.arguments)})),outcomes:records.map(call=>call.status==='completed'?{callId:call.callId,status:'completed' as const,result:structuredClone(call.result)}:{callId:call.callId,status:call.status as ToolOutcome['status'],error:call.error!})};
 }
 return Object.freeze({
  iteration:()=>iteration,
  calls:view,
  propose(input:unknown){
   if(records.length||ready)throw Error('tool exchange open');
   const proposals=parseProposals(input,catalog,limits.maxCalls);
   records=proposals.map(call=>{
    const base={callId:call.callId,name:call.name,arguments:structuredClone(call.arguments),dependsOn:[...call.dependsOn]};
    if(grant.policy==='deny')return {...base,status:'rejected' as const,error:'denied'};
    if(grant.policy==='preauthorized'&&!grant.preauthorized!.includes(call.name))return {...base,status:'rejected' as const,error:'not_preauthorized'};
    if(grant.policy==='preauthorized')return {...base,status:'authorized' as const};
    return {...base,status:'awaiting_approval' as const};
   });
   cascade();return view();
  },
  decide(callId:string,decision:'approve'|'reject'){
   const call=find(callId);
   if(call.status!=='awaiting_approval'||(decision!=='approve'&&decision!=='reject'))throw Error('tool call not awaiting approval');
   if(decision==='approve')call.status='authorized';else{call.status='rejected';call.error='denied';}
   cascade();return structuredClone(call) as ToolCallRecord;
  },
  begin(callId:string){
   const call=find(callId);
   if(call.status!=='authorized')throw Error('tool call not authorized');
   if(!limits.allowParallel&&records.some(item=>item.status==='executing'))throw Error('parallel tool execution disabled');
   if(call.dependsOn.some(id=>records.find(item=>item.callId===id)!.status!=='completed'))throw Error('tool dependency unmet');
   call.status='executing';return structuredClone(call) as ToolCallRecord;
  },
  succeed(callId:string,result:unknown){
   const call=find(callId);
   if(call.status!=='executing'||!jsonValue(result)||!encoded(result,65536))throw Error(call.status==='executing'?'invalid tool result':'tool execution not started');
   call.status='completed';call.result=structuredClone(result);delete call.error;return structuredClone(call) as ToolCallRecord;
  },
  fail(callId:string,error:unknown){
   const call=find(callId);
   if(call.status!=='executing'||typeof error!=='string'||!error.trim()||error.length>1024||error.includes('\0'))throw Error(call.status==='executing'?'invalid tool result':'tool execution not started');
   call.status='failed';call.error=error;delete call.result;cascade();return structuredClone(call) as ToolCallRecord;
  },
  cancel(callId?:string){
   if(!records.length||ready)throw Error('tool exchange open');
   const targets=callId===undefined?records:[find(callId)];
   if(targets.some(call=>terminal.has(call.status)))throw Error('tool call not cancellable');
   for(const call of targets){call.status='cancelled';call.error='cancelled';delete call.result;}
   cascade();return view();
  },
  reinject(){if(!records.length||records.some(call=>!terminal.has(call.status)))throw Error('tool exchange open');ready=true;return transcript();},
  advance(){if(!ready)throw Error('tool exchange open');if(iteration>=limits.maxIterations)throw Error('tool iteration limit');iteration+=1;records=[];ready=false;}
 });
}
function parseGrant(v:unknown,catalog:readonly ToolDeclaration[]):ToolGrant{
 if(!plain(v)||(v.policy!=='always_ask'&&v.policy!=='preauthorized'&&v.policy!=='deny'))throw Error('invalid tool grant');
 if(v.policy==='preauthorized'){
  if(Object.keys(v).some(key=>key!=='policy'&&key!=='preauthorized')||!Array.isArray(v.preauthorized))throw Error('invalid tool grant');
  const names=v.preauthorized;
  if(names.length>catalog.length||new Set(names).size!==names.length||names.some(name=>typeof name!=='string'||!catalog.some(tool=>tool.name===name)))throw Error('invalid tool grant');
  return {policy:'preauthorized',preauthorized:[...names]};
 }
 if(Object.keys(v).join()!=='policy')throw Error('invalid tool grant');
 return {policy:v.policy};
}
function parseLimits(v:unknown):ToolLimits{
 if(!plain(v)||keys(v)!=='allowParallel,maxCalls,maxIterations')throw Error('invalid tool limits');
 const {maxCalls,maxIterations,allowParallel}=v;
 if(typeof maxCalls!=='number'||!Number.isSafeInteger(maxCalls)||maxCalls<1||maxCalls>16)throw Error('invalid tool limits');
 if(typeof maxIterations!=='number'||!Number.isSafeInteger(maxIterations)||maxIterations<1||maxIterations>8)throw Error('invalid tool limits');
 if(typeof allowParallel!=='boolean')throw Error('invalid tool limits');
 return {maxCalls,maxIterations,allowParallel};
}
function parseProposals(input:unknown,catalog:readonly ToolDeclaration[],maxCalls:number){
 if(!Array.isArray(input)||input.length<1)throw Error('invalid tool call');
 if(input.length>maxCalls)throw Error('tool call limit');
 const ids=new Set<string>();
 const calls:{callId:string;name:string;arguments:Record<string,unknown>;dependsOn:string[]}[]=[];
 for(const item of input){
  if(!plain(item)||Object.keys(item).some(key=>!['callId','name','arguments','dependsOn'].includes(key))||!callOk(item.callId)||!nameOk(item.name)||!plain(item.arguments))throw Error('invalid tool call');
  if(ids.has(item.callId))throw Error('duplicate tool call');
  ids.add(item.callId);
  const depends=Object.hasOwn(item,'dependsOn')?item.dependsOn:[];
  if(!Array.isArray(depends)||depends.length>16||new Set(depends).size!==depends.length||depends.some(id=>typeof id!=='string'||!callOk(id)||id===item.callId))throw Error('invalid tool dependency');
  calls.push({callId:item.callId,name:item.name,arguments:item.arguments,dependsOn:[...depends]});
 }
 if(calls.some(call=>call.dependsOn.some(id=>!ids.has(id)))||!acyclic(calls))throw Error(calls.some(call=>call.dependsOn.some(id=>!ids.has(id)))?'invalid tool dependency':'tool dependency cycle');
 for(const call of calls){
  if(!catalog.some(tool=>tool.name===call.name))throw Error('unknown tool');
  if(!matchToolArguments(catalog,call.name,call.arguments))throw Error('invalid tool arguments');
 }
 return calls;
}
function acyclic(calls:readonly {callId:string;dependsOn:readonly string[]}[]){
 const deps=new Map(calls.map(call=>[call.callId,call.dependsOn]));
 const state=new Map<string,number>();
 const visit=(id:string):boolean=>{const mark=state.get(id)??0;if(mark===1)return false;if(mark===2)return true;state.set(id,1);for(const next of deps.get(id)??[])if(!visit(next))return false;state.set(id,2);return true;};
 return calls.every(call=>visit(call.callId));
}
