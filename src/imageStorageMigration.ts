import Dexie from 'dexie';
import {db} from './store';
import type {Asset} from './store';
import {imageLimits} from './imageAttachments';
import {sha, utf8, ensure, checkAbort} from './backupFormat';

/** Image storage cleanup: audit first, then execute only after the user sees
 * the exact savings. Nothing is deleted silently.
 *
 * - chat-image assets are re-encoded IN PLACE (same id): the id is also the
 *   bubble/reference identity, so two identical chat images must never be
 *   merged. Standard: 1600px edge, JPEG 85%, <=1.5MB (prepareImage).
 * - Non-chat images (avatar / wallpaper / icon) with identical bytes are
 *   deduplicated: references are remapped to the kept row first, and the
 *   duplicate row is deleted only in the same transaction, after the remap.
 * - Oversized non-chat images are re-encoded to the upload() standard:
 *   wallpaper 1600px, avatar/icon 400px, WebP 0.82.
 */

export interface ImageReencodePlan {id: string; type: Asset['type']; bytes: number; newBytes: number}
export interface ImageDedupPlan {keepId: string; dropIds: string[]; bytes: number; savedBytes: number}
export interface ImageStorageAudit {
  totalAssets: number;
  totalBytes: number;
  reencode: ImageReencodePlan[];
  duplicates: ImageDedupPlan[];
  reencodeSavedBytes: number;
  dedupSavedBytes: number;
  totalSavedBytes: number;
}

const dataUrlPattern = /^data:image\/(png|jpeg|webp|gif|bmp|avif);base64,/i;

function edgeFor(type: Asset['type']) { return type === 'chat-image' || type === 'wallpaper' ? 1600 : 400; }

/** Re-encode one stored image to the per-type standard. Returns null when
 * the stored bytes already fit the standard, or when the bytes cannot be
 * decoded (the row is left untouched, never deleted). */
export async function reencodeAssetData(type: Asset['type'], data: string): Promise<{data: string; width: number; height: number} | null> {
  if (!dataUrlPattern.test(data)) return null;
  const blob = await (await fetch(data)).blob();
  const url = URL.createObjectURL(blob);
  const img = new Image();
  try {
    await new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = () => reject(Error('无法解码图片')); img.src = url; });
    if (!img.naturalWidth || !img.naturalHeight) return null;
    const edge = edgeFor(type);
    const withinLimits = Math.max(img.naturalWidth, img.naturalHeight) <= edge && data.length <= imageLimits.storedBytes * 4 / 3 + 100;
    if (withinLimits) return null;
    const scale = Math.min(1, edge / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    if (type === 'chat-image') { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); }
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const out = type === 'chat-image' ? canvas.toDataURL('image/jpeg', .85) : canvas.toDataURL('image/webp', .82);
    if (out.length >= data.length) return null;
    return {data: out, width: canvas.width, height: canvas.height};
  } catch {
    return null;
  } finally {
    img.src = '';
    URL.revokeObjectURL(url);
  }
}

export async function auditImageStorage(database: Dexie = db, signal?: AbortSignal): Promise<ImageStorageAudit> {
  const assets = await database.table('assets').toArray() as Asset[];
  let totalBytes = 0;
  const reencode: ImageReencodePlan[] = [];
  const byHash = new Map<string, Asset[]>();
  for (const a of assets) {
    checkAbort(signal);
    if (typeof a.data !== 'string') continue;
    totalBytes += a.data.length;
    if (a.type !== 'chat-image') {
      const hash = await sha(utf8(a.data));
      const list = byHash.get(hash) ?? [];
      list.push(a);
      byHash.set(hash, list);
    }
    const next = await reencodeAssetData(a.type, a.data);
    if (next) reencode.push({id: a.id, type: a.type, bytes: a.data.length, newBytes: next.data.length});
  }
  const duplicates: ImageDedupPlan[] = [];
  for (const list of byHash.values()) {
    if (list.length < 2) continue;
    const sorted = [...list].sort((x, y) => x.createdAt - y.createdAt);
    const keep = sorted[0];
    const drop = sorted.slice(1);
    duplicates.push({keepId: keep.id, dropIds: drop.map(d => d.id), bytes: keep.data.length, savedBytes: drop.reduce((n, d) => n + d.data.length, 0)});
  }
  const reencodeSavedBytes = reencode.reduce((n, r) => n + (r.bytes - r.newBytes), 0);
  const dedupSavedBytes = duplicates.reduce((n, d) => n + d.savedBytes, 0);
  return {totalAssets: assets.length, totalBytes, reencode, duplicates, reencodeSavedBytes, dedupSavedBytes, totalSavedBytes: reencodeSavedBytes + dedupSavedBytes};
}

function remapId(value: string | undefined, remap: Map<string, string>) {
  return value !== undefined && remap.has(value) ? remap.get(value)! : value;
}

/** Execute a previously audited plan. Re-encodes and remaps inside one
 * transaction per table group; a duplicate row is deleted only after every
 * reference to it has been rewritten in the same transaction. A row whose
 * re-encoded form is not strictly smaller is left untouched. */
export async function executeImageStorageMigration(audit: ImageStorageAudit, database: Dexie = db, signal?: AbortSignal): Promise<{reencoded: number; deduped: number; savedBytes: number}> {
  const remap = new Map<string, string>();
  for (const d of audit.duplicates) for (const drop of d.dropIds) remap.set(drop, d.keepId);
  ensure(remap.size === audit.duplicates.reduce((n, d) => n + d.dropIds.length, 0), '去重映射重复，迁移已停止，未修改任何数据。');
  let reencoded = 0, deduped = 0, savedBytes = 0;
  const reencodeById = new Map(audit.reencode.map(r => [r.id, r]));
  await database.transaction('rw', database.tables, async () => {
    checkAbort(signal);
    // 1. Remap every non-chat-image reference to the kept row.
    if (remap.size) {
      await database.table('characters').toCollection().modify((c: any) => { const next = remapId(c.avatar, remap); if (next !== c.avatar) c.avatar = next; });
      await database.table('items').toCollection().modify((item: any) => { const next = remapId(item.icon, remap); if (next !== item.icon) item.icon = next; });
      await database.table('conversations').toCollection().modify((conv: any) => {
        if (conv.chatSettings?.background?.kind === 'image') { const next = remapId(conv.chatSettings.background.assetId, remap); if (next !== conv.chatSettings.background.assetId) conv.chatSettings.background.assetId = next; }
        if (conv.imageDrafts) for (const draft of Object.values(conv.imageDrafts) as any[]) draft.assetIds = draft.assetIds.map((id: string) => remap.get(id) ?? id);
      });
      await database.table('themes').toCollection().modify((theme: any) => {
        const nextWall = remapId(theme.wallpaper, remap); if (nextWall !== theme.wallpaper) theme.wallpaper = nextWall;
        if (theme.userIdentities) for (const identity of Object.values(theme.userIdentities) as any[]) { const next = remapId(identity.avatar, remap); if (next !== identity.avatar) identity.avatar = next; }
        const hub = theme.chatHub;
        if (hub) {
          hub.cover = remapId(hub.cover, remap);
          if (hub.draft?.images) hub.draft.images = hub.draft.images.map((id: string) => remap.get(id) ?? id);
          for (const post of hub.posts ?? []) {
            if (post.author) post.author.avatar = remapId(post.author.avatar, remap);
            if (post.images) post.images = post.images.map((id: string) => remap.get(id) ?? id);
            for (const comment of post.comments ?? []) if (comment.author) comment.author.avatar = remapId(comment.author.avatar, remap);
          }
        }
      });
    }
    // 2. Re-encode oversized assets in place (same id), then delete remapped duplicates.
    const assets = await database.table('assets').toArray() as Asset[];
    for (const a of assets) {
      checkAbort(signal);
      if (remap.has(a.id)) { await database.table('assets').delete(a.id); deduped++; savedBytes += a.data.length; continue; }
      const plan = reencodeById.get(a.id);
      if (!plan) continue;
      const next = await reencodeAssetData(a.type, a.data);
      if (!next || next.data.length >= a.data.length) continue;
      savedBytes += a.data.length - next.data.length;
      await database.table('assets').put({...a, data: next.data, width: next.width, height: next.height});
      reencoded++;
    }
  });
  return {reencoded, deduped, savedBytes};
}
