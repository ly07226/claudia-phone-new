import {expect} from '@playwright/test';
/** Protocol-equivalent text, without assuming a single system message or a single Gemini part. */
export function messageText(message:any):string {
 if(typeof message.content==='string')return message.content;
 return (message.parts??message.content??[]).flatMap((p:any)=>typeof p.text==='string'?[p.text]:[]).join('\n');
}
export function systemText(body:any,provider:string){return provider==='gemini'?(body.systemInstruction?.parts??[]).map((p:any)=>p.text??'').join('\n'):body.messages.filter((m:any)=>m.role==='system').map(messageText).join('\n\n');}
export function contextSystem(messages:any[]){return messages.filter(m=>m.role==='system').map(messageText).join('\n\n');}
export function expectCurrentUser(body:any,provider:string,text:string){
 const messages=provider==='gemini'?body.contents:body.messages;
 const parts=messages.filter((m:any)=>m.role==='user').flatMap((m:any)=>provider==='gemini'?m.parts.filter((p:any)=>typeof p.text==='string').map((p:any)=>p.text):[messageText(m)]);
 const dialogue=parts.filter((s:string)=>!/^\s*<\/?shortTermMemory>\s*$/.test(s));
 expect(dialogue.at(-1)).toBe(text);
 expect(parts.filter((s:string)=>s===text)).toHaveLength(1);
}
export function expectContextUser(messages:any[],text:string){expect(messages.filter(m=>m.role==='user').at(-1)?.content).toBe(text);expect(messages.filter(m=>m.role==='user'&&m.content===text)).toHaveLength(1);}
