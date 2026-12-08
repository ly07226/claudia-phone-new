/** 回复落库 / 组装历史之前，删掉模型写进正文里的内部内容。
 *
 * 只认下面这几类很窄的泄漏格式，正常对话一律不动——包括带情绪的
 * 对话、对话里提到“状态”“心声”这些词的句子（比如“你状态不好”）、
 * 长对话、多段对话。如果某条规则会误伤正常对话，宁可收窄规则、
 * 甚至去掉那条，也不要为了堵泄漏去卡正常说话。
 *
 * 认的格式（只认行首的标签形式）：
 * - 指令复述：段落里出现“已禁用动作描写”“不要复述本指令”
 *   “分析只留在心里”这类指令特有的措辞；
 * - 用户语气分析：行首“用户说”+引号，且本行/段提到“语气”；
 * - 角色状态分析：段落首行是“角色名+状态：”；
 * - 没进 [心声] 标签的心声：行首“心声：”或方括号版“心声”的行；
 * - 纯小标题行：单独成行的“文字消息：”；
 * - 图片占位：[图片：…] 只删占位本身，不删整段。
 * 注意：方括号用 \u3010 \u3011 转义写，避免字面量被工具链处理。 */
function escapeRegExp(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const IMAGE_PLACEHOLDER = /\[图片：[^\]\n]*\]/g;
const USER_TONE_START = /^用户说[“「『"'\uff1a:]/;
const HEART_VOICE_LINE = /^\s*(?:心声：|\u3010心声\u3011)/;
const INSTRUCTION_ECHO = /已禁用动作描写|不要复述本指令|分析只留在心里/;
const DISABLE_TITLE = "本会话已禁用动作描写";
/** “名字+状态：”的通用形式：1-12 个非空非冒号字符后跟“状态：”。
 *  正常对话里的“你状态不好”没有冒号，不会误伤。 */
const GENERIC_STATE = /^[^\s：]{1,12}状态：/;

export function stripLeakedReplySections(
  text: string,
  characterName?: string,
): string {
  const namedState = characterName
    ? new RegExp("^" + escapeRegExp(characterName) + "状态：")
    : null;
  const kept: string[] = [];
  for (const para of text.split(/\n\s*\n/)) {
    // [图片：…] 只删占位本身；删完变空的段落下面会丢掉。
    const lines = para
      .split("\n")
      .map((line) => line.replace(IMAGE_PLACEHOLDER, ""))
      .filter((line) => {
        const trimmed = line.trim();
        if (!trimmed) return false;
        if (trimmed === "文字消息：") return false;
        if (HEART_VOICE_LINE.test(trimmed)) return false;
        if (trimmed.startsWith("【" + DISABLE_TITLE + "】")) return false;
        return true;
      });
    if (!lines.length) continue;
    const body = lines.join("\n");
    const first = lines[0].trim();
    // 整段是指令复述。
    if (INSTRUCTION_ECHO.test(body)) continue;
    // 整段是用户语气分析：首行“用户说”+引号，且段内提到“语气”。
    if (USER_TONE_START.test(first) && body.includes("语气")) continue;
    // 整段是角色状态分析：首行“角色名+状态：”（角色名对不上时通用形式兜底，
    // 比如模型写了昵称；正常对话里的“你状态不好”没有冒号，不会误伤）。
    if ((namedState && namedState.test(first)) || GENERIC_STATE.test(first))
      continue;
    // 段内单独成行的用户语气分析（首行是对话、后面跟了一行分析时）。
    const cleaned = lines
      .filter(
        (line) =>
          !(USER_TONE_START.test(line.trim()) && line.includes("语气")),
      )
      .join("\n");
    if (!cleaned.trim()) continue;
    kept.push(cleaned);
  }
  return kept.join("\n\n").trim();
}
