import {test,expect,type Page} from '@playwright/test';
import {isolatedApp} from './backupBrowser';

async function setup(page:Page,provider='gemini'){
 await isolatedApp(page,'preset-immersion-'+crypto.randomUUID());
 const ids=await page.evaluate(async({provider})=>{
  const {db}=await import('/src/store.ts');
  await db.characters.bulkPut([{id:'a',name:'甲',persona:'甲的唯一人设'}]);
  await db.apiConfigs.put({id:'api',name:'mock',provider,baseUrl:'https://preset-immersion.test/v1',model:'mock',maxTokens:777,temperature:.7,enabled:true,isDefault:true,createdAt:1,updatedAt:1});
  await db.apiCredentials.put({configId:'api',apiKey:'synthetic'});
  const {getConversation}=await import('/src/chatService.ts');
  return {a:(await getConversation('a')).id};
 },{provider});
 const requests:any[]=[];
 await page.route('https://preset-immersion.test/**',r=>{
  requests.push(r.request().postDataJSON());
  return r.fulfill({json:provider==='gemini'?{candidates:[{content:{parts:[{text:'离线回复'}]},finishReason:'STOP'}]}:{choices:[{message:{content:'离线回复'},finish_reason:'stop'}]}});
 });
 return {ids,requests};
}
async function send(page:Page,id:string){await page.evaluate(async id=>{await(await import('/src/chatService.ts')).sendMessage(id,'当前玩家输入');},id);}
const systemText=(r:any)=>r.systemInstruction?.parts.map((p:any)=>p.text).join('\n')+'\n'+JSON.stringify(r.contents??r.messages);

test('出厂内置预设：两条新条目默认开启、标签正确、在标记之后',async({page})=>{
 await isolatedApp(page,'preset-immersion-factory-'+crypto.randomUUID());
 const f:any=await page.evaluate(async()=>{
  const {createBuiltinPreset,BUILTIN_PRESET_VERSION}=await import('/src/builtinChatPreset.ts');
  const p=createBuiltinPreset();
  return {version:BUILTIN_PRESET_VERSION,builtInVersion:p.builtInVersion,count:p.prompts.length,order:(p.prompt_order||[]).map((e:any)=>e.identifier),prompts:p.prompts.map((x:any)=>({id:x.identifier,enabled:x.enabled,tags:x.tags||null,role:x.role}))};
 });
 expect(f.version).toBe(265);
 expect(f.builtInVersion).toBe(265);
 expect(f.count).toBe(19);
 const imm=f.prompts.find((x:any)=>x.id==='chat_immersion_instruction');
 const fmt=f.prompts.find((x:any)=>x.id==='chat_output_format');
 expect(imm).toBeTruthy();
 expect(fmt).toBeTruthy();
 expect(imm.enabled).toBe(true);
 expect(fmt.enabled).toBe(true);
 expect(imm.tags).toEqual(['chat','text']);
 expect(fmt.tags).toEqual(['chat','text']);
 expect(imm.role).toBe('system');
 expect(fmt.role).toBe('system');
 expect(f.order.indexOf('chat_immersion_instruction')).toBeGreaterThan(f.order.indexOf('memoryLongTerm'));
 expect(f.order.indexOf('chat_output_format')).toBeGreaterThan(f.order.indexOf('chat_immersion_instruction'));
 expect(f.order.indexOf('chat_output_format')).toBeLessThan(f.order.indexOf('shortTermMemory'));
 expect(f.order.indexOf('chat_output_format')).toBeLessThan(f.order.indexOf('claudia_operation_input'));
 expect(f.order).toContain('claudia_chat_role');
 expect(f.order).toContain('charDescription');
});

test('既有角色表达指引：人设细节可自然用，仍禁编造、防重复',async({page})=>{
 await isolatedApp(page,'preset-immersion-guidance-'+crypto.randomUUID());
 const g:any=await page.evaluate(async()=>{
  const {createBuiltinPreset}=await import('/src/builtinChatPreset.ts');
  const p=createBuiltinPreset();
  return p.prompts.find((x:any)=>x.identifier==='claudia_existing_character_guidance');
 });
 expect(g.enabled).toBe(true);
 expect(g.content).toContain('人设里的具体细节可以在当前互动确实相关时自然地用进回复，不用刻意回避，也不要为了证明人设而堆砌');
 expect(g.content).not.toContain('不得直接照搬');
 expect(g.content).toContain('不得擅自补写资料和当前剧情没有确立的具体事实');
 expect(g.content).toContain('不能把猜测写成既成事实');
 expect(g.content).toContain('已经描写过的静态外貌特征');
});

test('老副本里旧措辞自动刷新，用户改过的措辞不动',async({page})=>{
 const {ids,requests}=await setup(page);
 await page.evaluate(async()=>{
  const {db}=await import('/src/store.ts');
  const {createBuiltinPreset}=await import('/src/builtinChatPreset.ts');
  const p:any=createBuiltinPreset();
  p.builtInVersion=264;
  const g=p.prompts.find((x:any)=>x.identifier==='claudia_existing_character_guidance');
  g.content=g.content.replace('人设里的具体细节可以在当前互动确实相关时自然地用进回复，不用刻意回避，也不要为了证明人设而堆砌；','不得直接照搬、拼接或仅替换近义词来复述人设卡原句；');
  p.prompts=p.prompts.filter((x:any)=>x.identifier!=='chat_immersion_instruction'&&x.identifier!=='chat_output_format');
  p.prompt_order=p.prompt_order.filter((e:any)=>e.identifier!=='chat_immersion_instruction'&&e.identifier!=='chat_output_format');
  localStorage.setItem('claudia:float:presets:'+encodeURIComponent(db.name),JSON.stringify([p]));
 });
 await send(page,ids.a);
 expect(requests).toHaveLength(1);
 const t=systemText(requests[0]);
 expect(t).toContain('人设里的具体细节可以在当前互动确实相关时自然地用进回复');
 expect(t).not.toContain('不得直接照搬');
 const stored:any=await page.evaluate(async()=>{
  const {db}=await import('/src/store.ts');
  const {readChatPresets}=await import('/src/chatPresets.ts');
  readChatPresets(db.name);
  const raw=localStorage.getItem('claudia:float:presets:'+encodeURIComponent(db.name));
  return JSON.parse(raw||'[]');
 });
 const builtin=stored.find((p:any)=>p.builtIn);
 const g2=builtin.prompts.find((x:any)=>x.identifier==='claudia_existing_character_guidance');
 expect(g2.content).toContain('人设里的具体细节可以在当前互动确实相关时自然地用进回复');
 expect(g2.content).not.toContain('不得直接照搬');
 expect(builtin.prompts.length).toBe(19);
 const kept:any=await page.evaluate(async()=>{
  const {db}=await import('/src/store.ts');
  const {createBuiltinPreset}=await import('/src/builtinChatPreset.ts');
  const {readChatPresets}=await import('/src/chatPresets.ts');
  const p:any=createBuiltinPreset();
  p.builtInVersion=264;
  const g=p.prompts.find((x:any)=>x.identifier==='claudia_existing_character_guidance');
  g.content='用户自定义的表达指引。';
  localStorage.setItem('claudia:float:presets:'+encodeURIComponent(db.name),JSON.stringify([p]));
  readChatPresets(db.name);
  const raw=localStorage.getItem('claudia:float:presets:'+encodeURIComponent(db.name));
  const arr=JSON.parse(raw||'[]');
  const b=arr.find((x:any)=>x.builtIn);
  return {content:b.prompts.find((x:any)=>x.identifier==='claudia_existing_character_guidance').content,version:b.builtInVersion};
 });
 expect(kept.content).toBe('用户自定义的表达指引。');
 expect(kept.version).toBe(265);
});

for(const provider of ['gemini','openai-compatible'])test('真实聊天请求包含两条新条目，且在人设之后 '+provider,async({page})=>{
 const {ids,requests}=await setup(page,provider);
 await send(page,ids.a);
 expect(requests).toHaveLength(1);
 const t=systemText(requests[0]);
 expect(t).toContain('沉浸式微信体角色扮演');
 expect(t).toContain('一条消息只讲一件事');
 expect(t).toContain('人设里的具体细节可以在当前互动确实相关时自然地用进回复');
 expect(t.indexOf('甲的唯一人设')).toBeLessThan(t.indexOf('沉浸式微信体角色扮演'));
 expect(t.indexOf('沉浸式微信体角色扮演')).toBeLessThan(t.indexOf('一条消息只讲一件事'));
 expect(t.indexOf('一条消息只讲一件事')).toBeLessThan(t.indexOf('当前玩家输入'));
 expect(t).not.toContain('15 Chinese characters');
 expect(t).not.toContain('[红包:');
 expect(t).not.toContain('[图片：');
});

test('禁用动作描写开关开时，开关指令仍在两条新条目之后',async({page})=>{
 const {ids,requests}=await setup(page);
 await page.evaluate(async id=>{await(await import('/src/store.ts')).db.conversations.update(id,{chatSettings:{disableActionDescription:true}});},ids.a);
 await send(page,ids.a);
 expect(requests).toHaveLength(1);
 const t=systemText(requests[0]);
 expect(t).toContain('直接输出角色说的话');
 expect(t).toContain('一条消息只讲一件事');
 expect(t.indexOf('一条消息只讲一件事')).toBeLessThan(t.indexOf('直接输出角色说的话'));
 expect(t.indexOf('沉浸式微信体角色扮演')).toBeLessThan(t.indexOf('直接输出角色说的话'));
});

test('旧内置预设副本升级：补两条新条目，已关人设 Marker 不 reopen',async({page})=>{
 const {ids,requests}=await setup(page);
 await page.evaluate(async()=>{
  const {db}=await import('/src/store.ts');
  const {createBuiltinPreset}=await import('/src/builtinChatPreset.ts');
  const p:any=createBuiltinPreset();
  p.builtInVersion=264;
  p.prompts=p.prompts.filter((x:any)=>x.identifier!=='chat_immersion_instruction'&&x.identifier!=='chat_output_format');
  p.prompt_order=p.prompt_order.filter((e:any)=>e.identifier!=='chat_immersion_instruction'&&e.identifier!=='chat_output_format');
  p.prompt_order=p.prompt_order.map((e:any)=>e.identifier==='charDescription'?{identifier:e.identifier,enabled:false}:e);
  localStorage.setItem('claudia:float:presets:'+encodeURIComponent(db.name),JSON.stringify([p]));
 });
 await send(page,ids.a);
 expect(requests).toHaveLength(1);
 const t=systemText(requests[0]);
 expect(t).toContain('沉浸式微信体角色扮演');
 expect(t).toContain('一条消息只讲一件事');
 expect(t).not.toContain('甲的唯一人设');
 const stored:any=await page.evaluate(async()=>{
  const {db}=await import('/src/store.ts');
  const {readChatPresets}=await import('/src/chatPresets.ts');
  readChatPresets(db.name);
  const raw=localStorage.getItem('claudia:float:presets:'+encodeURIComponent(db.name));
  return JSON.parse(raw||'[]');
 });
 const builtin=stored.find((p:any)=>p.builtIn);
 expect(builtin.builtInVersion).toBe(265);
 expect(builtin.prompts.length).toBe(19);
 expect(builtin.prompts.some((x:any)=>x.identifier==='chat_immersion_instruction')).toBe(true);
 expect(builtin.prompts.some((x:any)=>x.identifier==='chat_output_format')).toBe(true);
 const orderIds=builtin.prompt_order.map((e:any)=>e.identifier);
 expect(orderIds.indexOf('chat_immersion_instruction')).toBeGreaterThan(orderIds.indexOf('memoryLongTerm'));
 expect(orderIds.indexOf('chat_output_format')).toBeLessThan(orderIds.indexOf('shortTermMemory'));
 expect(orderIds.indexOf('chat_output_format')).toBeLessThan(orderIds.indexOf('claudia_operation_input'));
 expect(builtin.prompt_order.find((e:any)=>e.identifier==='charDescription').enabled).toBe(false);
});
