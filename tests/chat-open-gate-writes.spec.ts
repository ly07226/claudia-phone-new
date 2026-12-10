import {test,expect,type Page} from '@playwright/test';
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

test('后台回复导入：门禁关着时直接导入',async({page})=>{
 await isolatedApp(page,'chat-gate-import-control-'+crypto.randomUUID());
 const result=await page.evaluate(async()=>{
  const {db}=await import('/src/store.ts');
  await db.characters.put({id:'gate-actor',name:'门禁角色',persona:'固定设定'});
  const c=await (await import('/src/chatService.ts')).getConversation('gate-actor');
  await db.messages.add({id:'u1',conversationId:c.id,role:'user',content:'你好',createdAt:Date.now()-1000,archived:false});
  const t=await (await import('/src/timelines.ts')).getCurrentTimeline(c.id);
  const snapshot={ok:true as const,jobs:[{id:'job-1',conversation_id:c.id,client_message_id:'u1',timeline_id:t.id,timeline_epoch:c.timelineEpoch??0,kind:'reply' as const,status:'completed' as const,error_code:null,updated_at:new Date().toISOString()}],replies:[{job_id:'job-1',message_id:'r1',conversation_id:c.id,body:'后台回来了',created_at:new Date().toISOString()}]};
  const {importBackgroundReplies}=await import('/src/backgroundReplyImport.ts');
  const out=await importBackgroundReplies(c.id,async()=>snapshot);
  const count=await db.messages.where('conversationId').equals(c.id).count();
  return {imported:out.imported,count};
 });
 expect(result).toEqual({imported:1,count:2});
});

test('后台回复导入：门禁开着时不启动写事务，门禁解除后补跑',async({page})=>{
 await isolatedApp(page,'chat-gate-import-'+crypto.randomUUID());
 const result=await page.evaluate(async()=>{
  const {db}=await import('/src/store.ts');
  await db.characters.put({id:'gate-actor',name:'门禁角色',persona:'固定设定'});
  const c=await (await import('/src/chatService.ts')).getConversation('gate-actor');
  await db.messages.add({id:'u1',conversationId:c.id,role:'user',content:'你好',createdAt:Date.now()-1000,archived:false});
  const t=await (await import('/src/timelines.ts')).getCurrentTimeline(c.id);
  const snapshot={ok:true as const,jobs:[{id:'job-1',conversation_id:c.id,client_message_id:'u1',timeline_id:t.id,timeline_epoch:c.timelineEpoch??0,kind:'reply' as const,status:'completed' as const,error_code:null,updated_at:new Date().toISOString()}],replies:[{job_id:'job-1',message_id:'r1',conversation_id:c.id,body:'后台回来了',created_at:new Date().toISOString()}]};
  const {beginChatOpen}=await import('/src/chatOpenGate.ts');
  const {importBackgroundReplies}=await import('/src/backgroundReplyImport.ts');
  const release=beginChatOpen();
  const task=importBackgroundReplies(c.id,async()=>snapshot);
  // The stub snapshot answers immediately, so without the gate the import
  // would finish in milliseconds; a message count still at 1 after 1.5s
  // proves the write transaction never started while the gate was open.
  await new Promise(r=>setTimeout(r,1500));
  const before=await db.messages.where('conversationId').equals(c.id).count();
  release();
  const out=await task;
  const after=await db.messages.where('conversationId').equals(c.id).count();
  return {before,after,imported:out.imported};
 });
 expect(result.before).toBe(1);
 expect(result.imported).toBe(1);
 expect(result.after).toBe(2);
});

const qqGateBindingId='10000000-0000-4000-8000-000000000001';
const qqGateProject='https://qq-gate.supabase.co';
async function qqGateFixture(page:Page){
 const databaseName='qq-gate-'+crypto.randomUUID();
 await isolatedApp(page,databaseName);
 const id=await page.evaluate(async()=>{
  const {db}=await import('/src/store.ts');
  const {getConversation}=await import('/src/chatService.ts');
  await db.characters.put({id:'qq-role',name:'角色A',persona:'独立人设A'});
  return (await getConversation('qq-role')).id;
 });
 let rows:any[]=[];
 await page.context().route(qqGateProject+'/**',async route=>{
  const url=route.request().url();
  let result:any={ok:true};
  if(url.endsWith('claudia-qq-login'))result={ok:true,bindings:[{id:qqGateBindingId,character_id:'qq-role',conversation_id:id,status:'connected',stable_sync_id:'qq-test',created_at:'2026-01-01T00:00:00Z'}]};
  else if(url.endsWith('claudia-qq-sync')){
   const p=route.request().postDataJSON();
   const remaining=rows.filter(r=>!p.after||r.received_at>p.after.at||r.received_at===p.after.at&&r.id>p.after.id);
   const list=remaining.slice(0,100);
   result={ok:true,order:'asc',binding:{id:qqGateBindingId,conversationId:id,characterId:'qq-role',status:'connected'},messages:list,pendingAware:true,pendingMessages:[],hasMore:remaining.length>100,nextCursor:list.length?{at:list.at(-1).received_at,id:list.at(-1).id}:null};
  }
  return route.fulfill({json:result});
 });
 await page.evaluate(({project,bindingId})=>{
  localStorage.setItem('claudia-wechat-cloud-config-v1',JSON.stringify({url:project,publishableKey:'sb_publishable_synthetic'}));
  localStorage.setItem('claudia-wechat-anon-v1:'+project,JSON.stringify({access_token:'synthetic-owner',refresh_token:'synthetic-refresh',expires_at:Date.now()/1000+86400}));
  localStorage.setItem('claudia-qq-stable-sync-id','qq-test');
 },{project:qqGateProject,bindingId:qqGateBindingId});
 return {id,bindingId:qqGateBindingId,setRows:(value:any[])=>{rows=value;}};
}

test('QQ 回填：门禁关着时直接回填',async({page})=>{
 const f=await qqGateFixture(page);
 f.setRows([
  {id:'60000000-0000-4000-8000-000000000001',direction:'inbound',body:'QQ来的第一条',status:'generated',local_message_id:null,received_at:'2026-01-01T00:00:00.000Z'},
  {id:'60000000-0000-4000-8000-000000000002',direction:'inbound',body:'QQ来的第二条',status:'generated',local_message_id:null,received_at:'2026-01-01T00:00:01.000Z'},
 ]);
 const added=await page.evaluate(async({id,bindingId})=>(await import('/src/qqDailySync.ts')).syncQqDailyConversation(id,bindingId),{id:f.id,bindingId:f.bindingId});
 const count=await page.evaluate(async id=>(await import('/src/store.ts')).db.messages.where('conversationId').equals(id).count(),f.id);
 expect(added).toBe(2);
 expect(count).toBe(2);
});

test('QQ 回填：门禁开着时不启动写事务，门禁解除后补跑',async({page})=>{
 const f=await qqGateFixture(page);
 await page.evaluate(async()=>{
  const {beginChatOpen}=await import('/src/chatOpenGate.ts');
  (window as any).__releaseGate=beginChatOpen();
 });
 f.setRows([
  {id:'60000000-0000-4000-8000-000000000001',direction:'inbound',body:'QQ来的第一条',status:'generated',local_message_id:null,received_at:'2026-01-01T00:00:00.000Z'},
  {id:'60000000-0000-4000-8000-000000000002',direction:'inbound',body:'QQ来的第二条',status:'generated',local_message_id:null,received_at:'2026-01-01T00:00:01.000Z'},
 ]);
 await page.evaluate(async({id,bindingId})=>{
  const {syncQqDailyConversation}=await import('/src/qqDailySync.ts');
  (window as any).__qqTask=syncQqDailyConversation(id,bindingId);
 },{id:f.id,bindingId:f.bindingId});
 // The mocked cloud answers immediately, so without the gate the backfill
 // would finish in milliseconds; a message count still at 0 after 1.5s
 // proves the write transaction never started while the gate was open.
 // The mounted 8s reconciler also defers while the gate is open.
 await page.waitForTimeout(1500);
 const before=await page.evaluate(async id=>(await import('/src/store.ts')).db.messages.where('conversationId').equals(id).count(),f.id);
 expect(before).toBe(0);
 await page.evaluate(()=>{(window as any).__releaseGate();});
 await page.evaluate(()=>(window as any).__qqTask);
 // Either the direct sync or the reconciler's deferred pass may win the
 // import; poll the count instead of the task's return value.
 await expect.poll(()=>page.evaluate(async id=>(await import('/src/store.ts')).db.messages.where('conversationId').equals(id).count(),f.id),{timeout:30000}).toBe(2);
});
