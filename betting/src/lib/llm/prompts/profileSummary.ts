import { z } from 'zod';
import type { PlayerContext } from '../redact';

// 画像摘要的提示词与输出契约(2026-08-02)。**纯模块,无 IO,可单测。**
//
// ── 版本号是承重的,不是装饰 ──────────────────────────────────────────────
// 改了 `SYSTEM` 或 `PROMPT_VERSION` 影响到的任何东西,**必须 bump 版本号**。
// 留痕表存这个号;不存的话,三周后回看一条错例,看到的输入配不上当时的行为 ——
// 你分不清是模型的锅还是模板改过。**没有版本号的留痕不叫回放,叫存档。**

/** 提示词版本。改模板 = +1。与 `eventTypes` 的 per-type 版本同一范式。 */
export const PROMPT_VERSION = 1;

/**
 * 输出契约:**JSON 数组,不是 markdown**。
 *
 * 用户拍板要「分点描述」。而大模型输出分点时必然写成 `- 高价值玩家` 或 `**衰退中**`,
 * **antd 不解析 markdown,会原样显示成星号和横杠** —— 这一类在 2026-08-02 的实机验收里
 * 刚栽过一次,还连带扫出 4 处既有的。所以让模型返回结构化数据,界面按真列表渲染。
 *
 * 条数与字数都限死:既是排版需要,也顺带兜住「模型把提示词原样吐回来」这种情况。
 */
export const SUMMARY_POINTS = z.array(
  z.object({
    label: z.string().min(1).max(8),
    text: z.string().min(1).max(60),
  }),
).min(3).max(6);

export type SummaryPoint = z.infer<typeof SUMMARY_POINTS>[number];

const SYSTEM = [
  '你是博彩平台的运营分析助手。运营会给你一个玩家的统计画像,你的任务是把这些数字翻译成人话。',
  '',
  '硬性要求:',
  '1. **只描述现状与趋势,绝不给运营建议**。不要出现「建议」「可以考虑」「应该」这类词。',
  '   原因:一旦你开始建议,你就在影响钱的走向 —— 那不是这个功能的职责。',
  '2. **必须用简体中文**,无论输入里的字段名是什么语言。',
  '3. **只输出 JSON 数组,不要任何解释、前后缀或 markdown 代码块围栏**。',
  '   格式:[{"label":"两到四字小标题","text":"一句话说明"}]',
  '4. 输出 3 到 6 条。label ≤ 8 字,text ≤ 60 字。',
  '5. **只依据给你的数据说话**,不要编造没给你的信息(比如具体游戏名、具体金额来源)。',
  '   数据缺失就不说那一条,不要用"可能""也许"去填补。',
  '6. 重点说**轴与轴之间的关系**(例如"价值高但资金黏性弱"),',
  '   因为单看一个轴的数字运营自己也能看懂,你的价值在于把它们连起来。',
].join('\n');

/** 轴名 → 人话(给模型看的,避免它自己猜 `bonusHealth` 是什么)。 */
const AXIS_LABEL: Record<string, string> = {
  value: '价值',
  activity: '活跃度',
  safety: '安全度(越高越安全)',
  bonusHealth: '奖金健康度',
  stickiness: '资金黏性',
};

const BAND_LABEL: Record<string, string> = { high: '高危', medium: '关注', low: '稳定' };

/**
 * 把已脱敏的上下文渲染成给模型看的文本。
 *
 * **输入必须是 `playerContext` 的产出**,不接受原始行 —— 这是数据红线的主闸所在。
 * 这里再把英文字段名翻成中文,一是模型更好理解,二是**降低它跟着说英文的概率**
 * (输入全是英文键名时模型很容易切成英文回答)。
 */
export function renderSummaryPrompt(ctx: PlayerContext): string {
  const lines: string[] = [];
  if (ctx.axes) {
    for (const [k, v] of Object.entries(ctx.axes)) lines.push(`${AXIS_LABEL[k] ?? k}:${v} 分(满分 100)`);
  }
  if (ctx.valueBand) lines.push(`价值档位:${ctx.valueBand}`);
  if (ctx.lifecycle) lines.push(`生命周期:${ctx.lifecycle}`);
  if (typeof ctx.vipLevel === 'number') lines.push(`VIP 等级:${ctx.vipLevel}`);
  if (typeof ctx.tenureDays === 'number') lines.push(`账龄:${ctx.tenureDays} 天`);
  if (typeof ctx.activeDays30 === 'number') lines.push(`近 30 天活跃:${ctx.activeDays30} 天`);
  if (typeof ctx.wageredUsd === 'number') lines.push(`近 90 天打码量:约 $${ctx.wageredUsd.toLocaleString('en-US')}`);
  if (typeof ctx.churnScore === 'number') lines.push(`流失风险分:${ctx.churnScore}(0-100,越高越可能流失)`);
  if (ctx.churnFactors?.length) lines.push(`流失风险构成:${ctx.churnFactors.join('、')}`);
  if (ctx.topGames?.length) lines.push(`近 90 天主玩:${ctx.topGames.join('、')}`);
  return lines.join('\n');
}

export function summaryMessages(ctx: PlayerContext) {
  return [
    { role: 'system' as const, content: SYSTEM },
    { role: 'user' as const, content: `玩家画像数据:\n${renderSummaryPrompt(ctx)}` },
  ];
}

/**
 * 解析模型输出。**失败不降级成"直接显示原文"** ——
 * 那正好把 markdown 星号放进界面,而这一批的存在理由之一就是不让它进去。
 *
 * 只做一件宽容处理:剥掉模型习惯性加的 ```json 围栏。**这不是降级**,
 * 是因为几乎所有模型都会加它,而围栏本身不携带任何语义。
 */
export function parseSummary(raw: string): { ok: true; points: SummaryPoint[] } | { ok: false; reason: string } {
  const stripped = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  let json: unknown;
  try {
    json = JSON.parse(stripped);
  } catch {
    return { ok: false, reason: '模型没有返回合法 JSON' };
  }
  const parsed = SUMMARY_POINTS.safeParse(json);
  if (!parsed.success) return { ok: false, reason: `模型输出不符合约定格式:${parsed.error.issues[0]?.message ?? ''}` };
  return { ok: true, points: parsed.data };
}

export { BAND_LABEL as CHURN_BAND_TEXT };
