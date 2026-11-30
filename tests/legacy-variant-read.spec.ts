import {test,expect} from '@playwright/test';
import {seedPerformance} from './performanceFixture';
for(const fault of ['missing','owner','message'] as const)test(`复用已读取版本仍拒绝非法来源 ${fault}`,async({page})=>{
 const id=await seedPerformance(page,20);const result=await page.evaluate(async({id,fault})=>{
  const {db}=await import('/src/store.ts'),{messageFingerprint}=await import('/src/timelines.ts'),{queueUserMessage}=await import('/src/chatService.ts');
  const node=(await db.pathNodes.get('n19'))!,message={...node.message,activeVariantId:'bad-version'};
  await db.transaction('rw',db.messages,db.messageVariants,db.pathNodes,async()=>{await db.messages.put(message);await db.pathNodes.put({...node,variantId:message.activeVariantId,message,fingerprint:await messageFingerprint(message)});if(fault!=='missing')await db.messageVariants.put({id:'bad-version',conversationId:fault==='owner'?'foreign':id,messageId:fault==='message'?'m0':'m19',content:message.content,source:'generated',createdAt:1});});
  const before=await db.messages.count();let rejected=false;try{await queueUserMessage(id,'必须回滚的追加');}catch{rejected=true;}
  return {rejected,before,after:await db.messages.count(),lost:await db.messages.filter(m=>m.content==='必须回滚的追加').count()};
 },{id,fault});expect(result.rejected).toBe(true);expect(result.after).toBe(result.before);expect(result.lost).toBe(0);
});
test('没有时间线的旧记录仍可使用原读取接口',async({page})=>{
 const id=await seedPerformance(page,20);const result=await page.evaluate(async id=>{
  const {db}=await import('/src/store.ts');await db.conversations.update(id,{activeTimelineId:undefined});await db.timelines.where('conversationId').equals(id).delete();await db.pathNodes.where('conversationId').equals(id).delete();
  const {resolveTimelinePath}=await import('/src/timelines.ts');return {rows:await resolveTimelinePath(id),messages:await db.messages.count()};
 },id);expect(result.rows).toHaveLength(20);expect(result.rows[0].id).toBe('m0');expect(result.rows[19].id).toBe('m19');expect(result.messages).toBe(20);
});
