import type Dexie from 'dexie';
import {bodyStore,bodyRef} from './canonicalChatBodies';
export interface ChatGarbageResult {state:'complete'|'paused'|'capacity';reason?:'legacy'|'busy'|'foreground';deletedNodes:number;deletedVariants:number;remaining:number;scannedNodes:number}
type Row=Record<string,any>;
type Node={id:string;owner:string;parent:string;messageId:string;variantId?:string;quote?:Row};
/** Reclaim ONLY unreachable graph metadata and parentless reply versions.
 * Original messages, revisions, snapshots, memory and all accessible branches
 * remain roots. The final proof and deletes share one native transaction. */
export function collectUnreachableChatData(database:Dexie,options:{admitted?:()=>boolean;limit?:number;maxNodes?:number}={}):Promise<ChatGarbageResult>{
 const admitted=options.admitted??(()=>true),limit=Math.max(1,Math.min(1024,options.limit??256));
 const empty:ChatGarbageResult={state:'paused',reason:'foreground',deletedNodes:0,deletedVariants:0,remaining:0,scannedNodes:0};
 if(!admitted())return Promise.resolve(empty);
 return new Promise((resolve,reject)=>{
  const native=database.backendDB(),names=['pathNodes','messages','messageVariants','messageRevisions','conversationSnapshots','conversations','timelines',bodyStore];
  const tx=native.transaction(names,'readwrite');let failure:Error|undefined,paused:ChatGarbageResult|undefined,result:ChatGarbageResult={...empty,state:'complete',reason:undefined};
  const stop=(reason:'legacy'|'busy'|'foreground')=>{if(paused||failure)return;paused={...empty,reason};try{tx.abort();}catch{}};
  const fail=()=>{if(paused||failure)return;failure=Error('历史引用或作用域不一致，未执行废弃数据清理。');failure.name='ChatStorageIntegrityError';try{tx.abort();}catch{}};
  tx.onerror=()=>{};tx.onabort=()=>paused?resolve(paused):reject(failure??tx.error??Error('历史清理事务已回滚。'));tx.oncomplete=()=>resolve(result);
  const count=tx.objectStore('pathNodes').count();count.onerror=()=>fail();
  count.onsuccess=()=>{
   if(count.result>(options.maxNodes??50000)){paused={...empty,state:'capacity',reason:undefined,scannedNodes:count.result};tx.abort();return;}
   const nodes=new Map<string,Node>(),messages=new Set<string>(),variants=new Set<string>(),msgNodes=new Map<string,string[]>();let pending=3;
   const nodeRead=tx.objectStore('pathNodes').openCursor();nodeRead.onerror=()=>fail();
   nodeRead.onsuccess=()=>{
    if(!admitted()){stop('foreground');return;}const cursor=nodeRead.result;if(!cursor){ready();return;}const n=cursor.value,m=n.message;
    if(typeof m?.content==='string'){stop('legacy');return;}
    if(typeof n.id!=='string'||typeof n.conversationId!=='string'||typeof n.parentNodeId!=='string'||typeof n.messageId!=='string'||m?.id!==n.messageId||m.conversationId!==n.conversationId||typeof m[bodyRef]!=='string'||n.role!==m.role){fail();return;}
    nodes.set(n.id,{id:n.id,owner:n.conversationId,parent:n.parentNodeId,messageId:n.messageId,variantId:n.variantId,quote:m.replyTo});const ids=msgNodes.get(n.messageId)??[];ids.push(n.id);msgNodes.set(n.messageId,ids);cursor.continue();
   };
   const messageKeys=tx.objectStore('messages').getAllKeys();messageKeys.onerror=()=>fail();messageKeys.onsuccess=()=>{for(const key of messageKeys.result){if(typeof key!=='string'){fail();return;}messages.add(key);}ready();};
   const variantKeys=tx.objectStore('messageVariants').getAllKeys();variantKeys.onerror=()=>fail();variantKeys.onsuccess=()=>{for(const key of variantKeys.result){if(typeof key!=='string'){fail();return;}variants.add(key);}ready();};
   function ready(){if(--pending===0)readRoots();}
   function readRoots(){
    const roots:string[]=[],queued=new Set<string>(),protectedMessages=new Set<string>(),protectedVariants=new Set<string>();
    const conversations=new Map<string,Row>(),timelines:Row[]=[],snapshots:Row[]=[],versionRows:{id:string;messageId:string}[]=[];
    const messageLengths=new Set([...messages,...msgNodes.keys()].map(id=>id.length)),nodeLengths=new Set([...nodes.keys()].map(id=>id.length)),variantLengths=new Set([...variants].map(id=>id.length));
    const addNode=(id:string)=>{if(!queued.has(id)){queued.add(id);roots.push(id);}};
    const addMessage=(id:string)=>{if(protectedMessages.has(id))return;protectedMessages.add(id);for(const node of msgNodes.get(id)??[])addNode(node);};
    const collect=(value:unknown)=>{
     const stack:unknown[]=[value],seen=new WeakSet<object>();
     while(stack.length){const v=stack.pop();if(typeof v==='string'){if(nodeLengths.has(v.length)&&nodes.has(v))addNode(v);if(messageLengths.has(v.length)&&(messages.has(v)||msgNodes.has(v)))addMessage(v);if(variantLengths.has(v.length)&&variants.has(v))protectedVariants.add(v);}else if(v&&typeof v==='object'&&!seen.has(v)){seen.add(v);for(const child of Object.values(v))stack.push(child);}}
    };
    let scans=6;
    const scan=(name:string,visit:(row:Row)=>void)=>{
     const request=tx.objectStore(name).openCursor();request.onerror=()=>fail();request.onsuccess=()=>{
      if(!admitted()){stop('foreground');return;}const cursor=request.result;if(!cursor){if(!--scans)mark();return;}
      try{visit(cursor.value);if(!paused&&!failure)cursor.continue();}catch{fail();}
     };
    };
    scan('conversations',c=>{
     if((c.sendingUntil??0)>Date.now()||c.memorySummary?.job?.status==='running'&&(c.memorySummary.job.leaseUntil??0)>Date.now()){stop('busy');return;}
     conversations.set(c.id,{id:c.id,characterId:c.characterId,mode:c.mode,worldId:c.worldId,activeTimelineId:c.activeTimelineId});
     // Do not inspect API credentials or narrative text as executable rules.
     collect([c.memoryStore,c.memorySummary,c.memoryCoreAttempt,c.smartTimeMemories,c.dailyDigests,c.dailyDigestCheckpoint,c.dailyDigestCheckpointArchive,c.dailyDigestAttempt,c.chatEventReceipts,c.chatPreview]);
    });
    scan('timelines',t=>{timelines.push({id:t.id,owner:t.conversationId,characterId:t.characterId,spaceId:t.spaceId,worldId:t.worldId,head:t.headNodeId,fork:t.forkNodeId});if(t.headNodeId)addNode(t.headNodeId);if(t.forkNodeId)addNode(t.forkNodeId);});
    scan('conversationSnapshots',s=>{if((s.messages??[]).some((m:Row)=>typeof m.content==='string')||(s.variants??[]).some((m:Row)=>typeof m.content==='string')){stop('legacy');return;}snapshots.push({owner:s.conversationId,head:s.headNodeId??s.references?.headNodeId});collect(s);});
    scan('messageRevisions',r=>{if(typeof r.content==='string'){stop('legacy');return;}collect(r);});
    scan('messages',m=>{if(typeof m.content==='string'){stop('legacy');return;}collect(m.replyTo);if(m.activeVariantId)protectedVariants.add(m.activeVariantId);});
    scan('messageVariants',v=>{if(typeof v.content==='string'){stop('legacy');return;}if(typeof v.id!=='string'||typeof v.messageId!=='string'){fail();return;}versionRows.push({id:v.id,messageId:v.messageId});});
    function mark(){
     try{
      if(!admitted()){stop('foreground');return;}
      const byTimeline=new Map(timelines.map(t=>[t.id,t]));
      for(const c of conversations.values())if(c.activeTimelineId){const t=byTimeline.get(c.activeTimelineId);if(!t||t.owner!==c.id)throw Error();}
      for(const n of nodes.values()){
       if(n.parent&&(!nodes.has(n.parent)||nodes.get(n.parent)!.owner!==n.owner))throw Error();
       // No authoritative root yet: legacy data is never classified as garbage.
       if(conversations.has(n.owner)&&!conversations.get(n.owner)!.activeTimelineId)addNode(n.id);
      }
      for(const t of timelines){const c=conversations.get(t.owner);if(!c||t.characterId!==c.characterId||t.worldId!==c.worldId||t.spaceId!==(c.mode==='daily'?'daily':`world:${c.worldId}`))throw Error();for(const id of [t.head,t.fork])if(id&&nodes.get(id)?.owner!==t.owner)throw Error();}
      for(const s of snapshots)if(s.head&&nodes.get(s.head)?.owner!==s.owner)throw Error();
      const reachable=new Set<string>();
      while(roots.length){let id=roots.pop()!,local=new Set<string>();while(id){if(local.has(id))throw Error();if(reachable.has(id))break;local.add(id);const node=nodes.get(id);if(!node)throw Error();reachable.add(id);protectedMessages.add(node.messageId);collect(node.quote);id=node.parent;}}
      const dead=[...nodes.keys()].filter(id=>!reachable.has(id)),deadSet=new Set(dead);
      // Delete leaves first. A bounded pass must never leave a surviving child
      // pointing at a deleted parent. Validate the entire dead graph first.
      const children=new Map(dead.map(id=>[id,0]));
      for(const id of dead){const parent=nodes.get(id)!.parent;if(deadSet.has(parent))children.set(parent,children.get(parent)!+1);}
      const ordered=dead.filter(id=>children.get(id)===0);
      for(let i=0;i<ordered.length;i++){const parent=nodes.get(ordered[i])!.parent;if(deadSet.has(parent)){const left=children.get(parent)!-1;children.set(parent,left);if(!left)ordered.push(parent);}}
      if(ordered.length!==dead.length)throw Error();
      const deleted=new Set(ordered.slice(0,limit));
      // A version still available for an existing message is user history, not
      // garbage. Keep ALL such versions, plus snapshot/memory/revision references.
      const remainingNodeVariants=new Set([...nodes.values()].filter(n=>!deleted.has(n.id)).flatMap(n=>n.variantId?[n.variantId]:[]));
      const deadVersions=versionRows.filter(v=>!messages.has(v.messageId)&&!protectedMessages.has(v.messageId)&&!protectedVariants.has(v.id)&&!remainingNodeVariants.has(v.id));
      const selectedVersions=deadVersions.slice(0,Math.max(0,limit-deleted.size));
      if(!admitted()){stop('foreground');return;}
      for(const id of deleted)tx.objectStore('pathNodes').delete(id);
      for(const v of selectedVersions)tx.objectStore('messageVariants').delete(v.id);
      result={state:'complete',deletedNodes:deleted.size,deletedVariants:selectedVersions.length,remaining:dead.length-deleted.size+deadVersions.length-selectedVersions.length,scannedNodes:nodes.size};
     }catch{fail();}
    }
   }
  };
 });
}
