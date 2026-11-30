import { db } from "./store";
import type { LorePromptPreset } from "./loreEngine";

const markers = new Set(["charDescription","worldInfoBefore","worldInfoAfter"]);
export const defaultLorePromptPreset = (): LorePromptPreset => ({
  prompts: [...markers].map(identifier => ({identifier,marker:true,enabled:true})),
  prompt_order: [...markers].map(identifier => ({identifier,enabled:true})),
});
export function validateLorePromptPreset(value: unknown): LorePromptPreset {
  if (!value || typeof value !== "object") throw Error("预设必须是对象。");
  const data = value as Partial<LorePromptPreset>;
  if (!Array.isArray(data.prompts) || data.prompts.length > 200)
    throw Error("预设条目数量无效。");
  const identifiers = new Set<string>();
  const prompts = data.prompts.map(p => {
    if (!p || typeof p.identifier !== "string" || !p.identifier.trim() ||
      p.identifier.length > 100 || identifiers.has(p.identifier))
      throw Error("预设标识无效或重复。");
    identifiers.add(p.identifier);
    if (p.content !== undefined && (typeof p.content !== "string" || p.content.length > 24000))
      throw Error("预设正文过长。");
    if (p.role !== undefined && !["system","user","assistant"].includes(p.role))
      throw Error("预设角色无效。");
    return {identifier:p.identifier,marker:markers.has(p.identifier) && p.marker === true,
      content:p.content ?? "",enabled:p.enabled !== false,role:p.role ?? "system" as const};
  });
  const order = data.prompt_order ?? prompts.map(p => ({identifier:p.identifier,enabled:true}));
  if (!Array.isArray(order) || order.length > 200 ||
    order.some(item => !item || !identifiers.has(item.identifier)))
    throw Error("预设顺序引用了不存在的条目。");
  return {prompts,prompt_order:order.map(item => ({identifier:item.identifier,enabled:item.enabled !== false}))};
}
export async function loadLorePromptPreset(): Promise<LorePromptPreset> {
  return (await db.themes.get("global"))?.lorePromptPreset ?? defaultLorePromptPreset();
}
export async function saveLorePromptPreset(input: unknown): Promise<void> {
  const preset = validateLorePromptPreset(input);
  await db.transaction("rw",db.themes,async () => {
    const theme = await db.themes.get("global");
    if (!theme) throw Error("全局设置尚未初始化。");
    await db.themes.update("global",{lorePromptPreset:preset});
  });
}
export async function resetLorePromptPreset(): Promise<void> {
  await db.themes.update("global",{lorePromptPreset:undefined});
}
