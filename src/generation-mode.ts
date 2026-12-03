/** Explicit generation modes. Omission of generation preserves chat. */
export type GenerationMode={mode:'completion'}|{mode:'raw'}|{mode:'infill';suffix:string};
const obj=(x:unknown):x is Record<string,unknown>=>x!==null&&typeof x==='object'&&!Array.isArray(x)&&(Object.getPrototypeOf(x)===Object.prototype||Object.getPrototypeOf(x)===null);
export function isGenerationMode(x:unknown):x is GenerationMode{
 if(!obj(x))return false;
 const keys=Reflect.ownKeys(x);
 if(!keys.every(k=>typeof k==='string'&&Object.getOwnPropertyDescriptor(x,k)?.enumerable===true&&Object.hasOwn(Object.getOwnPropertyDescriptor(x,k)!,'value')))return false;
 if(!Object.hasOwn(x,'mode'))return false;
 if(x.mode==='completion'||x.mode==='raw')return keys.length===1;
 return x.mode==='infill'&&keys.length===2&&Object.hasOwn(x,'suffix')&&typeof x.suffix==='string'&&x.suffix.length>0&&Buffer.byteLength(x.suffix)<=262144&&!x.suffix.includes('\0');
}
