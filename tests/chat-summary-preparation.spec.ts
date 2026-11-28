import {test,expect} from '@playwright/test';
import {seedPerformance} from './performanceFixture';
for(const change of ['append','edit','manual-memory','settings'] as const)test(`总结只读准备提交栅栏 ${change}`,async({page})=>{
 const id=await seedPerformance(page,40);let externalCalls=0;await page.route('https://**',route=>{externalCalls++;return route.abort();});
 const result=await page.evaluate(async({id,change})=>{
  const {db}=await import('/src/store.ts'),memory=await import('/src/memoryStore.ts'),{runMemorySummary,saveSummarySettings}=await import('/src/memorySummary.ts');const scope=await memory.getMemoryScope(id);await saveSummarySettings(scope,false,20);
  const original=db.transaction.bind(db);let armed=true,changed=false;
  (db as any).transaction=(mode:any,...args:any[])=>{
   if(armed&&mode==='rw'&&Array.isArray(args[0])&&args[0].some((t:any)=>t.name==='characters')&&args[0].some((t:any)=>t.name==='pathNodes')){
    armed=false;return (async()=>{
     if(change==='append')await(await import('/src/chatService.ts')).queueUserMessage(id,'准备期间的新消息');
     if(change==='edit')await(await import('/src/messageOperations.ts')).editMessage(id,'m0','准备期间编辑旧消息',true);
     if(change==='manual-memory')await memory.createMemory(scope,{kind:'core',source:'manual',content:'准备期间手动确认的事实'});
     if(change==='settings')await saveSummarySettings(scope,false,100);
     changed=true;return (original as any)(mode,...args);
    })();
   }
   return (original as any)(mode,...args);
  };
  let failure='';try{await runMemorySummary(scope,true);}catch(error){failure=(error as Error).message;}finally{(db as any).transaction=original;}
  const c=(await db.conversations.get(id))!;return {changed,failure,receipts:c.memorySummary?.receipts.length,job:c.memorySummary?.job??null,interval:c.memorySummary?.interval,messages:await db.messages.where('conversationId').equals(id).count(),memory:(await memory.listMemories(await memory.getMemoryScope(id))).entries.map(e=>e.content)};
 },{id,change});
 expect(result.changed).toBe(true);expect(result.failure).toBe('stale-path');expect(result.receipts).toBe(0);expect(result.job).toBeNull();expect(externalCalls).toBe(0);
 if(change==='append')expect(result.messages).toBe(41);
 if(change==='manual-memory')expect(result.memory).toContain('准备期间手动确认的事实');
 if(change==='settings')expect(result.interval).toBe(100);
});
