import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat,open,realpath} from 'node:fs/promises';
import {join,sep} from 'node:path';
import type {Artifact} from './contracts.ts';
import {parseArtifact} from './validation.ts';
export const MAX_ARTIFACT_BYTES=1048576;
const ref=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=1024&&!v.includes('\0');
/** Hash the supplied bytes. The returned record is verified; the input metadata stays unchanged. */
export function verifyArtifactBytes(meta:Artifact,bytes:Uint8Array):Artifact{
 const parsed=parseArtifact(meta);
 if(parsed.attribution!=='unverified')throw Error('artifact attribution mismatch');
 if(!(bytes instanceof Uint8Array)||bytes.length!==parsed.bytes||bytes.length>MAX_ARTIFACT_BYTES||createHash('sha256').update(bytes).digest('hex')!==parsed.sha256)throw Error('artifact bytes mismatch');
 return {...structuredClone(parsed),attribution:'verified'};
}
function segments(relativePath:string){
 if(!ref(relativePath)||relativePath.includes('\\')||relativePath.startsWith('/'))throw Error('artifact path rejected');
 const parts=relativePath.split('/');
 if(parts.some(part=>part.length===0||part==='.'||part==='..'))throw Error('artifact path rejected');
 return parts;
}
function keep(error:unknown):never{
 if(error instanceof Error&&error.message.startsWith('artifact '))throw error;
 throw Error('artifact file rejected');
}
/**
 * Read one regular file inside a real directory. Symlinks are rejected.
 * The content reference is the checked relative path.
 */
export async function collectWorkspaceArtifact(input:{root:string;relativePath:string;executionId:string;id:string;mediaType:string;nativeTurnRef?:string|null;signal?:AbortSignal}):Promise<{artifact:Artifact;bytes:Uint8Array}>{
 if(input.signal?.aborted)throw Error('artifact read aborted');
 const parts=segments(input.relativePath);
 const native=input.nativeTurnRef??null;
 if(!ref(input.root)||!input.root.startsWith('/')||!ref(input.executionId)||!ref(input.id)||!ref(input.mediaType)||/[\u0000-\u001f]/.test(input.mediaType)||(native!==null&&!ref(native))||typeof constants.O_NOFOLLOW!=='number')throw Error('artifact metadata rejected');
 let rootStat;
 try{rootStat=await lstat(input.root);}catch{throw Error('artifact root rejected');}
 if(rootStat.isSymbolicLink()||!rootStat.isDirectory())throw Error('artifact root rejected');
 try{
  const rootReal=await realpath(input.root);
  let current=rootReal;let info=rootStat;
  for(const part of parts){
   if(input.signal?.aborted)throw Error('artifact read aborted');
   current=join(current,part);
   if(current!==rootReal&&!current.startsWith(rootReal+sep))throw Error('artifact path rejected');
   info=await lstat(current);
   if(info.isSymbolicLink())throw Error('artifact symlink rejected');
  }
  if(!info.isFile())throw Error('artifact file rejected');
  if(info.size>MAX_ARTIFACT_BYTES)throw Error('artifact too large');
  const handle=await open(current,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
   const body=await handle.readFile();
   if(body.length!==info.size||body.length>MAX_ARTIFACT_BYTES)throw Error('artifact too large');
   const bytes=new Uint8Array(body);
   const artifact=parseArtifact({schemaVersion:'artifact/v1',id:input.id,executionId:input.executionId,nativeTurnRef:native,mediaType:input.mediaType,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),origin:'workspace',attribution:'verified',contentRef:parts.join('/')});
   return {artifact,bytes};
  }finally{await handle.close();}
 }catch(error){keep(error);}
}
