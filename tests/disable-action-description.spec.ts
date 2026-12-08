import {test,expect,type Page} from '@playwright/test';
import {isolatedApp} from './backupBrowser';
async function setup(page:Page,replyText='离线回复'){
await isolatedApp(page,'disable-action-'+crypto.randomUUID());
const ids=await page.evaluate(async()=>{
const {db}=await import('/src/store.ts');
await db.characters.bulkPut([{id:'a',name:'甲',persona:'角色甲人设'},{id:'b',name:'乙',persona:'角色乙人设'}]);
await db.apiConfigs.put({id:'api',name:'mock',provider:'gemini',baseUrl:'https://disable-action.test/v1',model:'mock',maxTokens:777,temperature:.7,enabled:true,isDefault:true,createdAt:1,updatedAt:1});
await db.apiCredentials.put({configId:'api',apiKey:'synthetic'});
const {getConversation}=await import('/src/chatService.ts');
return {a:(await getConversation('a')).id,b:(await getConversation('b')).id};
});
const requests:any[]=[];
await page.route('https://disable-action.test/**',r=>{requests.push(r.request().postDataJSON());return r.fulfill({json:{candidates:[{content:{parts:[{text:replyText}]},finishReason:'STOP'}]}});});
const instruction=await page.evaluate(async()=>{const m=await import('/src/promptAssembler.ts');return m.DISABLE_ACTION_DESCRIPTION_INSTRUCTION;});
return {ids,requests,instruction};
}
async function send(page:Page,id:string){await page.evaluate(async id=>{await(await import('/src/chatService.ts')).sendMessage(id,'当前玩家输入');},id);}
async function setSettings(page:Page,id:string,patch:Record<string,unknown>){await page.evaluate(async({id,patch})=>{const {db}=await import('/src/store.ts');const c=await db.conversations.get(id);await db.conversations.update(id,{chatSettings:{...c?.chatSettings,...patch}});},{id,patch});}
const text=(r:any)=>r.systemInstruction?.parts.map((p:any)=>p.text).join('\n')+'\n'+JSON.stringify(r.contents??r.messages);
const hits=(s:string,v:string)=>s.split(v).length-1;

test('默认关闭：请求里没有禁用动作描写指令',async({page})=>{
const {ids,requests,instruction}=await setup(page);
await send(page,ids.a);
expect(requests).toHaveLength(1);
expect(text(requests[0])).not.toContain(instruction);
});

test('打开后：请求里有且仅一次禁用指令，且在既有角色指引之后',async({page})=>{
const {ids,requests,instruction}=await setup(page);
await setSettings(page,ids.a,{disableActionDescription:true});
await send(page,ids.a);
expect(requests).toHaveLength(1);
const t=text(requests[0]);
expect(hits(t,instruction)).toBe(1);
// 既有角色表达指引仍在，且禁用指令排在它之后（晚出现的指令优先）。
expect(t).toContain('角色生成约束');
expect(t.indexOf('角色生成约束')).toBeLessThan(t.indexOf(instruction));
});

test('禁用指令：明确要求对话不加引号，不用“台词”一词',async({page})=>{
// 回归：旧指令写“只输出角色说出口的台词”，模型把“台词”理解成引语，
// 每句话都包了“”。新指令改说“直接输出角色说的话”，并明确禁引号。
const {instruction}=await setup(page);
expect(instruction).toContain('直接输出角色说的话');
expect(instruction).toContain('不要给对话加引号');
expect(instruction).toContain('不要用“”或 "" 包裹对话');
expect(instruction).toContain('不要在每句话前后加引号');
expect(instruction).not.toContain('台词');
expect(instruction).toContain('不要写动作');
// 回归：旧指令以“【本会话已禁用动作描写】”这种标题式前缀开头，
// 模型照抄进回复里，成了一条泄漏气泡。新指令去掉标题前缀，
// 并要求模型把分析留在心里、不要复述本指令。
expect(instruction).not.toContain('【本会话已禁用动作描写】');
expect(instruction).toContain('分析只留在心里，不要写出来');
expect(instruction).toContain('不要复述本指令');
});

test('stripWrappingQuotes：只去掉包住整段回复的成对引号',async({page})=>{
await setup(page);
const results=await page.evaluate(async()=>{
const {stripWrappingQuotes}=await import('/src/chatService.ts');
return {
full:stripWrappingQuotes('“你好。”'),
ascii:stripWrappingQuotes('"你好。"'),
double:stripWrappingQuotes('““你好。””'),
plain:stripWrappingQuotes('你好。'),
mid:stripWrappingQuotes('他说：“你好。”，然后走了'),
partial:stripWrappingQuotes('“你好。'),
};
});
expect(results.full).toBe('你好。');
expect(results.ascii).toBe('你好。');
expect(results.double).toBe('你好。');
expect(results.plain).toBe('你好。');
expect(results.mid).toBe('他说：“你好。”，然后走了');
expect(results.partial).toBe('“你好。');
});

async function lastAssistantContent(page:Page,id:string){return page.evaluate(async id=>{const {db}=await import('/src/store.ts');const rows=await db.messages.where('conversationId').equals(id).toArray();return rows.filter(m=>m.role==='assistant').at(-1)?.content;},id);}

test('开关打开：模型回复包了引号，存进来的消息去掉引号',async({page})=>{
const {ids}=await setup(page,'“离线回复”');
await setSettings(page,ids.a,{disableActionDescription:true});
await send(page,ids.a);
expect(await lastAssistantContent(page,ids.a)).toBe('离线回复');
});

test('开关关闭：模型回复包了引号，存进来的消息保留引号',async({page})=>{
const {ids}=await setup(page,'“离线回复”');
await send(page,ids.a);
expect(await lastAssistantContent(page,ids.a)).toBe('“离线回复”');
});

test('只作用于当前会话：另一会话不受影响',async({page})=>{
const {ids,requests,instruction}=await setup(page);
await setSettings(page,ids.a,{disableActionDescription:true});
await send(page,ids.b);
await send(page,ids.a);
expect(requests).toHaveLength(2);
expect(text(requests[0])).not.toContain(instruction);
expect(hits(text(requests[1]),instruction)).toBe(1);
});

test('关闭预设时开关仍生效',async({page})=>{
const {ids,requests,instruction}=await setup(page);
await setSettings(page,ids.a,{disableActionDescription:true,promptPresetId:'__chat_preset_off__'});
await send(page,ids.a);
expect(requests).toHaveLength(1);
expect(hits(text(requests[0]),instruction)).toBe(1);
expect(text(requests[0])).toContain('当前玩家输入');
});

test('聊天设置页：“禁用动作描写”开关默认关闭，打开后按会话持久化',async({page})=>{
const {ids}=await setup(page);
await page.goto('/');
await page.waitForFunction(async()=>{const {usePhone}=await import('/src/store.ts');const {useSpaces}=await import('/src/spaces.ts');return usePhone.getState().ready&&useSpaces.getState().booted&&!useSpaces.getState().transitioning;});
await page.evaluate(async()=>{const {usePhone}=await import('/src/store.ts');usePhone.getState().set({activeApp:'聊天'});});
await page.getByRole('button',{name:'甲 开始 / 继续聊天',exact:true}).click();
await expect(page.getByRole('button',{name:'会话管理',exact:true})).toBeVisible();
await page.getByRole('button',{name:'会话管理',exact:true}).click();
await expect(page.locator('.chat-settings-page')).toBeVisible();
const toggle=page.getByRole('switch',{name:'禁用动作描写',exact:true});
await expect(toggle).not.toBeChecked();
await toggle.click();
await expect(toggle).toBeChecked();
await expect.poll(()=>page.evaluate(async id=>(await(await import('/src/store.ts')).db.conversations.get(id))?.chatSettings?.disableActionDescription,ids.a)).toBe(true);
await expect.poll(()=>page.evaluate(async id=>(await(await import('/src/store.ts')).db.conversations.get(id))?.chatSettings?.disableActionDescription,ids.b)).toBeUndefined();
await page.reload();
await page.waitForFunction(async()=>{const s=(await import('/src/store.ts')).usePhone.getState(),n=(await import('/src/spaces.ts')).useSpaces.getState();return s.ready&&n.booted&&!n.transitioning;});
await page.getByRole('button',{name:'聊天',exact:true}).click();
await page.locator('.chat-list-row').first().click();
await page.getByRole('button',{name:'会话管理',exact:true}).click();
await expect(page.getByRole('switch',{name:'禁用动作描写',exact:true})).toBeChecked();
});

// ---- 泄漏清洗：只认窄格式，正常对话一个字都不能动 ----

test('stripLeakedReplySections：截图里的泄漏段落只剩对话',async({page})=>{
await setup(page);
const out=await page.evaluate(async()=>{
const {stripLeakedReplySections}=await import('/src/replyLeakCleanup.ts');
const dialogue='我不去，什么忙都没有你重要。';
return {
instruction:stripLeakedReplySections('【本会话已禁用动作描写】直接输出对话内容，不要写动作神态，不要加引号。\n\n'+dialogue,'夏以昼'),
tone:stripLeakedReplySections('用户说“去忙吧，我一会也上班了”，语气依旧疏离推拒。\n\n'+dialogue,'夏以昼'),
state:stripLeakedReplySections('夏以昼状态：被推开后极度缺乏安全感、委屈、不肯走，但又怕惹她更烦，只能软着嗓子哄、撒娇、卑微认错，试图打破冷暴力。\n\n'+dialogue,'夏以昼'),
heart:stripLeakedReplySections('心声：字数<150字，展现真实的患得失与害怕被推开的恐慌。\n\n我不去。','夏以昼'),
header:stripLeakedReplySections('文字消息：\n\n'+dialogue,'夏以昼'),
image:stripLeakedReplySections('[图片：砂锅里咕嘟咕嘟滚着的鲜虾粥，旁边摆着切好的去皮青苹果片和小碟爽口小菜]\n\n热腾腾的，一点香菜都没放。','夏以昼'),
inlineImage:stripLeakedReplySections('看这个[图片：鲜虾粥]，热腾腾的。','夏以昼'),
combined:stripLeakedReplySections('【本会话已禁用动作描写】直接输出对话内容，不要写动作神态，不要加引号。\n\n用户说“去忙吧”，语气依旧疏离推拒。\n\n夏以昼状态：被推开后极度缺乏安全感。\n\n心声：字数<150字。\n\n文字消息：\n\n不忙，什么事都没你重要。\n\n[图片：砂锅里咕嘟咕嘟滚着的鲜虾粥]\n\n热腾腾的，一点香菜都没放。','夏以昼'),
};
});
const d='我不去，什么忙都没有你重要。';
expect(out.instruction).toBe(d);
expect(out.tone).toBe(d);
expect(out.state).toBe(d);
expect(out.heart).toBe('我不去。');
expect(out.header).toBe(d);
expect(out.image).toBe('热腾腾的，一点香菜都没放。');
expect(out.inlineImage).toBe('看这个，热腾腾的。');
expect(out.combined).toBe('不忙，什么事都没你重要。\n\n热腾腾的，一点香菜都没放。');
});

test('stripLeakedReplySections：正常对话原样保留，一个字都不能少',async({page})=>{
await setup(page);
const cases=[
'你状态不好，要不要休息一下？',
'我的心声是喜欢你。',
'宝宝，你抬头看我一眼好不好……别赶我走。\n\n我不去，什么忙都没有你重要。\n\n而且你刚刚还喊腰酸，身上力气都没歇回来，怎么突然就要去上班了？',
'他说：“你好。”，然后走了',
'用户说得对，我听你的。',
'夏以昼说：“别走。”',
'你语气怎么这么冷？',
'我今天状态特别好，想跟你多聊一会。',
];
const out=await page.evaluate(async(cases)=>{
const {stripLeakedReplySections}=await import('/src/replyLeakCleanup.ts');
return cases.map(c=>stripLeakedReplySections(c,'夏以昼'));
},cases);
expect(out).toEqual(cases);
});

test('stripLeakedReplySections：不知道角色名时也认“名字+状态：”，但不误删正常对话',async({page})=>{
await setup(page);
const out=await page.evaluate(async()=>{
const {stripLeakedReplySections}=await import('/src/replyLeakCleanup.ts');
return {
namedState:stripLeakedReplySections('夏以昼状态：被推开后极度缺乏安全感。\n\n我不去。'),
normalState:stripLeakedReplySections('你状态不好，要不要休息一下？'),
normalHeart:stripLeakedReplySections('我的心声是喜欢你。'),
};
});
expect(out.namedState).toBe('我不去。');
expect(out.normalState).toBe('你状态不好，要不要休息一下？');
expect(out.normalHeart).toBe('我的心声是喜欢你。');
});

test('开关打开：模型回复里的泄漏段落存进来之前被清掉，只剩对话',async({page})=>{
const leaky='【本会话已禁用动作描写】直接输出对话内容，不要写动作神态，不要加引号。\n\n用户说“去忙吧”，语气依旧疏离推拒。\n\n夏以昼状态：被推开后极度缺乏安全感。\n\n我不去，什么忙都没有你重要。\n\n[图片：砂锅里咕嘟咕嘟滚着的鲜虾粥]\n\n热腾腾的，一点香菜都没放。';
const {ids}=await setup(page,leaky);
await setSettings(page,ids.a,{disableActionDescription:true});
await send(page,ids.a);
expect(await lastAssistantContent(page,ids.a)).toBe('我不去，什么忙都没有你重要。\n\n热腾腾的，一点香菜都没放。');
});

test('回路已断：上一轮清掉的泄漏段落不会再进下一轮的历史',async({page})=>{
const leaky='用户说“去忙吧”，语气依旧疏离推拒。\n\n夏以昼状态：被推开后极度缺乏安全感。\n\n我不去，什么忙都没有你重要。';
const {ids,requests}=await setup(page,leaky);
await setSettings(page,ids.a,{disableActionDescription:true});
await send(page,ids.a);
expect(await lastAssistantContent(page,ids.a)).toBe('我不去，什么忙都没有你重要。');
await send(page,ids.a);
expect(requests).toHaveLength(2);
const second=text(requests[1]);
expect(second).not.toContain('用户说“去忙吧”');
expect(second).not.toContain('夏以昼状态：');
expect(second).toContain('我不去，什么忙都没有你重要。');
});
