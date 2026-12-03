/** Bounded JSON Schema subset. Unsupported keywords fail closed. */
export type OutputFormat={kind:'json'}|{kind:'json_schema';schema:JsonSchema};
export type JsonSchema=
 | {type:'object';properties:Record<string,JsonSchema>;required?:readonly string[];additionalProperties?:boolean}
 | {type:'array';items:JsonSchema;minItems?:number;maxItems?:number}
 | {type:'string';enum?:readonly string[];minLength?:number;maxLength?:number}
 | {type:'number'|'integer';minimum?:number;maximum?:number}
 | {type:'boolean'|'null'};
export type OutputValidation='valid'|'invalid_json'|'schema_mismatch'|'incomplete'|'too_large';
const obj=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&(Object.getPrototypeOf(x)===Object.prototype||Object.getPrototypeOf(x)===null);
const keys=(o:Record<string,unknown>,allowed:readonly string[])=>Reflect.ownKeys(o).every(k=>typeof k==='string'&&allowed.includes(k)&&Object.getOwnPropertyDescriptor(o,k)?.enumerable===true&&Object.hasOwn(Object.getOwnPropertyDescriptor(o,k)!,'value'));
const size=(n:unknown):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=0&&n<=262144;
const finite=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n);
function bounds(o:Record<string,unknown>,low:string,high:string,check:(x:unknown)=>x is number){
 const a=o[low],b=o[high];return (!Object.hasOwn(o,low)||check(a))&&(!Object.hasOwn(o,high)||check(b))&&(!(check(a)&&check(b))||a<=b);
}
function validSchema(root:unknown):boolean{
 let nodes=0;
 function visit(v:unknown,depth:number):boolean{
  if(++nodes>512||depth>12||!obj(v))return false;
  switch(v.type){
   case 'object':{
    if(!keys(v,['type','properties','required','additionalProperties'])||!obj(v.properties)||!keys(v.properties,Object.keys(v.properties))||Object.keys(v.properties).length>64)return false;
    if(Object.hasOwn(v,'additionalProperties')&&typeof v.additionalProperties!=='boolean')return false;
    if(Object.hasOwn(v,'required')&&(!Array.isArray(v.required)||v.required.length>64||!Array.from(v.required).every(k=>typeof k==='string'&&Object.hasOwn(v.properties as object,k))||new Set(v.required).size!==v.required.length))return false;
    return Object.entries(v.properties).every(([k,s])=>k.length<=256&&visit(s,depth+1));
   }
   case 'array':return keys(v,['type','items','minItems','maxItems'])&&bounds(v,'minItems','maxItems',size)&&visit(v.items,depth+1);
   case 'string':return keys(v,['type','enum','minLength','maxLength'])&&bounds(v,'minLength','maxLength',size)&&(!Object.hasOwn(v,'enum')||(Array.isArray(v.enum)&&v.enum.length>0&&v.enum.length<=64&&Array.from(v.enum).every(s=>typeof s==='string'&&s.length<=1024)&&new Set(v.enum).size===v.enum.length));
   case 'number':case 'integer':return keys(v,['type','minimum','maximum'])&&bounds(v,'minimum','maximum',finite);
   case 'boolean':case 'null':return keys(v,['type']);
   default:return false;
  }
 }
 return visit(root,0);
}
export function isOutputFormat(v:unknown):v is OutputFormat{
 if(!obj(v))return false;
 if(v.kind==='json')return keys(v,['kind']);
 return v.kind==='json_schema'&&keys(v,['kind','schema'])&&validSchema(v.schema)&&Buffer.byteLength(JSON.stringify(v.schema))<=65536;
}
function jsonTree(v:unknown):boolean{
 let nodes=0;
 function visit(x:unknown,d:number):boolean{
  if(++nodes>20000||d>32)return false;
  if(x===null||typeof x==='string'||typeof x==='boolean'||finite(x))return true;
  if(Array.isArray(x))return x.every(y=>visit(y,d+1));
  return obj(x)&&Object.values(x).every(y=>visit(y,d+1));
 }
 return visit(v,0);
}
function matches(v:unknown,s:JsonSchema):boolean{
 switch(s.type){
  case 'object':return obj(v)&&(s.required??[]).every(k=>Object.hasOwn(v,k))&&Object.entries(v).every(([k,x])=>Object.hasOwn(s.properties,k)?matches(x,s.properties[k]):s.additionalProperties!==false);
  case 'array':return Array.isArray(v)&&v.length>=(s.minItems??0)&&v.length<=(s.maxItems??Infinity)&&v.every(x=>matches(x,s.items));
  case 'string':{if(typeof v!=='string')return false;const n=Array.from(v).length;return n>=(s.minLength??0)&&n<=(s.maxLength??Infinity)&&(!s.enum||s.enum.includes(v));}
  case 'integer':case 'number':return finite(v)&&(s.type!=='integer'||Number.isSafeInteger(v))&&v>=(s.minimum??-Infinity)&&v<=(s.maximum??Infinity);
  case 'boolean':return typeof v==='boolean';case 'null':return v===null;
 }
}
/** Only final text is buffered; reasoning is never fed to this validator. */
export function createOutputVerifier(format:OutputFormat){
 if(!isOutputFormat(format))throw Error('unsupported output format');
 const requested=structuredClone(format);let bytes=0,overflow=false;const chunks:string[]=[];
 return {nativeFormat:requested.kind==='json'?'json' as const:structuredClone(requested.schema),
  push(text:string){if(overflow)return;bytes+=Buffer.byteLength(text);if(bytes>262144){overflow=true;chunks.length=0;return;}if(text)chunks.push(text);},
  finish(reason:string|null):OutputValidation{
   if(reason!=='stop')return 'incomplete';if(overflow)return 'too_large';
   let v:unknown;try{v=JSON.parse(chunks.join(''));}catch{return 'invalid_json';}
   if(!jsonTree(v))return 'invalid_json';
   return requested.kind==='json_schema'&&!matches(v,requested.schema)?'schema_mismatch':'valid';
  }
 };
}
