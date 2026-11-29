import {test,expect} from '@playwright/test';
import {seedPerformance} from './performanceFixture';
test('旧投影只批量读取有效正文，归档历史不逐条还原',async({page})=>{
 const id=await seedPerformance(page,1000);const result=await page.evaluate(async id=>{
  const {db}=await import('/src/store.ts'),{legacyActiveMessages}=await import('/src/legacyMessagePath.ts');await db.messages.where('conversationId').equals(id).filter(m=>Number(m.id.slice(1))<900).modify({archived:true});
  const original=db.messages.bulkGet.bind(db.messages);let calls=0,keys=0;db.messages.bulkGet=((ids:string[])=>{calls++;keys+=ids.length;return original(ids);}) as any;
  try{const rows=await legacyActiveMessages(id);return {calls,keys,rows:rows.map(m=>m.id),stored:await db.messages.where('conversationId').equals(id).count()};}finally{db.messages.bulkGet=original;}
 },id);expect(result.calls).toBe(1);expect(result.keys).toBe(100);expect(result.rows).toHaveLength(100);expect(result.rows[0]).toBe('m900');expect(result.rows[99]).toBe('m999');expect(result.stored).toBe(1000);
});
