import { z } from 'zod';
import { storedResultSchemaFor } from '@/games/registry';
import { PROVIDER_CAPS } from './providerCapabilities';

// 「**这条注单的 `result` 应该长什么样**」的唯一入口(地基批 2)。
//
// **纯模块,故意不挂 `server-only`**:它只做形状判定,没有 IO、没有密钥,而挂上之后
// 单测就 import 不进来(`analyticsEvents.ts` 就是这么被挡在测试外、只能靠镜像 payload
// 间接钉的)。判定进不了测试 = 改坏了不会红(改动纪律 ②ˣ)。
//
// ── 为什么要有这个文件,而不是各写各的 ────────────────────────────────────────
// `bet.settled.result` 有两个真实来源(自研引擎 / 彩票逐注),形状完全不同,而消费方
// (落库校验、将来的 `event.result.*` 条件、AI 特征、对账)只想问一件事:
// **给我一个 game code,告诉我它的结果该长什么样**。分散实现的后果是
// 「引擎那边收紧了、彩票这边没有」——而这类漂移在测试里看不见:两侧各自都能跑通。
//
// ── ADR-18 的欠账 ────────────────────────────────────────────────────────────
// 该 ADR 承诺过「不许裸 JSON」,而 `GameOutcome.result` 一直是 `Record<string, unknown>`、
// `bet.settled.result` 一直是 `z.unknown()`。本批把**写入点**收紧;
// wire 层的 `z.unknown()` 有意保持宽松(additive 不 bump,#162 准则):
// 存量事件行没有新约束,新写入的一律过闸。
//
// ── 产出 `bet.settled.result` 的一共**三条**路径,各用各的闸 ─────────────────
// 初版注释写的是「两个写入点」,**漏了补漏**(2026-08-02 自审查数同类时查出):
// | 路径 | 闸 | 为什么是这个闸 |
// |---|---|---|
// | 自研引擎 `games/engine.ts` | `assertBetResult` 运行期抛 | result 来自 `play()` 的裸对象,类型拦不住;半径 = 一个玩家一注,且直接回给他 |
// | 彩票结算 `lib/lottery.ts` | `buildLotteryBetResult` **编译期** | 半径 = 整期全体玩家,且调用方 catch 吞异常 → 抛 = 永久静默停派彩(见构造器注释) |
// | 补漏 `lib/promoBackfill.ts` | `checkBetResult` 计数,不拦 | 读的是**存量行**,不合规是数据年龄不是代码错;拦 = 补漏永久卡死,跳过 = 静默少发 |

/** 彩票逐注的结果形状。**照 `lottery.ts` 结算时真实 emit 的字段定**,不是照着想当然写
 *  —— 设计文档初稿就手抄猜错过一次(把 `oddsMilli` 写进来,它其实在 multiplier 上)。 */
export const LOTTERY_BET_RESULT = z.object({
  drawId: z.string(),
  issue: z.string(),   // 期号,如 "2026-076"
  play: z.string(),    // 玩法 code(tema/liangmian/…)
  option: z.string(),  // 选项编码
  outcome: z.enum(['WON', 'LOST', 'DRAWN']), // 与 lotteryRules.BetOutcome 同集
}).strict();

export type LotteryBetResult = z.infer<typeof LOTTERY_BET_RESULT>;

/**
 * 彩票逐注结果的**类型化构造器** —— 结算路径用它,而**不用** `assertBetResult`。
 *
 * ── 为什么这条路径不许在事务里抛(2026-08-02 批 2 自审查出的 P1)────────────
 * 彩票结算是**批量、后台、跨玩家**的:`settleDraw` 在一个事务里结一批注,而
 * `runLotteryTick` 对它的调用是 `try { … } catch { /* 单期失败不阻断 *\/ }`。
 * 于是「字典不符 → 抛」的真实后果不是「暴露问题」,而是:整期回滚 → 每次重试
 * 都在同一注上再抛 → **这期永远结不了、全体玩家不派彩、日志被吞、零信号**。
 * 那正是本项目最忌讳的静默失效,而且比它要防的那件事(埋点字段形状不对)严重得多。
 *
 * 自研引擎不同:那里的 `result` 来自 `play()` 的 `Record<string, unknown>`,类型
 * 拦不住,只能运行期校验;而它的爆炸半径是**一个玩家的一注**,还会直接回给玩家。
 *
 * 这里的 `result` 是就地写死的 5 个字段,所以更强的闸是**编译期**:给构造器一个
 * 精确类型,少字段/多字段/改名一律 typecheck 红 —— 零爆炸半径,且比运行期更早。
 */
export function buildLotteryBetResult(r: LotteryBetResult): LotteryBetResult {
  return r;
}

/** 彩票的 game code 形如 `hk6:tema`(`lottery.gameCodeFor`)。判前缀而不是判全等 ——
 *  彩种可扩(将来 `pk10:` 等),而它们的逐注结果结构是同一套。 */
function isLotteryGame(game: string): boolean {
  return /^[a-z0-9]+:[a-z0-9]+$/i.test(game) && !isProviderGameCode(game);
}

/** 三方游戏码 = 以某家登记的前缀开头(`PROVIDER_CAPS.codePrefix`,唯一事实源)。
 *  2026-09-04(task-13)之前这里写死 `cg:` / `pp:`,**漏了 `eh:`** —— EliteHubz 的注单被当成彩票形状去校验,
 *  在促销补漏里计进「legacy」;第四家接进来同样不认识。现在按表判,接新家不用回来改这里。 */
function isProviderGameCode(game: string): boolean {
  return Object.values(PROVIDER_CAPS).some((c) => game.startsWith(`${c.codePrefix}:`));
}

export type BetResultVerdict =
  | { kind: 'schema'; schema: z.ZodTypeAny }
  /** 三方游戏:`result` 恒为 null(#164 契约),没有字段字典可言,也**不该**有。 */
  | { kind: 'provider-null' }
  /** 认不出来的 game code。**不是"放行"** —— 调用方按自己的位置决定是拒绝还是告警。 */
  | { kind: 'unknown' };

/** 给定 game code,回答它的 `bet.settled.result` 该长什么样。 */
export function betResultSchemaFor(game: string, kind?: 'inhouse' | 'provider'): BetResultVerdict {
  if (kind === 'provider' || isProviderGameCode(game)) return { kind: 'provider-null' };
  if (isLotteryGame(game)) return { kind: 'schema', schema: LOTTERY_BET_RESULT };
  const s = storedResultSchemaFor(game);
  return s ? { kind: 'schema', schema: s } : { kind: 'unknown' };
}

/** 非抛版校验。补漏路径(见文件头「三条 emit 路径」)用它:那里读的是**存量行**,
 *  形状不合规是数据年龄问题、不是代码错,抛出去只会让补漏作业整批卡死并反复重试。 */
export function checkBetResult(game: string, result: unknown, kind?: 'inhouse' | 'provider'): { ok: true } | { ok: false; issues: string } {
  const v = betResultSchemaFor(game, kind);
  if (v.kind !== 'schema') return { ok: true };
  const r = v.schema.safeParse(result);
  if (r.success) return { ok: true };
  return { ok: false, issues: r.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ') };
}

/**
 * 写入点的强制校验。**不过就抛** —— 研发期 fail-loud:
 * schema 与产出对不上是**代码错**,不是数据错,静默放行只会把它推到某个下游去炸,
 * 而那时已经没人能把它关联回这次改动(ADR-18 当年就是因为"先记着,以后再收紧"才欠下的)。
 *
 * 未知 game code 一律**放行**并由调用方决定是否告警:引擎侧只跑注册表里的游戏,
 * 走到 unknown 说明 code 传错了,那是另一类错,不该用「结果格式」的报错去掩盖它。
 */
export function assertBetResult(game: string, result: unknown, kind?: 'inhouse' | 'provider'): void {
  const r = checkBetResult(game, result, kind);
  if (r.ok) return;
  throw new Error(`游戏 ${game} 的结果字段与字典不符:${r.issues}`);
}
