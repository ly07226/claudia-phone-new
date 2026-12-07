import {test,expect} from "@playwright/test";
async function ready(page:any){await page.goto("/");await expect(page.locator(".desktop")).toBeVisible();}

test("绑定选书：角色×应用绑定优先于世界范围；未配置绑定时沿用旧范围",async({page})=>{
 await ready(page);
 const r=await page.evaluate(async()=>{
  const {db}=await import("/src/store.ts");
  const {getConversation}=await import("/src/chatService.ts");
  const {buildContext}=await import("/src/chatContext.ts");
  const {newBook,newEntry}=await import("/src/loreTypes.ts");
  const {saveBindingConfig,loadBindingConfig}=await import("/src/worldBookBindingStorage.ts");
  const {resolveWorldBookIds,selectWorldBooks}=await import("/src/worldBookBinding.ts");
  await db.characters.bulkPut([{id:"c1",name:"one",persona:"PRIVATE_PERSONA"},{id:"c2",name:"two",persona:"base"}]);
  await db.worlds.bulkPut([{id:"a",name:"a",description:"",createdAt:1},{id:"b",name:"b",description:"",createdAt:1}]);
  await db.worldProfiles.bulkPut([{id:"pa",worldId:"a",characterId:"c1",setting:"A"},{id:"pb",worldId:"b",characterId:"c1",setting:"B"},{id:"pa2",worldId:"a",characterId:"c2",setting:"A2"}]);
  const global={...newBook(),id:"global",global:true},ba={...newBook(),id:"bookA",worldIds:["a"]},bb={...newBook(),id:"bookB",worldIds:["b"]};
  await db.lorebooks.bulkPut([global,ba,bb]);
  await db.loreEntries.bulkPut([
   {...newEntry(global.id),id:"e",regex:true,primaryKeys:["/暗号/"],content:"TEMP_RULE"},
   {...newEntry(ba.id),id:"ae",constant:true,content:"ONLY_A"},
   {...newEntry(bb.id),id:"be",constant:true,content:"ONLY_B"},
  ]);
  const cs=await Promise.all([getConversation("c1","a"),getConversation("c2","a")]);
  for(const [i,c] of cs.entries()){
   await db.messages.bulkPut([{id:`u-${i}`,conversationId:c.id,role:"user",content:"你好暗号",createdAt:1},{id:`ai-${i}`,conversationId:c.id,role:"assistant",content:"旧的暗号",createdAt:2},{id:`last-${i}`,conversationId:c.id,role:"user",content:"午饭安排",createdAt:3}]);
  }
  // No binding stored: legacy scope applies (world a -> ONLY_A, global -> TEMP_RULE).
  const before=await Promise.all(cs.map(async c=>(await buildContext(c)).filter(m=>m.role==="system").map(m=>m.content).join("\n")));
  // Bind c1/chat to bookB only: c1 world-a must now see ONLY_B, not ONLY_A/TEMP_RULE;
  // c2 has no character binding, so it keeps the legacy scope (ONLY_A + TEMP_RULE).
  saveBindingConfig(db.name,{globalDefaults:{},characterBindings:[{characterId:"c1",defaults:{worldBookIds:["bookB"]},appOverrides:{}}]});
  const after=await Promise.all(cs.map(async c=>(await buildContext(c)).filter(m=>m.role==="system").map(m=>m.content).join("\n")));
  // Merge order: global -> appDefaults -> character defaults -> character appOverrides, later non-empty wins.
  const bindings={globalDefaults:{worldBookIds:["global"]},appDefaults:{chat:{worldBookIds:["bookA"]}},characterBindings:[{characterId:"c1",defaults:{worldBookIds:["bookB"]},appOverrides:{chat:{worldBookIds:["global","bookA"]}}}]};
  const merged=resolveWorldBookIds(bindings,"c1","chat");
  const emptyOverride=resolveWorldBookIds({globalDefaults:{worldBookIds:["global"]},characterBindings:[{characterId:"c1",defaults:{},appOverrides:{chat:{worldBookIds:[]}}}]},"c1","chat");
  const unbound=resolveWorldBookIds(bindings,"c2","chat");
  const disabled=selectWorldBooks([global,ba,bb],{characterId:"c1",appId:"chat",mode:"world",worldId:"a",bindings,enableWorldBooks:false});
  return {before,after,merged,emptyOverride,unbound,disabledSelected:disabled.selected.length,loaded:loadBindingConfig(db.name)?.characterBindings[0]?.characterId};
 });
 expect(r.before[0]).toContain("ONLY_A");expect(r.before[0]).not.toContain("ONLY_B");expect(r.before[0]).toContain("TEMP_RULE");
 expect(r.after[0]).toContain("ONLY_B");expect(r.after[0]).not.toContain("ONLY_A");expect(r.after[0]).not.toContain("TEMP_RULE");
 expect(r.after[1]).toContain("ONLY_A");expect(r.after[1]).not.toContain("ONLY_B");expect(r.after[1]).toContain("TEMP_RULE");
 expect(r.merged).toEqual(["global","bookA"]);
 expect(r.emptyOverride).toEqual(["global"]);
 expect(r.unbound).toEqual(["bookA"]);
 expect(r.disabledSelected).toBe(0);
 expect(r.loaded).toBe("c1");
});
