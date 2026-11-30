import {readStoredSnapshotTail} from './canonicalChatBodies';
import {db} from './store';
import {messageFingerprint,timelineSpace} from './timelines';
import type {ConversationSnapshot,Message} from './chatTypes';
/** Expanding one snapshot reads at most 30 bodies, never all saved histories. */
export async function readSnapshotPreview(snapshot:ConversationSnapshot):Promise<Message[]>{
 if(!snapshot.references)return snapshot.messages.slice(-30);
 const ref=snapshot.references;
 if(![2,3].includes(ref.storageVersion)||!snapshot.timelineId||ref.timelineId!==snapshot.timelineId||ref.headNodeId!==snapshot.headNodeId||ref.timelineEpoch!==snapshot.timelineEpoch)throw Error('快照引用无效。');
 return db.transaction('r',[db.conversations,db.timelines,db.pathNodes],async()=>{
  const c=await db.conversations.get(snapshot.conversationId),t=await db.timelines.get(snapshot.timelineId!);
  if(!c||!t||t.conversationId!==c.id||t.characterId!==c.characterId||t.worldId!==c.worldId||t.spaceId!==timelineSpace(c)||t.epoch!==snapshot.timelineEpoch)throw Error('快照不属于此会话。');
  const rows:Message[]=[],seen=new Set<string>();let id=snapshot.headNodeId;
  while(id&&rows.length<30){
   if(seen.has(id))throw Error('快照路径有环。');seen.add(id);
   const node=await db.pathNodes.get(id);
   if(!node||node.conversationId!==c.id||node.messageId!==node.message.id||node.message.conversationId!==c.id||ref.storageVersion===2&&node.messageId!==ref.messageIds[ref.messageIds.length-1-rows.length]||node.fingerprint!==await messageFingerprint(node.message))throw Error('快照来源已失效。');
   rows.push({...node.message,archived:false});id=node.parentNodeId;
  }
  return rows.reverse();
 });
}


export interface SnapshotHeader {id:string;conversationId:string;reason:ConversationSnapshot['reason'];createdAt:number;storageVersion?:2|3;messageCount:number}
/** Stream headers without materializing every legacy snapshot's full history. */
export async function readSnapshotHeaders(conversationId:string):Promise<SnapshotHeader[]>{
 await db.open();return new Promise((resolve,reject)=>{
  const tx=db.backendDB().transaction('conversationSnapshots','readonly'),rows:SnapshotHeader[]=[];
  tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error??Error('无法读取快照。'));tx.oncomplete=()=>resolve(rows.sort((a,b)=>b.createdAt-a.createdAt));
  const request=tx.objectStore('conversationSnapshots').index('conversationId').openCursor(IDBKeyRange.only(conversationId));
  request.onerror=()=>tx.abort();request.onsuccess=()=>{const cursor=request.result;if(!cursor)return;const s=cursor.value;if(s.conversationId!==conversationId){tx.abort();return;}const version=s.references?.storageVersion;rows.push({id:s.id,conversationId:s.conversationId,reason:s.reason,createdAt:s.createdAt,...(version===2||version===3?{storageVersion:version}:{}),messageCount:version===2?(s.references.messageIds?.length??0):(s.messages?.length??0)});cursor.continue();};
 });
}
export async function readSnapshotHeaderPreview(header:SnapshotHeader):Promise<Message[]>{
 const payload=await readStoredSnapshotTail(db,header.id,header.conversationId,30);
 return payload.reference?readSnapshotPreview(payload.reference as ConversationSnapshot):payload.rows as Message[];
}
