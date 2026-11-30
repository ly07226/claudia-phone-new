import {test,expect} from '@playwright/test';
test.beforeEach(async({page})=>{await page.goto('/');});
test('三份投影只保存一份正文，各种读取保持原样',async({page})=>{
 const r=await page.evaluate(async()=>{const f=await import('/tests/canonicalBodyFixture.ts'),d=await f.fresh();try{const expected=await f.seed(d);const raw=await Promise.all(['messages','messageVariants','pathNodes',f.bodyStore].map(name=>f.rawRows(d,name)));const each:any[]=[];await d.table('messages').toCollection().each(row=>each.push(row));return {expected,get:await d.table('messages').get('m'),many:await d.table('messages').bulkGet(['m']),query:await d.table('messages').toArray(),each,raw};}finally{d.close();await f.Dexie.delete(d.name);}});
 expect(r.get).toEqual(r.expected);expect(r.many).toEqual([r.expected]);expect(r.query).toEqual([r.expected]);expect(r.each).toEqual([r.expected]);expect(r.raw[0][0].content).toBeUndefined();expect(r.raw[1][0].content).toBeUndefined();expect(r.raw[2][0].message.content).toBeUndefined();expect(r.raw[3]).toHaveLength(1);
});
test('更新、过滤游标及修改均通过统一读写层',async({page})=>{
 const r=await page.evaluate(async()=>{const f=await import('/tests/canonicalBodyFixture.ts'),d=await f.fresh();try{await f.seed(d);await d.table('messages').update('m',{content:'编辑后的模拟正文'});const filtered=await d.table('messages').filter(m=>m.content==='编辑后的模拟正文').toArray();await d.table('messages').where('conversationId').equals('a').modify(m=>{m.content+='！';});return {filtered,after:await d.table('messages').get('m'),variant:await d.table('messageVariants').get('v'),raw:await f.rawRows(d,'messages')};}finally{d.close();await f.Dexie.delete(d.name);}});
 expect(r.filtered).toHaveLength(1);expect(r.after.content).toBe('编辑后的模拟正文！');expect(r.variant.content).toBe('仅供模拟测试的正文');expect(r.raw[0].content).toBeUndefined();
});
test('事务失败连同正文引用一起回滚',async({page})=>{
 const r=await page.evaluate(async()=>{const f=await import('/tests/canonicalBodyFixture.ts'),d=await f.fresh();try{let failed=false;try{await d.transaction('rw',['messages'],async()=>{await d.table('messages').put({id:'failure',content:'未提交的模拟正文'});throw Error('synthetic failure');});}catch{failed=true;}return {failed,messages:await d.table('messages').count(),bodies:await d.table(f.bodyStore).count()};}finally{d.close();await f.Dexie.delete(d.name);}});
 expect(r).toEqual({failed:true,messages:0,bodies:0});
});
test('旧内联快照和新空引用快照都能原样读回',async({page})=>{
 const r=await page.evaluate(async()=>{const f=await import('/tests/canonicalBodyFixture.ts'),d=await f.fresh();try{const message=await f.seed(d);const rows=[{id:'old',conversationId:'a',messages:[message],variants:[{id:'v',content:message.content}]},{id:'new',conversationId:'a',messages:[],variants:[],references:{storageVersion:3,headNodeId:'n'}}];await d.table('conversationSnapshots').bulkPut(rows);return {rows,read:await d.table('conversationSnapshots').bulkGet(['old','new']),raw:await f.rawRows(d,'conversationSnapshots'),bodies:await d.table(f.bodyStore).count()};}finally{d.close();await f.Dexie.delete(d.name);}});
 expect(r.read).toEqual(r.rows);expect(r.bodies).toBe(1);expect(r.raw.find((r:any)=>r.id==='old').messages[0].content).toBeUndefined();
});
test('迁移可中断恢复，旧记录保持完整且不创建第二份正文',async({page})=>{
 const r=await page.evaluate(async()=>{const f=await import('/tests/canonicalBodyFixture.ts'),name='synthetic-migrate-'+crypto.randomUUID(),old=new f.Dexie(name);old.version(1).stores(f.base);await old.open();const rows=Array.from({length:130},(_,i)=>({id:String(i).padStart(4,'0'),conversationId:'a',role:'user',content:'同一条模拟旧正文',createdAt:i}));await old.table('messages').bulkPut(rows);old.close();const d=await f.fresh(name);try{const first=await f.migrateCanonicalChatBodies(d,{batches:1});d.close();await d.open();let state:any=first;for(let i=0;i<16&&state.state!=='complete';i++)state=await f.migrateCanonicalChatBodies(d,{batches:1});return {first,state,expected:rows,actual:await d.table('messages').toArray(),raw:await f.rawRows(d,'messages'),bodies:(await f.rawRows(d,f.bodyStore)).filter((x:any)=>/^[a-f0-9]{64}$/.test(x.id))};}finally{d.close();await f.Dexie.delete(name);}});
 expect(r.first.state).toBe('paused');expect(r.state.state).toBe('complete');expect(r.actual).toEqual(r.expected);expect(r.raw.every((x:any)=>x.content===undefined)).toBe(true);expect(r.bodies).toHaveLength(1);
});
test('回收必须检查消息、版本、节点和内联快照的真实引用',async({page})=>{
 const r=await page.evaluate(async()=>{const f=await import('/tests/canonicalBodyFixture.ts'),d=await f.fresh();try{await f.seed(d);await d.table('conversationSnapshots').put({id:'s',messages:[{id:'old',content:'仅供模拟测试的正文'}],variants:[]});await d.table('messages').clear();await d.table('messageVariants').clear();await d.table('pathNodes').clear();const protectedGC=await f.collectUnreferencedChatBodies(d,1),kept=await d.table(f.bodyStore).count();await d.table('conversationSnapshots').clear();const removedGC=await f.collectUnreferencedChatBodies(d,1);return {protectedGC,kept,removedGC,left:await d.table(f.bodyStore).count()};}finally{d.close();await f.Dexie.delete(d.name);}});
 expect(r.protectedGC.deleted).toBe(0);expect(r.kept).toBe(1);expect(r.removedGC.deleted).toBe(1);expect(r.left).toBe(0);
});
test('孤立代理项和普通Unicode正文逐字保留，不能因编码归一化碰撞',async({page})=>{
 const r=await page.evaluate(async()=>{const f=await import('/tests/canonicalBodyFixture.ts'),d=await f.fresh();try{const content=['\ud800','\ud801','😀中文\n原文'];await d.table('messages').bulkPut(content.map((content,i)=>({id:String(i),content})));return {expected:content,actual:(await d.table('messages').toArray()).map(m=>m.content),bodies:await d.table(f.bodyStore).count()};}finally{d.close();await f.Dexie.delete(d.name);}});
 expect(r.actual).toEqual(r.expected);expect(r.bodies).toBe(3);
});

test('共享正文禁止直接改写，所有已保存投影保持一致',async({page})=>{
 await page.goto('/');const result=await page.evaluate(async()=>{
  const f=await import('/tests/canonicalBodyFixture.ts'),d=await f.fresh();try{await f.seed(d);const body=(await f.rawRows(d,f.bodyStore))[0];let rejected=0;
   for(const change of [()=>d.table(f.bodyStore).update(body.id,{content:'篡改'}),()=>d.table(f.bodyStore).delete(body.id),()=>d.table(f.bodyStore).clear()])try{await change();}catch{rejected++;}
   return {rejected,body:(await d.table('messages').get('m')).content,node:(await d.table('pathNodes').get('n')).message.content};
  }finally{d.close();await f.Dexie.delete(d.name);}
 });expect(result.rejected).toBe(3);expect(result.body).toBe('仅供模拟测试的正文');expect(result.node).toBe(result.body);
});
