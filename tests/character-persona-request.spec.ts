import {test,expect,type Page} from '@playwright/test';
import {isolatedApp} from './backupBrowser';
const persona='  人设原文开始\r\n\r\n身份与动机：只属于角色甲。\n'+ '复杂性格、行为边界与长期关系均保留原段落。\n'.repeat(650)+'\n人设原文结束  ';
const other='角色乙独有的人设，不得进入角色甲请求。';
async function seed(page:Page,provider='gemini',protocol?:string){
 await isolatedApp(page,'persona-request-'+crypto.randomUUID());
 return page.evaluate(async({provider,protocol,persona,other})=>{
  const {db}=await import('/src/store.ts');await db.characters.bulkPut([{id:'a',name:'角色甲',persona,speakingStyle:'保留原始语气'},{id:'b',name:'角色乙',persona:other}]);
  await db.worlds.put({id:'w',name:'测试世界',description:'仅世界背景',rules:'原有规则保持不变',createdAt:1});await db.worldProfiles.put({id:'wp',worldId:'w',characterId:'a',setting:'本世界角色甲的补充设定'});
  await db.apiConfigs.put({id:'mock',name:'offline',provider,...(protocol?{protocol}:{}),baseUrl:'https://persona.test/v1',model:'fixture',temperature:.63,maxTokens:777,enabled:true,isDefault:true,createdAt:1,updatedAt:1});await db.apiCredentials.put({configId:'mock',apiKey:'synthetic-only'});
  const {getConversation}=await import('/src/chatService.ts');return {a:(await getConversation('a')).id,b:(await getConversation('b')).id,w:(await getConversation('a','w')).id};
 },{provider,protocol,persona,other});
}
async function capture(page:Page,gemini=true){const requests:any[]=[];await page.route('https://persona.test/**',async r=>{requests.push(r.request().postDataJSON());await r.fulfill({json:gemini?{candidates:[{content:{parts:[{text:'离线角色回复'}]},finishReason:'STOP'}]}:{choices:[{message:{content:'离线角色回复'},finish_reason:'stop'}]}})});return requests;}
const systems=(b:any)=>b.systemInstruction?b.systemInstruction.parts.map((p:any)=>p.text).join(''):b.messages.filter((m:any)=>m.role==='system').map((m:any)=>m.content).join('\n');
for(const [provider,protocol] of [['gemini',undefined],['openai',undefined],['openai-compatible',undefined],['openrouter',undefined],['custom','gemini'],['custom','openai-chat']] as const)test(`真实发送：长人设原文逐字保留一次 ${provider}/${protocol??'default'}`,async({page})=>{
 const id=await seed(page,provider,protocol),gemini=provider==='gemini'||protocol==='gemini',requests=await capture(page,gemini);
 await page.evaluate(async id=>{await(await import('/src/chatService.ts')).sendMessage(id,'回应我的当前行动');},id.a);
 expect(requests).toHaveLength(1);const text=systems(requests[0]);expect(text.split(persona)).toHaveLength(2);expect(JSON.stringify(requests[0])).not.toContain(other);expect(requests[0].generationConfig?.maxOutputTokens??requests[0].max_tokens??requests[0].max_completion_tokens).toBe(777);
 expect(await page.evaluate(async()=>(await(await import('/src/store.ts')).db.characters.get('a'))!.persona)).toBe(persona);
});
test('角色/会话切换与卡片修改：每次从当前人物卡读取而非上次缓存',async({page})=>{
 const ids=await seed(page),requests=await capture(page);await page.evaluate(async ids=>{const {sendMessage}=await import('/src/chatService.ts');await sendMessage(ids.a,'甲的行动');await sendMessage(ids.b,'乙的行动');await(await import('/src/store.ts')).db.characters.update('a',{persona:'甲修改后的完整人设\n保留新段落'});await sendMessage(ids.a,'甲再次行动');},ids);
 expect(requests).toHaveLength(3);expect(systems(requests[0])).toContain(persona);expect(systems(requests[1])).toContain(other);expect(systems(requests[1])).not.toContain(persona);expect(systems(requests[2])).toContain('甲修改后的完整人设\n保留新段落');expect(systems(requests[2])).not.toContain(persona);
});
test('世界会话基础人设与补充设定分别完整注入，Daily不读世界补充',async({page})=>{
 const ids=await seed(page),requests=await capture(page);await page.evaluate(async ids=>{const {sendMessage}=await import('/src/chatService.ts');await sendMessage(ids.w,'世界行动');await sendMessage(ids.a,'日常行动');},ids);
 expect(requests).toHaveLength(2);for(const b of requests)expect(systems(b).split(persona)).toHaveLength(2);expect(systems(requests[0])).toContain('本世界角色甲的补充设定');expect(systems(requests[1])).not.toContain('本世界角色甲的补充设定');
});
test('长历史及不同角色的世界书插入位置不截断/覆盖基础人设',async({page})=>{
 const ids=await seed(page),requests=await capture(page);await page.evaluate(async id=>{const {db}=await import('/src/store.ts'),{newBook,newEntry}=await import('/src/loreTypes.ts');await db.messages.bulkPut(Array.from({length:100},(_,i)=>({id:'h'+i,conversationId:id,role:i%2?'assistant' as const:'user' as const,content:'历史原文'+i+'。'.repeat(200),createdAt:i+1})));const b={...newBook(),id:'lore',global:true};await db.lorebooks.put(b);await db.loreEntries.bulkPut([{...newEntry(b.id),id:'before',constant:true,insertionPosition:'before-profile',role:'user',content:'原有前置资料'},{...newEntry(b.id),id:'after',constant:true,insertionPosition:'after-profile',content:'原有后置资料'}]);await(await import('/src/chatService.ts')).sendMessage(id,'当前行动不能丢失');},ids.a);
 expect(requests).toHaveLength(1);expect(systems(requests[0]).split(persona)).toHaveLength(2);expect(JSON.stringify(requests[0])).toContain('当前行动不能丢失');
});
test('超出原有设定预算时明确拒绝API，卡片和已存消息不删减',async({page})=>{
 const ids=await seed(page),requests=await capture(page);const result=await page.evaluate(async id=>{const {db}=await import('/src/store.ts');const original='长人设'.repeat(10000);await db.characters.update('a',{persona:original});let error='';try{await(await import('/src/chatService.ts')).sendMessage(id,'保留我的行动');}catch(e){error=String(e);}return {error,same:(await db.characters.get('a'))!.persona===original,user:await db.messages.where('conversationId').equals(id).filter(m=>m.role==='user').count()};},ids.a);
 expect(requests).toHaveLength(0);expect(result.error).toContain('24000');expect(result.same).toBe(true);expect(result.user).toBe(1);
});
for(const fault of ['character','mode','world'] as const)test(`错配的会话关联不得发送其他角色人设 ${fault}`,async({page})=>{
 const ids=await seed(page),requests=await capture(page);const result=await page.evaluate(async({id,fault})=>{const {db}=await import('/src/store.ts');await db.conversations.update(id,fault==='character'?{characterId:'b'}:fault==='mode'?{mode:'world',worldId:'w'}:{worldId:'w'});const before=JSON.stringify(await db.conversations.get(id));let error='';try{const svc=await import('/src/chatService.ts');const target=await svc.getConversation('a');await svc.sendMessage(target.id,'不能串角色');}catch(e){error=String(e);}return {error,unchanged:before===JSON.stringify(await db.conversations.get(id)),messages:await db.messages.where('conversationId').equals(id).count()};},{id:ids.a,fault});
 expect(requests).toHaveLength(0);expect(result.error).toContain('会话');expect(result.unchanged).toBe(true);expect(result.messages).toBe(0);
});

test('兼容旧日常会话的空字符串worldId，不改写用户记录',async({page})=>{
 const ids=await seed(page),requests=await capture(page);const r=await page.evaluate(async id=>{const {db}=await import('/src/store.ts');await db.conversations.update(id,{worldId:''});const {getConversation,sendMessage}=await import('/src/chatService.ts');const c=await getConversation('a');await sendMessage(c.id,'兼容旧记录');return {id:c.id,world:(await db.conversations.get(id))!.worldId};},ids.a);expect(r).toEqual({id:ids.a,world:''});expect(requests).toHaveLength(1);expect(systems(requests[0]).split(persona)).toHaveLength(2);
});
