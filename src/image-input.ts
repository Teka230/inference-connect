/** Inline, caller-authorized image bytes. No file, URL, or implicit image retrieval. */
export interface ImageInput {mimeType:'image/png'|'image/jpeg';dataBase64:string}
const MAX_BYTES=1048576;
const MAX_ENCODED=4*Math.ceil(MAX_BYTES/3);
const PNG=Buffer.from([137,80,78,71,13,10,26,10]);
function imageBytes(v:unknown):Buffer|null{
 if(!v||typeof v!=='object'||Array.isArray(v)||![Object.prototype,null].includes(Object.getPrototypeOf(v)))return null;
 const keys=Reflect.ownKeys(v);if(keys.length!==2||!keys.every(k=>typeof k==='string'&&['mimeType','dataBase64'].includes(k)&&Object.getOwnPropertyDescriptor(v,k)?.enumerable===true&&Object.hasOwn(Object.getOwnPropertyDescriptor(v,k)!,'value')))return null;
 const x=v as ImageInput;
 if(!['image/png','image/jpeg'].includes(x.mimeType)||typeof x.dataBase64!=='string'||x.dataBase64.length<4||x.dataBase64.length>MAX_ENCODED||x.dataBase64.length%4!==0||!/^[A-Za-z0-9+/]+={0,2}$/.test(x.dataBase64))return null;
 const b=Buffer.from(x.dataBase64,'base64');if(b.length>MAX_BYTES||b.toString('base64')!==x.dataBase64)return null;
 // Signature checks are not a full image decoder or proof of safe pixel dimensions.
 if(x.mimeType==='image/png'&&b.length>=33&&b.subarray(0,8).equals(PNG)&&b.readUInt32BE(8)===13&&b.toString('ascii',12,16)==='IHDR'&&b.readUInt32BE(16)>0&&b.readUInt32BE(20)>0)return b;
 if(x.mimeType==='image/jpeg'&&b.length>=5&&b[0]===255&&b[1]===216&&b[2]===255&&b.at(-2)===255&&b.at(-1)===217)return b;
 return null;
}
export function isImageInputs(v:unknown):v is readonly ImageInput[]{
 if(!Array.isArray(v)||v.length<1||v.length>4)return false;
 let total=0;for(const image of v){const b=imageBytes(image);if(!b)return false;total+=b.length;if(total>MAX_BYTES)return false;}return true;
}
