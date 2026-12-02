import {readVerifiedMemoryInputs} from '../memoryContext';
import type {Conversation, Message} from '../chatTypes';
import {scopedMemorySource} from './scoped-memory-source';
import {retrieveCoreMemoriesForPrompt,retrieveMemoriesForPrompt,type RecallSource} from './memory-service';
import type {MemoryConfig} from './memory-types';

/** Read the host's actual verified snapshot, not its legacy ranked prompt. */
export async function recallVerifiedMemories(conversation:Conversation,path:Message[],config:MemoryConfig,queryEmbedding?:RecallSource['queryEmbedding']) {
  const {snapshot,reliableEntries,query}=await readVerifiedMemoryInputs(conversation,path);
  const source=scopedMemorySource(snapshot.scope,reliableEntries,queryEmbedding);
  const [core,long]=await Promise.all([
    retrieveCoreMemoriesForPrompt(snapshot.scope.characterId,config,source),
    retrieveMemoriesForPrompt(snapshot.scope.characterId,query,config,source),
  ]);
  return {core,long};
}
