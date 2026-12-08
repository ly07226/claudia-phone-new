import {test,expect} from '@playwright/test';
import {parseHeartVoice} from '../src/chatService';
import {readFileSync} from 'node:fs';

test('heart voice is separated from dialogue in one model response',()=>{
 const reply=parseHeartVoice('瞎说什么呢。\n什么地尽头。\n[心声]她怎么总爱胡思乱想。[/心声]');
 expect(reply.text).toBe('瞎说什么呢。\n什么地尽头。');
 expect(reply.heartVoice).toBe('她怎么总爱胡思乱想。');
});
test('truncated metadata never leaks into visible dialogue',()=>{
 expect(parseHeartVoice('有哥哥在。[心声]不能丢给用户的残片').text).toBe('有哥哥在。');
});
test('voice-only and truncated blocks never become dialogue',()=>{
 expect(parseHeartVoice('[心声]我不该说出口[/心声]')).toEqual({text:'',heartVoice:undefined});
 expect(parseHeartVoice('[心声]没有闭合')).toEqual({text:'',heartVoice:undefined});
 expect(parseHeartVoice('正常回复[心声]未闭合的内心')).toEqual({text:'正常回复',heartVoice:undefined});
});
test('ordinary replies without heart metadata are unchanged',()=>{
 expect(parseHeartVoice('有哥哥在。')).toEqual({text:'有哥哥在。',heartVoice:undefined});
});
test('bare heart-voice prefix at line start is extracted into the heart column',()=>{
 expect(parseHeartVoice('心声：我好难过。\n我不去。')).toEqual({text:'我不去。',heartVoice:'我好难过。'});
 expect(parseHeartVoice('我不去。\n心声：别赶我走。')).toEqual({text:'我不去。',heartVoice:'别赶我走。'});
 expect(parseHeartVoice('【心声】我好难过。\n我不去。')).toEqual({text:'我不去。',heartVoice:'我好难过。'});
});
test('heart-voice words inside normal dialogue are never mistaken for the label',()=>{
 expect(parseHeartVoice('我的心声是喜欢你。')).toEqual({text:'我的心声是喜欢你。',heartVoice:undefined});
 expect(parseHeartVoice('你状态不好，要不要休息一下？')).toEqual({text:'你状态不好，要不要休息一下？',heartVoice:undefined});
});
test('heart voice is only mounted after the first bubble',()=>{
 const source=readFileSync('src/MessageUI.tsx','utf8');
 expect(source).toContain('fragmentIndex===0 && heartVoice && heartOpen');
 expect(source).toContain('className="chat-heart-trigger"');
 expect(source).not.toContain('好感度');
 expect(source).not.toContain('占有欲');
});
