import {test,expect} from "@playwright/test";
async function ready(page:any){await page.goto("/");await expect(page.locator(".desktop")).toBeVisible();}

test("世界书全角色通用：同一世界的两个角色读到同一批书；旧绑定配置不再起作用",async({page})=>{
 await ready(page);
 const r=await page.evaluate(async()=>{
  const {db}=await import("/src/store.ts");
  const {getConversation}=await import("/src/chatService.ts");
  const {buildContext}=await import("/src/chatContext.ts");
  const {newBook,newEntry}=await import("/src/loreTypes.ts");
  const {selectWorldBooks}=await import("/src/worldBookScope.ts");
  await db.characters.bulkPut([{id:"c1",name:"one",persona:"PRIVATE_PERSONA"},{id:"c2",name:"two",persona:"base"}]);
  await db.worlds.bulkPut([{id:"a",name:"a",description:"",createdAt:1},{id:"b",name:"b",description:"",createdAt:1}]);
  await db.worldProfiles.bulkPut([{id:"pa",worldId:"a",characterId:"c1",setting:"A"},{id:"pb",worldId:"b",characterId:"c1",setting:"B"},{id:"pa2",worldId:"a",characterId:"c2",setting:"A2"}]);
  const global={...newBook(),id:"global",global:true},ba={...newBook(),id:"bookA",global:false,worldIds:["a"]},bb={...newBook(),id:"bookB",global:false,worldIds:["b"]};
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
  // No stored binding: world a -> ONLY_A, global -> TEMP_RULE, for both characters.
  const before=await Promise.all(cs.map(async c=>(await buildContext(c)).filter(m=>m.role==="system").map(m=>m.content).join("\n")));
  // A leftover binding config in localStorage must be ignored: c1 must still
  // see ONLY_A + TEMP_RULE, not ONLY_B.
  localStorage.setItem('claudia:float:bindings:'+encodeURIComponent(db.name),JSON.stringify({globalDefaults:{},characterBindings:[{characterId:"c1",defaults:{worldBookIds:["bookB"]},appOverrides:{}}]}));
  const after=await Promise.all(cs.map(async c=>(await buildContext(c)).filter(m=>m.role==="system").map(m=>m.content).join("\n")));
  // Direct scope check: disabled books never inject, other worlds stay out.
  const disabledBook={...newBook(),id:"off",global:true,enabled:false};
  const scoped=selectWorldBooks([global,ba,bb,disabledBook],{mode:"world",worldId:"a"});
  const daily=selectWorldBooks([global,ba,bb],{mode:"daily"});
  return {before,after,scopedIds:scoped.selected.map(b=>b.id),scopedSkipped:scoped.skipped,dailyIds:daily.selected.map(b=>b.id)};
 });
 // Both characters in world a see the same books.
 expect(r.before[0]).toContain("ONLY_A");expect(r.before[0]).not.toContain("ONLY_B");expect(r.before[0]).toContain("TEMP_RULE");
 expect(r.before[1]).toContain("ONLY_A");expect(r.before[1]).not.toContain("ONLY_B");expect(r.before[1]).toContain("TEMP_RULE");
 // Leftover binding config changes nothing.
 expect(r.after[0]).toContain("ONLY_A");expect(r.after[0]).not.toContain("ONLY_B");expect(r.after[0]).toContain("TEMP_RULE");
 expect(r.after[1]).toContain("ONLY_A");expect(r.after[1]).not.toContain("ONLY_B");expect(r.after[1]).toContain("TEMP_RULE");
 // Direct scope check.
 expect(r.scopedIds).toEqual(["global","bookA"]);
 expect(r.scopedSkipped.find(s=>s.lorebookId==="off")?.reason).toBe("book-disabled");
 expect(r.scopedSkipped.find(s=>s.lorebookId==="bookB")?.reason).toBe("out-of-scope");
 // Daily conversations only see global books.
 expect(r.dailyIds).toEqual(["global"]);
});
