import {useState} from 'react';
import {db} from './store';
import {readChatPresets,importChatPreset,exportChatPreset,DISABLED_PRESET_ID} from './chatPresets';
import {savePresets,createPreset} from './chatPresetStorage';
import {buildProcessingOrder} from './promptAssembler';
import type {PresetConfig,Prompt} from './promptTypes';
/**
 * Edits only presets. Character text remains exclusively in the character card.
 *
 * Per-item fine tuning (Float-style, but only for the prompts this phone
 * already has — no Float-only entries are added here):
 * each entry can be toggled, marked as a marker, given a role, an injection
 * mode (relative order vs absolute depth) with an inject depth, and scope
 * tags; non-marker entries can edit their content. Order can be changed
 * with the up/down buttons or by dragging an entry. Every field has a
 * default, so old presets without the newer fields keep working as before.
 */
export function ChatPresetEditor({selected,onSelect}:{selected?:string;onSelect:(id:string)=>Promise<void>}){
 const [initial]=useState(()=>{try{return {presets:readChatPresets(db.name),error:''};}catch{return {presets:[] as PresetConfig[],error:'预设读取失败，原配置未覆盖。'};}});
 const [presets,setPresets]=useState(initial.presets);
 const [text,setText]=useState(''),[error,setError]=useState(initial.error);
 const [dragId,setDragId]=useState<string|null>(null);
 const chosen=presets.find(p=>p.id===selected)||(!selected?presets.find(p=>p.builtIn):undefined);
 function save(next:PresetConfig){try{readChatPresets(db.name);const rows=presets.map(p=>p.id===next.id?next:p);savePresets(rows);setPresets(rows);setError('');}catch{setError('预设保存失败，原数据未清除。');}}
 async function choose(id:string){try{await onSelect(id);setError('');}catch{setError('会话预设选择保存失败。');}}
 function ordered(p:PresetConfig){return buildProcessingOrder(p);}
 function patchPrompt(p:PresetConfig,identifier:string,patch:Partial<Prompt>):PresetConfig{
  const base=ordered(p).find(x=>x.identifier===identifier);
  const prompts=p.prompts.some(x=>x.identifier===identifier)
   ?p.prompts.map(x=>x.identifier===identifier?{...x,...patch}:x)
   :[...p.prompts,{...(base??{identifier,name:identifier,role:'system',content:'',injection_depth:0,enabled:true}),...patch}];
  const prompt_order=(p.prompt_order??prompts.map(x=>({identifier:x.identifier,enabled:x.enabled!==false}))).slice();
  if(!prompt_order.some(e=>e.identifier===identifier))prompt_order.push({identifier,enabled:patch.enabled!==false});
  return {...p,prompts,prompt_order};
 }
 function setEnabled(p:PresetConfig,identifier:string,enabled:boolean):PresetConfig{
  const next=patchPrompt(p,identifier,{enabled});
  return {...next,prompt_order:(next.prompt_order??[]).map(e=>e.identifier===identifier?{...e,enabled}:e)};
 }
 function reorder(p:PresetConfig,from:number,to:number):PresetConfig{
  const order=ordered(p).map(x=>x.identifier);
  if(from<0||to<0||from>=order.length||to>=order.length||from===to)return p;
  const [moved]=order.splice(from,1);order.splice(to,0,moved);
  const prompts=[...p.prompts].sort((a,b)=>{const ai=order.indexOf(a.identifier),bi=order.indexOf(b.identifier);return (ai<0?999:ai)-(bi<0?999:bi);});
  return {...p,prompts,prompt_order:order.map(identifier=>({identifier,enabled:(p.prompt_order?.find(e=>e.identifier===identifier)?.enabled)??(p.prompts.find(x=>x.identifier===identifier)?.enabled!==false)}))};
 }
 function addPrompt(p:PresetConfig){
  const identifier=`custom_${Date.now().toString(36)}`;
  const entry:Prompt={identifier,name:'新条目',role:'system',content:'',injection_depth:0,injection_position:0,enabled:true,marker:false};
  return {...p,prompts:[...p.prompts,entry],prompt_order:[...(p.prompt_order??p.prompts.map(x=>({identifier:x.identifier,enabled:x.enabled!==false}))),{identifier,enabled:true}]};
 }
 function deletePrompt(p:PresetConfig,identifier:string){
  return {...p,prompts:p.prompts.filter(x=>x.identifier!==identifier),prompt_order:(p.prompt_order??[]).filter(e=>e.identifier!==identifier)};
 }
 function effectiveTags(p:Prompt):string[]{
  if(p.tags&&p.tags.length)return p.tags;
  const legacy:string[]=[];
  if(p.featureTag)legacy.push(p.featureTag);
  if(p.followUpOnly)legacy.push('followup');
  return legacy;
 }
 return <section aria-label="提示词预设"><h3>提示词预设</h3><label>当前预设<select aria-label="当前预设" value={selected||''} onChange={e=>void choose(e.target.value)}><option value="">内置默认</option><option value={DISABLED_PRESET_ID}>关闭预设（仅聊天历史）</option>{presets.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
 <p className="hint">人物正文始终从人物卡读取。关闭标记后不会额外补入（除非打开下方的世界书兜底）；顺序决定本次请求的位置。</p>
 {chosen&&<><label>预设名称<input aria-label="预设名称" value={chosen.name} onChange={e=>save({...chosen,name:e.target.value})}/></label>
 <label><input type="checkbox" aria-label="世界书兜底" checked={chosen.worldBookFallback===true} onChange={e=>save({...chosen,worldBookFallback:e.target.checked})}/>世界书兜底：预设省略或关闭世界书标记时，仍注入已激活的世界书条目（默认关闭，关闭即按原版只按预设注入）</label>
 <p className="hint">每条点开“细调”可以改开关、Marker、注入方式、深度、角色和适用范围；拖动条目或用上下按钮可以调顺序。没填过的设置按老行为走，旧预设不受影响。</p>
 <ol>{ordered(chosen).map((p,i,all)=><li key={p.identifier} draggable onDragStart={()=>setDragId(p.identifier)} onDragOver={e=>e.preventDefault()} onDrop={()=>{if(dragId&&dragId!==p.identifier){save(reorder(chosen,all.findIndex(x=>x.identifier===dragId),i));}setDragId(null);}}>
 <label><input type="checkbox" aria-label={`启用 ${p.name}`} checked={(chosen.prompt_order?.find(e=>e.identifier===p.identifier)?.enabled)??(p.enabled!==false)} onChange={e=>save(setEnabled(chosen,p.identifier,e.target.checked))}/>{p.name}{p.marker?'（Marker）':''}</label>
 <button disabled={!i} aria-label={`上移 ${p.name}`} onClick={()=>save(reorder(chosen,i,i-1))}>↑</button>
 <button disabled={i>=all.length-1} aria-label={`下移 ${p.name}`} onClick={()=>save(reorder(chosen,i,i+1))}>↓</button>
 {!p.marker&&<button aria-label={`删除 ${p.name}`} onClick={()=>save(deletePrompt(chosen,p.identifier))}>删除</button>}
 <details><summary>细调 {p.name}</summary>
 <label><input type="checkbox" aria-label={`Marker ${p.name}`} checked={p.marker===true} onChange={e=>save(patchPrompt(chosen,p.identifier,{marker:e.target.checked}))}/>Marker：勾选表示这条是系统位（人设/世界书/记忆等动态内容），不勾选表示注入下面这段文字</label>
 <label>角色<select aria-label={`角色 ${p.name}`} value={p.role||'system'} onChange={e=>save(patchPrompt(chosen,p.identifier,{role:e.target.value}))}><option value="system">system</option><option value="user">user</option><option value="assistant">assistant</option></select></label>
 <label>注入方式<select aria-label={`注入方式 ${p.name}`} value={p.injection_position??0} onChange={e=>save(patchPrompt(chosen,p.identifier,{injection_position:Number(e.target.value)}))}><option value={0}>相对：按预设顺序排</option><option value={1}>指定深度：在固定层数插入</option></select></label>
 <label>Inject Depth<input aria-label={`Inject Depth ${p.name}`} type="number" min={0} max={100} value={p.injection_depth??0} onChange={e=>save(patchPrompt(chosen,p.identifier,{injection_depth:Math.max(0,Math.min(100,Number(e.target.value)||0))}))}/></label>
 <p className="hint">Inject Depth 只在“指定深度”时生效，数字越小离聊天记录越近。</p>
 <label>适用范围（标签，逗号分隔）<input aria-label={`适用范围 ${p.name}`} value={effectiveTags(p).join(', ')} onChange={e=>save(patchPrompt(chosen,p.identifier,{tags:e.target.value.split(',').map(s=>s.trim()).filter(Boolean),featureTag:undefined,followUpOnly:undefined}))}/></label>
 <p className="hint">留空表示所有场合都注入；填了标签时，只有这些标签全部命中才注入。</p>
 {!p.marker&&<label>内容<textarea aria-label={`内容 ${p.name}`} value={p.content} onChange={e=>save(patchPrompt(chosen,p.identifier,{content:e.target.value}))}/></label>}
 </details>
 </li>)}</ol>
 <button onClick={()=>save(addPrompt(chosen))}>新增条目</button>
 <button onClick={()=>setText(exportChatPreset(db.name,chosen.id))}>导出预设</button><button disabled={chosen.builtIn} onClick={()=>{try{readChatPresets(db.name);const rows=presets.filter(p=>p.id!==chosen.id);savePresets(rows);setPresets(rows);void choose('');}catch{setError('删除失败');}}}>删除自定义预设</button></>}
 <button onClick={()=>{try{readChatPresets(db.name);const p=createPreset('自定义预设');const rows=[...readChatPresets(db.name),p];savePresets(rows);setPresets(rows);void choose(p.id);}catch{setError('创建失败');}}}>新建预设</button>
 <label>预设 JSON<textarea aria-label="预设 JSON" value={text} onChange={e=>setText(e.target.value)}/></label><button onClick={()=>{try{const p=importChatPreset(db.name,text);setPresets(readChatPresets(db.name));void choose(p.id);setError('');}catch(e){setError(e instanceof Error?e.message:'导入失败');}}}>导入预设</button>{error&&<p role="alert">{error}</p>}</section>;
}
