import 'server-only';
import type { Prisma, RoundNoSource } from '@prisma/client';
import { DomainError } from './domainError';
import { fireAlert } from './opsAlert';
import type { OpsAlert } from './opsAlertSpec';
import { siteDate } from './siteTime';
import { newRoundNo } from './roundNoGen';
import { providerRoundKey, type ProviderRoundKeyInput } from './providerCapabilities';

/**
 * 注单号的**分配**(战役「注单编号与状态」T03)。口径在 `roundNoSpec.ts`,生成在 `roundNoGen.ts`,
 * 号落在 `RoundNo` 登记表(schema 注释写了为什么不挂在业务表上)。
 *
 * ── 什么时候发号(D-124:只有下过注的局才有号)──────────────────────────────
 * **发号的触发 = 这一局里有下注。** 下注时发;同一局后来的派彩 / 退款 / 作废**沿用**那一局的号;
 * 这一局还没号(上线前下的老注第一次被碰到)就**补发**;一局里一笔下注都没有的纯入账 / 调整
 * **不发号** —— 它不是注单,客服按号查到的应该都是玩家押过钱的单。
 * 三个入口对应这三种情形:
 *   · `ensureRoundNo`               —— 自研一局 / 六合彩一次提交(那一刻必然有注)
 *   · `ensureProviderRoundNoForBet` —— 三方下注那一刻(锚从刚落库的 BET 行取)
 *   · `ensureProviderRoundNo`       —— 三方派彩 / 退款 / 作废:有号沿用,没号**只在局内有注时**补
 *
 * ── 三条硬口径 ────────────────────────────────────────────────────────────
 * ① **在调用方的资金事务里发,排在幂等短路之后。** 同一笔的重投原样返回首次结果、不进发号;
 *    发号失败整笔回滚 —— 账本零变动、没有半截流水、没有半截号。
 * ② **绝不 `create` + 捕获 P2002。** 事务里撞唯一约束会让 Postgres 把**整个下注事务**标成
 *    ABORT,之后每条语句都失败(ADR-21 约束 1)。这里一律 `createMany({ skipDuplicates })`
 *    —— 走 `ON CONFLICT DO NOTHING`,不毒化事务;`count === 0` 时**再按锚读一次**分辨
 *    「同一个锚被并发抢先」(读得到,用它)与「号撞了别人」(读不到,换号)。
 * ③ **连撞 `ROUND_NO_MAX_TRIES` 次就抛、挡住这笔**(D-109,PO 定「挡」而不是「降级无号」),
 *    并发一条运营告警 —— 失败必须有信号。随机撞号的概率在每日 10¹⁰ 空间里实际不可达,
 *    真走到这里多半是别的故障(约束被改、生成器坏了),所以告警比「多试几次」更有用。
 *    告警**不 await**:它是一次最长 8 秒的出站请求,而此刻调用方的资金事务还开着
 *    (Prisma 交互式事务默认 5 秒超时 —— 等它的话,抛出去的就不再是业务错误而是事务超时)。
 *
 * ⚠️ 时区(号的前 6 位 = 下注那一刻的租户时区日)**由调用方在事务外取好传进来**
 *    (`reportTzOf`,带缓存),本模块不查租户。
 */

/** 撞号重试上限(D-109)。与玩家编号 `PLAYER_NO_MAX_TRIES` 同一个数、同一条理由:让它有个确定的失败点。 */
export const ROUND_NO_MAX_TRIES = 4;

/** 告警的节流锚。固定一个 key:结构性故障时每注都会走到这里,按注发只会把告警通道刷爆。 */
export const ROUND_NO_ALERT_KEY = 'round-no:exhausted';

/**
 * 连撞 `ROUND_NO_MAX_TRIES` 次。**业务错误**(`DomainError`)而不是裸 `Error` ——
 * 裸 `Error` 在接口层会变成 HTTP 500 + 一句无关的「服务器错误」。
 * 各条链路按自己的协议翻译它:自研 / 六合彩 → 「下注失败,请重试」;
 * cryptogame → `BUSY`(5000);EliteHubz → `ERROR`(-1)(D-123:对方会重投,而重投几乎一定成功)。
 */
export class RoundNoExhaustedError extends DomainError {
  constructor(tries: number) {
    super(`注单号分配失败(连续 ${tries} 次撞号),请重试`);
  }
}

/** 发号只动这一张表 —— 类型收窄到它,单测可以喂一个内存假表。 */
export type RoundNoTx = Pick<Prisma.TransactionClient, 'roundNo'>;
/** 三方补号还要看「这一局有没有下注」。 */
export type ProviderRoundNoTx = Pick<Prisma.TransactionClient, 'roundNo' | 'providerTransaction'>;

export interface RoundNoAnchor {
  tenantId: string;
  source: RoundNoSource;
  /** 自研 `GameRound.id` · 三方 `providerRoundKey(...)` · 六合彩 `groupId`。 */
  anchorKey: string;
  userId: string;
  /** 下注那一刻(补号时 = 这一局第一笔下注的落库时刻,不是「现在」)。 */
  at: Date;
  /** 租户时区偏移(分钟),调用方在事务外用 `reportTzOf` 取好。 */
  tzOffsetMin: number;
}

interface RoundNoDeps {
  gen: (siteDay: string) => string;
  alert: (a: OpsAlert) => Promise<unknown>;
}

const DEFAULT_DEPS: RoundNoDeps = { gen: newRoundNo, alert: fireAlert };
let deps: RoundNoDeps = DEFAULT_DEPS;

/**
 * **只给测试用**:换掉随机源(让号确定地撞上)与告警出口(数它被叫了几次)。传 `null` 还原。
 * 生产代码一处都不许调(`test/roundNoWiring.test.ts` 钉着)。
 */
export function _setRoundNoDepsForTest(d: Partial<RoundNoDeps> | null): void {
  deps = d ? { ...DEFAULT_DEPS, ...d } : DEFAULT_DEPS;
}

async function noOfAnchor(tx: RoundNoTx, a: Pick<RoundNoAnchor, 'tenantId' | 'source' | 'anchorKey'>): Promise<string | null> {
  const row = await tx.roundNo.findUnique({
    where: { tenantId_source_anchorKey: { tenantId: a.tenantId, source: a.source, anchorKey: a.anchorKey } },
    select: { no: true },
  });
  return row?.no ?? null;
}

/** 这一局的号:已有就原样返回,没有就发一个。见文件头三条口径。 */
export async function ensureRoundNo(tx: RoundNoTx, a: RoundNoAnchor): Promise<string> {
  const had = await noOfAnchor(tx, a);
  if (had) return had;

  const siteDay = siteDate(a.at, a.tzOffsetMin);
  for (let i = 0; i < ROUND_NO_MAX_TRIES; i++) {
    const no = deps.gen(siteDay);
    const { count } = await tx.roundNo.createMany({
      data: [{ no, tenantId: a.tenantId, source: a.source, anchorKey: a.anchorKey, userId: a.userId }],
      skipDuplicates: true,
    });
    if (count === 1) return no;
    // 没插进去:要么同一个锚被并发抢先(读得到 → 用它),要么号撞了别的局(读不到 → 换号)。
    const raced = await noOfAnchor(tx, a);
    if (raced) return raced;
  }

  void deps.alert({
    key: ROUND_NO_ALERT_KEY,
    severity: 'critical',
    title: '注单号分配连续撞号,这笔下注已被挡下',
    detail: `租户 ${a.tenantId} · ${a.source} · 锚 ${a.anchorKey}:连续 ${ROUND_NO_MAX_TRIES} 次没发出号。`
      + '随机撞号在每日 10¹⁰ 空间里实际不可达,多半是 RoundNo 表的约束或生成器出了问题 —— 此刻每一笔下注都可能被挡。',
  }).catch(() => { /* 告警出口自己不抛;这里只防它将来改了口径 */ });
  throw new RoundNoExhaustedError(ROUND_NO_MAX_TRIES);
}

/** 六合彩无组老注的锚前缀。UUID 形态的 `groupId` 不可能以它开头,两类锚不会相撞。 */
export const LOTTERY_LEGACY_ANCHOR_PREFIX = 'bet:';

/** `groupId` 可能为空时必须带上注单 `id` —— 少传就编译不过,而不是运行时拿到 `bet:undefined`。 */
export type LotteryAnchorInput = { groupId: string } | { groupId: string | null; id: string };

/**
 * **六合彩一局的锚**(D-107 / D-129):一次提交一个号,同组各注共享 → 锚 = `groupId`;
 * **`groupId` 为空的老注一注一个号**,锚 = `bet:<注单 id>`。空串与空值同样处理。
 *
 * 空值不能共用一个锚:没有任何「一次提交」的记录可以把它们分组,共用 = 把这个租户的
 * 无组老注全并成一个号;按时间 / 期次猜着合并同样会把不同的提交并成一个号。一注一号是唯一不靠猜的映射。
 *
 * **三处共用这一个函数**:`placeBets` 发号 · `scripts/roundno-backfill.ts` 补号 · 露出时按一注查号(T08)。
 * 各写一份的形态是:六合彩玩家页按注查号查不到老注的号,而两边各自看都对。
 */
export function lotteryAnchorKey(b: LotteryAnchorInput): string {
  if (b.groupId) return b.groupId;
  const id = 'id' in b ? b.id : undefined;
  if (!id) throw new TypeError('lotteryAnchorKey: groupId 为空的注必须带注单 id —— 否则拼出的锚是 bet:undefined,所有无组老注会撞成一个号');
  return `${LOTTERY_LEGACY_ANCHOR_PREFIX}${id}`;
}

/** 三方一局的定位:`providerRoundKey` 的输入 + 租户。 */
export interface ProviderRoundRef extends ProviderRoundKeyInput {
  tenantId: string;
}

/**
 * **三方下注那一刻发号。** 锚从刚落库的那一行 BET 算(`providerRoundKey`),
 * 与之后派彩 / 退款补号时从 BET 行算出的锚逐字同源 —— 两处各拼一次必然漂开,
 * 漂开的表现是同一局下注一个号、派彩又补出第二个号,而两边各自看都对。
 */
export function ensureProviderRoundNoForBet(
  tx: RoundNoTx,
  bet: ProviderRoundRef & { createdAt: Date },
  tzOffsetMin: number,
): Promise<string> {
  return ensureRoundNo(tx, {
    tenantId: bet.tenantId, source: 'PROVIDER', anchorKey: providerRoundKey(bet),
    userId: bet.userId, at: bet.createdAt, tzOffsetMin,
  });
}

/**
 * **三方派彩 / 退款 / 作废:这一局的号沿用;还没号就补 —— 但只在这一局里有下注时。**
 *
 * 返回 `null` = 这一局一笔下注都没有,不是注单,不发号(D-124)。
 * 补发的号按**这一局第一笔下注的落库时刻**取日期段,不按「现在」:号的前 6 位说的是
 * 「这注是哪天下的」,一笔三天前的注今天才被派彩,号上写今天就是在骗客服。
 *
 * 局的范围与 `providerRoundKey` 同一口径:有局号按局号,没局号就是那一笔下注本身。
 */
export async function ensureProviderRoundNo(
  tx: ProviderRoundNoTx, r: ProviderRoundRef, tzOffsetMin: number,
): Promise<string | null> {
  const anchor = { tenantId: r.tenantId, source: 'PROVIDER' as const, anchorKey: providerRoundKey(r) };
  const had = await noOfAnchor(tx, anchor);
  if (had) return had;
  const firstBet = await tx.providerTransaction.findFirst({
    where: {
      provider: r.provider, tenantId: r.tenantId, userId: r.userId, gameCode: r.gameCode,
      ...(r.roundRef === null ? { txRef: r.txRef } : { roundRef: r.roundRef }),
      type: 'BET',
    },
    orderBy: { createdAt: 'asc' },
    select: { createdAt: true },
  });
  if (!firstBet) return null;
  return ensureRoundNo(tx, { ...anchor, userId: r.userId, at: firstBet.createdAt, tzOffsetMin });
}
