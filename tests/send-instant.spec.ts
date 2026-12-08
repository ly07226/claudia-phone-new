import {test,expect} from '@playwright/test';
import {seedPerformance} from './performanceFixture';
// Reproduce: the user's own bubble must appear right after tapping send,
// without waiting for the save transaction (projection commit) and the
// history refresh. The API route is held forever, so the bubble timing is
// purely about the local save path, not about the model reply.
async function setupSend(page:any,id:string){
 await page.evaluate(async id=>{
  const {db}=await import('/src/store.ts');
  // Default path: continuousSend off, so send goes through
  // startGenerationTask -> generate() -> transaction -> onSaved -> refresh.
  await db.conversations.update(id,{chatSettings:{}});
  await db.apiConfigs.put({id:'send-api',name:'mock',provider:'openai-compatible',baseUrl:'https://send-reply.test/v1',model:'fixture',enabled:true,isDefault:true,temperature:.7,maxTokens:100,createdAt:1,updatedAt:1});
  await db.apiCredentials.put({configId:'send-api',apiKey:'synthetic-only'});
 },id);
 await page.route('https://send-reply.test/**',async ()=>{await new Promise(()=>{});});
 await page.getByRole('button',{name:'聊天',exact:true}).click();
 await page.locator('.chat-list-row').filter({hasText:'性能角色'}).click();
}
for(const count of [1000,5000])test(`发送后自己的气泡立刻出现 ${count}`,async({page},info)=>{
 test.setTimeout(180000);
 const id=await seedPerformance(page,count);
 await setupSend(page,id);
 await expect(page.locator('.chat-bubble').last()).toHaveAttribute('data-message-id','m'+(count-1));
 const input=page.getByLabel('聊天消息',{exact:true}),text='立刻出现的气泡测试 '+count;
 await input.fill(text);
 const started=Date.now();
 await page.getByRole('button',{name:'发送',exact:true}).click();
 await expect(page.locator('.chat-bubble').last()).toContainText(text,{timeout:30000});
 const bubbleMs=Date.now()-started;
 await expect(page.getByLabel('聊天消息',{exact:true})).toHaveValue('');
 // The optimistic bubble must not duplicate the saved message.
 await expect.poll(async()=>page.evaluate(async args=>{
  const {db}=await import('/src/store.ts');
  return db.messages.where('conversationId').equals(args.id).filter(m=>m.content===args.text).count();
 },{id,text}),{timeout:30000}).toBe(1);
 await expect(page.locator('.chat-bubble',{hasText:text})).toHaveCount(1);
 console.log('SEND_BUBBLE_MS',JSON.stringify({count,bubbleMs}));
 await info.attach('send-bubble',{body:JSON.stringify({count,bubbleMs}),contentType:'application/json'});
 expect(bubbleMs).toBeLessThan(3000);
});
test(`发送时总结在跑气泡也立刻出现`,async({page},info)=>{
 test.setTimeout(180000);
 const count=1000;
 const id=await seedPerformance(page,count);
 await page.evaluate(async id=>{
  const {db}=await import('/src/store.ts');
  await db.conversations.update(id,{memorySummary:{version:1,revision:0,enabled:false,interval:1,receipts:[]}});
  const original=db.transaction.bind(db);
  (db as any).transaction=(mode:any,...args:any[])=>{
   if(mode==='r'&&Array.isArray(args[0])&&args[0].some((t:any)=>t.name==='pathNodes')&&args[0].some((t:any)=>t.name==='characters'))(window as any).__summaryReadStarted=true;
   return (original as any)(mode,...args);
  };
 },id);
 await setupSend(page,id);
 await expect(page.locator('.chat-bubble').last()).toHaveAttribute('data-message-id','m'+(count-1));
 // Start a real summary the way the production scheduler does, then send
 // while its snapshot is still working.
 await page.evaluate(async id=>{
  const scope=await(await import('/src/memoryStore.ts')).getMemoryScope(id);
  (window as any).__summaryReadStarted=false;
  (window as any).__summaryTask=(await import('/src/memorySummary.ts')).runMemorySummary(scope,true,()=>true).catch((e:Error)=>{(window as any).__summaryError=e.name;});
 },id);
 await page.waitForFunction(()=>(window as any).__summaryReadStarted);
 const input=page.getByLabel('聊天消息',{exact:true}),text='总结进行中发送测试';
 await input.fill(text);
 const started=Date.now();
 await page.getByRole('button',{name:'发送',exact:true}).click();
 await expect(page.locator('.chat-bubble').last()).toContainText(text,{timeout:30000});
 const bubbleMs=Date.now()-started;
 await expect(page.locator('.chat-bubble',{hasText:text})).toHaveCount(1);
 console.log('SEND_BUBBLE_MS',JSON.stringify({count:'summary-'+count,bubbleMs}));
 await info.attach('send-bubble-summary',{body:JSON.stringify({count,bubbleMs}),contentType:'application/json'});
 expect(bubbleMs).toBeLessThan(3000);
});
test(`请求失败时气泡保留且只有一份`,async({page},info)=>{
 test.setTimeout(180000);
 const count=100;
 const id=await seedPerformance(page,count);
 await page.evaluate(async id=>{
  const {db}=await import('/src/store.ts');
  await db.conversations.update(id,{chatSettings:{}});
  await db.apiConfigs.put({id:'send-api',name:'mock',provider:'openai-compatible',baseUrl:'https://send-reply.test/v1',model:'fixture',enabled:true,isDefault:true,temperature:.7,maxTokens:100,createdAt:1,updatedAt:1});
  await db.apiCredentials.put({configId:'send-api',apiKey:'synthetic-only'});
 },id);
 await page.route('https://send-reply.test/**',async route=>{await route.fulfill({status:500,body:'boom'});});
 await page.getByRole('button',{name:'聊天',exact:true}).click();
 await page.locator('.chat-list-row').filter({hasText:'性能角色'}).click();
 await expect(page.locator('.chat-bubble').last()).toHaveAttribute('data-message-id','m'+(count-1));
 const input=page.getByLabel('聊天消息',{exact:true}),text='发送失败恢复测试';
 await input.fill(text);
 await page.getByRole('button',{name:'发送',exact:true}).click();
 // Bubble appears immediately even though the request will fail.
 await expect(page.locator('.chat-bubble').last()).toContainText(text,{timeout:30000});
 // The message was saved before the request, so the bubble stays exactly
 // once and the draft is not restored; only the reply failed.
 await expect(page.locator('.chat-bubble',{hasText:text})).toHaveCount(1);
 await expect(page.getByLabel('聊天消息',{exact:true})).toHaveValue('');
 const saved=await page.evaluate(async args=>{
  const {db}=await import('/src/store.ts');
  return db.messages.where('conversationId').equals(args.id).filter(m=>m.content===args.text).count();
 },{id,text});
 expect(saved).toBe(1);
});
