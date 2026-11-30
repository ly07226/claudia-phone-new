import Dexie from 'dexie';
import {installCanonicalChatBodies,bodyStore,bodyIndexes} from '../src/canonicalChatBodies';
export {Dexie};export * from '../src/canonicalChatBodies';
export const base={messages:'id,conversationId,[conversationId+createdAt]',messageVariants:'id,messageId,conversationId',messageRevisions:'id,messageId,conversationId,variantId',pathNodes:'id,conversationId,[conversationId+parentNodeId+fingerprint]',conversationSnapshots:'id,conversationId,createdAt'};
export async function fresh(name='synthetic-canonical-'+crypto.randomUUID()){
 const d=new Dexie(name);d.version(1).stores(base);d.version(2).stores({...Object.fromEntries(Object.entries(base).map(([name,schema])=>[name,schema+','+bodyIndexes[name as keyof typeof bodyIndexes]])),[bodyStore]:'id'});installCanonicalChatBodies(d);await d.open();return d;
}
export function rawRows(d:Dexie,name:string){return new Promise<any[]>((resolve,reject)=>{const tx=d.backendDB().transaction(name,'readonly'),get=tx.objectStore(name).getAll();get.onerror=()=>reject(get.error);get.onsuccess=()=>resolve(get.result);});}
export async function seed(d:Dexie){
 const message={id:'m',conversationId:'a',role:'assistant',content:'仅供模拟测试的正文',createdAt:1};
 await d.transaction('rw',['messages','messageVariants','pathNodes'],async()=>{await d.table('messages').put(message);await d.table('messageVariants').put({id:'v',messageId:'m',conversationId:'a',content:message.content});await d.table('pathNodes').put({id:'n',conversationId:'a',parentNodeId:'',fingerprint:'synthetic',message});});return message;
}
