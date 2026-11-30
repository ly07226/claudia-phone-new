import {rawMessageFingerprint,referenceDigest,referenceSeal} from './messageDigest';
import Dexie,{type DBCoreTransaction,type DBCoreCursor,type DBCoreTable} from 'dexie';
/** Immutable shared text. Public readers and ZIP still expose legacy decoded rows. */
export const bodyStore='chatBodies';
export const bodyRef='__claudia_body_v1';
const snapshotRefs='__claudia_body_refs_v1',snapshotSlot='__claudia_body_slot_v1';
const stores=new Set(['messages','messageVariants','messageRevisions','pathNodes','conversationSnapshots']);
export const bodyIndexes={messages:bodyRef,messageVariants:bodyRef,messageRevisions:bodyRef,pathNodes:'message.'+bodyRef,conversationSnapshots:'*'+snapshotRefs};
/** Physical v10 only; portable ZIP descriptors deliberately remain v9. */
export const canonicalChatSchemas={
 [bodyStore]:'id',
 messages:'id,conversationId,[conversationId+createdAt],'+bodyIndexes.messages,
 messageVariants:'id,messageId,conversationId,'+bodyIndexes.messageVariants,
 messageRevisions:'id,messageId,conversationId,variantId,'+bodyIndexes.messageRevisions,
 pathNodes:'id,conversationId,[conversationId+parentNodeId+fingerprint],'+bodyIndexes.pathNodes,
 conversationSnapshots:'id,conversationId,createdAt,'+bodyIndexes.conversationSnapshots,
};

type Row=Record<string,any>;
function targets(row:Row,name:string):Row[]{if(name==='pathNodes')return row.message?[row.message]:[];if(name==='conversationSnapshots')return [...(row.messages??[]),...(row.variants??[])];return [row];}
function copy(row:Row,name:string):Row{if(name==='pathNodes')return {...row,message:{...row.message}};if(name==='conversationSnapshots')return {...row,messages:(row.messages??[]).map((m:Row)=>({...m})),variants:(row.variants??[]).map((m:Row)=>({...m}))};return {...row};}
function replaceKey(row:Row,from:string,to:string,value:unknown){const entries=Object.entries(row).map(([key,old])=>key===from?[to,value]:[key,old]);for(const key of Object.keys(row))delete row[key];for(const [key,item] of entries)row[key as string]=item;}
async function hash(content:string){const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(content)));return [...new Uint8Array(digest)].map(n=>n.toString(16).padStart(2,'0')).join('');}
const available=(trans:DBCoreTransaction)=>!!(trans as IDBTransaction).objectStoreNames?.contains(bodyStore);
type ScopeRuntime={PSD:object;usePSD<T>(scope:object,operation:()=>T):T};
const scopeRuntime=Dexie.Promise as typeof Dexie.Promise & ScopeRuntime;
export function installCanonicalChatBodies(database:Dexie){
 if(typeof scopeRuntime.usePSD!=='function')throw Error('当前数据库引擎不支持正文引用的事务作用域，未启用写入。');
 database.use({stack:'dbcore',name:'canonical-chat-body-v1',level:1,create(down){
  if(!down.schema.tables.some(t=>t.name===bodyStore))return {};
  const bodies=down.table(bodyStore);
  // Every DBCore continuation uses Dexie promises; native async functions here
  // lose its transaction/liveQuery zone and can prematurely commit transactions.
  const hydrate=(name:string,rows:any[],trans:DBCoreTransaction)=>{
   if(!available(trans))return Dexie.Promise.resolve(rows);
   const refs=(row:Row):string[]=>{
    if(name==='conversationSnapshots'){
     if(row[snapshotRefs]===undefined)return [];
     if(!Array.isArray(row[snapshotRefs])||row[snapshotRefs].some((key:unknown)=>typeof key!=='string'))throw Error('快照正文引用格式损坏。');
     for(const m of targets(row,name))if(!Number.isInteger(m[snapshotSlot])||m[snapshotSlot]<0||m[snapshotSlot]>=row[snapshotRefs].length)throw Error('快照正文位置缺失。');
     return row[snapshotRefs];
    }
    return targets(row,name).flatMap(m=>{if(m[bodyRef]===undefined)return [];if(typeof m[bodyRef]!=='string')throw Error('聊天正文引用格式损坏。');return [m[bodyRef]];});
   };
   const keys=[...new Set<string>(rows.flatMap(row=>row?refs(row):[]))];
   if(!keys.length)return Dexie.Promise.resolve(name==='pathNodes'?rows.map(row=>{if(!row||!(referenceSeal in row))return row;const out={...row};delete out[referenceSeal];return out;}):name==='conversationSnapshots'?rows.map(row=>{if(!row||!(snapshotRefs in row))return row;const out={...row};delete out[snapshotRefs];return out;}):rows);
   return bodies.getMany({keys,trans}).then(found=>{
    const map=new Map(keys.map((key,i)=>[key,found[i]]));
    return rows.map(row=>{
     if(!row)return row;const out=copy(row,name);if(name==='pathNodes')delete out[referenceSeal];
     for(const m of targets(out,name)){
      const key=name==='conversationSnapshots'?out[snapshotRefs]?.[m[snapshotSlot]]:m[bodyRef];if(key===undefined)continue;
      const body=map.get(key);if(!body||body.id!==key||typeof body.content!=='string')throw Error('聊天正文引用缺失或损坏，未替换为虚假空消息。');
      if(typeof m.content==='string')throw Error('聊天正文同时包含引用与副本，停止读取冲突数据。');
      replaceKey(m,name==='conversationSnapshots'?snapshotSlot:bodyRef,'content',body.content);
     }
     if(name==='conversationSnapshots')delete out[snapshotRefs];return out;
    });
   });
  };
  return {
   transaction(names,mode,options){return down.transaction(names.some(name=>stores.has(name))&&!names.includes(bodyStore)?[...names,bodyStore]:names,mode,options);},
   table(name){
    const table=down.table(name);
    if(name===bodyStore)return {...table,mutate(req){
     const keys=req.type==='add'||req.type==='put'?req.values.map(row=>row?.id):req.type==='delete'?req.keys:[];
     if(req.type==='deleteRange'||keys.some(key=>typeof key==='string'&&/^[a-f0-9]{64}$/.test(key)))return Dexie.Promise.reject(Error('共享聊天正文不可直接修改或删除；请编辑所属消息。'));
     return table.mutate(req);
    }};
    if(!stores.has(name))return table;
    const result:DBCoreTable={...table,
     get(req){return table.get(req).then(row=>hydrate(name,[row],req.trans)).then(rows=>rows[0]);},
     getMany(req){return table.getMany(req).then(rows=>hydrate(name,rows,req.trans));},
     query(req){return table.query(req).then(value=>req.values?hydrate(name,value.result,req.trans).then(rows=>({...value,result:rows})):value);},
     openCursor(req){
      const zone=scopeRuntime.PSD,within=<T>(operation:()=>T)=>scopeRuntime.usePSD(zone,operation);
      return table.openCursor(req).then(cursor=>{
       if(!cursor||req.values===false||!available(req.trans))return cursor;
       return within(()=>hydrate(name,[cursor.value],req.trans)).then(rows=>{
        let value=rows[0],proxy:DBCoreCursor;
        proxy=new Proxy(cursor,{get(target,key){
         if(key==='value')return value;
         if(key==='start')return (next:()=>void)=>within(()=>target.start(()=>within(()=>{hydrate(name,[target.value],req.trans).then(rows=>within(()=>{value=rows[0];next();}),error=>within(()=>target.fail(error)));})));
         if(key==='next')return ()=>within(()=>Dexie.Promise.resolve(target.next()).then(()=>within(()=>hydrate(name,[target.value],req.trans))).then(rows=>within(()=>{value=rows[0];return proxy;})));
         const member=Reflect.get(target,key,target);return typeof member==='function'?member.bind(target):member;
        }});return proxy;
       });
      });
     },
     mutate(req){
      if(!available(req.trans)||(req.type!=='add'&&req.type!=='put'))return table.mutate(req);
      const text=[...new Set<string>(req.values.flatMap(row=>targets(row,name).flatMap(m=>typeof m.content==='string'?[m.content]:[])))];
      const hashes=Promise.all(text.map(async content=>({id:await hash(content),content})));
      // Only cryptographic work leaves IDB; keep this same transaction alive.
      const prepared=text.length?Dexie.waitFor(hashes):Dexie.Promise.resolve([] as {id:string;content:string}[]);
      return prepared.then(records=>{
       const byText=new Map(records.map(record=>[record.content,record.id]));
       return bodies.getMany({trans:req.trans,keys:records.map(record=>record.id)}).then(existing=>{
        records.forEach((record,i)=>{if(existing[i]&&existing[i].content!==record.content)throw Error('聊天正文指纹冲突，未覆盖已有内容。');});
        const missing=records.filter((_,i)=>!existing[i]);
        const inserted=missing.length?bodies.mutate({type:'put',trans:req.trans,values:missing}):Dexie.Promise.resolve(undefined);
        return inserted.then(saved=>{
         if(saved?.numFailures)throw saved.failures[Object.keys(saved.failures).map(Number)[0]];
         const values=req.values.map(row=>{
          const out=copy(row,name),ids:string[]=[],positions=new Map<string,number>();
          for(const m of targets(out,name)){
           if(typeof m.content!=='string')throw Error('写入聊天缺少可验证正文，未保存不完整引用。');
           if(m[bodyRef]!==undefined||m[snapshotSlot]!==undefined)throw Error('写入保留正文字段冲突，未覆盖原数据。');
           const key=byText.get(m.content)!;
           if(name==='conversationSnapshots'){if(!positions.has(key)){positions.set(key,ids.length);ids.push(key);}replaceKey(m,'content',snapshotSlot,positions.get(key));}
           else replaceKey(m,'content',bodyRef,key);
          }
          // Authoritative body slots, not a derived refcount; native indexes
          // protect all inline references in the same atomic GC transaction.
          if(name==='conversationSnapshots')out[snapshotRefs]=ids;return out;
         });
         const seal=name==='pathNodes'?Dexie.waitFor(Promise.all(values.map(async(row,i)=>{
          delete row[referenceSeal];
          // Seal only content whose original fingerprint really matches. Invalid
          // legacy/source fixtures remain readable by the strict fallback path.
          try{if(req.values[i].fingerprint===await rawMessageFingerprint(req.values[i].message))row[referenceSeal]=await referenceDigest(row);}catch{/* Unsupported legacy values require full validation. */}
          return row;
         }))):Dexie.Promise.resolve(values);
         return seal.then(values=>table.mutate({...req,values,...(req.type==='put'?{changeSpec:undefined,updates:undefined}:{})}));
        });
       });
      });
     },
    };return result;
   },
  };
 }});
}

/** Bounded atomic collection. Every candidate is checked through ACTUAL native
 * reference indexes, so even another native writer is serialized and visible.
 * No age heuristic, refcount guess, or active-branch-only deletion is permitted. */
export async function collectUnreferencedChatBodies(database:Dexie,limit=32,after?:string){
 const native=database.backendDB();
 if(!native.objectStoreNames.contains(bodyStore))return {examined:0,deleted:0,done:true,nextCursor:undefined as string|undefined};
 return new Promise<{examined:number;deleted:number;done:boolean;nextCursor?:string}>((resolve,reject)=>{
  const transaction=native.transaction([bodyStore,...stores],'readwrite');
  let examined=0,deleted=0,done=false,nextCursor:string|undefined;
  transaction.onerror=()=>reject(transaction.error);transaction.onabort=()=>reject(transaction.error??Error('正文清理已回滚。'));
  transaction.oncomplete=()=>resolve({examined,deleted,done,nextCursor});
  const cursor=transaction.objectStore(bodyStore).openKeyCursor(after?IDBKeyRange.lowerBound(after,true):undefined);
  cursor.onerror=()=>transaction.abort();
  cursor.onsuccess=()=>{
   const current=cursor.result;if(!current){done=true;return;}if(examined>=Math.max(1,Math.min(128,limit)))return;nextCursor=String(current.key);
   if(!/^[a-f0-9]{64}$/.test(String(current.key))){current.continue();return;}
   examined++;const names=[...stores];let pending=names.length,referenced=false;
   for(const name of names){const index=name==='pathNodes'?'message.'+bodyRef:name==='conversationSnapshots'?snapshotRefs:bodyRef;
    const request=transaction.objectStore(name).index(index).getKey(current.key);
    request.onerror=()=>transaction.abort();request.onsuccess=()=>{referenced ||=request.result!==undefined;if(!--pending){if(!referenced){transaction.objectStore(bodyStore).delete(current.key);deleted++;}current.continue();}};
   }
  };
 });
}

const migrationKey=':canonical-chat-body-migration-v1';
type Migration={seals?:number;id:string;table:number;after?:string;done:boolean;owner?:string;until?:number;converted:number};
/** Conservative in-memory estimate without serializing bodies a second time. */
export function rawRowBytes(row:unknown){
 let bytes=0;const pending:unknown[]=[row],seen=new WeakSet<object>();
 while(pending.length){const value=pending.pop();if(typeof value==='string'){bytes+=value.length*2+8;continue;}if(!value||typeof value!=='object'){bytes+=8;continue;}if(seen.has(value))continue;seen.add(value);if(value instanceof ArrayBuffer||ArrayBuffer.isView(value)){bytes+=value.byteLength;continue;}if(typeof Blob!=='undefined'&&value instanceof Blob){bytes+=value.size;continue;}bytes+=32;for(const child of Object.values(value))pending.push(child);}
 return bytes;
}
function rawPage(native:IDBDatabase,table:string,after:string|undefined,limit:number){
 return new Promise<Row[]>((resolve,reject)=>{
  const tx=native.transaction(table,'readonly'),rows:Row[]=[];let bytes=0;
  tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error??Error('读取原消息迁移批次失败。'));
  tx.oncomplete=()=>resolve(rows);
  const request=tx.objectStore(table).openCursor(after?IDBKeyRange.lowerBound(after,true):undefined);
  request.onerror=()=>tx.abort();request.onsuccess=()=>{const cursor=request.result;if(!cursor||rows.length>=limit)return;const row=cursor.value,cost=rawRowBytes(row);if(rows.length&&bytes+cost>512*1024)return;rows.push(row);bytes+=cost;if(rows.length<limit&&bytes<512*1024)cursor.continue();};
 });
}
export async function migrateCanonicalChatBodies(database:Dexie,options:{batches?:number;admitted?:()=>boolean;signal?:AbortSignal}={}){
 const body=database.table<Migration>(bodyStore),token=crypto.randomUUID(),names=[...stores];
 const admitted=()=>!options.signal?.aborted&&(options.admitted?.()??true);if(!admitted())return {state:'paused' as const};
 let state=await database.transaction('rw',bodyStore,async()=>{
  const previous=await body.get(migrationKey);if(previous?.done&&previous.seals===1)return previous;
  if(previous?.owner&&(previous.until??0)>Date.now())return;
  const next:Migration={...(previous?.done?{id:migrationKey,table:0,done:false,converted:previous.converted}:previous??{id:migrationKey,table:0,done:false,converted:0}),owner:token,until:Date.now()+30000};await body.put(next);return next;
 });
 if(!state)return {state:'owned' as const};if(state.done)return {state:'complete' as const,converted:state.converted};
 try{
  for(let batch=0;batch<Math.max(1,Math.min(64,options.batches??8))&&admitted()&&!state.done;batch++){
   const name:string=names[state.table];const rows:Row[]=await rawPage(database.backendDB(),name,state.after,64),baseline:Migration=state;
   state=await database.transaction('rw',[name,bodyStore],async()=>{
    const transaction=Dexie.currentTransaction!;
    const abort=()=>{try{transaction.abort();}catch{}};
    options.signal?.addEventListener('abort',abort,{once:true});
    try{
    if(!admitted()){abort();throw new DOMException('前台操作优先，整理已暂停。','AbortError');}
    const current=await body.get(migrationKey);
    if(!current||current.owner!==token||current.table!==baseline.table||current.after!==baseline.after)throw Error('正文迁移所有权已变化，未覆盖新的进度。');
    const legacy=rows.filter(row=>targets(row,name).some(m=>typeof m.content==='string'&&m[bodyRef]===undefined)||name==='pathNodes'&&!row[referenceSeal]);
    // Re-read in this SAME mutation transaction. A user edit/delete between
    // collecting keys and committing must never be overwritten by old bytes.
    const latest=await database.table(name).bulkGet(legacy.map(row=>row.id));const existing=latest.filter(Boolean);
    if(existing.length)await database.table(name).bulkPut(existing);
    const next:Migration={...current,converted:current.converted+existing.length,until:Date.now()+30000};
    if(rows.length){next.after=String(rows.at(-1)!.id);}else{next.table++;delete next.after;next.done=next.table>=names.length;if(next.done)next.seals=1;}
    await body.put(next);return next;
    }finally{options.signal?.removeEventListener('abort',abort);}
   });
   // Yield without keeping ANY write transaction alive. Foreground input,
   // reads and model persistence can acquire the stores between batches.
   await new Promise<void>(resolve=>setTimeout(resolve,0));
  }
  return {state:state.done?'complete' as const:'paused' as const,converted:state.converted,table:state.table,after:state.after};
 }finally{
  await database.transaction('rw',bodyStore,async()=>{const current=await body.get(migrationKey);if(current?.owner===token){delete current.owner;delete current.until;await body.put(current);}});
 }
}


/** Metadata-only native read: bypass hydration deliberately, but retain the
 * original conversation owner check. Full bodies are selected only after click. */
export function readStoredSnapshotTail(database:Dexie,id:string,owner:string,limit=30){
 return database.transaction('r',['conversationSnapshots',bodyStore],async()=>{
  const raw=await new Dexie.Promise<Row>((resolve,reject)=>{const request=Dexie.currentTransaction!.idbtrans.objectStore('conversationSnapshots').get(id);request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
  if(!raw||raw.conversationId!==owner)throw Error('快照已不存在或不属于当前会话。');
  if(raw.references){if(raw.messages?.length||raw.variants?.length)throw Error('快照同时包含来源引用与内联数据。');return {reference:{id:raw.id,conversationId:raw.conversationId,reason:raw.reason,createdAt:raw.createdAt,timelineId:raw.timelineId,timelineEpoch:raw.timelineEpoch,headNodeId:raw.headNodeId,references:raw.references,messages:[],variants:[]}};}
  if(!Array.isArray(raw.messages))throw Error('旧快照消息格式无效。');
  const rows:Row[]=raw.messages.slice(-Math.max(1,Math.min(30,limit))).map((m:Row)=>({...m}));
  const keys=[...new Set<string>(rows.flatMap(m=>{
   if(typeof m.content==='string')return [];
   const slot=m[snapshotSlot],key=raw[snapshotRefs]?.[slot];
   if(!Number.isInteger(slot)||slot<0||typeof key!=='string')throw Error('旧快照正文引用无效。');return [key];
  }))];
  const bodies=keys.length?await database.table(bodyStore).bulkGet(keys):[];
  const byId=new Map(keys.map((key,i)=>[key,bodies[i]]));
  for(const m of rows){if(m.conversationId!==owner)throw Error('快照消息来源跨会话。');if(typeof m.content==='string')continue;const key=raw[snapshotRefs][m[snapshotSlot]],body=byId.get(key);if(!body||body.id!==key||typeof body.content!=='string')throw Error('旧快照正文来源缺失。');replaceKey(m,snapshotSlot,'content',body.content);}
  return {rows};
 });
}

/** A legacy client/import may have inserted plaintext after a completed sweep.
 * Reset only the resumable physical scan; never erase any source row. */
export async function rescanCanonicalChatBodies(database:Dexie){
 await database.transaction('rw',bodyStore,async()=>{
  const table=database.table<Migration>(bodyStore),current=await table.get(migrationKey);
  if(current?.owner&&(current.until??0)>Date.now())return;
  await table.put({id:migrationKey,table:0,done:false,converted:current?.converted??0});
 });
}

/** Only for Dexie's new-database populate transaction. Existing upgrades must
 * retain the resumable migration path and may NEVER use this shortcut. */
export function initializeEmptyCanonicalChatBodies(database:Dexie){
 return database.table<Migration>(bodyStore).put({id:migrationKey,table:stores.size,done:true,converted:0,seals:1});
}
