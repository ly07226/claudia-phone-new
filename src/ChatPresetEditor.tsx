import {useState} from 'react';
import {db} from './store';
import {readChatPresets,importChatPreset,exportChatPreset,DISABLED_PRESET_ID} from './chatPresets';
import {savePresets,createPreset} from './chatPresetStorage';
import {buildProcessingOrder} from './promptAssembler';
import type {PresetConfig} from './promptTypes';
/** Edits only presets. Character text remains exclusively in the character card. */
export function ChatPresetEditor({selected,onSelect}:{selected?:string;onSelect:(id:string)=>Promise<void>}){
 const [initial]=useState(()=>{try{return {presets:readChatPresets(db.name),error:''};}catch{return {presets:[] as PresetConfig[],error:'预设读取失败，原配置未覆盖。'};}});
 const [presets,setPresets]=useState(initial.presets);
 const [text,setText]=useState(''),[error,setError]=useState(initial.error);
 const chosen=presets.find(p=>p.id===selected)||(!selected?presets.find(p=>p.builtIn):undefined);
 function save(next:PresetConfig){try{readChatPresets(db.name);const rows=presets.map(p=>p.id===next.id?next:p);savePresets(rows);setPresets(rows);setError('');}catch{setError('预设保存失败，原数据未清除。');}}
 async function choose(id:string){try{await onSelect(id);setError('');}catch{setError('会话预设选择保存失败。');}}
 return <section aria-label="提示词预设"><h3>提示词预设</h3><label>当前预设<select aria-label="当前预设" value={selected||''} onChange={e=>void choose(e.target.value)}><option value="">内置默认</option><option value={DISABLED_PRESET_ID}>关闭预设（仅聊天历史）</option>{presets.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
 <p className="hint">人物正文始终从人物卡读取。关闭标记后不会额外补入（除非打开下方的世界书兜底）；顺序决定本次请求的位置。</p>
 {chosen&&<><label>预设名称<input aria-label="预设名称" value={chosen.name} onChange={e=>save({...chosen,name:e.target.value})}/></label>
 <label><input type="checkbox" aria-label="世界书兜底" checked={chosen.worldBookFallback===true} onChange={e=>save({...chosen,worldBookFallback:e.target.checked})}/>世界书兜底：预设省略或关闭世界书标记时，仍注入已激活的世界书条目（默认关闭，关闭即按原版只按预设注入）</label>
 <ol>{buildProcessingOrder(chosen).map((p,i,all)=><li key={p.identifier}><label><input type="checkbox" aria-label={`启用 ${p.name}`} checked={p.enabled!==false} onChange={e=>save({...chosen,prompts:chosen.prompts.map(x=>x.identifier===p.identifier?{...x,enabled:e.target.checked}:x),prompt_order:all.map(x=>({identifier:x.identifier,enabled:x.identifier===p.identifier?e.target.checked:x.enabled!==false}))})}/>{p.name}</label><button disabled={!i} aria-label={`上移 ${p.name}`} onClick={()=>{const order=all.map(x=>({identifier:x.identifier,enabled:x.enabled!==false}));[order[i-1],order[i]]=[order[i],order[i-1]];save({...chosen,prompt_order:order});}}>↑</button>{!p.marker&&<details><summary>编辑内容</summary><textarea aria-label={`内容 ${p.name}`} value={p.content} onChange={e=>save({...chosen,prompts:chosen.prompts.map(x=>x.identifier===p.identifier?{...x,content:e.target.value}:x)})}/></details>}</li>)}</ol>
 <button onClick={()=>setText(exportChatPreset(db.name,chosen.id))}>导出预设</button><button disabled={chosen.builtIn} onClick={()=>{try{readChatPresets(db.name);const rows=presets.filter(p=>p.id!==chosen.id);savePresets(rows);setPresets(rows);void choose('');}catch{setError('删除失败');}}}>删除自定义预设</button></>}
 <button onClick={()=>{try{readChatPresets(db.name);const p=createPreset('自定义预设');const rows=[...readChatPresets(db.name),p];savePresets(rows);setPresets(rows);void choose(p.id);}catch{setError('创建失败');}}}>新建预设</button>
 <label>预设 JSON<textarea aria-label="预设 JSON" value={text} onChange={e=>setText(e.target.value)}/></label><button onClick={()=>{try{const p=importChatPreset(db.name,text);setPresets(readChatPresets(db.name));void choose(p.id);setError('');}catch(e){setError(e instanceof Error?e.message:'导入失败');}}}>导入预设</button>{error&&<p role="alert">{error}</p>}</section>;
}
