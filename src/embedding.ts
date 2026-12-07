/** Bounded text embedding contracts. Vectors are data, not generated text or artifacts. */
export interface EmbeddingOptions {additionalInputs?:readonly string[];dimensions?:number;truncate?:boolean}
export interface EmbeddingUsage {inputTokens?:number;totalDurationNs?:number;loadDurationNs?:number}
export interface EmbeddingBatch {servedModel:string;dimensions:number;vectors:readonly (readonly number[])[];usage:EmbeddingUsage}
export interface EmbeddingSummary {servedModel:string;dimensions:number;inputCount:number;usage:EmbeddingUsage;truncateRequested:boolean}
const obj=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&(Object.getPrototypeOf(x)===Object.prototype||Object.getPrototypeOf(x)===null);
const keys=(o:Record<string,unknown>,allowed:readonly string[])=>Reflect.ownKeys(o).every(k=>typeof k==='string'&&allowed.includes(k)&&Object.getOwnPropertyDescriptor(o,k)?.enumerable===true&&Object.hasOwn(Object.getOwnPropertyDescriptor(o,k)!,'value'));
const integer=(n:unknown,min:number,max:number):n is number=>typeof n==='number'&&Number.isSafeInteger(n)&&n>=min&&n<=max;
const dimension=(n:unknown):n is number=>integer(n,1,4096);
const input=(x:unknown):x is string=>typeof x==='string'&&x.trim().length>0&&!x.includes('\0')&&Buffer.byteLength(x)<=262144;
export function isEmbeddingOptions(v:unknown):v is EmbeddingOptions{
 return obj(v)&&keys(v,['additionalInputs','dimensions','truncate'])&&(!Object.hasOwn(v,'additionalInputs')||Array.isArray(v.additionalInputs)&&v.additionalInputs.length<=31&&Array.from(v.additionalInputs).every(input))&&(!Object.hasOwn(v,'dimensions')||dimension(v.dimensions))&&(!Object.hasOwn(v,'truncate')||typeof v.truncate==='boolean');
}
export function embeddingInputs(prompt:string,options:EmbeddingOptions):string[]{
 if(!isEmbeddingOptions(options)||!input(prompt))throw Error('invalid embedding input');
 const inputs=[prompt,...(options.additionalInputs??[])];if(inputs.reduce((n,s)=>n+Buffer.byteLength(s),0)>262144)throw Error('embedding input exceeds byte limit');return inputs;
}
export function isEmbeddingBatch(v:unknown):v is EmbeddingBatch{
 if(!obj(v)||!keys(v,['servedModel','dimensions','vectors','usage'])||typeof v.servedModel!=='string'||!v.servedModel.length||v.servedModel.length>1024||!dimension(v.dimensions)||!Array.isArray(v.vectors)||v.vectors.length<1||v.vectors.length>32||!obj(v.usage)||!keys(v.usage,['inputTokens','totalDurationNs','loadDurationNs'])||!Object.values(v.usage).every(n=>integer(n,0,Number.MAX_SAFE_INTEGER)))return false;
 const dims=v.dimensions;return Array.from(v.vectors).every(row=>Array.isArray(row)&&row.length===dims&&Array.from(row).every(n=>typeof n==='number'&&Number.isFinite(n)));
}
/** Validate the entire native response; never pad, truncate or reorder vectors locally. */
export function decodeOllamaEmbeddings(raw:unknown,model:string,count:number,dimensions?:number):EmbeddingBatch{
 if(!obj(raw)||raw.error!==undefined||raw.model!==model||!Array.isArray(raw.embeddings)||raw.embeddings.length!==count||!Array.isArray(raw.embeddings[0]))throw Error('invalid Ollama embedding response');
 const usage:EmbeddingUsage={};const fields={prompt_eval_count:'inputTokens',total_duration:'totalDurationNs',load_duration:'loadDurationNs'} as const;
 for(const [native,key] of Object.entries(fields)){if(Object.hasOwn(raw,native)){const n=raw[native];if(!integer(n,0,Number.MAX_SAFE_INTEGER))throw Error('invalid embedding usage');usage[key]=n;}}
 const batch={servedModel:model,dimensions:raw.embeddings[0].length,vectors:raw.embeddings,usage};
 if(!isEmbeddingBatch(batch)||(dimensions!==undefined&&batch.dimensions!==dimensions))throw Error('invalid embedding dimensions or vectors');return structuredClone(batch);
}
