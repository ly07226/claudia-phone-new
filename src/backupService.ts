import {validPhaseChatSettings,validChatEventReceipts} from './phasePlay/chatLinkTypes';
import {supportedDataSchema} from './backupFormat';
import {verifyDocumentSnapshot} from './wizardDocumentSnapshot';
import {validateChatHub,hubAssetIds} from './chatHubTypes';
import {validInterruption} from './chatCompletion';
import {validateThemeAppearance} from './themeCSS';
import {validateStoryDatabase,validateStoryPreferences} from './storyValidation';
import {validateScriptConfig} from './scriptValidation';
import {validateMemoryStore} from './memoryValidation';
import {validateBubbleDeletion} from './messageBubbles';
import {validateQuoteReference} from './messageReferences';
import { attachmentImages } from "./imageAttachments";
import { validateTimelineDatabase } from "./timelineValidation";
import { validFriendship } from "./friendTypes";
import Dexie from "dexie";
import { db as phoneDatabase } from "./store";
import {
  acquireBackupGuard,
  checkBackupClients,
  watchBackupArrivals,
} from "./backupGate";
import {installCanonicalChatBodies,bodyStore,bodyRef} from "./canonicalChatBodies";
import {
  BackupError, withBackupPhase, type BackupPhase,
  backupSchemas, backupSchemasV10, legacyBackupSchemas, schemasForVersion,
  backupTables, tablesForVersion, bodyTables,
  backupLimits,
  ensure,
  checkAbort,
  utf8,
  sha,
  tableSeed,
  nextDigest,
  rowBytes,
  decodeValue,
  base64,
  unbase64,
  deriveKey,
  deriveIntegrityKey,
  protectDigest,
  manifestAuthBytes,
  partAAD,
  type BackupTable,
  type BackupManifest,
} from "./backupFormat";
export type BackupProgress = {
  phase: string;
  table?: string;
  records: number;
  bytes: number;
};
type Progress = (value: BackupProgress) => void;
const owned = new Set<string>();
async function temporary(prefix: "stage" | "candidate" | "validation", schemaVersion:5|6|7|9|10=9) {
  const name = `claudia-backup-${prefix}-${crypto.randomUUID()}`;
  ensure(!(await Dexie.exists(name)), "临时数据库名称冲突，未覆盖任何数据库。");
  const d = new Dexie(name);
  if (prefix === "stage") d.version(1).stores({ parts: "index" });
  else d.version(schemaVersion).stores(schemasForVersion(schemaVersion));
  // A v10 candidate must hydrate reference-form rows exactly like the live
  // database; install the middleware before opening, never after.
  if (prefix !== "stage" && schemaVersion === 10) installCanonicalChatBodies(d);
  owned.add(name);
  try {
    await d.open();
    return d;
  } catch (e) {
    d.close();
    await discard(d);
    throw e;
  }
}
async function discard(d: Dexie) {
  ensure(
    owned.has(d.name) &&
      /^claudia-backup-(stage|candidate|validation)-[0-9a-f-]{36}$/.test(
        d.name,
      ),
    "拒绝操作非本次创建的临时数据库。",
  );
  d.close();
  await Dexie.delete(d.name);
  owned.delete(d.name);
}
export async function eachBackupRow(
  d: Dexie,
  table: string,
  fn: (row: any) => Promise<void>,
  signal?: AbortSignal,
) {
  let last: string | undefined;
  while (true) {
    checkAbort(signal);
    const collection =
      last === undefined
        ? d.table(table).orderBy(":id")
        : d.table(table).where(":id").above(last);
    // Keep large binary/snapshot payloads at one row; batch small metadata rows
    // to avoid one IndexedDB round-trip per record during backup validation.
    const batchSize = table === "assets" || table === "conversationSnapshots" || table === "pathNodes" ? 1 : 32;
    const rows = await collection.limit(batchSize).toArray();
    if (!rows.length) return;
    for (const row of rows) {
      checkAbort(signal);
      const key = row[table === "apiCredentials" ? "configId" : "id"];
      ensure(
        typeof key === "string" && key.length > 0 && key.length < 4096,
        `表 ${table} 存在不支持的主键；没有省略记录。`,
      );
      await fn(row);
      last = key;
    }
  }
}
/** Read stored rows exactly as IndexedDB holds them, bypassing the canonical
 * body middleware: body tables yield reference-form rows (no re-inflated
 * content). Used for v4 export and v4 digest verification. Rows arrive in
 * primary-key order, one cursor batch at a time; nothing is held in memory
 * beyond the current row. When called inside a Dexie transaction the same
 * transaction's snapshot is read; otherwise a short native read transaction
 * is opened per table scan. */
export async function eachBackupRawRow(
  d: Dexie,
  table: string,
  fn: (row: any) => Promise<void>,
  signal?: AbortSignal,
) {
  const native = d.backendDB();
  const inTx = (Dexie.currentTransaction as unknown as {idbtrans?: IDBTransaction} | null)?.idbtrans;
  let last: IDBValidKey | undefined;
  for (;;) {
    checkAbort(signal);
    // One short native transaction per 32-row batch: an IDB transaction
    // auto-commits once its request queue empties, so it must never be held
    // across the awaited per-row work. Inside a Dexie transaction the shared
    // snapshot transaction is reused instead.
    const tx = inTx ?? native.transaction(table, 'readonly');
    const store = tx.objectStore(table);
    const rows: any[] = await new Promise((resolve, reject) => {
      const out: any[] = [];
      const range = last === undefined ? undefined : IDBKeyRange.lowerBound(last, true);
      const request = store.openCursor(range);
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const cursor = request.result;
        if (!cursor || out.length >= 32) { resolve(out); return; }
        out.push(cursor.value);
        last = cursor.primaryKey;
        cursor.continue();
      };
    });
    if (!rows.length) return;
    for (const row of rows) {
      checkAbort(signal);
      const key = row[table === "apiCredentials" ? "configId" : "id"];
      ensure(
        typeof key === "string" && key.length > 0 && key.length < 4096,
        `表 ${table} 存在不支持的主键；没有省略记录。`,
      );
      await fn(row);
    }
  }
}
export function sanitizeConfig(row: any, redactions: BackupManifest["redactions"]) {
  const copy = { ...row };
  const fields: string[] = [];
  for (const key of Object.keys(copy))
    if (
      /^(api.?key|key|token|access.?token|authorization|password|secret)$/i.test(
        key,
      )
    ) {
      delete copy[key];
      fields.push(key);
    }
  if (typeof copy.baseUrl === "string") {
    try {
      const url = new URL(copy.baseUrl);
      if (url.username || url.password || url.search || url.hash) {
        url.username = "";
        url.password = "";
        url.search = "";
        url.hash = "";
        copy.baseUrl = url.toString();
        fields.push("baseUrl敏感部分（恢复前需重设确认）");
      }
    } catch {
      copy.baseUrl = "";
      fields.push("不可安全解析的baseUrl（恢复前需重设）");
    }
  }
  if (fields.length) redactions.push({ record: row.id, fields });
  return copy;
}
export interface BackupExport {
  manifest: BackupManifest;
  readPart: (index: number) => Promise<Blob>;
  dispose: () => Promise<void>;
}
export async function createBackup(options: {
  database?: Dexie;
  closedOtherClients: boolean;
  includeCredentials?: boolean;
  credentialConsent?: boolean;
  password?: string;
  signal?: AbortSignal;
  onProgress?: Progress;
  /** Format v4 (default for ZIP): chat bodies are exported once via chatBodies
   * and body tables keep references. Format v3 keeps the legacy hydrated rows. */
  formatVersion?: 3 | 4;
  /** Tables the user explicitly excluded. They are recorded in the manifest;
   * restore keeps the phone's current rows for those tables. */
  excludeTables?: BackupTable[];
}): Promise<BackupExport> {
  const db = options.database ?? phoneDatabase;
  const formatVersion = options.formatVersion ?? 3;
  const excluded = new Set(options.excludeTables ?? []);
  ensure(
    [...excluded].every(t => (backupTables as string[]).includes(t) || (t as string) === 'chatBodies'),
    "不支持排除的数据表。",
  );
  // Bodies are the point of v4: excluding chatBodies while keeping body rows
  // would export references with no bodies to resolve them against.
  ensure(
    formatVersion !== 4 || !excluded.has('chatBodies' as BackupTable),
    "新格式备份必须包含聊天正文表，不能单独排除。",
  );
  ensure(
    options.closedOtherClients,
    "请先关闭其他标签页和独立PWA，并确认后再导出。",
  );
  ensure(
    !options.includeCredentials || options.credentialConsent,
    "包含 API 凭据必须经用户主动确认。",
  );
  const release = acquireBackupGuard();
  const controller = new AbortController();
  const abort = () => controller.abort();
  const hidden = () => {
    if (document.hidden) abort();
  };
  options.signal?.addEventListener("abort", abort, { once: true });
  if (options.signal?.aborted) abort();
  document.addEventListener("visibilitychange", hidden);
  window.addEventListener("pagehide", abort);
  const stopArrivals = watchBackupArrivals(abort);
  const deadline = setTimeout(abort, 5 * 60 * 1000);
  let stage: Dexie | undefined;
  let phase:BackupPhase='export-read';
  let pendingWork: Promise<unknown> | undefined;
  // Cooperative cancellation between bounded records avoids aborting Dexie.waitFor's
  // keepalive callback from outside its transaction scope.
  try {
    ensure(!document.hidden, "请保持页面在前台再开始备份。");
    phase='export-read';
    // A PWA may still be opening its IndexedDB connection after a service-worker update.
    // Never inspect backendDB() before Dexie has finished opening the actual database.
    // Distinguish IndexedDB open failures from cross-client preflight failures.
    // Keep user data untouched and avoid leaking arbitrary exception messages.
    try {
      await db.open();
    } catch (error) {
      if (error instanceof BackupError) throw error;
      const kind = error instanceof Error ? error.name : 'Unknown';
      throw new BackupError(
        '无法打开当前小手机数据库（数据库打开阶段，错误类型：'+kind+'）。请勿清理网站数据或卸载小手机。',
        'EXPORT_DB_OPEN',
      );
    }
    checkAbort(controller.signal);
    let coordination: string;
    try {
      coordination = await checkBackupClients();
    } catch (error) {
      if (error instanceof BackupError) throw error;
      const kind = error instanceof Error ? error.name : 'Unknown';
      throw new BackupError(
        '备份前的多窗口检查失败（错误类型：'+kind+'）。没有修改原始数据库。',
        'EXPORT_CLIENT_CHECK',
      );
    }
    checkAbort(controller.signal);
    phase='export-validate';
    ensure(
      supportedDataSchema(db),
      '数据库结构未受支持；不会自动迁移、忽略未知表或继续导出。',
    );
    const exportTables = formatVersion === 4 ? tablesForVersion(10) : backupTables;
    const m: BackupManifest = {
      format: "claudia-phone-backup",
      version: formatVersion,
      codec: 1,
      backupId: crypto.randomUUID(),
      sourceOrigin: location.origin,
      schemaVersion: formatVersion === 4 ? 10 : 9,
      nativeVersion: formatVersion === 4 ? 100 : 90,
      createdAt: new Date().toISOString(),
      snapshotCompletedAt: "",
      coordination,
      tables: {} as BackupManifest["tables"],
      resources: [],
      parts: [],
      credentials: options.includeCredentials ? (options.password ? "encrypted" : "included") : "excluded",
      redactions: [],
      ...(excluded.size ? { excludedTables: [...excluded] as BackupTable[] } : {}),
    };
    let key: CryptoKey | undefined;
    let integrityKey: CryptoKey | undefined;
    if (options.includeCredentials && options.password) {
      phase='export-encrypt';
      const salt = crypto.getRandomValues(new Uint8Array(16));
      key = await deriveKey(options.password || "", salt);
      integrityKey = await deriveIntegrityKey(options.password || "", salt);
      m.encryption = {
        algorithm: "AES-GCM",
        integrity: "HMAC-SHA256",
        kdf: "PBKDF2-SHA256",
        iterations: 600000,
        salt: base64(salt),
        authNonce: base64(crypto.getRandomValues(new Uint8Array(12))),
      };
    }
    phase='export-temp';
    stage = await temporary("stage");
    const stageDb = stage;
    let buffer = new Uint8Array(backupLimits.partBytes),
      used = 0,
      bytes = 0,
      records = 0;
    const flush = async () => {
      if (!used) return;
      checkAbort(controller.signal);
      ensure(
        m.parts.length < backupLimits.maxParts,
        "分卷数量超过当前可安全处理的范围，导出已停止。",
      );
      const index = m.parts.length;
      const nonce = key
        ? crypto.getRandomValues(new Uint8Array(12))
        : undefined;
      const previous=phase;phase=key?'export-encrypt':'export-stage';
      const raw = buffer.subarray(0, used);
      const data = key
        ? new Uint8Array(
            await crypto.subtle.encrypt(
              {
                name: "AES-GCM",
                iv: nonce! as BufferSource,
                additionalData: partAAD(m, index) as BufferSource,
              },
              key,
              raw as BufferSource,
            ),
          )
        : raw;
      const part = {
        index,
        name: `${m.backupId}.part-${String(index + 1).padStart(4, "0")}.cphone`,
        bytes: data.length,
        digest: await sha(data),
        ...(nonce ? { nonce: base64(nonce) } : {}),
      };
      checkAbort(controller.signal);
      phase='export-stage';
      await stageDb
        .table("parts")
        .add({ index, data: new Blob([data as BlobPart]) });
      phase=previous;
      m.parts.push(part);
      bytes += data.length;
      used = 0;
    };
    const append = async (data: Uint8Array) => {
      let offset = 0;
      while (offset < data.length) {
        const n = Math.min(buffer.length - used, data.length - offset);
        buffer.set(data.subarray(offset, offset + n), used);
        offset += n;
        used += n;
        if (used === buffer.length) await flush();
      }
    };
    await db.transaction("r", exportTables.map(t=>db.table(t as string)), async () => {
      phase='export-validate';
      await validateTimelineDatabase(db);
      for (const table of exportTables) {
        const sourceCount = await db.table(table as string).count();
        const info = {
          schema: (formatVersion === 4 ? backupSchemasV10 : backupSchemas)[table as keyof typeof backupSchemas] as string,
          sourceCount,
          count: 0,
          digest: await Dexie.waitFor(tableSeed(table)),
        };
        (m.tables as Record<string, typeof info>)[table] = info;
        if (excluded.has(table as BackupTable)) continue;
        if (table === "apiCredentials" && !options.includeCredentials) continue;
        // v4 body tables are read in stored reference form: one shared body
        // per distinct text, instead of re-inflating the same text into every
        // message, variant, path node and snapshot row.
        const readRows = formatVersion === 4 && ((bodyTables as readonly string[]).includes(table) || table === bodyStore)
          ? (fn: (row: any) => Promise<void>) => eachBackupRawRow(db, table, fn, controller.signal)
          : (fn: (row: any) => Promise<void>) => eachBackupRow(db, table, fn, controller.signal);
        await readRows(
          async (original) => {
            pendingWork = (async () => {
              checkAbort(controller.signal);
              if (table === "conversations")
                ensure(
                  !(original.sendingUntil > Date.now()),
                  "检测到仍在生成的会话，请关闭其他客户端并等待请求结束或超时后重试；不会清除生成锁。",
                );
              let row =
                table === "apiConfigs" && !options.includeCredentials
                  ? sanitizeConfig(original, m.redactions)
                  : original;
              if(!options.includeCredentials&&(table==='themes'||table==='conversations')&&row.dedicatedSummaryApi){row={...row,dedicatedSummaryApi:{...sanitizeConfig({...row.dedicatedSummaryApi,id:row.id},m.redactions),apiKey:''}};delete row.dedicatedSummaryApi.id;}
              phase='export-encode';
              if(table==='worlds'&&row.storyDocument)await verifyDocumentSnapshot(row.storyDocument);
              const encoded = await rowBytes(table, row);
              ensure(
                encoded.length <= backupLimits.recordBytes,
                "单条记录超过16MiB安全工作集，导出未完成；没有截断或丢弃记录。请勿进入升级阶段。",
              );
              info.digest = await nextDigest(info.digest, encoded);
              await append(encoded);
              await append(utf8("\n"));
              info.count++;
              records++;
              ensure(
                records <= backupLimits.maxRecords,
                "记录数量超过当前安全范围，备份未完成。",
              );
              if (table === "assets") {
                ensure(
                  typeof row.data === "string",
                  "资源不是受支持的数据URL，导出未完成。",
                );
                const data = utf8(row.data);
                m.resources.push({
                  id: row.id,
                  bytes: data.length,
                  digest: await sha(data),
                });
              }
              options.onProgress?.({
                phase: "制作一致快照",
                table,
                records,
                bytes,
              });
            })();
            await Dexie.waitFor(pendingWork, 20000);
          },
        );
      }
      pendingWork = flush();
      await Dexie.waitFor(pendingWork, 20000);
      checkAbort(controller.signal);
    });
    checkAbort(controller.signal);
    phase=key?'export-encrypt':'export-encode';
    m.snapshotCompletedAt = new Date().toISOString();
    for (const table of exportTables) (m.tables as Record<string, {digest:string}>)[table].digest = await protectDigest((m.tables as Record<string, {digest:string}>)[table].digest, integrityKey);
    for (const resource of m.resources) resource.digest = await protectDigest(resource.digest, integrityKey);
    if (key && m.encryption)
      m.encryption.authTag = base64(
        new Uint8Array(
          await crypto.subtle.encrypt(
            {
              name: "AES-GCM",
              iv: unbase64(m.encryption.authNonce) as BufferSource,
              additionalData: manifestAuthBytes(m) as BufferSource,
            },
            key,
            new Uint8Array(),
          ),
        ),
      );
    ensure(
      utf8(JSON.stringify(m)).length <= backupLimits.manifestBytes,
      "清单超过安全大小，备份未完成。",
    );
    checkAbort(controller.signal);
    return {
      manifest: m,
      readPart: async (index) => {
        ensure(
          Number.isInteger(index) &&
            index >= 0 &&
            index < m.parts.length &&
            owned.has(stageDb.name),
          "分卷不可读取，请重新生成备份。",
        );
        const row = await stageDb.table("parts").get(index);
        ensure(row?.data instanceof Blob, "临时分卷缺失，请重新生成。");
        return row.data;
      },
      dispose: () =>
        owned.has(stageDb.name) ? discard(stageDb) : Promise.resolve(),
    };
  } catch (error) {
    await pendingWork?.catch(() => {});
    if (stage && owned.has(stage.name)) await discard(stage).catch(() => {});
    try{checkAbort(controller.signal);}catch(cancelled){throw withBackupPhase(cancelled,phase);}
    throw withBackupPhase(error,phase);
  } finally {
    clearTimeout(deadline);
    stopArrivals();
    release();
    options.signal?.removeEventListener("abort", abort);
    document.removeEventListener("visibilitychange", hidden);
    window.removeEventListener("pagehide", abort);
  }
}

function validateManifest(input: any): asserts input is BackupManifest {
  ensure(
    input?.format === "claudia-phone-backup" &&
      ((input.version === 1 && input.schemaVersion===5 && input.nativeVersion===50)||(input.version===2 && input.schemaVersion===6 && input.nativeVersion===60)||(input.version===3 && ((input.schemaVersion===7 && input.nativeVersion===70)||(input.schemaVersion===9 && input.nativeVersion===90)))||(input.version===4 && input.schemaVersion===10 && input.nativeVersion===100)) &&
      input.codec === 1,
    "备份格式或数据库版本不受支持，未恢复任何正式数据。",
  );
  if (input.excludedTables !== undefined) {
    ensure(
      Array.isArray(input.excludedTables) &&
        input.excludedTables.length <= 4 &&
        new Set(input.excludedTables).size === input.excludedTables.length &&
        input.excludedTables.every((t: unknown) => typeof t === "string" && (backupTables as string[]).includes(t)),
      "备份排除表清单无效。",
    );
  }
  const excluded = new Set<string>(input.excludedTables ?? []);
  if(input.sourceOrigin!==undefined){let valid=false;try{const u=new URL(input.sourceOrigin);valid=["http:","https:"].includes(u.protocol)&&u.origin===input.sourceOrigin;}catch{}ensure(valid,"备份来源信息无效。");}
  ensure(
    typeof input.createdAt === "string" &&
      typeof input.snapshotCompletedAt === "string" &&
      input.createdAt.length < 64 &&
      input.snapshotCompletedAt.length < 64 &&
      Number.isFinite(Date.parse(input.createdAt)) &&
      Number.isFinite(Date.parse(input.snapshotCompletedAt)),
    "备份时间信息无效。",
  );
  ensure(
    typeof input.backupId === "string" &&
      /^[0-9a-f-]{36}$/.test(input.backupId),
    "备份标识无效。",
  );
  ensure(
    ["excluded", "encrypted", "included"].includes(input.credentials),
    "凭据策略无效。",
  );
  ensure(
    input.tables &&
      Object.keys(input.tables).sort().join() ===
        Object.keys(schemasForVersion(input.schemaVersion)).sort().join(),
    "备份未覆盖该版本全部数据表。",
  );
  let total = 0;
  const schemas=schemasForVersion(input.schemaVersion);
  for (const table of Object.keys(schemas) as BackupTable[]) {
    const v = input.tables[table];
    ensure(
      v &&
        v.schema === (schemas as Record<string,string>)[table] &&
        Number.isSafeInteger(v.count) &&
        v.count >= 0 &&
        Number.isSafeInteger(v.sourceCount) &&
        v.sourceCount >= v.count &&
        /^[0-9a-f]{64}$/.test(v.digest),
      "表清单、计数或结构无效。",
    );
    ensure(
      table === "apiCredentials" && input.credentials === "excluded"
        ? v.count === 0
        : excluded.has(table)
          ? v.count === 0 && v.sourceCount > 0
          : v.sourceCount === v.count,
      "表记录存在未说明的省略。",
    );
    total += v.count;
  }
  ensure(total <= backupLimits.maxRecords, "备份记录数量超过安全范围。");
  ensure(
    Array.isArray(input.parts) &&
      (total === 0 ? input.parts.length === 0 : input.parts.length > 0) &&
      input.parts.length <= backupLimits.maxParts,
    "分卷清单无效。",
  );
  input.parts.forEach((p: any, i: number) =>
    ensure(
      p?.index === i &&
        p.name ===
          `${input.backupId}.part-${String(i + 1).padStart(4, "0")}.cphone` &&
        Number.isSafeInteger(p.bytes) &&
        p.bytes > 0 &&
        p.bytes <= backupLimits.partBytes + 16 &&
        /^[0-9a-f]{64}$/.test(p.digest),
      "分卷编号、大小或摘要无效。",
    ),
  );
  ensure(
    Array.isArray(input.resources) &&
      input.resources.length === input.tables.assets.count &&
      input.resources.length <= backupLimits.maxRecords,
    "资源清单数量不一致。",
  );
  const ids = new Set<string>();
  for (const r of input.resources) {
    ensure(
      typeof r?.id === "string" &&
        !ids.has(r.id) &&
        Number.isSafeInteger(r.bytes) &&
        r.bytes >= 0 &&
        r.bytes <= backupLimits.recordBytes &&
        /^[0-9a-f]{64}$/.test(r.digest),
      "资源清单重复或无效。",
    );
    ids.add(r.id);
  }
  ensure(
    Array.isArray(input.redactions) &&
      input.redactions.length <= backupLimits.maxRecords,
    "脱敏清单无效。",
  );
  if (input.credentials === "encrypted") {
    const e = input.encryption;
    ensure(
      e?.algorithm === "AES-GCM" &&
        e.kdf === "PBKDF2-SHA256" &&
        e.iterations === 600000 &&
        typeof e.salt === "string" &&
        e.salt.length <= 64 &&
        typeof e.authNonce === "string" &&
        e.authNonce.length <= 64 &&
        typeof e.authTag === "string" &&
        e.authTag.length <= 64,
      "加密参数无效。",
    );
    ensure(
      unbase64(e.salt).length === 16 &&
        unbase64(e.authNonce).length === 12 &&
        unbase64(e.authTag).length === 16,
      "加密参数长度无效。",
    );
    for (const p of input.parts)
      ensure(
        typeof p.nonce === "string" &&
          p.nonce.length <= 64 &&
          unbase64(p.nonce).length === 12,
        "分卷加密参数无效。",
      );
  } else
    ensure(
      !input.encryption && input.parts.every((p: any) => !p.nonce),
      "明文备份不得含加密凭据标记。",
    );
}
export interface IntegrityReport {
  status: "verified" | "rehearsed";
  formatVersion: 1 | 2 | 3 | 4;
  sourceOrigin?: string;
  identities: number;
  dailyVisibleCharacters: number;
  backupId: string;
  snapshotCompletedAt: string;
  manifestDigest: string;
  candidateName?: string;
  schemaVersion: 5 | 6 | 7 | 9 | 10;
  counts: Record<string, number>;
  totalRecords: number;
  parts: number;
  resources: number;
  warnings: string[];
  credentials: "excluded" | "encrypted" | "included";
  redactedConfigs: number;
  recordDigestsMatch: true;
  referencesValid: true;
  sourceDatabaseWritten: false;
  excludedTables?: string[];
}
export interface ReadbackResult {
  report: IntegrityReport;
  dispose: () => Promise<void>;
}
const candidates = new WeakMap<ReadbackResult, Dexie>();
export function verifiedCandidate(result: ReadbackResult) {
  const candidate=candidates.get(result);
  ensure(candidate?.isOpen(), "候选备份已关闭，请重新验证。");
  return candidate;
}
export async function readBackup(
  files: File[],
  options: {
    mode: "verify" | "rehearse";
    password?: string;
    signal?: AbortSignal;
    onProgress?: Progress;
    /** Lazy ZIP member resolver; only one part is held in memory at a time. */
    loadPart?: (name:string)=>Promise<File>;
    partNames?: readonly string[];
  },
): Promise<ReadbackResult> {
  const signal = options.signal;
  checkAbort(signal);
  ensure(
    files.length > 0 && files.length <= backupLimits.maxParts + 1,
    "请选择清单及全部分卷文件。",
  );
  const manifests = files.filter((f) => f.name.endsWith(".manifest.json"));
  ensure(
    manifests.length === 1,
    "必须选择且只能选择一个 .manifest.json 清单，同时选中全部分卷。",
  );
  ensure(
    manifests[0].size <= backupLimits.manifestBytes,
    "清单文件超过8MiB安全限制。",
  );
  const manifestText = await manifests[0].text();
  let parsed: unknown;
  try {
    parsed = JSON.parse(manifestText);
  } catch {
    throw new BackupError("清单JSON损坏，未执行恢复。");
  }
  validateManifest(parsed);
  const m = parsed;
  const backupTables=Object.keys(schemasForVersion(m.schemaVersion)) as BackupTable[];
  ensure(
    (options.partNames ? options.partNames.length === m.parts.length + 1 : files.length === m.parts.length + 1),
    "分卷缺失或混入了其他文件，请从文件App选择清单及全部分卷。",
  );
  const byName = new Map(files.map((f) => [f.name, f]));
  const availableNames = options.partNames ?? files.map(f=>f.name);
  ensure(
    new Set(availableNames).size === availableNames.length && m.parts.every((p) => availableNames.includes(p.name)),
    "存在重名或缺失分卷，请重新选择。",
  );
  let key: CryptoKey | undefined;
    let integrityKey: CryptoKey | undefined;
  if (m.encryption) {
    key = await deriveKey(options.password || "", unbase64(m.encryption.salt));
    integrityKey = await deriveIntegrityKey(options.password || "", unbase64(m.encryption.salt));
    checkAbort(signal);
    try {
      await crypto.subtle.decrypt(
        {
          name: "AES-GCM",
          iv: unbase64(m.encryption.authNonce) as BufferSource,
          additionalData: manifestAuthBytes(m) as BufferSource,
        },
        key,
        unbase64(m.encryption.authTag!) as BufferSource,
      );
    } catch {
      throw new BackupError("密码错误或加密清单损坏，未执行恢复。");
    }
  }
  let candidate: Dexie | undefined;
  try {
    candidate = await temporary(
      options.mode === "rehearse" ? "candidate" : "validation", m.schemaVersion,
    );
    const target = candidate;
    const isV4 = m.version === 4;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let pending = "",
      records = 0,
      bytes = 0,
      previousTable = -1,
      previousKey = "";
    const counts = Object.fromEntries(
      backupTables.map((t) => [t, 0]),
    ) as Record<BackupTable, number>;
    // Writes are batched 32 rows at a time. Reference-form v4 body rows go
    // through a native transaction: Dexie would reject them (the middleware
    // requires a content field and rejects a content-addressed body id).
    let writeTable: string | null = null;
    let writeBuffer: any[] = [];
    const flushWrites = async () => {
      if (!writeBuffer.length || !writeTable) { writeBuffer = []; return; }
      const table = writeTable;
      const rows = writeBuffer;
      writeBuffer = [];
      writeTable = null;
      if (isV4 && ((bodyTables as readonly string[]).includes(table) || table === bodyStore)) {
        const native = target.backendDB();
        await new Promise<void>((resolve, reject) => {
          const tx = native.transaction(table, "readwrite");
          const store = tx.objectStore(table);
          for (const row of rows) store.put(row);
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
          tx.onabort = () => reject(tx.error ?? new Error("写入事务中止"));
        });
      } else {
        await target.table(table).bulkAdd(rows);
      }
    };
    const parseLine = async (line: string) => {
      checkAbort(signal);
      ensure(
        utf8(line).length <= backupLimits.recordBytes,
        "单条记录过大，恢复已停止。",
      );
      let tuple: any;
      try {
        tuple = JSON.parse(line);
      } catch {
        throw new BackupError("分卷中的记录JSON损坏。");
      }
      ensure(
        Array.isArray(tuple) &&
          tuple.length === 2 &&
          backupTables.includes(tuple[0]),
        "记录表名或编码无效。",
      );
      const table = tuple[0] as BackupTable;
      const order = backupTables.indexOf(table);
      const row = decodeValue(tuple[1]);
      ensure(
        row && typeof row === "object" && !Array.isArray(row),
        "记录不是对象。",
      );
      const id = row[table === "apiCredentials" ? "configId" : "id"];
      ensure(
        typeof id === "string" &&
          id.length > 0 &&
          id.length < 4096 &&
          order >= previousTable,
        "主键或记录顺序无效。",
      );
      ensure(
        order !== previousTable || id > previousKey,
        "主键重复或记录顺序错误。",
      );
      ensure(
        !(table === "apiCredentials" && m.credentials === "excluded"),
        "明文备份包含未授权的凭据记录。",
      );
      if (table === "apiConfigs" && m.credentials === "excluded") {
        ensure(
          !Object.keys(row).some((k) =>
            /^(api.?key|key|token|access.?token|authorization|password|secret)$/i.test(
              k,
            ),
          ),
          "明文API配置中包含未授权凭据字段。",
        );
        if (row.baseUrl) {
          let url: URL;
          try {
            url = new URL(row.baseUrl);
          } catch {
            throw new BackupError("明文API地址未经安全脱敏。");
          }
          ensure(
            !url.username && !url.password && !url.search && !url.hash,
            "明文API地址包含未授权的敏感部分。",
          );
        }
      }
      previousTable = order;
      previousKey = id;
      counts[table]++;
      records++;
      ensure(
        counts[table] <= m.tables[table].count &&
          records <= backupLimits.maxRecords,
        "记录数量超出清单。",
      );
      if (writeTable !== null && writeTable !== table) await flushWrites();
      if (writeBuffer.length >= 32) await flushWrites();
      writeTable = table;
      writeBuffer.push(row);
    };
    for (const p of m.parts) {
      checkAbort(signal);
      const file = options.loadPart ? await options.loadPart(p.name) : byName.get(p.name)!;
      ensure(
        file.size === p.bytes && file.size <= backupLimits.partBytes + 16,
        "分卷大小不符或超过安全限制。",
      );
      let data = new Uint8Array(await file.arrayBuffer());
      ensure(
        (await sha(data)) === p.digest,
        `分卷 ${p.name} 摘要不符，文件已损坏或被修改，未执行恢复。`,
      );
      if (key) {
        try {
          data = new Uint8Array(
            await crypto.subtle.decrypt(
              {
                name: "AES-GCM",
                iv: unbase64(p.nonce!) as BufferSource,
                additionalData: partAAD(m, p.index) as BufferSource,
              },
              key,
              data as BufferSource,
            ),
          );
        } catch {
          // The SHA-256 above already matched, so these bytes are exactly
          // what was exported: an authentication failure here means the
          // password is wrong, not that the file is damaged.
          throw new BackupError(`分卷 ${p.name} 解密失败：密码错误，未执行恢复。`);
        }
      }
      try {
        pending += decoder.decode(data, { stream: true });
      } catch {
        throw new BackupError("分卷文本编码损坏。");
      }
      let newline: number;
      while ((newline = pending.indexOf("\n")) !== -1) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        ensure(line.length > 0, "出现空记录。");
        await parseLine(line);
      }
      await flushWrites();
      ensure(
        pending.length <= backupLimits.recordBytes,
        "单条记录超过安全工作集。",
      );
      bytes += file.size;
      options.onProgress?.({
        phase: options.mode === "rehearse" ? "写入隔离候选库" : "校验文件",
        records,
        bytes,
      });
    }
    try {
      pending += decoder.decode();
    } catch {
      throw new BackupError("分卷文本末尾损坏。");
    }
    ensure(pending.length === 0, "最后一条记录不完整。");
    await flushWrites();
    // Re-read persisted records, not the in-memory parser input.
    for (const table of backupTables) {
      checkAbort(signal);
      ensure(
        counts[table] === m.tables[table].count &&
          (await target.table(table).count()) === counts[table],
        "表记录数量与清单不一致。",
      );
      let digest = await tableSeed(table);
      const readRows = isV4 && ((bodyTables as readonly string[]).includes(table) || (table as string) === bodyStore)
        ? (fn: (row: any) => Promise<void>) => eachBackupRawRow(target, table, fn, signal)
        : (fn: (row: any) => Promise<void>) => eachBackupRow(target, table, fn, signal);
      await readRows(
        async (row) => {
          digest = await nextDigest(digest, await rowBytes(table, row));
        },
      );
      ensure(
        (await protectDigest(digest, integrityKey)) === m.tables[table].digest,
        "候选数据库读回摘要不一致，不能报告恢复成功。",
      );
    }
    for (const r of m.resources) {
      checkAbort(signal);
      const asset = await target.table("assets").get(r.id);
      ensure(asset && typeof asset.data === "string", "图片资源缺失。");
      const data = utf8(asset.data);
      ensure(
        data.length === r.bytes && (await protectDigest(await sha(data), integrityKey)) === r.digest,
        "图片资源内容或摘要不一致。",
      );
      ensure(
        /^data:image\/(png|jpeg|webp|gif|bmp|avif);base64,[A-Za-z0-9+/]+={0,2}$/i.test(
          asset.data,
        ),
        "图片数据URL不受支持或损坏；不会绕过SVG限制。",
      );
    }
    options.onProgress?.({ phase: "校验主键及引用关系", records, bytes });
    const warnings = await validateReferences(target, m, signal);
    if(m.schemaVersion>=6)await validateTimelineDatabase(target);
    const report: IntegrityReport = {
      status: options.mode === "rehearse" ? "rehearsed" : "verified",
      formatVersion: m.version,
      sourceOrigin: m.sourceOrigin,
      identities: Object.keys((await target.table("themes").get("global"))?.userIdentities??{}).length,
      dailyVisibleCharacters: await target.table("characters").filter(c=>!c.dailyFriendship||c.dailyFriendship.status==="friend").count(),
      backupId: m.backupId,
      snapshotCompletedAt: m.snapshotCompletedAt,
      manifestDigest: await sha(utf8(manifestText)),
      ...(options.mode === "rehearse" ? { candidateName: target.name } : {}),
      schemaVersion: m.schemaVersion,
      counts,
      totalRecords: records,
      parts: m.parts.length,
      resources: m.resources.length,
      warnings,
      credentials: m.credentials,
      redactedConfigs: m.redactions.length,
      recordDigestsMatch: true,
      referencesValid: true,
      sourceDatabaseWritten: false,
      ...(m.excludedTables?.length ? { excludedTables: [...m.excludedTables] } : {}),
    };
    checkAbort(signal);
    if (options.mode === "verify") {
      await discard(target);
      candidate = undefined;
    }
    const result: ReadbackResult = {
      report,
      dispose: () => owned.has(target.name) ? discard(target) : Promise.resolve(),
    };
    if(options.mode === "rehearse") candidates.set(result, target);
    return result;
  } catch (error) {
    if (candidate && owned.has(candidate.name))
      await discard(candidate).catch(() => {});
    checkAbort(signal);
    throw error;
  }
}
export async function validateReferences(
  d: Dexie,
  m: BackupManifest,
  signal?: AbortSignal,
) {
  await validateStoryDatabase(d);
  const errors = new Map<string, number>(),
    warnings = new Set<string>();
  const bad = (code: string) => errors.set(code, (errors.get(code) || 0) + 1);
  // Existence checks are resolved in 32-id bulkGet batches and memoized per
  // table, so a 2,000-message backup no longer issues one IndexedDB get per
  // row. Each scan runs in two passes: collect the referenced ids, resolve
  // them, then run the per-row checks against the resolved sets. The checks
  // themselves — codes and counts — are unchanged.
  const index = new (class {
    private cache = new Map<string, Map<string, boolean>>();
    async resolve(table: string, ids: Iterable<unknown>): Promise<Map<string, boolean>> {
      const distinct = [...new Set([...ids].filter((id): id is string => typeof id === "string"))];
      const known = this.cache.get(table) ?? new Map<string, boolean>();
      const missing = distinct.filter((id) => !known.has(id));
      for (let i = 0; i < missing.length; i += 32) {
        const chunk = missing.slice(i, i + 32);
        const rows = await d.table(table).bulkGet(chunk);
        chunk.forEach((id, j) => known.set(id, rows[j] !== undefined));
      }
      this.cache.set(table, known);
      return new Map(distinct.map((id) => [id, known.get(id) ?? false]));
    }
    async rows(table: string, ids: Iterable<unknown>): Promise<Map<string, any>> {
      const distinct = [...new Set([...ids].filter((id): id is string => typeof id === "string"))];
      const out = new Map<string, any>();
      for (let i = 0; i < distinct.length; i += 32) {
        const chunk = distinct.slice(i, i + 32);
        const found = await d.table(table).bulkGet(chunk);
        chunk.forEach((id, j) => { if (found[j] !== undefined) out.set(id, found[j]); });
      }
      return out;
    }
  })();
  const optionalResolved = (resolved: Map<string, boolean>, id: unknown, code: string) => {
    if (id !== undefined && id !== "" && !resolved.get(id as string)) bad(code);
  };
  await eachBackupRow(d,"worlds",async x=>{
    if(x.storyDocument!==undefined){try{await verifyDocumentSnapshot(x.storyDocument);}catch{bad('worlds.storyDocument');}}
    if(x.storyPreferences!==undefined){try{validateStoryPreferences(x.storyPreferences);}catch{bad('worlds.storyPreferences');}}
    if(x.script!==undefined){try{validateScriptConfig(x.script);}catch{bad("worlds.script");}}
  },signal);
  const itemPageIds: unknown[] = [], itemIcons: unknown[] = [];
  await eachBackupRow(d, "items", async (x) => { itemPageIds.push(x.pageId); itemIcons.push(x.icon); }, signal);
  const itemPages = await index.resolve("pages", itemPageIds);
  const itemIconsResolved = await index.resolve("assets", itemIcons);
  await eachBackupRow(
    d,
    "items",
    async (x) => {
      if (!itemPages.get(x.pageId as string)) bad("items.pageId");
      optionalResolved(itemIconsResolved, x.icon, "items.icon");
    },
    signal,
  );
  const themeWallpapers: unknown[] = [], themeHubAssets: unknown[] = [], themeAvatars: unknown[] = [], themeWorldIds: unknown[] = [];
  await eachBackupRow(d, "themes", async (x) => {
    themeWallpapers.push(x.wallpaper);
    try { for (const id of hubAssetIds(x.chatHub)) themeHubAssets.push(id); } catch { /* pass 2 reports it */ }
    if (x.userIdentities && typeof x.userIdentities === "object" && !Array.isArray(x.userIdentities))
      for (const identity of Object.values(x.userIdentities) as any[])
        themeAvatars.push((identity as Record<string, unknown>)?.avatar);
    themeWorldIds.push(x.worldId);
  }, signal);
  const themeWallpaperResolved = await index.resolve("assets", themeWallpapers);
  const themeHubResolved = await index.resolve("assets", themeHubAssets);
  const themeAvatarResolved = await index.resolve("assets", themeAvatars);
  const themeWorldResolved = await index.resolve("worlds", themeWorldIds);
  await eachBackupRow(
    d,
    "themes",
    async (x) => {
      optionalResolved(themeWallpaperResolved, x.wallpaper, "themes.wallpaper");
      if(x.chatMessageBanners!==undefined&&typeof x.chatMessageBanners!=='boolean')bad('themes.chatMessageBanners');
      if(x.phaseChatLink!==undefined&&!validPhaseChatSettings(x.phaseChatLink))bad('themes.phaseChatLink');
      if(x.chatHub!==undefined){try{validateChatHub(x.chatHub);for(const id of hubAssetIds(x.chatHub))optionalResolved(themeHubResolved,id,"themes.chatHub.images");}catch{bad("themes.chatHub");}}
      try{validateThemeAppearance(x);}catch{bad("themes.appearance");}
      if (x.userIdentities !== undefined) {
        if (!x.userIdentities || typeof x.userIdentities !== "object" || Array.isArray(x.userIdentities)) bad("themes.userIdentities");
        else for (const identity of Object.values(x.userIdentities)) {
          if (!identity || typeof identity !== "object" || Array.isArray(identity)) bad("themes.userIdentities.profile");
          else optionalResolved(themeAvatarResolved, (identity as Record<string, unknown>).avatar, "themes.userIdentities.avatar");
        }
      }
      if (x.worldId && !themeWorldResolved.get(x.worldId as string))
        warnings.add("存在遗留主题worldId，不会据此分配空间。");
    },
    signal,
  );
  const charAvatars: unknown[] = [], charApiIds: unknown[] = [], charWorldIds: unknown[] = [];
  await eachBackupRow(d, "characters", async (x) => { charAvatars.push(x.avatar); charApiIds.push(x.apiConfigId); charWorldIds.push(x.worldId); }, signal);
  const charAvatarResolved = await index.resolve("assets", charAvatars);
  const charApiResolved = await index.resolve("apiConfigs", charApiIds);
  const charWorldResolved = await index.resolve("worlds", charWorldIds);
  await eachBackupRow(
    d,
    "characters",
    async (x) => {
      optionalResolved(charAvatarResolved, x.avatar, "characters.avatar");
      if(x.dailyFriendship !== undefined && !validFriendship(x.dailyFriendship)) bad("characters.dailyFriendship");
      if (x.apiConfigId && !charApiResolved.get(x.apiConfigId as string))
        warnings.add("存在已失效角色API引用，需恢复后手动选择。");
      if (x.worldId && !charWorldResolved.get(x.worldId as string))
        warnings.add("存在遗留角色worldId，原样保留。");
    },
    signal,
  );
  const profileWorldIds: unknown[] = [], profileCharIds: unknown[] = [];
  await eachBackupRow(d, "worldProfiles", async (x) => { profileWorldIds.push(x.worldId); profileCharIds.push(x.characterId); }, signal);
  const profileWorldResolved = await index.resolve("worlds", profileWorldIds);
  const profileCharResolved = await index.resolve("characters", profileCharIds);
  await eachBackupRow(
    d,
    "worldProfiles",
    async (x) => {
      if (
        !profileWorldResolved.get(x.worldId as string) ||
        !profileCharResolved.get(x.characterId as string)
      )
        bad("worldProfiles.parents");
      if(x.scriptOrder!==undefined&&(!Number.isInteger(x.scriptOrder)||x.scriptOrder<0||x.scriptOrder>29))bad("worldProfiles.scriptOrder");
    },
    signal,
  );
  const convCharIds: unknown[] = [], convWorldIds: unknown[] = [], convApiIds: unknown[] = [], convBgAssets: unknown[] = [];
  await eachBackupRow(d, "conversations", async (x) => {
    convCharIds.push(x.characterId); convWorldIds.push(x.worldId); convApiIds.push(x.apiConfigId);
    if (x.chatSettings && typeof x.chatSettings === "object" && x.chatSettings.background?.kind === "image")
      convBgAssets.push(x.chatSettings.background.assetId);
  }, signal);
  const convCharResolved = await index.resolve("characters", convCharIds);
  const convWorldResolved = await index.resolve("worlds", convWorldIds);
  const convApiResolved = await index.resolve("apiConfigs", convApiIds);
  const convBgResolved = await index.resolve("assets", convBgAssets);
  await eachBackupRow(
    d,
    "conversations",
    async (x) => {
      if (!convCharResolved.get(x.characterId as string))
        bad("conversations.characterId");
      if (
        !(x.mode === "daily" || x.mode === "world") ||
        (x.mode === "world" && !convWorldResolved.get(x.worldId as string)) ||
        (x.mode === "daily" && x.worldId)
      )
        bad("conversations.mode/worldId");
      if (
        x.scopeKey !==
        JSON.stringify([
          x.characterId,
          x.mode,
          x.mode === "world" ? x.worldId : "",
        ])
      )
        bad("conversations.scopeKey");
      if (x.apiConfigId && !convApiResolved.get(x.apiConfigId as string))
        warnings.add("存在已删除的会话API引用；不会自动改配。");
      if (x.chatSettings && typeof x.chatSettings === "object" && x.chatSettings.background?.kind === "image")
        optionalResolved(convBgResolved, x.chatSettings.background.assetId, "conversations.chatSettings.background");
      if (x.sendingToken)
        warnings.add("备份含历史生成锁字段；候选库不运行应用或发出模型请求。");
    },
    signal,
  );
  await eachBackupRow(d,'conversations',async x=>{
    if(x.chatEventReceipts!==undefined&&!validChatEventReceipts(x.chatEventReceipts))bad('conversations.chatEventReceipts');
    try{await validateMemoryStore(d,x);}catch{bad('conversations.memoryStore');}
    if(x.imageDrafts!==undefined){
      if(!x.imageDrafts||typeof x.imageDrafts!=='object'||Array.isArray(x.imageDrafts)){bad('imageDrafts.shape');return;}
      for(const draft of Object.values(x.imageDrafts) as any[]){
        if(!draft||!Array.isArray(draft.assetIds)||typeof draft.text!=='string'||draft.text.length>8000||!Number.isInteger(draft.epoch)){bad('imageDrafts.shape');continue;}
        try{await attachmentImages(d,{attachments:draft.assetIds.map((assetId:string)=>({assetId}))});}catch{bad('imageDrafts.assets');}
      }
    }
  },signal);
  const message = async (
    x: any,
    lookup: (id: string) => Promise<any>,
    scope?: string,
    convExists?: (id: unknown) => boolean,
  ) => {
    checkAbort(signal);
    if (
      !x ||
      typeof x.id !== "string" ||
      typeof x.content !== "string" ||
      !["user", "assistant", "system", "tool"].includes(x.role) ||
      (scope && x.conversationId !== scope) ||
      (convExists ? !convExists(x.conversationId) : false)
    ) {
      bad("messages.shape/parent");
      return;
    }
    if(x.replyInterruption!==undefined&&(x.role!=="assistant"||!validInterruption(x.replyInterruption)))bad("messages.replyInterruption");
    try{validateBubbleDeletion(x);await validateQuoteReference(d,x);}catch{bad("messages.bubbles/quote");}
    try{await attachmentImages(d,x);}catch{bad("messages.attachments");}
    if (x.activeVariantId) {
      const v = await lookup(x.activeVariantId);
      if (!v || v.messageId !== x.id || v.conversationId !== x.conversationId)
        bad("messages.activeVariantId");
    }
  };
  const msgConvIds: unknown[] = [], msgVariantIds: unknown[] = [];
  await eachBackupRow(d, "messages", async (x) => { msgConvIds.push(x.conversationId); if (x.activeVariantId) msgVariantIds.push(x.activeVariantId); }, signal);
  const msgConvResolved = await index.resolve("conversations", msgConvIds);
  const msgVariants = await index.rows("messageVariants", msgVariantIds);
  const msgConvExists = (id: unknown) => msgConvResolved.get(id as string) ?? false;
  await eachBackupRow(
    d,
    "messages",
    (x) => message(x, async (id) => msgVariants.get(id), undefined, msgConvExists),
    signal,
  );
  const variantMsgIds: unknown[] = [];
  await eachBackupRow(d, "messageVariants", async (x) => { variantMsgIds.push(x.messageId); }, signal);
  const variantParents = await index.rows("messages", variantMsgIds);
  await eachBackupRow(
    d,
    "messageVariants",
    async (x) => {
      const p = variantParents.get(x.messageId as string);
      if (
        !p ||
        p.role !== "assistant" ||
        p.conversationId !== x.conversationId ||
        typeof x.content !== "string"
      )
        bad("messageVariants.parent");
      if(x.replyInterruption!==undefined&&!validInterruption(x.replyInterruption))bad("messageVariants.replyInterruption");
    },
    signal,
  );
  const revMsgIds: unknown[] = [], revVariantIds: unknown[] = [];
  await eachBackupRow(d, "messageRevisions", async (x) => { revMsgIds.push(x.messageId); if (x.variantId) revVariantIds.push(x.variantId); }, signal);
  const revParents = await index.rows("messages", revMsgIds);
  const revVariants = await index.rows("messageVariants", revVariantIds);
  await eachBackupRow(
    d,
    "messageRevisions",
    async (x) => {
      const p = revParents.get(x.messageId as string);
      const v = x.variantId
        ? revVariants.get(x.variantId as string)
        : undefined;
      if (
        !p ||
        p.conversationId !== x.conversationId ||
        typeof x.content !== "string" ||
        (x.variantId &&
          (!v ||
            v.messageId !== x.messageId ||
            v.conversationId !== x.conversationId))
      )
        bad("messageRevisions.parent");
    },
    signal,
  );
  const snapConvIds: unknown[] = [];
  await eachBackupRow(d, "conversationSnapshots", async (x) => { snapConvIds.push(x.conversationId); }, signal);
  const snapConvResolved = await index.resolve("conversations", snapConvIds);
  const snapConvExists = (id: unknown) => snapConvResolved.get(id as string) ?? false;
  await eachBackupRow(
    d,
    "conversationSnapshots",
    async (x) => {
      if (
        !snapConvExists(x.conversationId) ||
        !Array.isArray(x.messages) ||
        !Array.isArray(x.variants)
      ) {
        bad("snapshots.shape/parent");
        return;
      }
      const messages = new Map(x.messages.map((v: any) => [v.id, v]));
      const variants = new Map<string, any>(
        x.variants.map((v: any) => [v.id, v]),
      );
      if (
        messages.size !== x.messages.length ||
        variants.size !== x.variants.length
      )
        bad("snapshots.duplicateId");
      for (const row of x.messages)
        await message(row, async (id) => variants.get(id), x.conversationId, snapConvExists);
      for (const v of x.variants)
        if (
          !messages.has(v.messageId) ||
          v.conversationId !== x.conversationId ||
          typeof v.content !== "string"
        )
          bad("snapshots.variantParent");
    },
    signal,
  );
  const loreWorldIds: unknown[] = [];
  await eachBackupRow(d, "lorebooks", async (x) => { if (Array.isArray(x.worldIds)) for (const id of x.worldIds) loreWorldIds.push(id); }, signal);
  const loreWorldResolved = await index.resolve("worlds", loreWorldIds);
  await eachBackupRow(
    d,
    "lorebooks",
    async (x) => {
      if (!Array.isArray(x.worldIds)) bad("lorebooks.worldIds");
      else
        for (const id of x.worldIds)
          if (!loreWorldResolved.get(id as string))
            warnings.add("世界书保留已删除世界的绑定ID，不会复活或重绑世界。");
    },
    signal,
  );
  const entryBookIds: unknown[] = [];
  await eachBackupRow(d, "loreEntries", async (x) => { entryBookIds.push(x.lorebookId); }, signal);
  const entryBookResolved = await index.resolve("lorebooks", entryBookIds);
  await eachBackupRow(
    d,
    "loreEntries",
    async (x) => {
      if (!entryBookResolved.get(x.lorebookId as string))
        bad("loreEntries.lorebookId");
    },
    signal,
  );
  const credConfigIds: unknown[] = [];
  await eachBackupRow(d, "apiCredentials", async (x) => { credConfigIds.push(x.configId); }, signal);
  const credConfigResolved = await index.resolve("apiConfigs", credConfigIds);
  await eachBackupRow(
    d,
    "apiCredentials",
    async (x) => {
      if (
        m.credentials === "excluded" ||
        typeof x.apiKey !== "string" ||
        !credConfigResolved.get(x.configId as string)
      )
        bad("apiCredentials.configId");
    },
    signal,
  );
  ensure(
    errors.size === 0,
    `引用校验失败：${[...errors].map(([code, count]) => `${code}（${count}项）`).join("；")}。正式数据库未被覆盖。`,
  );
  if (m.credentials === "excluded")
    warnings.add(
      `独立API Key已排除（源表${m.tables.apiCredentials.sourceCount}条）；导入后可能需要重新输入。`,
    );
  if (m.redactions.length)
    warnings.add(
      `有${m.redactions.length}条API配置被脱敏，导入后必须检查并重新设置。`,
    );
  warnings.add("图片校验为资源清单、数据URL和字节摘要，不等同像素解码诊断。");
  return [...warnings];
}

/**
 * Read-only preflight for failed exports: no ZIP, temporary database, credentials,
 * or chat contents leave the device. Reports approximate serialized bytes by table.
 */
export async function auditBackupDataSize(database: Dexie = phoneDatabase, signal?: AbortSignal, formatVersion: 3 | 4 = 3) {
  await database.open();
  const tables: Array<{table: string; records: number; bytes: number}> = [];
  let totalBytes = 0;
  const auditTables = formatVersion === 4 ? tablesForVersion(10) : backupTables;
  for (const table of auditTables) {
    let records = 0, bytes = 0;
    const readRows = formatVersion === 4 && ((bodyTables as readonly string[]).includes(table) || table === bodyStore)
      ? (fn: (row: any) => Promise<void>) => eachBackupRawRow(database, table, fn, signal)
      : (fn: (row: any) => Promise<void>) => eachBackupRow(database, table, fn, signal);
    await readRows(async row => {
      const encoded = await rowBytes(table, row);
      bytes += encoded.length + 1;
      records++;
    });
    tables.push({table, records, bytes});
    totalBytes += bytes;
  }
  return {totalBytes, tables: tables.sort((a,b)=>b.bytes-a.bytes)};
}
