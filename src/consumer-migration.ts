import type {Binding} from './contracts.ts';
import {parseBinding} from './validation.ts';
const classes=['user-profile','inherited-process','isolated-runtime','dedicated-account'] as const;
const features=['apps','shell'] as const;
const inventories=['apps','hooks','mcp','plugins','skills'] as const;
type ProfileClass=typeof classes[number];
type Preflight={observedAt:string;expiresAt:string};
type Profile={id:string;class:ProfileClass;consumerRef:string;fingerprint:string;authentication:'native'|'none'|'external-session';accountRef:string|null;preflight:Preflight|null};
type Catalog={profiles:readonly Profile[]};
const catalogs=new WeakSet<Catalog>();
const obj=(v:unknown):v is Record<string,unknown>=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);
const opaque=(v:unknown):v is string=>typeof v==='string'&&/^[a-z][a-z0-9_:-]{0,127}$/.test(v);
const date=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
function fail(label:string):never{throw Error(label);}
function closed(o:Record<string,unknown>,required:readonly string[],optional:readonly string[],label:string){
 const allowed=new Set([...required,...optional]);
 if(Object.keys(o).some(key=>!allowed.has(key))||required.some(key=>!Object.hasOwn(o,key)))fail(label);
}
function sameList(value:unknown,expected:readonly string[]){
 return Array.isArray(value)&&value.length===expected.length&&expected.every((item,index)=>value[index]===item);
}
function parsePreflight(v:unknown):Preflight{
 if(!obj(v))fail('invalid consumer migration');
 closed(v,['schemaVersion','observedAt','expiresAt','featuresDisabled','inventoriesEmpty'],[],'invalid consumer migration');
 if(v.schemaVersion!=='migration-preflight/v1'||!date(v.observedAt)||!date(v.expiresAt)||Date.parse(v.expiresAt)<=Date.parse(v.observedAt)||!sameList(v.featuresDisabled,features)||!sameList(v.inventoriesEmpty,inventories))fail('invalid consumer migration');
 return {observedAt:v.observedAt,expiresAt:v.expiresAt};
}
function parseProfile(v:unknown):Profile{
 if(!obj(v))fail('invalid consumer migration');
 closed(v,['schemaVersion','id','class','consumerRef','fingerprint','authentication','accountRef','preflight'],[],'invalid consumer migration');
 if(v.schemaVersion!=='consumer-migration/v1'||!opaque(v.id)||typeof v.class!=='string'||!classes.includes(v.class as ProfileClass)||!opaque(v.consumerRef)||!opaque(v.fingerprint))fail('invalid consumer migration');
 const kind=v.class as ProfileClass;
 const account=v.accountRef;
 if(!(account===null||opaque(account)))fail('invalid consumer migration');
 if(kind==='isolated-runtime'){
  if(v.authentication!=='none'||account!==null)fail('invalid consumer migration');
  return {id:v.id,class:kind,consumerRef:v.consumerRef,fingerprint:v.fingerprint,authentication:'none',accountRef:null,preflight:parsePreflight(v.preflight)};
 }
 if(kind==='dedicated-account'){
  if(v.authentication!=='external-session'||!opaque(account))fail('invalid consumer migration');
  return {id:v.id,class:kind,consumerRef:v.consumerRef,fingerprint:v.fingerprint,authentication:'external-session',accountRef:account,preflight:parsePreflight(v.preflight)};
 }
 if(v.authentication!=='native'||account!==null||v.preflight!==null)fail('invalid consumer migration');
 return {id:v.id,class:kind,consumerRef:v.consumerRef,fingerprint:v.fingerprint,authentication:'native',accountRef:null,preflight:null};
}
/** Host-declared profiles. This loader does not inspect another application. */
export function loadConsumerMigration(inputs:readonly unknown[]){
 if(!Array.isArray(inputs)||inputs.length===0||inputs.length>8)fail('invalid consumer migration');
 const profiles=inputs.map(parseProfile);
 if(new Set(profiles.map(profile=>profile.id)).size!==profiles.length||new Set(profiles.map(profile=>profile.fingerprint)).size!==profiles.length)fail('invalid consumer migration');
 const catalog:Catalog={profiles:Object.freeze(profiles)};
 catalogs.add(catalog);
 return Object.freeze(catalog);
}
/**
 * Return one binding for a preflighted profile. User and inherited profiles stay blocked.
 * The result carries no session and no secret.
 */
export function migrationBinding(catalog:Catalog,request:unknown,now=Date.now()):Binding{
 if(!catalogs.has(catalog)||!Number.isFinite(now))fail('invalid consumer migration');
 if(!obj(request))fail('invalid consumer migration');
 closed(request,['profileId','bindingId','connectorId','activationId','engineId','modelId','workspaceRef'],[],'invalid consumer migration');
 if(!opaque(request.profileId)||!opaque(request.bindingId)||!opaque(request.connectorId)||!opaque(request.activationId)||!opaque(request.engineId)||!(request.modelId===null||opaque(request.modelId))||!(request.workspaceRef===null||opaque(request.workspaceRef)))fail('invalid consumer migration');
 const profile=catalog.profiles.find(item=>item.id===request.profileId);
 if(!profile)fail('migration profile missing');
 if(profile.class==='user-profile'||profile.class==='inherited-process')fail('migration profile blocked');
 const preflight=profile.preflight;
 if(!preflight||Date.parse(preflight.observedAt)>now||Date.parse(preflight.expiresAt)<=now)fail('migration preflight rejected');
 if(profile.class==='isolated-runtime'&&(profile.authentication!=='none'||profile.accountRef!==null))fail('migration authentication rejected');
 if(profile.class==='dedicated-account'&&(profile.authentication!=='external-session'||profile.accountRef===null))fail('migration authentication rejected');
 return parseBinding({schemaVersion:'execution-binding/v1',id:request.bindingId,consumerRef:profile.consumerRef,connectorId:request.connectorId,activationId:request.activationId,engineId:request.engineId,modelId:request.modelId,accountRef:profile.accountRef,profileRef:profile.id,workspaceRef:request.workspaceRef,sessionRef:null,fingerprint:profile.fingerprint});
}
