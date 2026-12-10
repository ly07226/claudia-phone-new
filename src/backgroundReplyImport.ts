import {publishSavedChatMessage} from './chatMessageEvents';
import {isChatOpening,onChatOpenIdle} from './chatOpenGate';
import {db} from './store';
import {activeMessages} from './messagePath';
import {planTimelineProjection,applyTimelineProjection,isTimelinePlanChanged,timelineTables} from './timelines';
import {fetchBackgroundSnapshot} from './backgroundReplySync';
import type {Message,MessageVariant} from './chatTypes';

/** Only imports a completed reply whose originating user message is still the
 * active path's unanswered tail. The heavy reads and the projection math run
 * outside any write transaction, so a chat opened mid-import never waits on
 * them; only the final message write and projection apply share one short
 * write transaction, which re-validates the path before writing. A plan
 * that moved is retried once from a fresh plan, then the reply is skipped
 * for the next poll instead of failing the whole batch. */
export async function importBackgroundReplies(conversationId:string,loadSnapshot=fetchBackgroundSnapshot):Promise<{imported:number;skipped:number}>{
 const snapshot=await loadSnapshot(conversationId);
 if(!snapshot)return {imported:0,skipped:0};
 const jobs=new Map(snapshot.jobs.map(job=>[job.id,job]));
 let imported=0,skipped=0;
 for(const reply of snapshot.replies){
  const job=jobs.get(reply.job_id);
  if(!job||job.kind!=='reply'||!['completed','notified'].includes(job.status)||
     job.conversation_id!==conversationId||reply.conversation_id!==conversationId||
     typeof reply.message_id!=='string'||!/^[a-zA-Z0-9:_-]{1,128}$/.test(reply.message_id)||
     typeof job.client_message_id!=='string'||typeof job.timeline_id!=='string'||
     !Number.isSafeInteger(job.timeline_epoch)||job.timeline_epoch<0||
     typeof reply.body!=='string'||!reply.body.trim()||reply.body.length>200000){
   skipped++;continue;
  }
  // The snapshot fetch above can outlast the tap that opens a chat. Never
  // start the import while the history read is running: wait for the gate
  // to drain, then import. Deferred, not dropped — the reply is re-validated
  // before the short write transaction, so a conversation that moved on is
  // rejected, not clobbered.
  if(isChatOpening())await new Promise<void>(resolve=>onChatOpenIdle(resolve));
  const inserted=await importOneReply(conversationId,job,reply);
  if(inserted){imported++;const [c,m]=await Promise.all([db.conversations.get(conversationId),db.messages.get(reply.message_id)]);if(c&&m)publishSavedChatMessage(c,m);}else skipped++;
 }
 return {imported,skipped};
}

type ReplyJob={timeline_id:string;timeline_epoch:number;client_message_id:string};
type ReplyRow={message_id:string;created_at:string;body:string};

async function importOneReply(conversationId:string,job:ReplyJob,reply:ReplyRow):Promise<boolean>{
 const created=Date.parse(reply.created_at);
 if(!Number.isFinite(created))return false;
 const message:Message={id:reply.message_id,conversationId,role:'assistant' as const,
  content:reply.body,createdAt:created,archived:false};
 const variantId=crypto.randomUUID();
 const variant:MessageVariant={id:variantId,conversationId,messageId:message.id,
  content:message.content,source:'generated',createdAt:created};
 const withVariant:Message={...message,activeVariantId:variantId};
 for(let attempt=0;attempt<2;attempt++){
  // Read the path and compute the projection without holding the write
  // lock. Everything below is re-validated inside the short transaction.
  const conversation=await db.conversations.get(conversationId);
  if(!conversation||conversation.activeTimelineId!==job.timeline_id||
     (conversation.timelineEpoch??0)!==job.timeline_epoch)return false;
  if(await db.messages.get(reply.message_id)||await db.messageVariants.get(reply.message_id))return false;
  const path=await activeMessages(conversationId);
  const tail=path.at(-1);
  if(!tail||tail.role!=='user'||tail.id!==job.client_message_id)return false;
  // Do not import while a local generation owns this conversation.
  if(conversation.sendingToken&&(!conversation.sendingUntil||conversation.sendingUntil>Date.now()))return false;
  let plan=await planTimelineProjection(conversationId,'append',{pending:[withVariant],pendingVariants:new Map([[variantId,variant]])});
  try{
   return await db.transaction('rw',timelineTables(),async()=>{
    const c=await db.conversations.get(conversationId);
    if(!c||c.activeTimelineId!==job.timeline_id||
       (c.timelineEpoch??0)!==job.timeline_epoch)return false;
    const t=c.activeTimelineId?await db.timelines.get(c.activeTimelineId):undefined;
    if(!t||t.id!==job.timeline_id)return false;
    if(await db.messages.get(reply.message_id)||await db.messageVariants.get(reply.message_id))return false;
    // The tail is the timeline head: one point read, not a full path walk.
    const head=t.headNodeId?await db.pathNodes.get(t.headNodeId):undefined;
    if(!head||head.messageId!==job.client_message_id||head.role!=='user')return false;
    if(c.sendingToken&&(!c.sendingUntil||c.sendingUntil>Date.now()))return false;
    await db.messageVariants.add(variant);
    await db.messages.add(withVariant);
    await applyTimelineProjection(plan);
    await db.conversations.update(conversationId,{updatedAt:Date.now()});
    return true;
   });
  }catch(error){if(isTimelinePlanChanged(error)&&attempt===0)continue;throw error;}
 }
 return false;
}
