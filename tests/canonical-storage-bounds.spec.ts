import {test,expect} from '@playwright/test';
import {seedPerformance} from './performanceFixture';
test('大型旧内联快照迁移每批只持有一个超预算记录',async({page})=>{
 await page.goto('/');const r=await page.evaluate(async()=>{const f=await import('/tests/canonicalBodyFixture.ts'),name='synthetic-large-inline-'+crypto.randomUUID(),old=new f.Dexie(name);old.version(1).stores(f.base);await old.open();const messages=Array.from({length:4000},(_,i)=>({id:'old-'+i,conversationId:'a',role:'user',content:'仅供旧快照内存测试的原始正文'.repeat(8),createdAt:i}));await old.table('conversationSnapshots').bulkPut([{id:'s1',conversationId:'a',messages,variants:[]},{id:'s2',conversationId:'a',messages,variants:[]}]);old.close();const d=await f.fresh(name);try{await f.migrateCanonicalChatBodies(d,{batches:4});const first=await f.migrateCanonicalChatBodies(d,{batches:1});const second=await f.migrateCanonicalChatBodies(d,{batches:1});return {first,second,count:await d.table('conversationSnapshots').count()};}finally{d.close();await f.Dexie.delete(name);}});
 expect(r.first.after).toBe('s1');expect(r.first.converted).toBe(1);expect(r.second.after).toBe('s2');expect(r.second.converted).toBe(2);expect(r.count).toBe(2);
});
test('打开旧快照列表不读取任何正文，展开只读取最近30条',async({page})=>{
 const id=await seedPerformance(page,40);await page.evaluate(async id=>{const {db}=await import('/src/store.ts');const messages=Array.from({length:1000},(_,i)=>({id:'snapshot-'+i,conversationId:id,role:'user',content:'旧快照原文'+i,createdAt:i}));for(let n=0;n<3;n++)await db.conversationSnapshots.put({id:'legacy-snapshot-'+n,conversationId:id,reason:'edit',createdAt:n+1,messages,variants:[]});},id);
 await page.getByRole('button',{name:'聊天',exact:true}).click();await page.locator('.chat-list-row').click();await expect(page.locator('.chat-bubble').last()).toHaveAttribute('data-message-id','m39');await page.getByRole('button',{name:'会话管理',exact:true}).click();
 await page.evaluate(()=>{(window as any).__snapshotBodyReads=0;const original=IDBObjectStore.prototype.get;IDBObjectStore.prototype.get=function(key){if(this.name==='chatBodies'&&typeof key==='string'&&/^[a-f0-9]{64}$/.test(key))(window as any).__snapshotBodyReads++;return original.call(this,key);};});
 await page.getByRole('button',{name:'历史快照 / 分支恢复',exact:true}).click();await expect(page.getByRole('button',{name:'查看快照',exact:true})).toHaveCount(3);expect(await page.evaluate(()=>(window as any).__snapshotBodyReads)).toBe(0);
 await page.getByRole('button',{name:'查看快照',exact:true}).first().click();await expect(page.locator('.snapshot-preview')).toContainText('旧快照原文999');expect(await page.evaluate(()=>(window as any).__snapshotBodyReads)).toBe(30);
});
test('前台操作中断后台迁移时整批回滚，已保存原文可恢复',async({page})=>{
 await page.goto('/');const result=await page.evaluate(async()=>{
  const f=await import('/tests/canonicalBodyFixture.ts'),name='synthetic-cancel-'+crypto.randomUUID(),old=new f.Dexie(name);old.version(1).stores(f.base);await old.open();await old.table('messages').put({id:'m',conversationId:'a',role:'user',content:'中断后仍须保留的原文',createdAt:1});old.close();const d=await f.fresh(name),controller=new AbortController();
  const cancel=()=>{controller.abort();};d.table('messages').hook('updating',cancel);
  try{let failed=false;try{await f.migrateCanonicalChatBodies(d,{batches:1,signal:controller.signal});}catch{failed=true;}
   const raw=(await f.rawRows(d,'messages'))[0];d.table('messages').hook('updating').unsubscribe(cancel);const resumed=await f.migrateCanonicalChatBodies(d,{batches:8});return {failed,raw,resumed,restored:(await d.table('messages').get('m')).content};
  }finally{d.close();await f.Dexie.delete(name);}
 });expect(result.failed).toBe(true);expect(result.raw.content).toBe('中断后仍须保留的原文');expect(result.raw.__claudia_body_v1).toBeUndefined();expect(result.resumed.state).toBe('complete');expect(result.restored).toBe(result.raw.content);
});
