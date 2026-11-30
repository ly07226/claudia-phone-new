import {test,expect} from '@playwright/test';
import {seedPerformance} from './performanceFixture';
test('重新打开数据库后的首次追加不读取旧路径正文',async({page})=>{
 const id=await seedPerformance(page,1000);await page.reload();await expect(page.locator('.desktop')).toBeVisible();const result=await page.evaluate(async id=>{
  const {db}=await import('/src/store.ts');
  const get=db.pathNodes.bulkGet.bind(db.pathNodes);let rows=0;db.pathNodes.bulkGet=((keys:any[])=>{rows+=keys.length;return get(keys);}) as any;
  try{await(await import('/src/chatService.ts')).queueUserMessage(id,'冷追加仍保留完整历史');return {rows,count:await db.messages.count(),text:(await db.messages.where('[conversationId+createdAt]').between([id,-Infinity],[id,Infinity]).last())?.content};}finally{db.pathNodes.bulkGet=get;}
 },id);expect(result.rows).toBe(0);expect(result.count).toBe(1001);expect(result.text).toBe('冷追加仍保留完整历史');
});
for(const fault of ['seal','legacy'] as const)test(`冷引用校验拒绝篡改且旧格式可靠回退 ${fault}`,async({page})=>{
 const id=await seedPerformance(page,40);await page.evaluate(async({id,fault})=>{const {db}=await import('/src/store.ts'),{referenceSeal}=await import('/src/messageDigest.ts');await new Promise<void>((resolve,reject)=>{const tx=db.backendDB().transaction('pathNodes','readwrite'),store=tx.objectStore('pathNodes'),r=store.get('n0');r.onsuccess=()=>{const node=r.result;if(fault==='seal')node.fingerprint='f'.repeat(64);else delete node[referenceSeal];store.put(node);};tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);});},{id,fault});await page.reload();await expect(page.locator('.desktop')).toBeVisible();
 const result=await page.evaluate(async id=>{const {db}=await import('/src/store.ts');const old=db.pathNodes.bulkGet.bind(db.pathNodes);let read=0;db.pathNodes.bulkGet=((keys:any[])=>{read+=keys.length;return old(keys);}) as any;try{let error='';try{await(await import('/src/chatService.ts')).queueUserMessage(id,'不能静默掩盖损坏');}catch(e){error=String(e);}return {error,read,count:await db.messages.count()};}finally{db.pathNodes.bulkGet=old;}},id);
 if(fault==='seal'){expect(result.error).not.toBe('');expect(result.count).toBe(40);}else{expect(result.error).toBe('');expect(result.read).toBeGreaterThanOrEqual(40);expect(result.count).toBe(41);}
});
test('不可见工具节点的时间仍是追加基准，不把用户消息插到过去',async({page})=>{
 const id=await seedPerformance(page,20);const result=await page.evaluate(async id=>{
  const {db}=await import('/src/store.ts'),{messageFingerprint,resolveTimelinePath}=await import('/src/timelines.ts'),{queueUserMessage}=await import('/src/chatService.ts');
  const tool={id:'future-tool',conversationId:id,role:'tool' as const,content:'工具元数据',createdAt:Date.now()+100000};await db.transaction('rw',db.messages,db.pathNodes,db.timelines,async()=>{await db.messages.add(tool);await db.pathNodes.add({id:'tool-node',conversationId:id,parentNodeId:'n19',messageId:tool.id,role:'tool',message:tool,fingerprint:await messageFingerprint(tool),createdAt:tool.createdAt});await db.timelines.update('perf-timeline',{headNodeId:'tool-node',revision:21});});
  await queueUserMessage(id,'必须在工具节点之后');const path=await resolveTimelinePath(id);return {ids:path.map(m=>m.id),last:path.at(-1),timeline:(await db.conversations.get(id))?.activeTimelineId,toolTime:tool.createdAt};
 },id);expect(result.ids[20]).toBe('future-tool');expect(result.last?.content).toBe('必须在工具节点之后');expect(result.last!.createdAt).toBeGreaterThan(result.toolTime);expect(result.timeline).toBe('perf-timeline');
});
test('已完成旧正文迁移但缺少引用签章的数据库可恢复升级，原文不变',async({page})=>{
 const id=await seedPerformance(page,40);const result=await page.evaluate(async id=>{
  const {db}=await import('/src/store.ts'),{migrateCanonicalChatBodies}=await import('/src/canonicalChatBodies.ts');
  await new Promise<void>((resolve,reject)=>{const tx=db.backendDB().transaction(['pathNodes','chatBodies'],'readwrite'),store=tx.objectStore('pathNodes'),r=store.openCursor();r.onsuccess=()=>{const c=r.result;if(c){const node=c.value;delete node.__claudia_reference_seal_v1;c.update(node);c.continue();}};tx.objectStore('chatBodies').put({id:':canonical-chat-body-migration-v1',table:5,done:true,converted:40});tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);});
  const migration=await migrateCanonicalChatBodies(db,{batches:30});const marker=await db.table('chatBodies').get(':canonical-chat-body-migration-v1');
  const seals=await new Promise<boolean>((resolve,reject)=>{const tx=db.backendDB().transaction('pathNodes','readonly'),r=tx.objectStore('pathNodes').getAll();r.onsuccess=()=>resolve(r.result.every(n=>typeof n.__claudia_reference_seal_v1==='string'));r.onerror=()=>reject(r.error);});
  return {migration,marker,seals,count:await db.messages.count(),messages:(await(await import('/src/messagePath.ts')).activeMessages(id)).map(m=>m.content)};
 },id);expect(result.migration.state).toBe('complete');expect(result.marker.seals).toBe(1);expect(result.seals).toBe(true);expect(result.count).toBe(40);expect(result.messages).toHaveLength(40);expect(result.messages).toEqual(Array.from({length:40},(_,i)=>i%2?'（抬起头）\n你好。\n！':'消息 '+i));
});
test('冷引用元数据有效但旧正文缺失时拒绝保存，不把损坏路径推进',async({page})=>{
 const id=await seedPerformance(page,40);const result=await page.evaluate(async id=>{const {db}=await import('/src/store.ts');await new Promise<void>((resolve,reject)=>{const tx=db.backendDB().transaction(['messages','chatBodies'],'readwrite'),r=tx.objectStore('messages').get('m0');r.onsuccess=()=>tx.objectStore('chatBodies').delete(r.result.__claudia_body_v1);tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error);});let error='';try{await(await import('/src/chatService.ts')).queueUserMessage(id,'不能掩盖缺失正文');}catch(e){error=String(e);}return {error,count:await db.messages.count()};},id);expect(result.error).not.toBe('');expect(result.count).toBe(40);
});
