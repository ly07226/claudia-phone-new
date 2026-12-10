import {readReferenceProjection,type ReferenceTip} from './referenceProjection';
import {rawMessageFingerprint as fingerprint} from './messageDigest';
import {startChatReadMeasurement} from './chatReadPerformance';
import {chatYield,cloneChatRows,immutableChatRows,chatRowChars} from './chatCooperative';
import {canReuseSourceCache} from './chatSourceReadBarrier';
import {cachedTimelinePrefix,cacheVerifiedTimeline,installTimelineReadCache,appendedMessageIds,cachedTimelineProjection,cacheAppendedProjection,cacheReferenceProjection} from './timelineReadCache';
import {rememberPath} from './pathProvenance';
import {dataEqual} from './dataEqual';
import Dexie from "dexie";
import { db } from "./store";
import { readLegacyProjection,legacyActiveMessages } from "./legacyMessagePath";
import type { Conversation, ConversationPathNode, MemoryTimeline, Message, MessageVariant } from "./chatTypes";
import { cancelGeneration } from "./messageOperations";
export const timelineTables = () => [db.conversations, db.messages, db.messageVariants, db.timelines, db.pathNodes];
export const timelineSpace = (c: Conversation) => c.mode === "daily" ? "daily" : `world:${c.worldId}`;
export function messageFingerprint(message:Message){const pending=fingerprint(message);return Dexie.currentTransaction?Dexie.waitFor(pending):pending;}
async function verifyNodes(rows:ConversationPathNode[],shouldStop?:()=>boolean){
 let deadline=performance.now()+6;
 for(let i=0;i<rows.length;i+=128){if(shouldStop?.())throw Error(TIMELINE_PLAN_CANCELLED);const task=Promise.all(rows.slice(i,i+128).map(async n=>{if(n.fingerprint!==await fingerprint(n.message))throw Error("不可变节点内容校验失败。");}));await(Dexie.currentTransaction?Dexie.waitFor(task):task);if(performance.now()>=deadline){await chatYield();deadline=performance.now()+6;}}
}

function assertOwner(c:Conversation,t:MemoryTimeline) {
  if((c.mode!=="daily"&&c.mode!=="world")||(c.mode==="daily"&&!!c.worldId)||(c.mode==="world"&&!c.worldId)||t.conversationId!==c.id || t.characterId!==c.characterId || t.spaceId!==timelineSpace(c) || t.worldId!==c.worldId || t.epoch!==(c.timelineEpoch??0) || t.status!=="live")throw Error("时间线作用域或有效期不匹配。");
}
// The existing compound index exposes parent/fingerprint metadata without
// deserializing bodies from every branch. Fetch only the selected path's bodies
// in bounded batches, including when its text exceeds the private cache limit.
const graphLimit=50000;
async function scopedLinks(id:string,shouldStop?:()=>boolean){
 if(await db.pathNodes.where('conversationId').equals(id).count()>graphLimit)return;
 const links=new Map<string,{parent:string;fingerprint:string}>();
 const query=db.pathNodes.where('[conversationId+parentNodeId+fingerprint]')
  .between([id,Dexie.minKey,Dexie.minKey],[id,Dexie.maxKey,Dexie.maxKey],true,true);
 // .until() stops the scan at the next key when the user starts opening a
 // chat. Throwing inside eachKey would NOT stop it — Dexie's cursor wrapper
 // swallows callback throws (and would silently drop that key, corrupting
 // the path) — so the stop is signalled here and raised after the scan
 // returns.
 if(shouldStop)query.until(()=>shouldStop());
 await query.eachKey((key,cursor)=>{
   const [owner,parent,hash]=Array.isArray(key)?key as unknown[]:[],nodeId:unknown=cursor.primaryKey;
   if(owner!==id||typeof parent!=='string'||typeof hash!=='string'||typeof nodeId!=='string')throw Error('时间线路径元数据无效。');
   links.set(nodeId,{parent,fingerprint:hash});
  });
 if(shouldStop?.())throw Error(TIMELINE_PLAN_CANCELLED);
 return links;
}
async function scopedPath(id:string,head:string,shouldStop?:()=>boolean){
 const links=await scopedLinks(id,shouldStop);if(!links)return;
 const ids:string[]=[],seen=new Set<string>();let current=head;
 while(current){if(seen.has(current))throw Error('时间线路径存在循环。');seen.add(current);const link=links.get(current);if(!link)throw Error('时间线路径断链或跨会话。');ids.push(current);current=link.parent;}
 const rows:ConversationPathNode[]=[];let deadline=performance.now()+6;
 for(let start=0;start<ids.length;start+=128){
  if(shouldStop?.())throw Error(TIMELINE_PLAN_CANCELLED);
  const batch=await db.pathNodes.bulkGet(ids.slice(start,start+128));
  for(let n=0;n<batch.length;n++){
   const row=batch[n],key=ids[start+n],link=links.get(key)!;
   if(!row||row.id!==key||row.parentNodeId!==link.parent||row.fingerprint!==link.fingerprint)throw Error('时间线路径断链或内容发生变化。');
   nodeShape(row,id);rows.push(row);
  }
  if(performance.now()>=deadline){await chatYield();deadline=performance.now()+6;}
 }
 return rows;
}
function nodeShape(n:ConversationPathNode,id:string){
 if(n.conversationId!==id||typeof n.message?.content!=="string"||!Number.isFinite(n.message.createdAt)||!["user","assistant","system","tool"].includes(n.role)||n.messageId!==n.message.id||n.variantId!==n.message.activeVariantId||n.role!==n.message.role||n.message.conversationId!==id)throw Error("不可变节点内容校验失败。");
}
async function batches<T,R>(rows:T[],fn:(row:T)=>Promise<R>,shouldStop?:()=>boolean){const out:R[]=[];let deadline=performance.now()+6;for(let i=0;i<rows.length;i+=64){if(shouldStop?.())throw Error(TIMELINE_PLAN_CANCELLED);out.push(...await Promise.all(rows.slice(i,i+64).map(fn)));if(performance.now()>=deadline){await chatYield();deadline=performance.now()+6;}}return out;}
// Transaction-local snapshots supplement the mutation-fenced committed-prefix cache.
const transactionPaths=new WeakMap<object,{id:string;head?:string;nodes:ConversationPathNode[]}>();let pathHooks=false;
function rootTransaction(tx:any):any{while(tx?.parent)tx=tx.parent;return tx;}
function pathTransaction(){if(!pathHooks){pathHooks=true;const clear=(tx:any)=>{transactionPaths.delete(rootTransaction(tx));};db.pathNodes.hook('creating',(_k,_v,tx)=>{clear(tx);});db.pathNodes.hook('updating',(_m,_k,_v,tx)=>{clear(tx);});db.pathNodes.hook('deleting',(_k,_v,tx)=>{clear(tx);});}return rootTransaction(Dexie.currentTransaction);}
async function verifiedNodes(conversationId:string,head?:string,shouldStop?:()=>boolean):Promise<ConversationPathNode[]> {
 installTimelineReadCache();const tx:object|undefined=pathTransaction(),cached=tx?transactionPaths.get(tx):undefined;if(cached?.id===conversationId&&cached.head===head)return cached.nodes;
 const committed=await canReuseSourceCache()?cachedTimelinePrefix(conversationId):undefined;let boundary=head;
 const tip:ConversationPathNode[]=[],visited=new Set<string>();let prefix=-1;
 // Walk only new immutable nodes until a previously verified ancestor is reached.
 // A mutation to ANY cached node invalidates the entire proof, even on rollback.
 if(committed){while(boundary&&tip.length<128){if(shouldStop?.())throw Error(TIMELINE_PLAN_CANCELLED);const at=committed.positions.get(boundary);if(at!==undefined){prefix=at;break;}if(visited.has(boundary))throw Error("时间线路径存在循环。");visited.add(boundary);const n=await db.pathNodes.get(boundary);if(!n)throw Error("时间线路径断链或跨会话。");nodeShape(n,conversationId);if(n.fingerprint!==await messageFingerprint(n.message))throw Error("不可变节点内容校验失败。");tip.push(n);boundary=n.parentNodeId;}}
 let rows:ConversationPathNode[];
 if(committed?.valid&&prefix>=0){
  const seenMessages=new Set<string>();for(const n of tip){const at=committed.messages.get(n.messageId);if(at!==undefined&&at<=prefix||seenMessages.has(n.messageId))throw Error("时间线路径重复消息。");seenMessages.add(n.messageId);}
  rows=prefix===committed.nodes.length-1&&!tip.length?committed.nodes:await immutableChatRows([...committed.nodes.slice(0,prefix+1),...tip.reverse()]);
 }else{
  const scoped=head?await scopedPath(conversationId,head,shouldStop):[];
  rows=[];
  if(scoped)rows=scoped;
  else {const seen=new Set<string>();let id=head;
   while(id){if(shouldStop?.())throw Error(TIMELINE_PLAN_CANCELLED);if(seen.has(id))throw Error("时间线路径存在循环。");seen.add(id);const n=await db.pathNodes.get(id);if(!n||n.conversationId!==conversationId)throw Error("时间线路径断链或跨会话。");nodeShape(n,conversationId);rows.push(n);id=n.parentNodeId;}
  }
  await verifyNodes(rows,shouldStop);rows.reverse();if(new Set(rows.map(n=>n.messageId)).size!==rows.length)throw Error("时间线路径重复消息。");await immutableChatRows(rows);
 }
 if(tx&&rows.length<=graphLimit)transactionPaths.set(tx,{id:conversationId,head,nodes:rows});
 cacheVerifiedTimeline(conversationId,rows);return rows;
}
/** Default API remains a detached mutable copy. Internal read-only consumers
 * explicitly opt in to a recursively frozen snapshot, never a writable cache. */
export async function nodesForHead(conversationId:string,head?:string,shared=false,shouldStop?:()=>boolean):Promise<ConversationPathNode[]>{const rows=await verifiedNodes(conversationId,head,shouldStop);return shared?rows:cloneChatRows(rows);}
const messageSnapshots=new WeakMap<ConversationPathNode[],Map<string,{rows:Message[];nodeIds:readonly string[];fingerprints:readonly string[]}>>();
export async function resolveTimelinePath(conversationId:string,timelineId?:string,shared=false):Promise<Message[]> {
 return db.transaction("r",timelineTables(),async()=>{const c=await db.conversations.get(conversationId);if(!c)throw Error("会话不存在。");const id=timelineId??c.activeTimelineId;if(!id)return legacyActiveMessages(conversationId);const t=await db.timelines.get(id);if(!t)throw Error("时间线不存在。");assertOwner(c,t);await getTimelineAncestors(c.id,t.id);const nodes=await nodesForHead(c.id,t.headNodeId,true);let snapshots=messageSnapshots.get(nodes);if(!snapshots)messageSnapshots.set(nodes,snapshots=new Map());const snapshotKey=JSON.stringify([c.id,c.characterId,c.mode,c.worldId,t.id,t.epoch]);let snapshot=snapshots.get(snapshotKey);if(!snapshot){const rows=nodes.map(n=>n.message.archived===false?n.message:Object.freeze({...n.message,archived:false}));Object.freeze(rows);snapshot={rows,nodeIds:Object.freeze(nodes.map(n=>n.id)),fingerprints:Object.freeze(nodes.map(n=>n.fingerprint))};snapshots.set(snapshotKey,snapshot);}const rows=shared?snapshot.rows:await cloneChatRows(snapshot.rows);rememberPath(rows,{conversationId:c.id,timelineId:t.id,epoch:t.epoch,head:t.headNodeId,nodeIds:snapshot.nodeIds,fingerprints:snapshot.fingerprints});return rows;});
}
/** Bounded read for the chat UI only. Generation, memory and search retain their
 * full-path readers and are deliberately unaffected by this API.
 * Cursor is a path-node ID, not a message ID, so sibling branches cannot leak.
 */
export async function readTimelineDisplayPage(
 conversationId:string,
 limit=120,
 beforeNodeId?:string,
 trustedPageCursor=false,
):Promise<{rows:Message[];nextCursor?:string;hasMore:boolean}> {
 const measurement=startChatReadMeasurement();
 const size=Math.max(1,Math.min(250,Math.floor(limit)));
 let legacy=false;
 const result=await db.transaction('r',timelineTables(),async()=>{
  const c=await db.conversations.get(conversationId);
  if(!c)throw Error('会话不存在。');
  if(!c.activeTimelineId){
   legacy=true;
   // Legacy conversations are kept on their proven reader until migration.
   // Read the newest indexed records first instead of materializing the
   // entire legacy conversation on every chat open.
   const boundary=beforeNodeId?await db.messages.get(beforeNodeId):undefined;
   if(beforeNodeId&&(!boundary||boundary.conversationId!==conversationId||boundary.archived))
    throw Error('目标消息不在当前有效路径。');
   // IndexedDB orders equal index keys by their string primary key. This
   // is exactly legacyActiveMessages' code-unit tie ordering, unlike localeCompare.
   // Read only enough active rows; a shared import timestamp must not force
   // deserializing the entire conversation before its first page is shown.
   const upper=boundary?boundary.createdAt:Infinity;
   const query=db.messages.where('[conversationId+createdAt]')
    .between([conversationId,Dexie.minKey],[conversationId,upper],false,true)
    .reverse();
   const selected:Message[]=[];
   await query.until(()=>selected.length>size).each(m=>{
    if(m.archived)return;
    if(boundary&&(m.createdAt>boundary.createdAt||
       m.createdAt===boundary.createdAt&&m.id>=boundary.id))return;
    selected.push(m);
   });
   const hasMore=selected.length>size;
   const page=selected.slice(0,size).reverse();
   const ids=page.filter(m=>m.role==='assistant'&&m.activeVariantId).map(m=>m.activeVariantId!);
   const variants=await db.messageVariants.bulkGet(ids);
   const byId=new Map(variants.filter((v):v is NonNullable<typeof v>=>!!v).map(v=>[v.id,v]));
   const rows=page.map(m=>{
    const v=m.activeVariantId?byId.get(m.activeVariantId):undefined;
    return v&&v.conversationId===conversationId&&v.messageId===m.id
     ?{...m,content:v.content,userEdited:v.userEdited}:m;
   });
   return {rows,nextCursor:hasMore?page[0]?.id:undefined,hasMore};
  }
  const t=await db.timelines.get(c.activeTimelineId);
  if(!t)throw Error('时间线不存在。');
  assertOwner(c,t);
  // The display page only needs the active timeline and its bounded parent
  // chain. Walking every timeline ancestor here makes opening an old chat
  // proportional to its edit/regenerate history, even for a 36-row page.
  // Full ancestry validation remains available on timeline mutation paths.
  const rows:ConversationPathNode[]=[],checks:ConversationPathNode[]=[];
  const seen=new Set<string>();
  let id=t.headNodeId;
  if(beforeNodeId){
   // External cursors must prove ancestry. A UI cursor returned by our
   // previous page is already scoped to the same timeline/epoch by Chat;
   // rewalking every loaded page makes paging cost quadratic in history size.
   while(!trustedPageCursor&&id&&id!==beforeNodeId){
    if(seen.has(id))throw Error('时间线路径存在循环。');
    seen.add(id);
    const node=await db.pathNodes.get(id);
    if(!node)throw Error('时间线路径断链。');
    nodeShape(node,c.id);
    checks.push(node);
    id=node.parentNodeId;
   }
   if(!trustedPageCursor&&id!==beforeNodeId)throw Error('目标消息不在当前有效路径。');
  }
  // Cursor is exclusive: first read the ancestor of the previous page's
  // oldest node, preserving stable pages even when the head receives messages.
  if(beforeNodeId){
   const boundary=await db.pathNodes.get(beforeNodeId);
   if(!boundary)throw Error('时间线路径断链。');
   nodeShape(boundary,c.id);
   checks.push(boundary);
   id=boundary.parentNodeId;
  }
  while(id&&rows.length<size){
   // Cached IDs are only a batch-query hint, never cached source truth. Every
   // returned body and parent link is re-read and verified in this transaction,
   // including when several tabs make content-cache reuse unsafe.
   const hint=cachedTimelinePrefix(c.id),at=hint?.positions.get(id);
   if(at!==undefined){
    const ids=hint!.nodes.slice(Math.max(0,at-(size-rows.length)+1),at+1).map(n=>n.id).reverse();
    if(ids.length>1){
     const batch=await db.pathNodes.bulkGet(ids);
     if(batch.every((n,i)=>!!n&&n.id===ids[i]&&(i===ids.length-1||n.parentNodeId===ids[i+1]))){
      const verified=batch as ConversationPathNode[];
      for(const n of verified){if(seen.has(n.id))throw Error('时间线路径存在循环。');nodeShape(n,c.id);seen.add(n.id);}
      checks.push(...verified);
      rows.push(...verified);id=verified.at(-1)!.parentNodeId;continue;
     }
    }
   }
   if(seen.has(id))throw Error('时间线路径存在循环。');
   seen.add(id);
   const node=await db.pathNodes.get(id);
   if(!node)throw Error('时间线路径断链。');
   nodeShape(node,c.id);
   checks.push(node);
   rows.push(node);
   id=node.parentNodeId;
  }
  // Hash the bounded page concurrently, preserving the transaction once.
  // One waitFor per individual SHA digest used to spin many keepalive reads.
  const validate=()=>Dexie.waitFor(Promise.all(checks.map(async node=>{
   if(node.fingerprint!==await fingerprint(node.message))throw Error('不可变节点内容校验失败。');
  })));
  if(measurement)await measurement.validate(validate);else await validate();
  rows.reverse();
  return {rows:rows.map(n=>({...n.message,archived:false})),nextCursor:rows.length&&id?rows[0].id:undefined,hasMore:!!id};
 });
 measurement?.finish(result.rows.length,legacy);
 return result;
}
/** Read-only preview: validates the timeline owner and each visited tip, not an
 * assertion that the entire historical graph is valid. Generation verifies new nodes
 * and reuses a committed prefix only while its mutation proof remains valid. */
export async function latestTimelineMessage(c:Conversation,includeHidden=false){
 const t=await db.timelines.get(c.activeTimelineId!);if(!t)throw Error('时间线不存在。');assertOwner(c,t);await getTimelineAncestors(c.id,t.id);
 const seen=new Set<string>();let id=t.headNodeId;while(id){if(seen.has(id))throw Error('时间线路径存在循环。');seen.add(id);const n=await db.pathNodes.get(id);if(!n)throw Error('时间线路径断链或跨会话。');nodeShape(n,c.id);if(n.fingerprint!==await messageFingerprint(n.message))throw Error('不可变节点内容校验失败。');if(includeHidden||n.role==='user'||n.role==='assistant')return {...n.message,archived:false};id=n.parentNodeId;}
}
/** IndexedDB can preserve explicit undefined fields while JSON backups omit them.
 * Compare the same top-level representation used by the fingerprint, without
 * serializing message bodies on the hot path. */
function sameStoredMessage(a:Message,b:Message){
 const normalized=(m:Message)=>Object.fromEntries(Object.entries({...m,archived:false}).filter(([,value])=>value!==undefined));
 return dataEqual(normalized(a),normalized(b));
}
/** Pure computation half of buildNodes: walk the path, verify fingerprints and
 * resolve existing nodes, but persist nothing. The caller decides when the
 * created nodes land — inside the old in-transaction commit, or in the short
 * apply transaction after a plan computed outside any write transaction. */
async function computeNodes(c:Conversation,messages:Message[],prior:ConversationPathNode[]=[],knownVariants?:Map<string,MessageVariant>,shouldStop?:()=>boolean){
 const byMessage=new Map(prior.map(n=>[n.messageId,n]));
 const equal=sameStoredMessage;
 const fingerprints=await batches(messages,async m=>{const old=byMessage.get(m.id);return old&&equal(old.message,m)?old.fingerprint:messageFingerprint(m);},shouldStop);
 const selected=messages.filter(m=>m.activeVariantId),byVariant=knownVariants??new Map<string,MessageVariant>();
 // Reuse source values already read under this SAME locked projection transaction.
 // Missing rows still use the normal read and all ownership checks remain below.
 const missing=selected.filter(m=>!byVariant.has(m.activeVariantId!));if(missing.length){const loaded=await db.messageVariants.bulkGet(missing.map(m=>m.activeVariantId!));loaded.forEach(v=>{if(v)byVariant.set(v.id,v);});}
 selected.forEach(m=>{const v=byVariant.get(m.activeVariantId!);if(!v||v.conversationId!==c.id||v.messageId!==m.id)throw Error('消息版本引用缺失或跨会话。');});
 let candidates:Map<string,ConversationPathNode|string>|undefined,loaded=false,lookups=0;const key=(parent:string,fingerprint:string)=>JSON.stringify([parent,fingerprint]);
 const fresh:ConversationPathNode[]=[],created:ConversationPathNode[]=[];let parent='';
 let deadline=performance.now()+6;for(let i=0;i<messages.length;i++){if(shouldStop?.())throw Error(TIMELINE_PLAN_CANCELLED);if(i%128===0&&performance.now()>=deadline){await chatYield();deadline=performance.now()+6;}
  const m=messages[i],fingerprint=fingerprints[i],old=byMessage.get(m.id);if(m.conversationId!==c.id)throw Error('消息作用域不匹配。');
  let node=old&&old.parentNodeId===parent&&equal(old.message,m)?old:undefined;
  if(!node){
   // A normal append needs one indexed miss, not a scan of every branch.
   // Large rewrites switch to a metadata-only candidate map after 16 lookups.
   if(!loaded&&++lookups>16){const links=await scopedLinks(c.id,shouldStop);if(links)candidates=new Map([...links].map(([id,n])=>[key(n.parent,n.fingerprint),id]));loaded=true;}
   const candidate=candidates?.get(key(parent,fingerprint));
   node=candidates?(typeof candidate==='string'?await db.pathNodes.get(candidate):candidate):await db.pathNodes.where('[conversationId+parentNodeId+fingerprint]').equals([c.id,parent,fingerprint]).first();
   if(node&&!equal(node.message,m))throw Error('不可变节点内容校验失败。');
   if(!node){node={id:crypto.randomUUID(),conversationId:c.id,parentNodeId:parent,messageId:m.id,variantId:m.activeVariantId,role:m.role,message:{...m,archived:false},fingerprint,createdAt:Date.now()};created.push(node);candidates?.set(key(parent,fingerprint),node);}
  }
  nodeShape(node,c.id);fresh.push(node);parent=node.id;
 }
  if(new Set(fresh.map(n=>n.messageId)).size!==fresh.length)throw Error('时间线路径重复消息。');return {headNodeId:parent||undefined,nodes:fresh,created};
}
/** In-transaction build: compute, then persist the created nodes. Existing
 * callers (chat send, edits, restores) keep this exact behavior. */
async function buildNodes(c:Conversation,messages:Message[],prior:ConversationPathNode[]=[],knownVariants?:Map<string,MessageVariant>){
 const computed=await computeNodes(c,messages,prior,knownVariants);
 if(computed.created.length)await db.pathNodes.bulkAdd(computed.created);
 return {headNodeId:computed.headNodeId,nodes:computed.nodes};
}
/** Fast append is fenced by a committed projection proof, this transaction's
 * created IDs, unchanged old rows and a native indexed count. Every other case
 * retains the full reconciliation path (including edits and archived branches). */
async function tryAppendProjection(c:Conversation,current:MemoryTimeline){
 const reusable=await canReuseSourceCache();
 let cached=reusable?cachedTimelinePrefix(c.id):undefined;const metadata=reusable&&!cached?cachedTimelineProjection(c.id):undefined,proof=cached??metadata,ids=appendedMessageIds(c.id);
 if(!ids?.size)return;let cold:Awaited<ReturnType<typeof readReferenceProjection>>;
 let storedCount:number|undefined,lastTime:number;
 if(proof){
  const head=cached?cached.nodes.at(-1)?.id:metadata?.head,nodeCount=cached?.nodes.length??metadata?.nodeCount??Infinity;
  if(!proof.valid||proof.projection?.timelineId!==current.id||proof.projection.head!==current.headNodeId||head!==current.headNodeId)return;
  storedCount=proof.projection.storedCount;if(storedCount===undefined||!Number.isSafeInteger(storedCount)||storedCount<nodeCount)return;
  lastTime=cached?cached.nodes.at(-1)?.message.createdAt??-Infinity:metadata?.lastCreatedAt??-Infinity;
 }else{
  cold=await readReferenceProjection(db,c.id,current.headNodeId,ids);if(!cold)return;
  storedCount=cold.storedCount-ids.size;lastTime=cold.nodes.at(-1)?.message.createdAt??-Infinity;
 }
 // Archived branches are retained history, not unexplained active messages.
 // Compare to the proved total, not the active path's smaller length.
 if(await db.messages.where('conversationId').equals(c.id).count()!==storedCount+ids.size)return;
 const rows=await db.messages.bulkGet([...ids]);if(rows.some(m=>!m||m.conversationId!==c.id||m.archived||!['user','assistant'].includes(m.role)))return;
 const messages=(rows as Message[]).sort((a,b)=>a.createdAt-b.createdAt||a.id.localeCompare(b.id));let time=lastTime;
 for(const m of messages){if(!Number.isFinite(m.createdAt)||m.createdAt<=time)return;time=m.createdAt;}
 const created:ConversationPathNode[]=[],fresh:ConversationPathNode[]=[];let parent=current.headNodeId??'';
 for(const original of messages){let m=original;if(m.activeVariantId){const v=await db.messageVariants.get(m.activeVariantId);if(!v||v.messageId!==m.id||v.conversationId!==c.id)throw Error('消息版本引用缺失或跨会话。');m={...m,content:v.content,userEdited:v.userEdited};}
  const fingerprint=await messageFingerprint(m);let node=await db.pathNodes.where('[conversationId+parentNodeId+fingerprint]').equals([c.id,parent,fingerprint]).first();
  if(node&&!sameStoredMessage(node.message,m))throw Error('不可变节点内容校验失败。');
  if(!node){node={id:crypto.randomUUID(),conversationId:c.id,parentNodeId:parent,messageId:m.id,variantId:m.activeVariantId,role:m.role,message:{...m,archived:false},fingerprint,createdAt:Date.now()};created.push(node);}nodeShape(node,c.id);fresh.push(node);parent=node.id;
 }
 if(created.length)await db.pathNodes.bulkAdd(created);const next={...current,headNodeId:parent,revision:current.revision+1};await db.timelines.put(next);
 if(cached)cacheVerifiedTimeline(c.id,await immutableChatRows([...cached.nodes,...fresh],cached.nodes.length,chatRowChars(cached.nodes)),{timelineId:next.id,head:next.headNodeId,storedCount:storedCount+ids.size});
 else if(cold){cold.nodes.push(...fresh);cacheReferenceProjection(c.id,cold.nodes,{timelineId:next.id,head:next.headNodeId,storedCount:storedCount+ids.size});}
 else if(metadata)cacheAppendedProjection(c.id,metadata,fresh,{timelineId:next.id,head:next.headNodeId,storedCount:storedCount+ids.size});
 return next;
}
/** Prepare a last-assistant replacement under the caller's write lock. The
 * complete old path is still authenticated against its primary projection,
 * variants and existing body keys; only the changed tip needs text hydration.
 * Old/unsealed or historical targets retain the general reconciliation path.
 * The returned capability cannot be used in a different transaction. */
export async function prepareTimelineTipReplacement(id:string,messageId:string){
 const owner=Dexie.currentTransaction;if(!owner||owner.mode!=='readwrite')throw Error('回复替换需要原写入事务。');
 const c=await db.conversations.get(id),current=c?.activeTimelineId?await db.timelines.get(c.activeTimelineId):undefined;
 if(!c||!current?.headNodeId)return;assertOwner(c,current);
 const tip=await db.pathNodes.get(current.headNodeId);
 if(!tip||tip.messageId!==messageId||tip.role!=='assistant')return;
 nodeShape(tip,id);if(tip.fingerprint!==await messageFingerprint(tip.message))throw Error('不可变节点内容校验失败。');
 const proof=await readReferenceProjection(db,id,current.headNodeId,new Set());if(!proof)return;
 return async()=>{
  if(Dexie.currentTransaction!==owner)throw Error('回复替换校验已离开原事务。');
  const latest=await db.conversations.get(id),timeline=await db.timelines.get(current.id);
  if(!latest||latest.activeTimelineId!==current.id||latest.timelineEpoch!==c.timelineEpoch||!timeline||timeline.headNodeId!==current.headNodeId||timeline.revision!==current.revision||await db.messages.where('conversationId').equals(id).count()!==proof.storedCount)throw Error('回复替换期间路径已变化。');
  const row=await db.messages.get(messageId),v=row?.activeVariantId?await db.messageVariants.get(row.activeVariantId):undefined;
  if(!row||row.archived||row.conversationId!==id||row.role!=='assistant'||row.createdAt!==tip.message.createdAt||!v||v.messageId!==messageId||v.conversationId!==id)throw Error('回复版本来源不匹配。');
  const message={...row,content:v.content,userEdited:v.userEdited,archived:false},hash=await messageFingerprint(message);
  let node=await db.pathNodes.where('[conversationId+parentNodeId+fingerprint]').equals([id,tip.parentNodeId,hash]).first();
  if(node&&!sameStoredMessage(node.message,message))throw Error('不可变节点内容校验失败。');
  if(!node){node={id:crypto.randomUUID(),conversationId:id,parentNodeId:tip.parentNodeId,messageId,variantId:message.activeVariantId,role:'assistant',message,fingerprint:hash,createdAt:Date.now()};await db.pathNodes.add(node);}
  nodeShape(node,id);
  const existing=(await db.timelines.where('conversationId').equals(id).toArray()).find(t=>t.status==='live'&&t.epoch===current.epoch&&t.headNodeId===node!.id);
  const next=existing??{...current,id:crypto.randomUUID(),headNodeId:node.id,parentTimelineId:current.id,forkNodeId:tip.parentNodeId||undefined,parentRevisionAtFork:current.revision,revision:0,createdAt:Date.now(),reason:'regenerate' as const};
  if(!existing)await db.timelines.add(next);await db.conversations.update(id,{activeTimelineId:next.id});
  proof.nodes[proof.nodes.length-1]=node;cacheReferenceProjection(id,proof.nodes,{timelineId:next.id,head:node.id,storedCount:proof.storedCount});await updateContactPreview(id,next);return next;
 };
}
/** Must be called inside the same write transaction as the legacy projection mutation. */
export async function ensureTimelineInTransaction(id:string) {
  installTimelineReadCache();
  const c=await db.conversations.get(id);if(!c)throw Error("会话不存在。");
  if(c.activeTimelineId){const t=await db.timelines.get(c.activeTimelineId);if(!t)throw Error("当前时间线缺失。");assertOwner(c,t);return t;}
  const projection=await readLegacyProjection(id);
  const t:MemoryTimeline={id:crypto.randomUUID(),conversationId:id,characterId:c.characterId,spaceId:timelineSpace(c),worldId:c.worldId,epoch:c.timelineEpoch??0,headNodeId:(await buildNodes(c,projection.messages,[],projection.variants)).headNodeId,revision:0,createdAt:Date.now(),status:"live",reason:"legacy-root"};
  await db.timelines.add(t);await db.conversations.update(id,{activeTimelineId:t.id,timelineEpoch:t.epoch});return t;
}
export async function getCurrentTimeline(id:string) {return db.transaction("rw",timelineTables(),async()=>await ensureTimelineInTransaction(id));}
/** Maintain the contact preview in the same write transaction as the active path.
 * Only the tip is read; older history is never traversed for a preview. */
async function updateContactPreview(id:string,t:MemoryTimeline){
 let nodeId=t.headNodeId,tip:ConversationPathNode|undefined;
 // Non-chat tool nodes may follow the last visible bubble.
 for(let steps=0;nodeId&&steps<16;steps++){
  const n=await db.pathNodes.get(nodeId);
  if(!n||n.conversationId!==id)throw Error('预览节点不属于当前会话。');
  if(n.role==='user'||n.role==='assistant'){tip=n;break;}
  nodeId=n.parentNodeId;
 }
 const m=tip?.message;
 await db.conversations.update(id,{chatPreview:{
  timelineId:t.id,headNodeId:t.headNodeId,messageId:m?.id,
  content:m?.content?.replace(/\s+/g,' ').trim()||(m?.attachments?.length?'[图片]':''),
  createdAt:m?.createdAt
 }});
}
export async function commitTimelineProjection(id:string,reason:MemoryTimeline["reason"],detached=false) {
  const current=await ensureTimelineInTransaction(id),c=(await db.conversations.get(id))!;
  if(reason==='append'&&!detached){const fast=await tryAppendProjection(c,current);if(fast){await updateContactPreview(id,fast);return fast;}}
  const old=await nodesForHead(id,current.headNodeId,true),projection=await readLegacyProjection(id),messages=projection.messages,built=await buildNodes(c,messages,old,projection.variants),headNodeId=built.headNodeId;
  if(headNodeId===current.headNodeId){cacheVerifiedTimeline(id,await immutableChatRows(built.nodes),{timelineId:current.id,head:headNodeId,storedCount:await db.messages.where('conversationId').equals(id).count()});await updateContactPreview(id,current);return current;}
  const fresh=await immutableChatRows(built.nodes);let prefix=0;while(prefix<old.length&&prefix<fresh.length&&old[prefix].id===fresh[prefix].id)prefix++;
  if(reason==="append"&&prefix===old.length){const next={...current,headNodeId,revision:current.revision+1};await db.timelines.put(next);cacheVerifiedTimeline(id,fresh,{timelineId:next.id,head:headNodeId,storedCount:await db.messages.where('conversationId').equals(id).count()});await updateContactPreview(id,next);return next;}
  const existing=(await db.timelines.where("conversationId").equals(id).toArray()).find(t=>t.status==="live"&&t.epoch===current.epoch&&t.headNodeId===headNodeId&&(!detached||t.reason==="legacy-snapshot"));
  const next:MemoryTimeline=existing??{...current,id:crypto.randomUUID(),headNodeId,parentTimelineId:detached?undefined:current.id,forkNodeId:detached?undefined:old[prefix-1]?.id,parentRevisionAtFork:detached?undefined:current.revision,revision:0,createdAt:Date.now(),reason:detached?"legacy-snapshot":reason};
  if(!existing)await db.timelines.add(next);
  await db.conversations.update(id,{activeTimelineId:next.id});cacheVerifiedTimeline(id,fresh,{timelineId:next.id,head:headNodeId,storedCount:await db.messages.where('conversationId').equals(id).count()});await updateContactPreview(id,next);return next;
}
/** The projection changed while a plan was being computed. Callers retry
 * from a fresh plan instead of persisting stale nodes. */
export const TIMELINE_PLAN_CHANGED='时间线投影在计算期间已变化。';
export function isTimelinePlanChanged(error:unknown){return error instanceof Error&&error.message===TIMELINE_PLAN_CHANGED;}
/** A warm-only plan was aborted because the user started opening a chat.
 * Warming is acceleration only, so the caller drops the partial plan and
 * retries after the open settles. Import/QQ plans never pass shouldStop. */
export const TIMELINE_PLAN_CANCELLED='时间线投影计算已取消。';
export function isTimelinePlanCancelled(error:unknown){return error instanceof Error&&error.message===TIMELINE_PLAN_CANCELLED;}
export type TimelinePlanCache=
 |{kind:'verified';nodes:ConversationPathNode[]}
 |{kind:'reference';nodes:ReferenceTip[]}
 |{kind:'appended';metadata:NonNullable<ReturnType<typeof cachedTimelineProjection>>;nodes:ConversationPathNode[]};
/** A projection computed outside any write transaction. Nothing here is
 * persisted: the caller adds its pending messages, then hands the plan to
 * applyTimelineProjection inside one short write transaction, which
 * re-validates head, revision and message count before writing anything.
 * storedCount is the message count at plan time, excluding pending. */
export interface TimelineProjectionPlan{
 conversationId:string;
 activeTimelineId?:string;
 timelineId?:string;
 epoch:number;
 revision:number;
 headNodeId?:string;
 storedCount:number;
 pendingCount:number;
 unchanged:boolean;
 created:ConversationPathNode[];
 next:MemoryTimeline|null;
 createNext:boolean;
 reason:MemoryTimeline['reason'];
 detached:boolean;
 projection:{timelineId:string;head?:string;storedCount:number};
 cache:TimelinePlanCache|null;
}
function publishPlanCache(plan:TimelineProjectionPlan){
 if(!plan.cache)return;
 if(plan.cache.kind==='verified')cacheVerifiedTimeline(plan.conversationId,plan.cache.nodes,plan.projection);
 else if(plan.cache.kind==='reference')cacheReferenceProjection(plan.conversationId,plan.cache.nodes,plan.projection);
 else cacheAppendedProjection(plan.conversationId,plan.cache.metadata,plan.cache.nodes,plan.projection);
}
/** Fast-append half of the plan: reuse a committed proof (or a cold
 * reference proof) and build nodes only for the caller's pending messages.
 * Returns null when the proof does not cover the current path, so the
 * caller falls back to the full plan below. No writes happen here. */
async function planAppendProjection(c:Conversation,current:MemoryTimeline,pending:Message[],pendingVariants:Map<string,MessageVariant>):Promise<TimelineProjectionPlan|null>{
 const reusable=await canReuseSourceCache();
 let cached=reusable?cachedTimelinePrefix(c.id):undefined;
 const metadata=reusable&&!cached?cachedTimelineProjection(c.id):undefined,proof=cached??metadata;
 if(!proof||!pending.length)return null;
 let cold:Awaited<ReturnType<typeof readReferenceProjection>>;
 let storedCount:number|undefined,lastTime:number;
 if(proof){
  const head=cached?cached.nodes.at(-1)?.id:metadata?.head,nodeCount=cached?.nodes.length??metadata?.nodeCount??Infinity;
  if(!proof.valid||proof.projection?.timelineId!==current.id||proof.projection.head!==current.headNodeId||head!==current.headNodeId)return null;
  storedCount=proof.projection.storedCount;if(storedCount===undefined||!Number.isSafeInteger(storedCount)||storedCount<nodeCount)return null;
  lastTime=cached?cached.nodes.at(-1)?.message.createdAt??-Infinity:metadata?.lastCreatedAt??-Infinity;
 }else{
  cold=await readReferenceProjection(db,c.id,current.headNodeId,new Set(pending.map(m=>m.id)));if(!cold)return null;
  storedCount=cold.storedCount;lastTime=cold.nodes.at(-1)?.message.createdAt??-Infinity;
 }
 if(await db.messages.where('conversationId').equals(c.id).count()!==storedCount)return null;
 const messages=[...pending].sort((a,b)=>a.createdAt-b.createdAt||a.id.localeCompare(b.id));let time=lastTime;
 for(const m of messages){if(!m||m.conversationId!==c.id||m.archived||!['user','assistant'].includes(m.role))return null;if(!Number.isFinite(m.createdAt)||m.createdAt<=time)return null;time=m.createdAt;}
 const created:ConversationPathNode[]=[],fresh:ConversationPathNode[]=[];let parent=current.headNodeId??'';
 for(const original of messages){
  let m=original;
  if(m.activeVariantId){const v=pendingVariants.get(m.activeVariantId)??await db.messageVariants.get(m.activeVariantId);if(!v||v.messageId!==m.id||v.conversationId!==c.id)throw Error('消息版本引用缺失或跨会话。');m={...m,content:v.content,userEdited:v.userEdited};}
  const fingerprint=await messageFingerprint(m);
  let node=await db.pathNodes.where('[conversationId+parentNodeId+fingerprint]').equals([c.id,parent,fingerprint]).first();
  if(node&&!sameStoredMessage(node.message,m))throw Error('不可变节点内容校验失败。');
  if(!node){node={id:crypto.randomUUID(),conversationId:c.id,parentNodeId:parent,messageId:m.id,variantId:m.activeVariantId,role:m.role,message:{...m,archived:false},fingerprint,createdAt:Date.now()};created.push(node);}
  nodeShape(node,c.id);fresh.push(node);parent=node.id;
 }
 const next={...current,headNodeId:parent,revision:current.revision+1};
 const projection={timelineId:next.id,head:next.headNodeId,storedCount:storedCount+pending.length};
 let cache:TimelinePlanCache;
 if(cached)cache={kind:'verified',nodes:await immutableChatRows([...cached.nodes,...fresh],cached.nodes.length,chatRowChars(cached.nodes))};
 else if(cold){cold.nodes.push(...fresh);cache={kind:'reference',nodes:cold.nodes};}
 else cache={kind:'appended',metadata:metadata!,nodes:fresh};
 return {conversationId:c.id,activeTimelineId:c.activeTimelineId,timelineId:current.id,epoch:c.timelineEpoch??0,revision:current.revision,headNodeId:current.headNodeId,storedCount,pendingCount:pending.length,unchanged:false,created,next,createNext:false,reason:'append',detached:false,projection,cache};
}
/** Compute the projection outside any write transaction: full path walk,
 * legacy read and per-message fingerprints all run on plain reads, so a
 * chat opened while this runs never waits on a write lock. Nothing is
 * persisted here; the caller applies the plan in one short transaction.
 * pending are messages the caller is about to insert (already validated,
 * with final content); pendingVariants supplies their not-yet-stored
 * variants so fingerprinting does not need them in the database yet. */
export async function planTimelineProjection(id:string,reason:MemoryTimeline['reason'],options:{detached?:boolean;pending?:Message[];pendingVariants?:Map<string,MessageVariant>;shouldStop?:()=>boolean}={}):Promise<TimelineProjectionPlan>{
 const {detached=false,pending=[],pendingVariants=new Map(),shouldStop}=options;
 const c=await db.conversations.get(id);if(!c)throw Error('会话不存在。');
 const current=c.activeTimelineId?await db.timelines.get(c.activeTimelineId):undefined;
 if(current)assertOwner(c,current);
 const storedCount=await db.messages.where('conversationId').equals(id).count();
 const base={conversationId:id,activeTimelineId:c.activeTimelineId,timelineId:current?.id,epoch:c.timelineEpoch??0,revision:current?.revision??0,headNodeId:current?.headNodeId,storedCount,pendingCount:pending.length,reason,detached};
 if(!current){
  if(shouldStop?.())throw Error(TIMELINE_PLAN_CANCELLED);
  const projection=await readLegacyProjection(id,undefined,{shouldStop});
  const combined=[...projection.messages,...pending].sort((a,b)=>a.createdAt-b.createdAt||(a.id<b.id?-1:a.id>b.id?1:0));
  const variants=new Map([...projection.variants,...pendingVariants]);
  const built=await computeNodes(c,combined,[],variants,shouldStop);
  const next:MemoryTimeline={id:crypto.randomUUID(),conversationId:id,characterId:c.characterId,spaceId:timelineSpace(c),worldId:c.worldId,epoch:c.timelineEpoch??0,headNodeId:built.headNodeId,revision:0,createdAt:Date.now(),status:'live',reason:'legacy-root'};
  const fresh=await immutableChatRows(built.nodes);
  return {...base,unchanged:false,created:built.created,next,createNext:true,projection:{timelineId:next.id,head:next.headNodeId,storedCount:storedCount+pending.length},cache:{kind:'verified',nodes:fresh}};
 }
 if(reason==='append'&&!detached){
  const fast=await planAppendProjection(c,current,pending,pendingVariants);
  if(fast)return fast;
 }
 if(shouldStop?.())throw Error(TIMELINE_PLAN_CANCELLED);
 const old=await nodesForHead(id,current.headNodeId,true,shouldStop),projection=await readLegacyProjection(id,undefined,{shouldStop});
 const combined=[...projection.messages,...pending].sort((a,b)=>a.createdAt-b.createdAt||(a.id<b.id?-1:a.id>b.id?1:0));
 const variants=new Map([...projection.variants,...pendingVariants]);
 const built=await computeNodes(c,combined,old,variants,shouldStop);
 const headNodeId=built.headNodeId;
 const fresh=await immutableChatRows(built.nodes);
 const total=storedCount+pending.length;
 if(headNodeId===current.headNodeId){
  return {...base,unchanged:true,created:[],next:null,createNext:false,projection:{timelineId:current.id,head:headNodeId,storedCount:total},cache:{kind:'verified',nodes:fresh}};
 }
 let prefix=0;while(prefix<old.length&&prefix<fresh.length&&old[prefix].id===fresh[prefix].id)prefix++;
 if(reason==='append'&&prefix===old.length){
  const next={...current,headNodeId,revision:current.revision+1};
  return {...base,unchanged:false,created:built.created,next,createNext:false,projection:{timelineId:next.id,head:headNodeId,storedCount:total},cache:{kind:'verified',nodes:fresh}};
 }
 const existing=(await db.timelines.where('conversationId').equals(id).toArray()).find(t=>t.status==='live'&&t.epoch===current.epoch&&t.headNodeId===headNodeId&&(!detached||t.reason==='legacy-snapshot'));
 const next:MemoryTimeline=existing??{...current,id:crypto.randomUUID(),headNodeId,parentTimelineId:detached?undefined:current.id,forkNodeId:detached?undefined:old[prefix-1]?.id,parentRevisionAtFork:detached?undefined:current.revision,revision:0,createdAt:Date.now(),reason:detached?'legacy-snapshot':reason};
 return {...base,unchanged:false,created:built.created,next,createNext:!existing,projection:{timelineId:next.id,head:headNodeId,storedCount:total},cache:{kind:'verified',nodes:fresh}};
}
/** Persist a plan inside the caller's write transaction. Re-validates
 * everything the plan assumed — conversation, timeline id, head, revision
 * and message count — and aborts without writing anything when the path
 * moved while the plan was being computed. The caller retries from a
 * fresh plan. Only this short transaction holds the write lock. */
export async function applyTimelineProjection(plan:TimelineProjectionPlan):Promise<MemoryTimeline>{
 const owner=Dexie.currentTransaction;if(!owner||owner.mode!=='readwrite')throw Error('投影落盘需要在写入事务内。');
 const c=await db.conversations.get(plan.conversationId);if(!c)throw Error('会话不存在。');
 const current=c.activeTimelineId?await db.timelines.get(c.activeTimelineId):undefined;
 if(c.activeTimelineId!==plan.activeTimelineId||(c.timelineEpoch??0)!==plan.epoch)throw Error(TIMELINE_PLAN_CHANGED);
 if(plan.timelineId){
  if(!current||current.id!==plan.timelineId||current.headNodeId!==plan.headNodeId||current.revision!==plan.revision)throw Error(TIMELINE_PLAN_CHANGED);
 }else if(current){throw Error(TIMELINE_PLAN_CHANGED);}
 if(await db.messages.where('conversationId').equals(plan.conversationId).count()!==plan.storedCount+plan.pendingCount)throw Error(TIMELINE_PLAN_CHANGED);
 if(plan.unchanged){
  if(!current)throw Error(TIMELINE_PLAN_CHANGED);
  publishPlanCache(plan);
  await updateContactPreview(plan.conversationId,current);
  return current;
 }
 const toAdd:ConversationPathNode[]=[];
 for(const node of plan.created){
  const existing=await db.pathNodes.where('[conversationId+parentNodeId+fingerprint]').equals([plan.conversationId,node.parentNodeId,node.fingerprint]).first();
  if(existing){if(!sameStoredMessage(existing.message,node.message))throw Error('不可变节点内容校验失败。');}
  else toAdd.push(node);
 }
 if(toAdd.length)await db.pathNodes.bulkAdd(toAdd);
 const next=plan.next!;
 if(plan.createNext)await db.timelines.add(next);else await db.timelines.put(next);
 await db.conversations.update(plan.conversationId,{activeTimelineId:next.id});
 publishPlanCache(plan);
 await updateContactPreview(plan.conversationId,next);
 return next;
}
async function projectTimeline(id:string,t:MemoryTimeline) {
  const rows=await resolveTimelinePath(id,t.id);
  await db.messages.where("conversationId").equals(id).modify({archived:true});
  for(let offset=0;offset<rows.length;offset+=128){
    const batch=rows.slice(offset,offset+128),old=await db.messages.bulkGet(batch.map(row=>row.id));
    const withVersions=batch.filter(row=>row.activeVariantId),versions=await db.messageVariants.bulkGet(withVersions.map(row=>row.activeVariantId!));
    const versionOwners=new Map<string,string>();
    for(let i=0;i<batch.length;i++)if(old[i]&&old[i]!.conversationId!==id)throw Error("消息 ID 跨会话冲突。");
    const writes=withVersions.map((row,i)=>{
      const v=versions[i],key=row.activeVariantId!;
      if(v&&(v.conversationId!==id||v.messageId!==row.id)||versionOwners.has(key)&&versionOwners.get(key)!==row.id)throw Error("版本 ID 跨会话冲突。");
      versionOwners.set(key,row.id);
      return {...v,id:key,conversationId:id,messageId:row.id,content:row.content,source:v?.source??"legacy" as const,createdAt:v?.createdAt??row.createdAt,userEdited:row.userEdited,replyInterruption:row.replyInterruption};
    });
    if(writes.length)await db.messageVariants.bulkPut(writes);
    await db.messages.bulkPut(batch.map(row=>({...row,archived:false})));
    if(offset+128<rows.length)await chatYield();
  }
}
export async function switchTimeline(id:string,timelineId:string) {
  await db.transaction("rw",timelineTables(),async()=>{const c=await db.conversations.get(id),t=await db.timelines.get(timelineId);if(!c||!t)throw Error("会话或时间线不存在。");assertOwner(c,t);await projectTimeline(id,t);cancelGeneration(id);await db.conversations.update(id,{activeTimelineId:t.id,sendingToken:undefined,sendingUntil:undefined,updatedAt:Date.now()});await updateContactPreview(id,t);});
}
export async function getTimelineAncestors(id:string,timelineId?:string) {
  const c=await db.conversations.get(id);if(!c)throw Error("会话不存在。");let t=await db.timelines.get(timelineId??c.activeTimelineId??"");const result:MemoryTimeline[]=[],seen=new Set<string>();if((timelineId||c.activeTimelineId)&&!t)throw Error("时间线不存在。");
  while(t){assertOwner(c,t);if(seen.has(t.id))throw Error("时间线祖先循环。");seen.add(t.id);result.push(t);if(!t.parentTimelineId)break;const parent=await db.timelines.get(t.parentTimelineId);if(!parent)throw Error("时间线祖先断链。");t=parent;}return result.reverse();
}
export async function getCompletedTurnCount(id:string,timelineId?:string) {const rows=await resolveTimelinePath(id,timelineId);let pending=false,count=0;for(const m of rows){if(m.role==="user")pending=true;else if(m.role==="assistant"&&pending){count++;pending=false;}}return count;}
export async function getTimelineRevision(id:string,timelineId?:string) {const t=timelineId?await db.timelines.get(timelineId):await getCurrentTimeline(id),c=await db.conversations.get(id);if(!t||!c)throw Error("时间线不存在。");assertOwner(c,t);return {timelineId:t.id,revision:t.revision,headNodeId:t.headNodeId,epoch:t.epoch};}
