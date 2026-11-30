import {test,expect} from '@playwright/test';
import {seedPerformance} from './performanceFixture';
test('大正文追加仅保留元数据证明，旧正文修改和失败事务必须使证明失效',async({page})=>{
 test.setTimeout(120000);const id=await seedPerformance(page,80);const result=await page.evaluate(async id=>{
  const {db}=await import('/src/store.ts'),{queueUserMessage}=await import('/src/chatService.ts'),{messageFingerprint}=await import('/src/timelines.ts'),cache=await import('/src/timelineReadCache.ts');
  const messages=await db.messages.where('conversationId').equals(id).sortBy('createdAt');let chars=0;
  for(let start=0;start<messages.length;start+=8){const batch=messages.slice(start,start+8).map(m=>({...m,content:m.id+' 仅供大正文证明测试。'.repeat(12000)}));chars+=batch.reduce((sum,m)=>sum+m.content.length,0);const hashes=await Promise.all(batch.map(messageFingerprint));await db.transaction('rw',db.messages,db.pathNodes,async()=>{await db.messages.bulkPut(batch);const nodes=await db.pathNodes.bulkGet(batch.map((_,n)=>'n'+(start+n)));await db.pathNodes.bulkPut(nodes.map((node,n)=>({...node!,message:batch[n],fingerprint:hashes[n]})));});}
  await queueUserMessage(id,'建立完整投影证明');const bodyCached=!!cache.cachedTimelinePrefix(id),proof=cache.cachedTimelineProjection(id),bodyInProof=!!proof&&'nodes' in proof;
  const original=db.pathNodes.bulkGet.bind(db.pathNodes);let rows=0;db.pathNodes.bulkGet=((keys:any[])=>{rows+=keys.length;return original(keys);}) as any;
  try{
   await queueUserMessage(id,'第一条快速追加');const warm=rows;rows=0;
   try{await db.transaction('rw',db.messages,async()=>{await db.messages.update('m0',{content:'不应提交的修改'});throw Error('synthetic rollback');});}catch{}
   await queueUserMessage(id,'回滚后安全重建');const rollback=rows;rows=0;
   await db.messages.update('m0',{content:'外部同步的正确新原文'});await queueUserMessage(id,'外部修改后安全重建');const edit=rows;
   const path=await(await import('/src/messagePath.ts')).activeMessages(id);return {chars,bodyCached,bodyInProof,proof:!!proof,warm,rollback,edit,first:path[0].content,last:path.at(-1)?.content,count:await db.messages.count()};
  }finally{db.pathNodes.bulkGet=original;}
 },id);expect(result.chars).toBeGreaterThan(8*1024*1024);expect(result.bodyCached).toBe(false);expect(result.proof).toBe(true);expect(result.bodyInProof).toBe(false);expect(result.warm).toBe(0);expect(result.rollback).toBeGreaterThan(0);expect(result.edit).toBeGreaterThan(0);expect(result.first).toBe('外部同步的正确新原文');expect(result.last).toBe('外部修改后安全重建');expect(result.count).toBe(84);
});
