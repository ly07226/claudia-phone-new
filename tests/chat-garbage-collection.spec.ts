import {test,expect} from '@playwright/test';
test('废弃路径分批由叶到根回收，保留有效根、正文及可恢复历史',async({page})=>{
 await page.goto('/');const result=await page.evaluate(async()=>{
  const {Dexie}=await import('/tests/canonicalBodyFixture.ts');const c=await import('/src/canonicalChatBodies.ts');const {collectUnreachableChatData:gc}=await import('/src/chatGarbageCollection.ts');
  const d=new Dexie('synthetic-gc-'+crypto.randomUUID());d.version(1).stores({...c.canonicalChatSchemas,conversations:'id',timelines:'id'});c.installCanonicalChatBodies(d);await d.open();
  try{
   const node=(id:string,parent:string,messageId:string)=>({id,conversationId:'a',parentNodeId:parent,messageId,role:'assistant',message:{id:messageId,conversationId:'a',role:'assistant',content:'模拟正文'+messageId}});
   await d.table('conversations').put({id:'a',characterId:'ch',mode:'daily',activeTimelineId:'t'});
   await d.table('timelines').put({id:'t',conversationId:'a',characterId:'ch',spaceId:'daily',headNodeId:'live'});
   await d.table('messages').put({id:'m',conversationId:'a',role:'assistant',content:'原始聊天必须保留'});
   await d.table('pathNodes').bulkPut([node('live','','m'),node('dead-parent','','orphan'),node('dead-child','dead-parent','orphan2'),node('snapshot','','saved')]);
   await d.table('conversationSnapshots').put({id:'s',conversationId:'a',headNodeId:'snapshot',messages:[],variants:[]});
   const first=await gc(d,{limit:1});const ids1=await d.table('pathNodes').toCollection().primaryKeys();const second=await gc(d,{limit:1});
   return {first,second,ids1,ids2:await d.table('pathNodes').toCollection().primaryKeys(),message:(await d.table('messages').get('m')).content,snapshots:await d.table('conversationSnapshots').count()};
  }finally{d.close();await Dexie.delete(d.name);}
 });
 expect(result.first.deletedNodes).toBe(1);expect(result.ids1).not.toContain('dead-child');expect(result.ids1).toContain('dead-parent');expect(result.second.deletedNodes).toBe(1);expect(result.ids2.sort()).toEqual(['live','snapshot']);expect(result.message).toBe('原始聊天必须保留');expect(result.snapshots).toBe(1);
});
test('跨会话损坏的路径拒绝回收，不误删原数据',async({page})=>{
 await page.goto('/');const result=await page.evaluate(async()=>{
  const {Dexie}=await import('/tests/canonicalBodyFixture.ts'),c=await import('/src/canonicalChatBodies.ts'),{collectUnreachableChatData:gc}=await import('/src/chatGarbageCollection.ts');const d=new Dexie('synthetic-invalid-gc-'+crypto.randomUUID());d.version(1).stores({...c.canonicalChatSchemas,conversations:'id',timelines:'id'});c.installCanonicalChatBodies(d);await d.open();
  try{await d.table('conversations').bulkPut([{id:'a',mode:'daily',characterId:'a',activeTimelineId:'t'},{id:'b',mode:'daily',characterId:'b'}]);await d.table('timelines').put({id:'t',conversationId:'a',characterId:'a',spaceId:'daily',headNodeId:'wrong'});await d.table('pathNodes').put({id:'wrong',conversationId:'b',parentNodeId:'',messageId:'m',role:'assistant',message:{id:'m',conversationId:'b',role:'assistant',content:'他人的历史'}});let failed=false;try{await gc(d);}catch{failed=true;}return {failed,nodes:await d.table('pathNodes').count(),body:(await d.table('pathNodes').get('wrong')).message.content};}finally{d.close();await Dexie.delete(d.name);}
 });expect(result.failed).toBe(true);expect(result.nodes).toBe(1);expect(result.body).toBe('他人的历史');
});
