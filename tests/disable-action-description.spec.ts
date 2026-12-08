import {test,expect,type Page} from '@playwright/test';
import {isolatedApp} from './backupBrowser';
async function setup(page:Page){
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
await page.route('https://disable-action.test/**',r=>{requests.push(r.request().postDataJSON());return r.fulfill({json:{candidates:[{content:{parts:[{text:'离线回复'}]},finishReason:'STOP'}]}});});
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
