import { createHash } from 'node:crypto';

// 画像摘要的缓存指纹(2026-08-02)。**纯函数,无 IO,可单测。**
//
// ── 为什么这是这一批最该被单测钉住的东西 ────────────────────────────────────
// 「点按钮才生成 + 缓存」是用户拍板的成本设计,而**这个函数就是那条设计的全部** ——
// 它算错了,缓存要么永远不命中(白花钱),要么永远命中(摘要永远不更新)。
// 两种失效都**没有任何报错**:界面照常出摘要,只是钱花多了或内容过期了。
//
// ── 粒度是承重的,PRD 第三轮为此推翻过一次 ──────────────────────────────────
// 第二轮定的是「五轴分数取整到个位」。查了指标构成才发现那样几乎永不命中:
//   · 画像指标里 4 个是滚动窗口(近 30 / 90 天),对活跃玩家每天都在变;
//   · 另外 10 个虽是终身口径,但玩家每下一注、每充一次值就变;
//   · 安全轴直接取风控分,随行为实时动。
// **于是「点按钮 + 缓存」对活跃玩家退化成「点按钮就付钱」** —— 而摘要最有价值的
// 对象恰恰是活跃与衰退中的玩家。
//
// 所以指纹放的是**摘要真正会说出来的那个粒度**,不是原始分数:
// 五轴每 10 分一桶、流失只取档位。62 分涨到 67 分,摘要一个字都不会变,
// 那它就不该触发一次重新付费。

/** 分桶宽度。改它 = 改成本与新鲜度的平衡点,**改完要重跑命中率**。 */
export const AXIS_BUCKET = 10;

export interface SummaryInput {
  /** 五轴分数(轴名 → 0-100);缺轴不参与 */
  axes: Record<string, number | null>;
  lifecycle: string | null;
  /** 流失**档位**(high/medium/low/null),不是分数 —— 分数天天抖 */
  churnBand: string | null;
  vipLevel: number | null;
  /** 近 90 天主玩 Top1 的标识符 */
  topGame: string | null;
}

/**
 * 算指纹。相同输入必然同指纹;**只有跨桶才变**。
 *
 * 键按名字排序后拼接 —— 对象键序在 JS 里不保证稳定,不排序的话
 * 同一份画像可能算出两个指纹(与画像快照那次 jsonb 键序翻车同源)。
 */
export function summaryFingerprint(input: SummaryInput): string {
  const axisParts = Object.keys(input.axes)
    .sort()
    .map((k) => {
      const v = input.axes[k];
      return `${k}:${v == null ? 'x' : Math.floor(v / AXIS_BUCKET)}`;
    });
  const parts = [
    ...axisParts,
    `lc:${input.lifecycle ?? 'x'}`,
    `cb:${input.churnBand ?? 'x'}`,
    `vip:${input.vipLevel ?? 'x'}`,
    `g:${input.topGame ?? 'x'}`,
  ];
  return createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 32);
}

/**
 * **不进指纹的量**,写在这里是为了让下一个人别顺手加回去:
 *
 * - **账龄**:每天 +1,进指纹 = 缓存每天必然失效(第二轮自审查出的第一版缺陷)
 * - **打码量 / 活跃天数 / 精确分数**:同理,活跃玩家每天都在动
 * - **玩家标签**:它根本不出站(ADR-30),自然也不该影响摘要是否重算
 *
 * 它们照常**喂给模型**(摘要里会说"近 90 天打码约 $12,000"),只是不作为失效依据。
 * 代价:分数从 62 涨到 67、账龄从 89 天到 90 天,摘要会旧一阵子 ——
 * 换来的是缓存对活跃玩家也真的命中,而那正是这条设计存在的理由。
 */
export const NOT_IN_FINGERPRINT = ['tenureDays', 'wageredUsd', 'activeDays30', 'exactScores', 'tags'] as const;
