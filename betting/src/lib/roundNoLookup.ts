import 'server-only';
import type { Prisma, RoundNoSource } from '@prisma/client';
import { parseRoundNo } from './roundNoSpec';
import { LOTTERY_LEGACY_ANCHOR_PREFIX } from './roundNo';

/**
 * 注单号的**读侧**:给一批锚查出号 / 给一个号反查锚(战役「注单编号与状态」T06,裁决 D-131)。
 *
 * ── 为什么只能有这一处 ──────────────────────────────────────────────────────
 * 露出面有七个(后台注单页 · 后台六合彩注单页 · 360 抽屉 · 玩家端 T07 · AI 客服 / 六合彩玩家页 T08)。
 * 各写一份查号,就会出现「后台一个号、玩家看到另一个号」而两边各自看都对 —— 锚算法、
 * 租户条件、查不到时怎么办,任何一处漂了都没有东西会红。所以查号**只经这两个函数**。
 *
 * ── 三条口径 ────────────────────────────────────────────────────────────────
 * ① **每一次查都带租户**,两个函数的 `tenantId` 都是必填且会写进查询条件。
 *    号本身全平台唯一(`roundNoSpec` 文件头),所以「按号反查」不带租户也查得到行 ——
 *    那正是要挡的:别的租户的号在这里必须查不到,而不是查到了再靠调用方记得去比。
 * ② **锚只经既有函数算**,本文件不拼锚:自研 = `GameRound.id` · 三方 = `providerRoundKey(...)`
 *    · 六合彩 = `lotteryAnchorKey(...)`。调用方算好传进来。唯一的例外是下面的
 *    `lotteryBetWhereOfAnchor` —— 它是 `lotteryAnchorKey` 的**反函数**(把锚还原成查注单的条件),
 *    单测拿两者做往返钉着。
 * ③ **一页一次查询**(按 `ROUND_NO_LOOKUP_CHUNK` 分块),不随行数增长。逐行查的形态是
 *    一页 20 行 = 20 次往返,而它在夹具只有三五行时看不出来。
 *
 * 展示一律 `roundNoSpec.formatRoundNo`,输入一律 `parseRoundNo` —— 本文件只管取数。
 */

/** 读登记表只要这一张表 —— 类型收窄到它,单测可以喂一个内存假表(与 `roundNo.RoundNoTx` 同一个先例)。 */
export type RoundNoReader = Pick<Prisma.TransactionClient, 'roundNo'>;

/**
 * 一次 `IN (...)` 最多带多少个锚。一页只有几十个,碰不到;给它一个上限是为了
 * 调用方哪天传进整批(导出、回填核对)时不把一条 SQL 撑到几万个参数。
 */
export const ROUND_NO_LOOKUP_CHUNK = 1000;

/** 一个号指向哪一局。 */
export interface RoundNoAnchorRef {
  source: RoundNoSource;
  anchorKey: string;
}

/**
 * **给一批锚一次查出号**。返回 `锚 → 号`;**查不到的锚不在结果里**(没有号 ≠ 号是空串,
 * 调用方显示占位「编号未分配」,不许回退显示别的 id)。
 *
 * 空列表不发查询 —— 一页里某条线一行都没有时,查号次数是 0 而不是 1。
 */
export async function roundNosByAnchor(
  db: RoundNoReader,
  tenantId: string,
  source: RoundNoSource,
  anchorKeys: readonly string[],
): Promise<Map<string, string>> {
  if (!tenantId) throw new TypeError('roundNosByAnchor: 缺租户作用域 —— 不许退化成跨租户查号');
  const keys = [...new Set(anchorKeys.filter((k) => !!k))];
  const out = new Map<string, string>();
  for (let i = 0; i < keys.length; i += ROUND_NO_LOOKUP_CHUNK) {
    const chunk = keys.slice(i, i + ROUND_NO_LOOKUP_CHUNK);
    const rows = await db.roundNo.findMany({
      where: { tenantId, source, anchorKey: { in: chunk } },
      select: { anchorKey: true, no: true },
    });
    for (const r of rows) out.set(r.anchorKey, r.no);
  }
  return out;
}

/**
 * **按号反查锚**。输入是人抄进来的东西,带不带分隔符、两头有没有空白都认(`parseRoundNo`);
 * **只认完整 16 位**,号的一部分不查(PRD §3.1)—— 输了 8 位的人可能在搜别的东西。
 *
 * 认不出是号、或者这个租户里没有这个号 → `null`。**别的租户的号在这里查不到**(口径 ①)。
 */
export async function anchorOfRoundNo(
  db: RoundNoReader,
  tenantId: string,
  input: string | null | undefined,
): Promise<RoundNoAnchorRef | null> {
  if (!tenantId) throw new TypeError('anchorOfRoundNo: 缺租户作用域 —— 别的租户的号必须查不到');
  const no = parseRoundNo(input);
  if (!no) return null;
  const row = await db.roundNo.findFirst({
    where: { no, tenantId },
    select: { source: true, anchorKey: true },
  });
  return row ? { source: row.source, anchorKey: row.anchorKey } : null;
}

/**
 * 六合彩的锚 → 查注单的条件(`lotteryAnchorKey` 的反函数,D-129)。
 *
 * 有组的锚就是 `groupId`(一次提交的各注共享);没有组的老注锚是 `bet:<注单 id>`,一注一号。
 * UUID 形态的 `groupId` 不可能以 `bet:` 开头,所以两类锚不会互相认错(`roundNo.ts` 同一条理由)。
 * 前缀取 `roundNo.LOTTERY_LEGACY_ANCHOR_PREFIX`,**不在这里手抄** —— 抄一份的形态是那边改了前缀,
 * 这边按号查老注永远查不到,而发号那一侧照常。
 */
export function lotteryBetWhereOfAnchor(anchorKey: string): { groupId: string } | { id: string } {
  return anchorKey.startsWith(LOTTERY_LEGACY_ANCHOR_PREFIX)
    ? { id: anchorKey.slice(LOTTERY_LEGACY_ANCHOR_PREFIX.length) }
    : { groupId: anchorKey };
}
