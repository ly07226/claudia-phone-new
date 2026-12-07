import {dataEqual} from './dataEqual';
import {setAutomationPreflight} from './automationRequests';
import {enqueueAutomation,automationStatus} from './automationQueue';
import {chatYield} from './chatCooperative';
import {summaryRequestBudget,splitSummaryInput,reviewIntervalSummary,mergeIntervalSummary} from './memorySummaryPlan';
import {summaryCapacityKey,summaryCapacityRecovered,summaryCapacityFull} from './summaryCapacity';
import {memoryScopeKey} from './memoryScopeKey';
import {withSummaryLock} from './summaryLock';
import {getSummaryApi} from './dedicatedSummaryApi';
import {classifySummaryError} from './memorySummaryErrors';
import {describeReplyFailure} from './replyFailure';
import {activeMessages} from './messagePath';
import {db} from './store';
import {getMemoryScope,listMemories,listMemoryRevisions,createMemories,sealMemorySummaryForks,prepareMemorySummaryForks,visibleSummaryReceipts} from './memoryStore';
import {timelineTables,ensureTimelineInTransaction,nodesForHead} from './timelines';
import {visibleMessage} from './messageBubbles';
import {summaryDuplicateIndex} from './memorySummaryQuality';
import {requestSummary,SummaryResponseError} from './memorySummaryRequest';
import {maybeBuildCoreMemory} from './memoryCoreBuilder';
import {SummaryFormatError,summaryPrompt} from './memorySummaryFormat';
export {parseSummary} from './memorySummaryFormat';
import {memoryTokenCost} from './memoryContext';
import {sha,utf8} from './backupFormat';
import {buildSummaryInputsCooperative} from './memorySummaryChunks';
import {taggedSummaryFingerprint as summarySourceFingerprint,summaryVerifier} from './summarySourceFingerprint';
import {memoryLimits,type MemoryScope} from './memoryTypes';
import {emptySummaryState,summaryLimits,summaryRejectionText,type SummaryFact,type SummaryTurn,type SummaryFailure,type MemorySummaryJob,type SummaryDiagnostic} from './memorySummaryTypes';
class SummaryReadError extends Error{constructor(){super('当前会话聊天记录读取失败，未调用模型；原聊天和已有记忆未修改。');this.name='SummaryReadError';}}
const tables=()=>[...timelineTables(),db.characters,db.worlds,db.worldProfiles];
const key=(turn:SummaryTurn)=>JSON.stringify([turn.userIds,turn.assistantId]);
const scopeKey=memoryScopeKey;
const labels={fact:'已发生事实',belief:'人物主观判断',speculation:'猜测（未证实）',pending:'未完成事项'};
const system=summaryPrompt;

export async function saveSummarySettings(scope:MemoryScope,enabled:boolean,interval:number){
 if(typeof enabled!=='boolean'||!Number.isInteger(interval)||interval<1||interval>summaryLimits.maxInterval)throw Error('总结间隔须为1～1000轮整数。');
 await db.transaction('rw',tables(),async()=>{await listMemories(scope);const c=(await db.conversations.get(scope.conversationId))!,state=structuredClone(c.memorySummary??emptySummaryState());state.enabled=enabled;state.interval=interval;await db.conversations.update(c.id,{memorySummary:state});});
}
type SourceMessage={role:string;content:string;images:number};
type ParsedSource={nodes:readonly {id:string;message:import('./chatTypes').Message}[];turns:{ref:SummaryTurn;nodeId:string;messages:SourceMessage[]}[];users:string[];messages:SourceMessage[];characters:number};
// Two bounded, immutable-source caches. Appending continues from the old tail;
// edits, restore and branch changes have different verified node identities.
const sourceCache=new Map<string,ParsedSource>();
async function snapshot(scope:MemoryScope,initialize=false){
 let c,t,nodes;try{c=(await db.conversations.get(scope.conversationId))!;
 t=initialize?await ensureTimelineInTransaction(c.id):c.activeTimelineId?await db.timelines.get(c.activeTimelineId):undefined;
 nodes=t?await nodesForHead(c.id,t.headNodeId,true):(await activeMessages(c.id)).map(message=>({id:'',message}));}catch{throw new SummaryReadError();}
 const previous=sourceCache.get(c.id);
 const cached=previous&&previous.nodes.length<=nodes.length&&(!previous.nodes.length||nodes[previous.nodes.length-1]===previous.nodes.at(-1))?previous:undefined;
 const turns:ParsedSource['turns']=cached?[...cached.turns]:[];let users:string[]=cached?[...cached.users]:[],messages:SourceMessage[]=cached?[...cached.messages]:[];
 let readChars=cached?.characters??0,deadline=performance.now()+6;
 for(let i=cached?.nodes.length??0;i<nodes.length;i++){const n=nodes[i];if(performance.now()>deadline){await chatYield();deadline=performance.now()+6;}const m=visibleMessage(n.message);readChars+=m.content.length;if(m.role==='user'){users.push(m.id);messages.push({role:'user',content:m.content,images:m.attachments?.length??0});}else if(m.role==='assistant'&&!m.replyInterruption&&users.length){messages.push({role:'assistant',content:m.content,images:0});turns.push({ref:{userIds:users,assistantId:m.id},nodeId:n.id,messages});users=[];messages=[];}}
 sourceCache.delete(c.id);sourceCache.set(c.id,{nodes,turns,users,messages,characters:readChars});if(sourceCache.size>2)sourceCache.delete(sourceCache.keys().next().value!);
 const done=new Set<string>();let unverified=0,changed=0;const coveredAssistantIds=new Set<string>();const verify=summaryVerifier(nodes.map(n=>n.message));
 const receipts=await visibleSummaryReceipts(scope);const validityById=new Map<string,Awaited<ReturnType<typeof verify>>>();
 for(let i=0;i<receipts.length;i+=64){const batch=receipts.slice(i,i+64);if(batch.every(r=>r.sourceFingerprint?.startsWith('s3:'))){const values=batch.map(verify);const results=values.every(v=>typeof v==='string')?values:await Promise.all(values);batch.forEach((r,j)=>validityById.set(r.id,results[j] as Awaited<ReturnType<typeof verify>>));}else for(const r of batch){const value=verify(r);validityById.set(r.id,typeof value==='string'?value:await value);}}
 for(const receipt of receipts){
  for(const turn of receipt.turns)coveredAssistantIds.add(turn.assistantId);
  const validity=validityById.get(receipt.id)!;
  // Preserve old progress without trusting old facts or billing a silent rebuild.
  if(validity==='unverified'){unverified++;}
  else if(validity==='changed'){changed++;continue;}
  for(const turn of receipt.turns)done.add(key(turn));
 }
 const read={messages:nodes.length,characters:readChars,rounds:turns.length,unanswered:users.length};
 return {read,t,nodes,unverified,changed,coveredAssistantIds,turns:turns.filter(turn=>!done.has(key(turn.ref)))};
}
export async function summaryStatus(scope:MemoryScope){
 return db.transaction('r',tables(),async()=>{await listMemories(scope);const c=(await db.conversations.get(scope.conversationId))!,state=c.memorySummary??emptySummaryState();const data=await snapshot(scope);const job=state.job&&scopeKey(state.job.scope)===scopeKey(scope)?state.job:undefined;
  return {read:data.read,enabled:state.enabled,interval:state.interval,pending:data.turns.length,unverified:data.unverified,changed:data.changed,requiresManualResume:state.requiresManualResume,deferUntilPending:state.deferUntilPending,receipts:(await visibleSummaryReceipts(scope)).length,busy:running.has(scope.conversationId)||state.job?.status==='running'&&Date.now()<state.job.leaseUntil,job,coreAttempt:c.memoryCoreAttempt};
 });
}
async function assertSummarySource(job:MemorySummaryJob,manual:boolean){
 const c=await db.conversations.get(job.scope.conversationId);if(!c||c.activeTimelineId!==job.timelineId||(c.timelineEpoch??0)!==job.epoch||c.memorySummary?.job?.id!==job.id||c.memorySummary.job.status!=='running'||(!manual&&!c.memorySummary.enabled)||Date.now()>job.leaseUntil)throw Error('stale-path');
 const t=await db.timelines.get(job.timelineId);const nodes=await nodesForHead(c.id,t?.headNodeId,true);if(await summarySourceFingerprint({turns:(c.memorySummary.checkpoint?.turns??[])},nodes.map(n=>n.message))!==job.sourceFingerprint)throw Error('stale-path');
}
function autoSummaryPaused(state:import('./memorySummaryTypes').MemorySummaryState){
 if(!state.requiresManualResume)return false;
 // Old transient/format checkpoints used a blanket manual flag. Permit one
 // bounded recovery, never reinterpret explicit quota/auth/safety failures.
 return !(state.autoRecoveries===undefined&&state.job?.status==='failed'&&['format','empty','interrupted','timeout','provider','stale-path'].includes(state.job.error??'')&&!['quota','auth','safety','configuration'].includes(state.job.failureKind??''));
}
interface Claim {job:MemorySummaryJob;turns:SummaryTurn[];inputs:string[];reviewTurns:{messages:{role:string;content:string}[]}[]}
/** Checkpoints no longer store full chunk texts. A stored checkpoint keeps
 * only SHA-256 hashes of its chunks; the texts are rebuilt from the source
 * messages and verified on resume. A hash mismatch means the source or the
 * chunking changed: the checkpoint is dropped and the interval is re-claimed
 * from scratch. Nothing the user wrote is lost — the source messages remain,
 * and only already-derived intermediate facts are re-derived. */
async function inputPlanHashes(inputs:string[]){return {hashes:await Promise.all(inputs.map(s=>sha(utf8(s))))};}
async function slimCheckpoint(cp:import('./memorySummaryTypes').SummaryCheckpoint){
 if(cp.inputs&&!cp.inputPlan)cp.inputPlan=await inputPlanHashes(cp.inputs);
 delete cp.inputs;
 return cp;
}
async function claim(scope:MemoryScope,manual:boolean,initialized=false):Promise<Claim|undefined>{
 const budget=summaryRequestBudget((await getSummaryApi(scope).catch(()=>({config:{maxTokens:3000}}))).config);
 const initial=await db.conversations.get(scope.conversationId);
 if(!initial||(!manual&&!initial.memorySummary?.enabled))return;
 const prepared=await db.transaction('r',tables(),async()=>{
  if(scopeKey(await getMemoryScope(scope.conversationId))!==scopeKey(scope)){if(manual)throw Error('总结作用域已变化，请刷新后重试');return;}
  await listMemories(scope);const c=(await db.conversations.get(scope.conversationId))!,state=structuredClone(c.memorySummary??emptySummaryState());
  const baselineTimeline=c.activeTimelineId?await db.timelines.get(c.activeTimelineId):undefined;
  const result=(claimed?:Claim,sealedStore?:import('./memoryTypes').MemoryStore)=>({base:c,baselineTimeline,state,claimed,sealedStore});
  if(summaryCapacityRecovered(c)&&state.job?.chunks===0&&!state.checkpoint?.completed.length){state.capacityBlocked=undefined;state.deferUntilPending=undefined;state.autoAttempt=undefined;state.requiresManualResume=undefined;}
  if(manual){state.requiresManualResume=undefined;state.autoRecoveries=0;}
  if(state.job?.status==='running'){if(Date.now()<state.job.leaseUntil)return;if(!manual){state.job={...state.job,status:'failed',error:'interrupted',finishedAt:Date.now()};state.requiresManualResume=false;return result();}}
  if(!manual&&!state.enabled)return;
  if(!manual&&state.job?.status==='failed'&&Date.now()-(state.job.finishedAt??state.job.startedAt)<30*60*1000)return;
  if(!manual&&state.requiresManualResume&&state.job?.status==='failed'&&!['format','empty','interrupted','timeout','provider','stale-path'].includes(state.job.error??''))return;
  if(!manual&&autoSummaryPaused(state))return;
  if(!manual&&state.job?.status==='failed'){if((state.autoRecoveries??0)>=1)return;state.autoRecoveries=(state.autoRecoveries??0)+1;}
  state.requiresManualResume=undefined;
  // A failed job is terminal for that attempt, never a permanent disable.
  // Explicit recovery resumes completed chunks; failed paid calls never retry on a new turn.

  if(!c.activeTimelineId)return {initializeTimeline:true as const,base:c};
  const data=await snapshot(scope);if(!data.t?.headNodeId)throw Error('state');
  // An edited/regenerated old round is not a new completed round. Only an
  // explicit manual request may rebuild its invalidated, preserved receipt.
  if(!manual)data.turns=data.turns.filter(t=>!data.coveredAssistantIds.has(t.ref.assistantId));
  // Legacy pending-count backoff is obsolete; new turns must not be a recovery prerequisite.
  if(state.deferUntilPending!==undefined){state.deferUntilPending=undefined;state.autoAttempt=undefined;}
  if(!data.turns.length||(!manual&&data.turns.length<state.interval&&!state.checkpoint))return;
  const sealedStore=await prepareMemorySummaryForks(scope);
  const full=summaryCapacityFull(c);if(full)state.capacityBlocked=summaryCapacityKey(c);
  // The user interval is a task, never an API-size cap. Resume the exact old
  // source prefix before starting a new interval, including legacy checkpoints.
  let group=full?[]:data.turns.slice(0,state.interval);
  const previous=state.checkpoint;
  if(previous&&state.job?.status!=='succeeded'&&scopeKey(previous.scope)===scopeKey(scope)&&previous.timelineId===data.t.id&&previous.turns.length&&JSON.stringify(data.turns.slice(0,previous.turns.length).map(x=>x.ref))===JSON.stringify(previous.turns))group=data.turns.slice(0,previous.turns.length);
  let inputs:string[]=[];let attemptedTokens=memoryTokenCost(system),oversized=false;
  if(group.length){
   attemptedTokens=memoryTokenCost(system)+memoryTokenCost(JSON.stringify(group.map(x=>x.messages)));
   try{inputs=await buildSummaryInputsCooperative(group,system,budget.input);}
   catch{oversized=true;}
  }
  // Preserve the full configured turn group; oversized turns are split into resumable bounded chunks.
  // Never silently discard raw turns to fit the budget.
  if(inputs.length>summaryLimits.maxChunks||inputs.reduce((n,s)=>n+memoryTokenCost(s),0)>8*1024*1024)oversized=true;
  const fits=group.length>0&&!oversized;
  const claimedSourceFingerprint=group.length?await summarySourceFingerprint({turns:group.map(x=>x.ref)},data.nodes.map(n=>n.message)):undefined;
  const resumeCandidate=previous&&scopeKey(previous.scope)===scopeKey(scope)&&previous.timelineId===data.t.id&&previous.throughNodeId===group.at(-1)?.nodeId&&JSON.stringify(previous.turns)===JSON.stringify(group.map(x=>x.ref))&&state.job?.sourceFingerprint===claimedSourceFingerprint;
  let resume=false;
  if(resumeCandidate){
    if(previous!.inputPlan){
      // The fresh build above already rebuilt the chunk texts from the
      // source messages; resume only if every chunk still hashes the same.
      const hashes=await inputPlanHashes(inputs);
      resume=hashes.hashes.length===previous!.inputPlan.hashes.length&&hashes.hashes.every((h,i)=>h===previous!.inputPlan!.hashes[i]);
    }else if(previous!.inputs){
      // Legacy checkpoint: trust its stored texts once, then slim it so the
      // bulky copy does not stay in storage for the rest of this job.
      inputs=previous!.inputs;
      resume=true;
      await slimCheckpoint(previous!);
    }
  }
  if(resume){if(manual||state.job?.status==='failed'){previous!.recoveries=0;previous!.attempts=inputs.map((_,i)=>previous!.completed[i]?previous!.attempts?.[i]??0:0);}}
  if(fits&&!resume&&previous?.completed.length){if((state.checkpointArchive?.length??0)>=3)throw Error('历史检查点保留容量已满，未丢弃原结果，也未请求模型。');state.checkpointArchive=[...(state.checkpointArchive??[]),await slimCheckpoint(structuredClone(previous))];}
  if(fits&&!resume)state.checkpoint={planVersion:2,attempts:inputs.map(()=>0),recoveries:0,scope:structuredClone(scope),timelineId:data.t.id,throughNodeId:group.at(-1)!.nodeId,turns:group.map(x=>x.ref),inputPlan:await inputPlanHashes(inputs),completed:[]};
  const job:MemorySummaryJob={rounds:group.length,failedChunks:0,recoveries:0,read:data.read,chunks:inputs.length,completedChunks:resume?previous!.completed.filter(Boolean).length:0,...(claimedSourceFingerprint?{sourceFingerprint:claimedSourceFingerprint}:{}),id:crypto.randomUUID(),scope:structuredClone(scope),epoch:c.timelineEpoch??0,timelineId:data.t.id,snapshotHeadId:data.t.headNodeId!,throughNodeId:group.at(-1)?.nodeId??data.t.headNodeId!,status:fits?'running':'failed',startedAt:Date.now(),leaseUntil:Date.now()+summaryLimits.leaseMs,...(!fits?{...(!full?{diagnostic:{version:1 as const,stage:'input' as const,code:'input-budget' as const,inputRounds:group.length,pendingRounds:data.turns.length,inputTokenEstimate:attemptedTokens}}:{}),error:full?'capacity' as const:'input-too-large' as const,finishedAt:Date.now()}:{})};
  if(!manual&&fits){
   const previous=state.autoAttempt;
   const count=previous?.throughNodeId===job.throughNodeId?previous.count+1:1;
   state.autoAttempt={throughNodeId:job.throughNodeId,count,pendingAtStart:data.turns.length};
  }
  if(!manual&&!fits){
   // A terminal local failure must not be retried on every foreground wake or chat turn.
   // Only a confirmed pre-request capacity block may reopen automatically.
   state.requiresManualResume=true;
   state.deferUntilPending=undefined;
   state.autoAttempt=undefined;
  }
  if(memoryTokenCost(JSON.stringify({...c,memorySummary:state}))>14*1024*1024)throw Error('capacity');
  state.job=job;
  return result(fits?{job,turns:group.map(x=>x.ref),inputs,reviewTurns:group}:undefined,sealedStore);
 });
 if(!prepared)return;
 if('initializeTimeline' in prepared){
  if(initialized)throw Error('stale-path');
  await db.transaction('rw',tables(),async()=>{
   const current=await db.conversations.get(scope.conversationId),base=prepared.base;
   if(!current||current.activeTimelineId!==base.activeTimelineId||current.timelineEpoch!==base.timelineEpoch||
    !dataEqual(current.memorySummary,base.memorySummary)||!dataEqual(current.memoryStore,base.memoryStore)||
    scopeKey(await getMemoryScope(scope.conversationId))!==scopeKey(scope))throw Error('stale-path');
   await ensureTimelineInTransaction(scope.conversationId);
  });
  return claim(scope,manual,true);
 }
 // No model call occurs until the exact source is checked again by execute().
 // Concurrent edits or checkpoint/setting changes invalidate this preparation;
 // never overwrite a newer task or a manual memory edit with a stale clone.
 return db.transaction('rw',tables(),async()=>{
  const current=await db.conversations.get(scope.conversationId),base=prepared.base;
  const timeline=current?.activeTimelineId?await db.timelines.get(current.activeTimelineId):undefined;
  if(!current||current.activeTimelineId!==base.activeTimelineId||current.timelineEpoch!==base.timelineEpoch||
   !dataEqual(timeline,prepared.baselineTimeline)||!dataEqual(current.memorySummary,base.memorySummary)||!dataEqual(current.memoryStore,base.memoryStore)||
   scopeKey(await getMemoryScope(scope.conversationId))!==scopeKey(scope))throw Error('stale-path');
  await db.conversations.update(current.id,{memorySummary:prepared.state,...(prepared.sealedStore?{memoryStore:prepared.sealedStore}:{})});
  return prepared.claimed;
 });
}
async function fail(job:MemorySummaryJob,error:SummaryFailure,diagnostic?:SummaryDiagnostic,decision?:ReturnType<typeof classifySummaryError>,manual=false){
 await db.transaction('rw',db.conversations,async()=>{const c=await db.conversations.get(job.scope.conversationId);if(c?.memorySummary?.job?.id!==job.id)return;const state=structuredClone(c.memorySummary);// Failed automatic jobs pause for explicit recovery, not additional chat turns.
  state.requiresManualResume=(decision&&['quota','auth','safety','configuration'].includes(decision.kind))||(state.autoRecoveries??0)>=1||!['format','empty','interrupted','timeout','provider','stale-path'].includes(error);state.deferUntilPending=undefined;if(error==='capacity')state.capacityBlocked=summaryCapacityKey(c);state.job={...state.job!,status:'failed',failedChunks:1,error,...(decision?{retryable:decision.retry,failureKind:decision.kind}:{}),...(job.failureHttpStatus?{failureHttpStatus:job.failureHttpStatus}:{}),...(job.failureReason?{failureReason:job.failureReason}:{}),...(job.failureServiceCode?{failureServiceCode:job.failureServiceCode}:{}),...(diagnostic?{diagnostic}:{}),finishedAt:Date.now()};
  if(state.autoAttempt?.throughNodeId===job.throughNodeId)state.autoAttempt=undefined;
  await db.conversations.update(c.id,{memorySummary:state});});
}
async function execute(scope:MemoryScope,manual:boolean,assertLease:()=>Promise<void>,admitted:()=>boolean){
 let claimed:Claim|undefined;try{claimed=await claim(scope,manual);}catch(e){if(manual)throw e;return;}if(!claimed)return;
 const {job}=claimed;let deferredError:unknown;let suspended=false;let failure:SummaryFailure='provider',diagnostic:SummaryDiagnostic|undefined;const controller=new AbortController();
 const onHide=()=>{},onLeave=()=>{suspended=true;controller.abort();};document.addEventListener('visibilitychange',onHide);window.addEventListener('pagehide',onLeave);
 try{
  const c=await db.conversations.get(scope.conversationId);if(!c)throw Error('stale-path');
  const {config,key:apiKey}=await getSummaryApi(scope);
  setAutomationPreflight(controller.signal,async()=>{if(!admitted()){failure='interrupted';throw Error('interrupted')}await assertLease();job.leaseUntil=Date.now()+summaryLimits.leaseMs;await db.transaction('rw',tables(),async()=>{await assertSummarySource(job,manual);const c=(await db.conversations.get(scope.conversationId))!;await db.conversations.update(c.id,{memorySummary:{...c.memorySummary!,job:{...c.memorySummary!.job!,leaseUntil:job.leaseUntil}}});});});

  failure='format';const facts:SummaryFact[]=[];const inputForFact=new Map<SummaryFact,number>();
  let failedRequests=0;
  const stats={candidates:0,accepted:0,rejected:0,reasons:{} as Record<string,number>};
  for(let index=0;index<claimed.inputs.length;index++){
   failure='stale-path';await db.transaction('r',tables(),()=>assertSummarySource(job,manual));
   const input=claimed.inputs[index];
   const saved=(await db.conversations.get(scope.conversationId))?.memorySummary?.checkpoint;
   if(saved&&saved.throughNodeId===job.throughNodeId&&saved.timelineId===job.timelineId&&saved.completed[index]){
    try{const part=saved.completed[index]!,reviewed={facts:part.facts};
    for(const f of reviewed.facts)inputForFact.set(f,index);facts.push(...reviewed.facts);
    const countsValid=[part.candidates,part.accepted,part.rejected].every(n=>Number.isSafeInteger(n)&&n>=0)&&part.accepted===part.facts.length&&part.candidates===part.accepted+part.rejected&&part.reasons&&Object.entries(part.reasons).every(([k,n])=>Object.hasOwn(summaryRejectionText,k)&&Number.isSafeInteger(n)&&n>=0)&&Object.values(part.reasons).reduce((a,b)=>a+b,0)===part.rejected;
    stats.candidates+=countsValid?part.candidates:part.facts.length;stats.accepted+=reviewed.facts.length;stats.rejected+=(countsValid?part.rejected:0);for(const [reason,count] of Object.entries(countsValid?part.reasons:{}))stats.reasons[reason]=(stats.reasons[reason]??0)+count;continue;
    }catch(e){if(!(e instanceof SummaryFormatError))throw e;/* Explicit recovery may regenerate an invalid old fragment, never a verified one. */}
   }
   const before=facts.length;
   // Persist intent before a paid call. A crashed/closed page can only replay
   // that unknown attempt after explicit manual recovery, never a wake event.
   await db.transaction('rw',db.conversations,async()=>{const c=await db.conversations.get(scope.conversationId);const state=structuredClone(c?.memorySummary);if(!state?.checkpoint||state.job?.id!==job.id)throw Error('stale-path');state.checkpoint.inflight=index;state.job.leaseUntil=Date.now()+summaryLimits.leaseMs;job.leaseUntil=state.job.leaseUntil;await db.conversations.update(scope.conversationId,{memorySummary:state});});
   let raw:string,batch!:ReturnType<typeof reviewIntervalSummary>;
   try{failure='provider';raw=await requestSummary(config,apiKey,input,controller.signal);failure='format';batch=reviewIntervalSummary(raw,input,claimed!.reviewTurns);}
   catch(error){
    // Two failed responses per execution: retain successful chunks, then cooldown/manual recovery.
    if(++failedRequests>=2)throw error;
    if(error instanceof SummaryFormatError)diagnostic={...error.diagnostic,outputTokenLimit:summaryRequestBudget(config).output};
    const code=error instanceof SummaryResponseError||error instanceof SummaryFormatError?error.diagnostic.code:undefined;
    if(['truncated','json-syntax','root-shape','input-budget'].includes(code??'')){
     let recovered=false;
     await db.transaction('rw',tables(),async()=>{await assertSummarySource(job,manual);const c=await db.conversations.get(scope.conversationId);const state=structuredClone(c!.memorySummary!);const cp=state.checkpoint!;const tries=cp.attempts?.[index]??0;
      if((cp.recoveries??0)>=summaryLimits.maxRecoveries||tries>=2)return;
      const parts=splitSummaryInput(input);if(!parts.length||claimed!.inputs.length+parts.length-1>summaryLimits.maxChunks)return;
      cp.attempts??=claimed!.inputs.map(()=>0);if(index<cp.completed.length)cp.completed.splice(index,1,...parts.map(()=>null));cp.attempts.splice(index,1,...parts.map(()=>tries+1));cp.recoveries=(cp.recoveries??0)+1;delete cp.inflight;
      cp.inputPlan=await inputPlanHashes([...claimed!.inputs.slice(0,index),...parts,...claimed!.inputs.slice(index+1)]);
      state.job!.chunks=claimed!.inputs.length+parts.length-1;state.job!.recoveries=cp.recoveries;job.chunks=state.job!.chunks;job.recoveries=cp.recoveries;claimed!.inputs.splice(index,1,...parts);await db.conversations.update(scope.conversationId,{memorySummary:state});recovered=true;
     });
     if(recovered){index--;continue;}
    }
    if(code&&['truncated','json-syntax','root-shape','invalid-quality','blocked','empty-output','reasoning-only','response-shape'].includes(code)&&!controller.signal.aborted){deferredError=error;continue;}
    throw error;
   }
   if(controller.signal.aborted||Date.now()>job.leaseUntil){failure='interrupted';throw Error('interrupted');}
   failure='format';try{
    // Keep only source-recoverable candidates; optional metadata is not a batch gate.
    const selected={accepted:batch.facts,rejected:batch.rejected};
    for(const f of selected.accepted)inputForFact.set(f,index);facts.push(...selected.accepted);stats.candidates+=batch.candidates;stats.accepted+=selected.accepted.length;
    stats.rejected+=batch.rejected.length;const reasons:Record<string,number>={};for(const r of batch.rejected){stats.reasons[r.reason]=(stats.reasons[r.reason]??0)+1;reasons[r.reason]=(reasons[r.reason]??0)+1;}

    failure='stale-path';await db.transaction('rw',tables(),async()=>{await assertSummarySource(job,true);const latest=await db.conversations.get(scope.conversationId);const state=latest?.memorySummary;if(!state||state.job?.id!==job.id||!state.checkpoint||state.checkpoint.throughNodeId!==job.throughNodeId)throw Error('stale-path');const next=structuredClone(state);if(next.job){next.job.completedChunks=next.checkpoint!.completed.filter(Boolean).length+1;next.job.failedChunks=0;next.job.leaseUntil=Date.now()+summaryLimits.leaseMs;job.leaseUntil=next.job.leaseUntil;}delete next.checkpoint!.inflight;next.checkpoint!.completed[index]={facts:facts.slice(before),candidates:batch.candidates,accepted:selected.accepted.length,rejected:batch.rejected.length,reasons};if(memoryTokenCost(JSON.stringify({...latest,memorySummary:next}))>14*1024*1024){failure='capacity';throw Error('capacity');}await db.conversations.update(scope.conversationId,{memorySummary:next});});
   }catch(e){if((e as Error).message==='empty')failure='empty';if(e instanceof SummaryFormatError)diagnostic={...e.diagnostic,receivedChars:raw.length,outputTokenLimit:Math.min(config.maxTokens,summaryLimits.outputTokens)};throw e;}
  }
  if(deferredError)throw deferredError;
  const sourcePosition=(fact:SummaryFact)=>{const input=JSON.parse(claimed!.inputs[inputForFact.get(fact)!]);return Math.max(0,...(fact.quality?.evidence??[]).map(e=>input[e.turn-1]?.find((m:any)=>m.role===e.role&&m.content.includes(e.quote))?.turnIndex??0));};
  const positions=new Map(facts.map(f=>[f,sourcePosition(f)]));facts.sort((a,b)=>positions.get(a)!-positions.get(b)!);
  job.completedChunks=claimed.inputs.length;job.selection=stats;
  // A single bounded, chronological event digest belongs to the whole configured
  // interval, never to an individual API chunk. It is separate from raw messages.
  const groupSummary=mergeIntervalSummary(facts,facts.map(f=>{const i=inputForFact.get(f)!;const parsed=JSON.parse(claimed!.inputs[i]);return parsed[(f.quality?.evidence[0]?.turn??1)-1]?.[0]?.turnIndex??0;}));

  failure='stale-path';
  await db.transaction('rw',tables(),async()=>{
   if(controller.signal.aborted||Date.now()>job.leaseUntil){failure='interrupted';throw Error('interrupted');}
   const current=(await db.conversations.get(scope.conversationId));if(!current||(!manual&&!current.memorySummary?.enabled)||current.memorySummary?.job?.id!==job.id||current.memorySummary.job.status!=='running'||current.activeTimelineId!==job.timelineId||(current.timelineEpoch??0)!==job.epoch)throw Error('stale-path');
   const nodes=await nodesForHead(current.id,(await db.timelines.get(job.timelineId))?.headNodeId);if(!nodes.some(n=>n.id===job.snapshotHeadId))throw Error('stale-path');
   await sealMemorySummaryForks(scope);
   const state=structuredClone((await db.conversations.get(current.id))!.memorySummary!);if(state.receipts.length>=summaryLimits.receipts){failure='capacity';throw Error('capacity');}
   // Include tombstones/previous revisions too: a deleted or manually edited auto
   // fact must not be recreated merely because a later summary repeats its text.
   // Validate the exact source BEFORE writing any derived facts. The original
   // immutable path may still exist after an edit or branch change.
   const currentPath=await nodesForHead(current.id,(await db.timelines.get(job.timelineId))?.headNodeId);
   const sourceFingerprint=await summarySourceFingerprint({turns:claimed!.turns},currentPath.map(n=>n.message));
   if(!sourceFingerprint||!job.sourceFingerprint||sourceFingerprint!==job.sourceFingerprint){failure='stale-path';throw Error('summary source changed');}
   // The active timeline is the authoritative source for this claimed batch.
   // activeMessages() already resolves the selected timeline when one exists.
   // A second projection read is redundant after verifying this same snapshot.
   // Do not reject a verified immutable batch merely because that projection differs.
   const all=await listMemoryRevisions(scope);
   const known=summaryDuplicateIndex(all.map(e=>e.content));
   const pending:SummaryFact[]=[];
   let compareDeadline=performance.now()+6;
   for(const fact of facts){if(performance.now()>compareDeadline){await chatYield();compareDeadline=performance.now()+6;}if(known.has(fact)){continue;}known.add(fact);pending.push(fact);}
   // Capacity is checked for the whole batch, before the first memory write.
   // Never leave a partially committed group when storage fills up.
   const memoryState=(await db.conversations.get(current.id))?.memoryStore;
   const used=memoryState?.entries.length??0;
   const chars=(memoryState?.entries??[]).reduce((n,e)=>n+e.content.length,0);
   const requiredChars=pending.reduce((n,f)=>n+`【${labels[f.type]}】${f.content}`.length,0);
   if(used+pending.length>memoryLimits.events||chars+requiredChars>memoryLimits.totalChars||pending.some(f=>`【${labels[f.type]}】${f.content}`.length>memoryLimits.entryChars)){failure='capacity';throw Error('capacity');}
   let added=0,duplicates=facts.length-pending.length;const memoryInputs:import('./memoryTypes').MemoryInput[]=[];
   for(const fact of pending){failure='state';const input=JSON.parse(claimed!.inputs[inputForFact.get(fact)!]) as {role:string;content:string;turnIndex?:number}[][];const quality=fact.quality?{...fact.quality,evidence:fact.quality.evidence.map(e=>{const part=input[e.turn-1]?.find(m=>m.role===e.role&&m.content.includes(e.quote));const turn=part?.turnIndex??claimed!.reviewTurns.findIndex(t=>t.messages.some(m=>m.role===e.role&&m.content.includes(e.quote)));if(turn<0||!claimed!.reviewTurns[turn]?.messages.some(m=>m.role===e.role&&m.content.includes(e.quote))){failure='stale-path';throw Error('stale-path');}return {...e,turn:turn+1};})}:undefined;memoryInputs.push({type:fact.type,quality,kind:fact.kind??(fact.quality?.importance==='high'&&['major-event','relationship','identity','boundary','ongoing-conflict','continuity'].includes(fact.quality.category)?'core':'long'),source:'auto',sourceReceiptId:job.id,content:`【${labels[fact.type]}】${fact.content}`});added++;}
   if(memoryInputs.length)await createMemories(scope,memoryInputs);
   state.requiresManualResume=undefined;state.capacityBlocked=undefined;state.checkpoint=undefined;state.autoRecoveries=0;state.autoAttempt=undefined;state.deferUntilPending=undefined;state.revision++;state.receipts.push({id:job.id,revision:state.revision,scope:structuredClone(scope),epoch:job.epoch,timelineId:job.timelineId,throughNodeId:job.throughNodeId,turns:claimed!.turns,sourceFingerprint,shortSummary:groupSummary,createdAt:Date.now(),added,duplicates,selection:job.selection});state.job={...job,status:'succeeded',finishedAt:Date.now(),added,duplicates};await db.conversations.update(current.id,{memorySummary:state});
  });
  // Second pass is best-effort and never changes a successful primary receipt.
  try{await maybeBuildCoreMemory(scope,false,admitted);}catch{/* Core synthesis is independent of primary progress. */}
 }catch(error){
   const decision=classifySummaryError(error,navigator.onLine);
   const providerDetail=describeReplyFailure(error);
   // Persist only a fixed diagnostic category and numeric HTTP status, never provider body or credentials.
   if(providerDetail.httpStatus)job.failureHttpStatus=providerDetail.httpStatus;
    if(providerDetail.serviceCode)job.failureServiceCode=providerDetail.serviceCode;
   job.failureReason=suspended?'state':controller.signal.aborted?'timeout':decision.reason==='unknown'?'unknown':decision.reason;
   // An aborted request is a timeout/interruption, not an unspecified provider error.
   if(controller.signal.aborted||error instanceof Error&&/abort|timeout|timed out|超时/i.test(error.message)){
    failure=suspended?'interrupted':'timeout';
   }
   // Preserve the actual failure category. A stale timeline/checkpoint or local
   // state error must not be reported as a provider failure after switching APIs.
   if(error instanceof SummaryResponseError){diagnostic=error.diagnostic;if(failure!=='timeout')failure=diagnostic.stage==='response'&&diagnostic.code!=='truncated'?'provider':'format';}
   else if(failure==='timeout'){/* Preserve explicit timeout classification. */}
   else if(decision.kind==='state'){
    // Do not overwrite the stage recorded immediately before the failing operation.
    // The previous catch collapsed capacity, interruption, checkpoint and source
    // validation failures into a misleading generic stale-path status.
    if(decision.reason==='state'&&!['capacity','stale-path','interrupted','input-too-large','format','empty','timeout','state'].includes(failure))failure='stale-path';
   }
   else if(decision.kind==='format')failure='format';
   else if(!['capacity','stale-path','interrupted','input-too-large','format','empty','state'].includes(failure))failure='provider';
   if(diagnostic)diagnostic={...diagnostic,inputRounds:claimed.turns.length,inputTokenEstimate:memoryTokenCost(system)+Math.max(...claimed.inputs.map(memoryTokenCost))};
   await fail(job,failure,diagnostic,{...decision,retry:manual&&decision.retry},manual).catch(()=>{});
  }finally{document.removeEventListener('visibilitychange',onHide);window.removeEventListener('pagehide',onLeave);}
}
const running=new Map<string,Promise<void>>();
export function runMemorySummary(scope:MemoryScope,manual=true,admitted:()=>boolean=()=>true){
 const old=running.get(scope.conversationId);if(old)return old;
 const task=Promise.resolve().then(()=>withSummaryLock('claudia-primary-summary:'+scope.conversationId,assertLease=>execute(scope,manual,assertLease,admitted),summaryLimits.leaseMs)).finally(()=>{if(running.get(scope.conversationId)===task)running.delete(scope.conversationId);});running.set(scope.conversationId,task);return task;
}
/** One automatic attempt per due group.
 * Paid failures remain paused for explicit recovery.
 * The failed group's turns are not marked as summarized.
 */
const autoLoops=new Set<string>();
const recoveryTimers=new Map<string,ReturnType<typeof setTimeout>>();
function scheduleSummaryRecovery(id:string,admitted:()=>boolean){if(recoveryTimers.has(id))return;recoveryTimers.set(id,setTimeout(()=>{recoveryTimers.delete(id);if(admitted())void tryAutoSummary(id,admitted).catch(()=>{});},30*60*1000));}
export async function tryAutoSummary(conversationId:string,admitted:()=>boolean=()=>true){
 if(!admitted()||autoLoops.has(conversationId)||!navigator.onLine||document.hidden)return;
 const c=await db.conversations.get(conversationId);
 if(!c?.memorySummary?.enabled)return;
 const saved=c.memorySummary,recovered=summaryCapacityRecovered(c)&&saved.job?.chunks===0&&!saved.checkpoint?.completed.length;
 // Cheap persisted eligibility first: failed/cooling jobs must not repeatedly
 // reconstruct a long source path merely because a scheduler wakes.
 if(autoSummaryPaused(saved)&&!recovered)return;
 if(saved.job?.status==='failed'&&Date.now()-(saved.job.finishedAt??saved.job.startedAt)<30*60*1000&&!recovered){scheduleSummaryRecovery(conversationId,admitted);return;}
 const scope=await getMemoryScope(conversationId);
 if(autoLoops.has(conversationId))return;
 autoLoops.add(conversationId);
 let continueBacklog=false;
 void enqueueAutomation('summary:'+conversationId,async()=>{
  if(!admitted())return;
  for(let group=0;group<1;group++){
   if(!navigator.onLine||document.hidden)break;
   const before=await summaryStatus(scope);
   const owner=await db.conversations.get(conversationId);const state=owner?.memorySummary;const recovered=owner&&summaryCapacityRecovered(owner)&&state?.job?.chunks===0&&!state.checkpoint?.completed.length;
   if(!state?.enabled||before.pending<before.interval&&!state.checkpoint)break;
   if(autoSummaryPaused(state)&&!recovered)break;
   if(state.job?.status==='failed'&&Date.now()-(state.job.finishedAt??state.job.startedAt)<30*60*1000&&!recovered){scheduleSummaryRecovery(conversationId,admitted);break;}
   // One attempt per due cycle. A failure is terminal for this cycle:
   // do not silently issue another paid API request, even for transient errors.
   // No pending-count backoff: failed work is paused until explicit recovery.
   if(!navigator.onLine||document.hidden)return;
   await runMemorySummary(scope,false,admitted);
   const current=(await db.conversations.get(conversationId))?.memorySummary;
   if(current?.job?.id===before.job?.id){if(current?.job?.status==='failed'&&!current.requiresManualResume)scheduleSummaryRecovery(conversationId,admitted);return;}
   const succeeded=current?.job?.status==='succeeded';
   if(current?.job?.status==='failed')automationStatus('summary:'+conversationId,{state:'failed',reason:current.job.error??'未完成',...(!current.requiresManualResume?{nextAt:(current.job.finishedAt??Date.now())+30*60000}:{})});
   if(!succeeded&&current?.job?.status!=='failed')return;
   if(succeeded)continueBacklog=true;
   if(!succeeded){
    if(!current?.requiresManualResume)scheduleSummaryRecovery(conversationId,admitted);
    break;
   }
  }
 }).catch(()=>{}).finally(()=>{autoLoops.delete(conversationId);if(continueBacklog&&admitted()&&!document.hidden&&navigator.onLine)setTimeout(()=>{if(admitted())void tryAutoSummary(conversationId,admitted).catch(()=>{})},0);});
}

export async function catchUpMemorySummaries(scope:MemoryScope){
 const initial=await summaryStatus(scope),groups=Math.min(100,Math.ceil(initial.pending/initial.interval));
 for(let i=0;i<groups;i++){const before=await summaryStatus(scope);if(!before.pending)break;await runMemorySummary(scope,true);const after=await summaryStatus(scope);if(after.job?.status!=='succeeded'||after.receipts<=before.receipts)break;}
}
