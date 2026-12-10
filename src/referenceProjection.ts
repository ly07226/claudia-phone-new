import {visitNativePages} from './nativeChatPages';
import {measureChatPhase} from './chatReadPerformance';
import Dexie from 'dexie';
import {bodyRef,bodyStore,rawRowBytes} from './canonicalChatBodies';
import {referenceDigest,referenceSeal} from './messageDigest';
import {dataEqual} from './dataEqual';
import type {ConversationPathNode} from './chatTypes';
type Row=Record<string,any>;
export type ReferenceTip=Pick<ConversationPathNode,'id'|'messageId'> & {message:{createdAt:number}};
/** No text cache. Read actual reference metadata in the caller's locked source
 * transaction when one is active. Without a caller transaction, open one
 * short native read transaction per request instead of holding a transaction
 * across digest work: a read transaction never blocks the chat-open read,
 * and no transaction is held while fingerprints are computed. A second
 * transaction is never opened while a write transaction is active — it
 * would queue behind the writer and deadlock, so the shared transaction
 * is reused whenever one exists. */
export async function readReferenceProjection(database:Dexie,cid:string,head:string|undefined,added:Set<string>){
 const total=measureChatPhase('reference-total');let stage=measureChatPhase('reference-index');
 const shared=Dexie.currentTransaction?.idbtrans;
 const stores=['pathNodes','messages','messageVariants',bodyStore];
 const request=<T>(make:(tx:IDBTransaction)=>IDBRequest<T>)=>new Dexie.Promise<T>((resolve,reject)=>{
  if(shared){const r=make(shared);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);return;}
  const tx=database.backendDB().transaction(stores,'readonly');
  tx.onerror=()=>reject(tx.error??new Error('引用投影读取失败。'));
  const r=make(tx);r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
 });
 const visitIndex=(store:string,index:string,lower:IDBValidKey,upper:IDBValidKey,keyOf:(row:any)=>IDBValidKey,visit:(rows:any[])=>boolean,pageRows=128)=>{
  if(shared)return visitNativePages(shared.objectStore(store).index(index),lower,upper,keyOf,visit,pageRows);
  return new Dexie.Promise<boolean>((resolve,reject)=>{
   const tx=database.backendDB().transaction(store,'readonly');
   tx.onerror=()=>reject(tx.error??new Error('引用投影读取失败。'));
   visitNativePages(tx.objectStore(store).index(index),lower,upper,keyOf,visit,pageRows).then(resolve,reject);
  });
 };
 const keyCursor=(store:string,index:string,range:IDBKeyRange,onKey:(key:any[],primaryKey:string)=>void)=>new Dexie.Promise<void>((resolve,reject)=>{
  const run=(tx:IDBTransaction)=>{
   const r=tx.objectStore(store).index(index).openKeyCursor(range);
   r.onerror=()=>reject(r.error);r.onsuccess=()=>{const cursor=r.result;if(!cursor){resolve();return;}const [owner,parent,fingerprint]=cursor.key as any[];if(owner!==cid||typeof parent!=='string'||typeof fingerprint!=='string'||typeof cursor.primaryKey!=='string'){reject(Error('时间线引用元数据异常。'));return;}onKey([owner,parent,fingerprint],cursor.primaryKey);cursor.continue();};
  };
  if(shared){run(shared);return;}
  const tx=database.backendDB().transaction(store,'readonly');
  tx.onerror=()=>reject(tx.error??new Error('引用投影读取失败。'));
  run(tx);
 });
 if(head){const tip:Row=await request(t=>t.objectStore('pathNodes').get(head));if(!tip?.[referenceSeal]||typeof tip.message?.content==='string')return;}
 const nodeCount=await request(t=>t.objectStore('pathNodes').index('conversationId').count(cid));if(nodeCount>50000)return;
 const allEncoded=async(name:string,index:string)=>await request(t=>t.objectStore(name).index(index).count())===await request(t=>t.objectStore(name).count());
 const referencePage=await allEncoded('pathNodes','message.'+bodyRef)?1024:128;
 const messagePage=await allEncoded('messages',bodyRef)?1024:128;
 const links=new Map<string,{parent:string;fingerprint:string}>();
 // Same native, locked sources; no persistent proof/cache. Keep transient
 // encoded metadata bounded, and retain exact selected-key reads for old or
 // oversized graphs. Text is never hydrated by this covering index query.
 let encoded:Map<string,Row>|undefined=new Map();let bytes=0;
 const complete=await visitIndex('pathNodes','[conversationId+parentNodeId+fingerprint]',[cid,-Infinity,-Infinity],[cid,[],[]],n=>[cid,n.parentNodeId,n.fingerprint],rows=>{
  for(const n of rows){if(typeof n.id!=='string'||typeof n.parentNodeId!=='string'||typeof n.fingerprint!=='string'||n.conversationId!==cid)throw Error('时间线引用元数据异常。');if(!n?.[referenceSeal]||typeof n.message?.[bodyRef]!=='string'||typeof n.message.content==='string')return false;bytes+=rawRowBytes(n);if(bytes>16*1024*1024)return false;encoded!.set(n.id,n);}return true;
 },referencePage);
 if(complete&&encoded.size===nodeCount){for(const [id,n] of encoded)links.set(id,{parent:n.parentNodeId,fingerprint:n.fingerprint});}
 else{encoded=undefined;await keyCursor('pathNodes','[conversationId+parentNodeId+fingerprint]',IDBKeyRange.bound([cid,-Infinity,-Infinity],[cid,[],[]]),(key,primaryKey)=>{const [,parent,fingerprint]=key;links.set(primaryKey,{parent,fingerprint});});}
 const ids:string[]=[],seen=new Set<string>();let current=head;
 while(current){if(seen.has(current))throw Error('时间线路径存在循环。');seen.add(current);const link=links.get(current);if(!link)throw Error('时间线路径断链或跨会话。');ids.push(current);current=link.parent;}
 stage?.(ids.length);stage=measureChatPhase('reference-nodes');
 const nodes:Row[]=[];
 for(let start=0;start<ids.length;start+=128){
  const io=measureChatPhase('reference-node-io');const batch=encoded?ids.slice(start,start+128).map(id=>encoded!.get(id)!):await Dexie.Promise.all(ids.slice(start,start+128).map(id=>request<Row>(t=>t.objectStore('pathNodes').get(id))));io?.(batch.length);
  if(batch.some(n=>!n?.[referenceSeal]||typeof n.message?.[bodyRef]!=='string'||typeof n.message.content==='string'))return;
  const hashing=measureChatPhase('reference-node-hash');await Dexie.waitFor(Promise.all(batch.map(async(n,index)=>{
   const id=ids[start+index],link=links.get(id)!;
   if(!['user','assistant','system','tool'].includes(n.role)||typeof n.messageId!=='string'||n.id!==id||n.conversationId!==cid||n.parentNodeId!==link.parent||n.fingerprint!==link.fingerprint||n.messageId!==n.message.id||n.role!==n.message.role||n.variantId!==n.message.activeVariantId||n.message.conversationId!==cid||!Number.isFinite(n.message.createdAt)||await referenceDigest(n)!==n[referenceSeal])throw Error('不可变引用元数据校验失败。');
  })));
  hashing?.(batch.length);nodes.push(...batch);
 }
 stage?.(nodes.length);stage=measureChatPhase('reference-primary');
 encoded=undefined;nodes.reverse();const primary=new Map<string,Row>();let storedCount=0,legacy=false;
 const expectedCount=await request(t=>t.objectStore('messages').index('conversationId').count(cid));
 await visitIndex('messages','[conversationId+createdAt]',[cid,-Infinity],[cid,Infinity],m=>[cid,m.createdAt],rows=>{for(const m of rows){storedCount++;if(!m.archived&&!added.has(m.id)){if(typeof m[bodyRef]!=='string'||typeof m.content==='string'){legacy=true;return false;}primary.set(m.id,m);}}return true;},messagePage);
 if(storedCount!==expectedCount)return;
 if(legacy||primary.size!==nodes.length)return;
 stage?.(primary.size);stage=measureChatPhase('reference-variants');
 const variants=new Map<string,Row>(),keys=[...new Set([...primary.values()].filter(m=>m.activeVariantId).map(m=>m.activeVariantId as string))];
 const allVersions=keys.length&&await request(t=>t.objectStore('messageVariants').index('conversationId').count(cid))===keys.length&&await request(t=>t.objectStore('messageVariants').index(bodyRef).count())===await request(t=>t.objectStore('messageVariants').count());
 if(allVersions){const rows=await request(t=>t.objectStore('messageVariants').index('conversationId').getAll(cid));for(const v of rows){if(typeof v[bodyRef]!=='string'||typeof v.content==='string')return;variants.set(v.id,v);}}
 else for(let i=0;i<keys.length;i+=128){const batch=await Dexie.Promise.all(keys.slice(i,i+128).map(id=>request<Row>(t=>t.objectStore('messageVariants').get(id))));for(let n=0;n<batch.length;n++){const v=batch[n];if(v&&(typeof v[bodyRef]!=='string'||typeof v.content==='string'))return;if(v)variants.set(keys[i+n],v);}}
 stage?.(variants.size);stage=measureChatPhase('reference-compare');
 const normalize=(m:Row)=>Object.fromEntries(Object.entries({...m,archived:false}).filter(([,v])=>v!==undefined));
 const messages=new Set<string>();
 for(const n of nodes){
  if(messages.has(n.messageId))throw Error('时间线路径重复消息。');messages.add(n.messageId);
  const m=primary.get(n.messageId);if(!m)return;
  const v=m.activeVariantId?variants.get(m.activeVariantId):undefined;
  if(m.activeVariantId&&(!v||v.conversationId!==cid||v.messageId!==m.id))throw Error('消息版本引用缺失或跨会话。');
  const expected=v&&m.role==='assistant'?{...m,[bodyRef]:v[bodyRef],userEdited:v.userEdited}:m;
  if(!dataEqual(normalize(expected),normalize(n.message)))return;
 }
 // Existence is checked as KEYS, never by hydrating historical text. A valid
 // reference seal must not conceal an interrupted/externally damaged body store.
 stage?.(nodes.length);stage=measureChatPhase('reference-body-keys');
 const bodyKeys=[...new Set([...nodes.map(n=>n.message[bodyRef] as string),...[...primary.values(),...variants.values()].map(m=>m[bodyRef] as string)])];
 const bodyTotal=await request(t=>t.objectStore(bodyStore).count());const cover=Math.min(2048,Math.max(128,Math.ceil(1024*bodyTotal/Math.max(1,bodyKeys.length))));
 bodyKeys.sort();
 for(let i=0;i<bodyKeys.length;i+=512){
  const keys=bodyKeys.slice(i,i+512),found=new Set(await request(t=>t.objectStore(bodyStore).getAllKeys(IDBKeyRange.bound(keys[0],keys.at(-1)!),cover)));
  // Other conversations may occupy this hash range. Check every unreturned
  // wanted key individually; a truncated range is never treated as absence.
  const missing=keys.filter(key=>!found.has(key)),confirmed=await Dexie.Promise.all(missing.map(key=>request(t=>t.objectStore(bodyStore).getKey(key))));
  if(confirmed.some((key,index)=>key!==missing[index]))throw Error('聊天正文引用缺失或损坏，未推进时间线。');
 }
 stage?.(bodyKeys.length);total?.(nodes.length);
 return {nodes:nodes.map(n=>({id:n.id,messageId:n.messageId,message:{createdAt:n.message.createdAt}})) as ReferenceTip[],storedCount};
}
