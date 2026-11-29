import type {Message} from './chatTypes';
export async function digestText(text:string){const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('');}
export async function rawMessageFingerprint(message:Message){
 const normalized={...message,archived:false};
 const canonical=(value:any):any=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
 if(message.replyTo)normalized.replyTo=canonical(message.replyTo);
 if(message.bubbleDeletion)normalized.bubbleDeletion=canonical(message.bubbleDeletion);
 return digestText(JSON.stringify(Object.fromEntries(Object.keys(normalized).sort().map(key=>[key,normalized[key as keyof Message]]))));
}
export const referenceSeal='__claudia_reference_seal_v1';
/** Small canonical metadata only. Unsupported legacy extra values deliberately
 * have no seal and keep the existing complete-source validation path. */
export async function referenceDigest(node:Record<string,any>):Promise<string>{
 const canonical=(value:any):any=>{
  if(value===undefined||value===null||['string','boolean','number'].includes(typeof value))return value;
  if(Array.isArray(value))return value.map(canonical);
  if(typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype)return Object.fromEntries(Object.keys(value).filter(key=>key!==referenceSeal).sort().map(key=>[key,canonical(value[key])]));
  throw Error('Legacy non-JSON reference metadata');
 };
 return digestText(JSON.stringify(canonical(node)));
}
