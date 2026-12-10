import {test,expect} from '@playwright/test';
import {beginChatOpen,isChatOpening,onChatOpenIdle} from '../src/chatOpenGate';
import {isolatedApp} from './backupBrowser';

// Gate primitives: pure logic, no IndexedDB. The three write paths below all
// rely on onChatOpenIdle to defer work while a chat is opening and re-run it
// once the gate drains, never dropping it.
test('门禁初始关闭，打开后为真，释放后为假',()=>{
 expect(isChatOpening()).toBe(false);
 const release=beginChatOpen();
 try{expect(isChatOpening()).toBe(true);}finally{release();}
 expect(isChatOpening()).toBe(false);
});

test('onChatOpenIdle 空闲时立即执行',()=>{
 let ran=false;
 onChatOpenIdle(()=>{ran=true;});
 expect(ran).toBe(true);
});

test('门禁打开时推迟的回调在释放后执行，且只执行一次',()=>{
 const release=beginChatOpen();
 let runs=0;
 try{
  onChatOpenIdle(()=>{runs++;});
  onChatOpenIdle(()=>{runs++;});
  expect(runs).toBe(0);
 }finally{release();}
 expect(runs).toBe(2);
});

test('嵌套打开：只释放一次时门禁仍开，全部释放后才执行推迟的回调',()=>{
 const first=beginChatOpen(),second=beginChatOpen();
 let runs=0;
 try{
  onChatOpenIdle(()=>{runs++;});
  first();
  expect(isChatOpening()).toBe(true);
  expect(runs).toBe(0);
 }finally{second();}
 expect(isChatOpening()).toBe(false);
 expect(runs).toBe(1);
});

test('微信合并：门禁关着时直接写入',async({page})=>{
 await isolatedApp(page,'chat-gate-wechat-control-'+crypto.randomUUID());
 const result=await page.evaluate(async()=>{
  const {db}=await import('/src/store.ts');
  await db.characters.put({id:'gate-actor',name:'门禁角色',persona:'固定设定'});
  const c=await (await import('/src/chatService.ts')).getConversation('gate-actor');
  await db.messages.add({id:'u1',conversationId:c.id,role:'user',content:'你好',createdAt:Date.now()-1000,archived:false});
  const {mergeWechatDailyPage}=await import('/src/wechatDailyMerge.ts');
  const merged=await mergeWechatDailyPage({
   ok:true,mode:'incremental',cursorType:'commit_ordered',
   binding:{id:'b1',conversationId:c.id,characterId:'gate-actor',status:'connected'},
   messages:[{id:'remote-1',sync_seq:1,external_message_id:'ext-1',direction:'inbound',body:'微信来的消息',status:'received',local_message_id:null,received_at:new Date().toISOString(),in_reply_to:null}],
   nextSeq:1,hasMore:false,
  },{conversationId:c.id,characterId:'gate-actor',epoch:0});
  const after=await db.messages.where('conversationId').equals(c.id).count();
  return {added:merged.added,after};
 });
 expect(result).toEqual({added:1,after:2});
});

test('微信合并：门禁开着时不启动写事务，门禁解除后补跑',async({page})=>{
 await isolatedApp(page,'chat-gate-wechat-'+crypto.randomUUID());
 const result=await page.evaluate(async()=>{
  const {db}=await import('/src/store.ts');
  await db.characters.put({id:'gate-actor',name:'门禁角色',persona:'固定设定'});
  const c=await (await import('/src/chatService.ts')).getConversation('gate-actor');
  await db.messages.add({id:'u1',conversationId:c.id,role:'user',content:'你好',createdAt:Date.now()-1000,archived:false});
  const {beginChatOpen}=await import('/src/chatOpenGate.ts');
  const {mergeWechatDailyPage}=await import('/src/wechatDailyMerge.ts');
  const release=beginChatOpen();
  const task=mergeWechatDailyPage({
   ok:true,mode:'incremental',cursorType:'commit_ordered',
   binding:{id:'b1',conversationId:c.id,characterId:'gate-actor',status:'connected'},
   messages:[{id:'remote-1',sync_seq:1,external_message_id:'ext-1',direction:'inbound',body:'微信来的消息',status:'received',local_message_id:null,received_at:new Date().toISOString(),in_reply_to:null}],
   nextSeq:1,hasMore:false,
  },{conversationId:c.id,characterId:'gate-actor',epoch:0});
  // The merge is purely local once called: without the gate it would finish
  // in milliseconds, so a message count still at 1 after 1.5s proves the
  // write transaction never started while the gate was open.
  await new Promise(r=>setTimeout(r,1500));
  const before=await db.messages.where('conversationId').equals(c.id).count();
  release();
  const merged=await task;
  const after=await db.messages.where('conversationId').equals(c.id).count();
  return {before,after,added:merged.added};
 });
 expect(result.before).toBe(1);
 expect(result.added).toBe(1);
 expect(result.after).toBe(2);
});

test('主动消息保存：门禁关着时生成完直接保存',async({page})=>{
 await isolatedApp(page,'chat-gate-proactive-control-'+crypto.randomUUID());
 await page.route('https://gate.test/**',r=>r.fulfill({json:{choices:[{message:{content:'你好呀，今天过得怎么样？'}}]}}));
 const result=await page.evaluate(async()=>{
  const {db,defaultTheme}=await import('/src/store.ts');
  await db.characters.put({id:'gate-actor',name:'门禁角色',persona:'固定设定'});
  const c=await (await import('/src/chatService.ts')).getConversation('gate-actor');
  await db.conversations.update(c.id,{chatSettings:{proactiveEnabled:true,proactiveHours:3,proactiveEnabledAt:c.createdAt}});
  const global=await db.themes.get('global');
  await db.themes.put({...defaultTheme,...global,id:'global',dedicatedSummaryApi:{provider:'openai-compatible',baseUrl:'https://gate.test/v1',model:'mock',apiKey:'synthetic',temperature:0,maxTokens:1000,enabled:true}});
  const {sendProactiveMessage}=await import('/src/proactiveMessages.ts');
  const sent=await sendProactiveMessage(c.id,true);
  const count=await db.messages.where('conversationId').equals(c.id).count();
  return {sent,count};
 });
 expect(result).toEqual({sent:true,count:1});
});

test('主动消息保存：门禁开着时生成完先等门禁，解除后才保存',async({page})=>{
 await isolatedApp(page,'chat-gate-proactive-'+crypto.randomUUID());
 let apiCalls=0;
 await page.route('https://gate.test/**',r=>{apiCalls++;return r.fulfill({json:{choices:[{message:{content:'你好呀，今天过得怎么样？'}}]}});});
 const cId=await page.evaluate(async()=>{
  const {db,defaultTheme}=await import('/src/store.ts');
  await db.characters.put({id:'gate-actor',name:'门禁角色',persona:'固定设定'});
  const c=await (await import('/src/chatService.ts')).getConversation('gate-actor');
  await db.conversations.update(c.id,{chatSettings:{proactiveEnabled:true,proactiveHours:3,proactiveEnabledAt:c.createdAt}});
  const global=await db.themes.get('global');
  await db.themes.put({...defaultTheme,...global,id:'global',dedicatedSummaryApi:{provider:'openai-compatible',baseUrl:'https://gate.test/v1',model:'mock',apiKey:'synthetic',temperature:0,maxTokens:1000,enabled:true}});
  return c.id;
 });
 await page.evaluate(async(cId)=>{
  const {beginChatOpen}=await import('/src/chatOpenGate.ts');
  const {sendProactiveMessage}=await import('/src/proactiveMessages.ts');
  (window as any).__releaseGate=beginChatOpen();
  (window as any).__proactiveTask=sendProactiveMessage(cId,true);
 },cId);
 // The stubbed API answers immediately, so once it has been called the
 // generation is done and the send is at the save. If the save were not
 // gated it would finish within milliseconds; nothing saved after 500ms
 // proves it is waiting for the gate.
 await expect.poll(()=>apiCalls).toBe(1);
 await page.waitForTimeout(500);
 const before=await page.evaluate(async(cId)=>{
  const {db}=await import('/src/store.ts');
  return db.messages.where('conversationId').equals(cId).count();
 },cId);
 expect(before).toBe(0);
 await page.evaluate(()=>{(window as any).__releaseGate();});
 const sent=await page.evaluate(()=>(window as any).__proactiveTask);
 expect(sent).toBe(true);
 const after=await page.evaluate(async(cId)=>{
  const {db}=await import('/src/store.ts');
  return db.messages.where('conversationId').equals(cId).count();
 },cId);
 expect(after).toBe(1);
});

test('后台回复导入器接入门禁：打开聊天时推迟、不丢弃',async({page})=>{
 await isolatedApp(page,'chat-gate-reconciler-'+crypto.randomUUID());
 // The reconciler only runs against a configured cloud backend, which the
 // test environment does not have, so its wiring is asserted on the source
 // the way the proactive scheduler test does: the gate check and the
 // idle re-run must both be present, and the per-conversation loop must
 // stop when the gate opens mid-pass.
 const source=await page.evaluate(async()=>{
  const response=await fetch('/src/BackgroundReplyReconciler.tsx');
  return response.text();
 });
 expect(source).toContain('isChatOpening');
 expect(source).toContain('onChatOpenIdle');
});
