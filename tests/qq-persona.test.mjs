import test from 'node:test';
import assert from 'node:assert/strict';
import {qqRequestContext,prepareQqRequestContext,validContextData} from '../supabase/functions/_shared/qqContext.mjs';

const persona='You are 角色A.\n独立人设A\n说话风格：温柔直接';
const base=[{role:'system',content:'旧的系统提示'},{role:'user',content:'你好'}];
const data={documents:[],includedQqIds:[],conversationId:'daily-a',characterId:'a',timelineId:'root',epoch:0,persona,personaSummary:'角色A：独立人设A'};

test('explicit persona is the first system message in the QQ request',()=>{
 const result=qqRequestContext(base,data,[],[],'你好');
 assert.equal(result[0].role,'system');
 assert.equal(result[0].content,persona);
 assert.ok(result.some(m=>m.content==='旧的系统提示'));
 assert.equal(result.filter(m=>m.content===persona).length,1);
});

test('persona is not duplicated when the snapshot already carries the whole persona block',()=>{
 const withPersona=[{role:'system',content:persona},{role:'user',content:'你好'}];
 const result=qqRequestContext(withPersona,data,[],[],'你好');
 assert.equal(result.filter(m=>m.content===persona).length,1);
});

test('persona is prepended when the snapshot only has the description part',()=>{
 const withMarker=[{role:'system',content:'You are 角色A.\n独立人设A\n世界：测试'},{role:'user',content:'你好'}];
 const result=qqRequestContext(withMarker,data,[],[],'你好');
 assert.equal(result[0].content,persona);
 assert.equal(result.filter(m=>m.content===persona).length,1);
});

test('persona survives the async lore path and stays first',async()=>{
 const program={book:{id:'b',enabled:true,scanDepth:30,charBudget:4000},entry:{id:'e',lorebookId:'b',enabled:true,constant:false,primaryKeys:['/marri(age|ed)/i'],secondaryKeys:[],selective:false,selectiveLogic:0,priority:1,insertionPosition:'after-profile',scanDepth:null,caseSensitive:false,regex:true,compatibilityIssues:[],content:'REGEX_LORE',createdAt:1}};
 const withLore={...data,documents:[{id:'lore:e',kind:'lore',content:JSON.stringify(program)}]};
 const result=await prepareQqRequestContext(base,withLore,[],[],'marriage');
 assert.ok(result[0].content.startsWith(persona));
 assert.match(JSON.stringify(result),/REGEX_LORE/);
});

test('no persona field means no extra system message is invented',()=>{
 const result=qqRequestContext(base,{...data,persona:undefined,personaSummary:undefined},[],[],'你好');
 assert.equal(result[0].content,'旧的系统提示');
});

test('persona field is validated: overlong persona is rejected',()=>{
 assert.equal(validContextData(data),true);
 assert.equal(validContextData({...data,persona:'x'.repeat(24001)}),false);
 assert.equal(validContextData({...data,personaSummary:'x'.repeat(201)}),false);
 assert.equal(validContextData({...data,persona:42}),false);
});
