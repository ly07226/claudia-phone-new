import {test,expect} from '@playwright/test';
import {seedPerformance} from './performanceFixture';
for(const count of [1000,5000,10000])test(`实际总结准备与旧聊天打开并发 ${count}`,async({page},info)=>{
 test.setTimeout(180000);let externalCalls=0;await page.route('https://**',route=>{externalCalls++;return route.abort();});const id=await seedPerformance(page,count);
 await page.evaluate(async id=>{const {db}=await import('/src/store.ts'),{messageFingerprint}=await import('/src/timelines.ts');for(let start=0;start<10000;start+=128){const slice=await db.messages.where('conversationId').equals(id).offset(start).limit(128).toArray();if(!slice.length)break;for(const m of slice)m.content+='真实结构的长历史消息，仅供性能测试。'.repeat(50);const nodes=await db.pathNodes.bulkGet(slice.map(m=>'n'+m.id.slice(1)));const hashes=await Promise.all(slice.map(messageFingerprint));await db.transaction('rw',[db.messages,db.pathNodes],async()=>{await db.messages.bulkPut(slice);await db.pathNodes.bulkPut(nodes.map((n,i)=>({...n!,message:slice[i],fingerprint:hashes[i]})));});}await db.conversations.update(id,{memorySummary:{version:1,revision:0,enabled:false,interval:1,receipts:[]}});const original=db.transaction.bind(db);(db as any).transaction=(mode:any,...args:any[])=>{if(mode==='r'&&Array.isArray(args[0])&&args[0].some((t:any)=>t.name==='pathNodes')&&args[0].some((t:any)=>t.name==='characters'))(window as any).__summaryReadStarted=true;return (original as any)(mode,...args);};},id);
 await page.getByRole('button',{name:'聊天',exact:true}).click();await expect(page.locator('.chat-list-row')).toHaveCount(1);
 await page.evaluate(async id=>{const scope=await(await import('/src/memoryStore.ts')).getMemoryScope(id);(window as any).__summaryReadStarted=false;
  // Start the summary the way the production scheduler does: its alive
  // callback goes false while a chat is opening, so an in-flight run stops
  // at its next preflight instead of fighting the history read.
  const {isChatOpening}=await import('/src/chatOpenGate.ts');
  (window as any).__summaryTask=(await import('/src/memorySummary.ts')).runMemorySummary(scope,true,()=>!isChatOpening()).catch((e:Error)=>{(window as any).__summaryError=e.name;});},id);
 await page.waitForFunction(()=>(window as any).__summaryReadStarted);const started=Date.now();await page.locator('.chat-list-row').click();await expect(page.locator('.chat-bubble').last()).toHaveAttribute('data-message-id','m'+(count-1));const openMs=Date.now()-started;
 await page.evaluate(()=>(window as any).__summaryTask);
 const result=await page.evaluate(async id=>{const {db}=await import('/src/store.ts');return {messages:await db.messages.where('conversationId').equals(id).count(),error:(window as any).__summaryError??null};},id);
 console.log('OPENING_CONTENTION',JSON.stringify({count,openMs,...result}));await info.attach('actual-summary-opening',{body:JSON.stringify({count,openMs,...result}),contentType:'application/json'});expect(result.messages).toBe(count);expect(externalCalls).toBe(0);
});
