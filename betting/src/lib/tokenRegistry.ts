import 'server-only';
import type { DepositNetwork } from '@prisma/client';
import { prisma } from './prisma';
import type { TokenConfig } from './networks';
import { mergeTokenRows, type RegRow } from './tokenRegistrySpec';

/**
 * 代币目录的**运行时快照**(2026-09-02)。
 *
 * ── 为什么是同步读 + 异步刷新,而不是把 networkConfig 改成 async ──────────
 * `networkConfig()` 有 42 处调用,其中几处在**纯判定层**(`centralRecon`、`payoutProbe`),
 * 那一层无 IO 正是它们能被单测直接喂数据的原因。改 async 会把 IO 传染进去。
 *
 * ── 为什么读不到时退回出厂默认,而不是返回空 ─────────────────────────
 * 空 = 「这条链一个币都没配」,而那和「这条链没开」长得一模一样 —— 正是 F1 那个
 * 静默形态(钱到了我方地址,系统连日志都不会去拉)。**退回出厂设置,
 * 任何时候都不会比不接这张表更差。**
 *
 * ── 一致性口径 ────────────────────────────────────────────
 * 单进程内:后台保存后直接 `refreshTokenRegistry()`,立刻生效。
 * 跨进程/兜底:调度器上挂了 `token-registry` 任务定期刷。
 * 陈旧的代价是**延迟**不是错账:地址是永久的,晚扫到的转账由游标继续往前扫时补上。
 */

let snapshot: Map<string, RegRow[]> | null = null;

/**
 * 库里读一遍,换掉快照。**整份替换,不做增量** —— 增量合并会留下删不掉的旧行。
 *
 * 只收**已链上核过**的行:合约地址填错一位,充值侧永远收不到、出款侧发错资产,
 * 两种后果都不报错。没核过的宁可当它不存在。
 */
export async function refreshTokenRegistry(): Promise<{ networks: number; rows: number }> {
  // 已核过的行,**外加所有「停用」的行**。
  //
  // 为什么停用行不要求核过:**核验是为了保护「放进来」,不是保护「关掉」**。
  // 关掉一个币不会让任何没核过的合约进入资金路径,反而是运维在收缩暴露面 ——
  // 而如果关停也要先过链上核验,那么第三方节点挂着的时候**就关不掉**,
  // 那正是最需要能关掉的时刻。
  // 三类行都要进快照:
  //  ① 已核过的 —— **只可能是 2026-09-02 删掉「登记代币」之前留下的历史合约覆盖行**
  //     (新行的 verifiedAt 永远是 null,写它的那条路已经没了)。收它是为了不让
  //     老环境上那条链的合约静默变回出厂值 —— 见 schema 上的说明
  //  ② 停用的   —— 关停不需要核验(核验保护「放进来」,不保护「关掉」;
  //                节点挂着时也必须关得掉)
  //  ③ 指定了出款代币的 —— **换提现代币不改合约**,合约还是出厂那个、早就核过,
  //     这一行只表达「这条链用哪个币出款」。漏掉它的表现是:后台点了、提示成功,
  //     而生效值纹丝不动(2026-09-02 实撞)。
  const rows = await prisma.chainToken.findMany({
    where: { OR: [{ NOT: { verifiedAt: null } }, { depositEnabled: false }, { isPayout: true }] },
    orderBy: [{ network: 'asc' }, { sortOrder: 'asc' }, { symbol: 'asc' }],
  });
  const next = new Map<string, RegRow[]>();
  for (const r of rows) {
    const list = next.get(r.network) ?? [];
    list.push({
      symbol: r.symbol, contract: r.contract, decimals: r.decimals,
      sortOrder: r.sortOrder, isPayout: r.isPayout, depositEnabled: r.depositEnabled,
    });
    next.set(r.network, list);
  }
  snapshot = next;
  return { networks: next.size, rows: rows.length };
}

/** 同一时刻只允许一次加载在飞,避免冷启动时每个请求各发一次库查询。 */
let loading: Promise<unknown> | null = null;

/**
 * 见 `tokenRegistrySpec.mergeTokenRows` —— 判定在那一层(无 IO,可直接喂数据跑)。
 *
 * ⚠️ **快照没加载过时,顺手在后台加载一次**(2026-09-02 实撞)。
 *
 * 原来只靠 5 分钟一次的定时任务兜底,而那个任务由**外部的扫链心跳进程**驱动 ——
 * 心跳没起来时,平台代币目录**永远不生效**:后台把某个币关了,库里写着 `false`,
 * 而所有读的地方仍然按出厂默认放行。实测就是这样:重启后关掉的 USDC 又出现在
 * 租户的勾选清单里,手动敲一次 `/api/internal/jobs` 才恢复。
 *
 * 本函数是**同步**的(42 处调用,其中几处在无 IO 的纯判定层),所以只能
 * 「这次返回出厂默认,同时把加载踢起来,下次就对了」——
 * 代价是**冷启动后的头一次读会用出厂默认**,而那是本来就有的兜底口径,不会更差。
 */
export function mergeTokens(network: DepositNetwork, factory: TokenConfig[]): TokenConfig[] {
  if (snapshot === null && loading === null) {
    // 失败不抛也不重试:读路径绝不能因为一次库抖动而中断,
    // 而定时任务与后台保存都会再刷。
    loading = refreshTokenRegistry().catch(() => {}).finally(() => { loading = null; });
  }
  return mergeTokenRows(factory, snapshot?.get(network) ?? []);
}

// 这里原来有一个 `tokenRegistryState()`,注释写着「给服务状况页/自检看」——
// **全仓零消费方**,2026-09-02 第二轮盘点 #6 查出后由用户拍板删除。
// 于是「目录快照到底加载了没有」在任何页面上都看不到,这是**明写接受的**:
// 冷启动自愈(见 `mergeTokens`)已经把病因堵住,陷入那个状态的窗口很短。
// 真要再看见它,回看这条注释,不要再造一个没人读的 accessor。

/** 测试用:清掉快照,回到「用出厂默认」。 */
export function _clearTokenRegistryForTest(): void { snapshot = null; }
