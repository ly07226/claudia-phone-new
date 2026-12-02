import type { MemoryScope, EffectiveMemory } from '../memoryTypes';
import type { RecallSource } from './memory-service';
import type { MemoryEntry } from './memory-types';

/** Input must already have passed the host's revision and source-proof checks. */
export function scopedMemorySource(scope: MemoryScope, entries: readonly EffectiveMemory[], queryEmbedding?: RecallSource['queryEmbedding']): RecallSource {
  const records: MemoryEntry[] = [];
  for (const entry of entries) {
    const owner = entry.scope;
    if (entry.deleted || !entry.content.trim() || owner.characterId !== scope.characterId || owner.conversationId !== scope.conversationId || owner.spaceId !== scope.spaceId || owner.mode !== scope.mode) continue;
    if (scope.mode === 'world' && owner.mode === 'world' && (owner.worldId !== scope.worldId || (!entry.inherited && (owner.timelineId !== scope.timelineId || owner.epoch !== scope.epoch)))) continue;
    records.push({id: entry.id, characterId: scope.characterId, sourceApp: 'chat', type: entry.kind === 'core' ? 'core' : 'long_term', content: entry.content, importance: 0.5, createdAt: new Date(entry.createdAt).toISOString(), updatedAt: new Date(entry.updatedAt).toISOString()});
  }
  return {queryEmbedding, async loadMemoryEntriesByType(characterId, type) { return characterId === scope.characterId ? records.filter(record => record.type === type) : []; }};
}
