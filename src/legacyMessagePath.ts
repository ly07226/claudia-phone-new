import Dexie from 'dexie';
import {chatYield} from './chatCooperative';
import { db } from "./store";
import type { Message, MessageVariant } from "./chatTypes";
export async function readLegacyProjection(
  conversationId: string,
  beforeId?: string,
  options?: {shouldStop?: () => boolean},
): Promise<{messages:Message[];variants:Map<string,MessageVariant>}> {
  return db.transaction('r',[db.messages,db.messageVariants],async()=>{
  // Read the indexed projection metadata first. Hydrating a cursor one row at
  // a time serializes every shared-body request and also reads archived text.
  // The same transaction then fetches only active bodies in bounded batches.
  const activeIds=await new Dexie.Promise<string[]>((resolve,reject)=>{
    const request=Dexie.currentTransaction!.idbtrans.objectStore('messages').index('conversationId').openCursor(IDBKeyRange.only(conversationId)),keys:string[]=[];
    request.onerror=()=>reject(request.error);
    request.onsuccess=()=>{const cursor=request.result;if(!cursor){resolve(keys);return;}const row=cursor.value;if(!row.archived){if(typeof cursor.primaryKey!=='string'||row.conversationId!==conversationId){reject(Error('消息来源或会话归属异常。'));return;}keys.push(cursor.primaryKey);}cursor.continue();};
  });
  const selectedRows:Message[]=[];
  // The cancel message must match TIMELINE_PLAN_CANCELLED in timelines.ts;
  // it is kept literal here to avoid a circular import.
  for(let offset=0;offset<activeIds.length;offset+=128){if(options?.shouldStop?.())throw Error('时间线投影计算已取消。');const batch=await db.messages.bulkGet(activeIds.slice(offset,offset+128));for(const row of batch){if(!row||row.archived||row.conversationId!==conversationId)throw Error('消息来源已变化。');selectedRows.push(row);}if(offset+128<activeIds.length)await chatYield();}
  const rows=selectedRows.sort(
    (a, b) =>
      a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  let selected = rows;
  if (beforeId) {
    const index = rows.findIndex((m) => m.id === beforeId);
    if (index < 0) throw Error("目标消息不在当前有效路径。");
    selected = rows.slice(0, index);
  }
  const ids = selected
    .filter((m) => m.role === "assistant" && m.activeVariantId)
    .map((m) => m.activeVariantId!);
  const variants = await db.messageVariants.bulkGet(ids);
  const byId = new Map(
    variants.filter((v): v is MessageVariant => !!v).map((v) => [v.id, v]),
  );
  const messages=selected.map((m) => {
    const v = m.activeVariantId ? byId.get(m.activeVariantId) : undefined;
    return v && v.conversationId === conversationId && v.messageId === m.id
      ? { ...m, content: v.content, userEdited: v.userEdited }
      : m;
  });
  return {messages,variants:byId};
  });
}
/** Public callers retain the original detached message-array interface. */
export async function legacyActiveMessages(conversationId:string,beforeId?:string):Promise<Message[]>{return (await readLegacyProjection(conversationId,beforeId)).messages;}
