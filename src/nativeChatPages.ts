import Dexie from 'dexie';
/** Bounded native metadata pages in an existing transaction. Continue duplicate
 * index keys by primary key, so equal timestamps or repeated fingerprints never
 * silently skip rows. A false visitor result preserves the legacy fallback. */
export async function visitNativePages(index:IDBIndex,lower:IDBValidKey,upper:IDBValidKey,keyOf:(row:any)=>IDBValidKey,visit:(rows:any[])=>boolean,pageRows=128){
 const request=<T>(r:IDBRequest<T>)=>new Dexie.Promise<T>((resolve,reject)=>{r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);});
 let after=lower,open=false;
 for(;;){
  const rows=await request(index.getAll(IDBKeyRange.bound(after,upper,open,false),pageRows));
  if(!rows.length)return true;if(!visit(rows))return false;if(rows.length<pageRows)return true;
  const last=rows.at(-1)!,key=keyOf(last),primary=last.id;
  const continued=await new Dexie.Promise<boolean>((resolve,reject)=>{
   const r=index.openCursor(IDBKeyRange.only(key));let batch:any[]=[];
   r.onerror=()=>reject(r.error);r.onsuccess=()=>{const c=r.result;if(!c){resolve(!batch.length||visit(batch));return;}
    const comparison=indexedDB.cmp(c.primaryKey,primary);if(comparison<0){c.continuePrimaryKey(key,primary);return;}if(comparison===0){c.continue();return;}
    batch.push(c.value);if(batch.length===pageRows){if(!visit(batch)){resolve(false);return;}batch=[];}c.continue();
   };
  });if(!continued)return false;after=key;open=true;
 }
}
