// 扫链与回溯扫描的**判定层**(纯函数,无 IO,可直接喂数据跑)。2026-08-31 资金板块盘点 #2 #4。
//
// 为什么抽出来:这两条都是**口径**,而口径的守卫必须是"喂真实数据形状进去跑一遍",
// 不能是 grep 源码 —— grep 能证明某个符号出现过,永远证明不了它此刻等于什么(纪律 ②ˣ)。
// 而它们原来长在 `chainWatcher.ts` / `depositRescan.ts` 里,那两个文件要打网络、要连库,
// 单测碰不到,于是**一条断言都没有**:改错了不会红,而错的形态是玩家的钱静默消失。

// ── ① Tron 扫链:这一轮该不该推进游标 ────────────────────────────────────────

/**
 * 返回**要写入的游标值**;返回 `null` = 本轮不许写。
 *
 * TronGrid 那个接口默认**新的在前**,所以"翻到底再推进"是承重的:
 * 只翻了第一页就把游标推到已看到的最新时间戳,更老那些没取回来的转账,
 * 下一轮的 `min_timestamp` 就越过它们了 —— **永远不会再被扫到**(DEP-5)。
 *
 * 三条口径,少一条就是一个真实缺陷:
 *  · **没翻干净就不推进**(`incomplete > 0`)。下一轮从同一个 `since` 重扫,
 *    而重扫是安全的 —— 入账的幂等锚是 `(channel, txHash:logIndex)`。
 *    方向是刻意选的:多扫几次只浪费 API 配额,少扫一次是玩家的钱没了。
 *  · **翻干净了就一定要写,哪怕时间戳没变**。没有新充值是常态;不写的话
 *    `ChainCursor.updatedAt` 停走,服务状况页会把安静的租户判成"扫描停了"——
 *    而一页里有一行永远红的,整页就没人看了。写入证明的是**这一轮跑完了**。
 *  · **游标只许往前**(`max(since, maxTs)`)。TronGrid 回来的时间戳乱序时,
 *    取 `maxTs` 可能比 `since` 小,那会让游标倒退、把已扫过的整段重扫一遍。
 */
export function tronCursorAdvance(args: { since: number; maxTs: number; incomplete: number }): number | null {
  if (args.incomplete > 0) return null;
  return Math.max(args.since, args.maxTs);
}

// ── ①′ Tron 扫链:一趟扫描可以跨多轮(2026-09-02 第二轮盘点 #2)────────────────
//
// **为什么要跨多轮。** TronGrid 没有 EVM 那种「一次问一批地址」的接口:它按
// `contract_address` 过滤,一次只能问**一个地址的一个币**。公共额度是 1 rps,
// 进程内有一道 1.2 秒的全局闸。于是一轮的调用次数 = 热地址数 × 该链币种数,
// 而巡检 15 秒一轮、客户端 60 秒超时 —— **约 50 次调用就撞墙**(2 个币时约 25 个热地址,
// 而且这 50 次是全平台所有租户共享的)。撞墙的表现是每轮超时、游标不推进、
// **Tron 充值静默不入账**,而其它链正常。
//
// 根治的方向不是"把闸放宽"(那只是把墙往后挪,位置还取决于一个外部账单),
// 而是**删掉「一轮必须扫完所有地址」这个隐含要求**:一轮只扫得动多少扫多少,
// 进度落库,下一轮接着扫。时间预算与地址数就此解耦。
//
// ⚠️ **游标推进的语义一个字都没动。** `tronCursorAdvance` 仍然是那三条口径,
// 只是喂给它的 `maxTs` / `incomplete` 现在是**整趟累计**的,而不是一轮的 ——
// 一趟没走完就绝不调它。换句话说:老代码里的"一轮",现在叫"一趟",
// 只是可以分几次跑完。少了这一条,DEP-5 会原样复发。

/** 一趟 Tron 扫描的跨轮进度。存 `SystemState`,键 `tron-sweep:<tenantId>:<network>`。 */
export interface TronSweep {
  /** 这一趟已经扫到哪个地址为止(字典序);null = 新的一趟,从头开始 */
  after: string | null;
  /** 整趟累计看到的最大 `block_timestamp` */
  maxTs: number;
  /** 整趟累计有几个地址没翻干净 */
  incomplete: number;
  /** 整趟累计的 HTTP 失败次数(只用来把话说清楚,不参与判定) */
  httpFailures: number;
}

export function emptyTronSweep(): TronSweep {
  return { after: null, maxTs: 0, incomplete: 0, httpFailures: 0 };
}

/**
 * 这一趟还剩哪些地址没扫。
 *
 * **按字典序**,不是按数据库返回顺序 —— 顺序不稳定的话,`after` 这个游标就没有意义:
 * 同一个地址可能被扫两遍(浪费),更糟的是**另一个地址被永远跳过**。
 *
 * 一趟进行中新出现的热地址,如果字典序排在 `after` 前面,这一趟不会扫到它 ——
 * 这与改造前一致(改造前地址清单也是在一轮开始时读一次的),而且安全:
 * 时间游标要到整趟结束才推进,下一趟会从同一个 `since` 把它扫进来。
 */
export function tronSweepPending(all: readonly string[], after: string | null): string[] {
  const sorted = [...all].sort();
  return after === null ? sorted : sorted.filter((a) => a > after);
}

/**
 * 一轮跑完之后,这一趟是继续还是收尾。
 *
 * `done = true`(待扫清单已空)才允许把累计值喂给 `tronCursorAdvance`。
 * **没跑完时返回 `advanceTo: null`** —— 这一条是承重的:一趟只扫了一半就推进游标,
 * 等于把还没问过的那些地址的转账整段跳过去(DEP-5 那个形态)。
 */
export function tronSweepCommit(args: { sweep: TronSweep; since: number; pendingLeft: number }):
{ advanceTo: number | null; next: TronSweep | null; done: boolean } {
  if (args.pendingLeft > 0) return { advanceTo: null, next: args.sweep, done: false };
  return {
    advanceTo: tronCursorAdvance({ since: args.since, maxTs: args.sweep.maxTs, incomplete: args.sweep.incomplete }),
    next: null, // 一趟走完 → 清空进度,下一趟从头
    done: true,
  };
}

// ── ② 回溯扫描:每一笔落到哪一栏 ─────────────────────────────────────────────

/** 一次回溯扫描的分栏计数。**按原因分开**,不许再合并成一个 `skipped`。 */
export interface RescanCounts {
  /** 链上找到几笔转到这个地址的代币转账 */
  found: number;
  /** 其中几笔本次真的入账了 */
  credited: number;
  /** 几笔确认数还不够(会被常规扫链接手) */
  confirming: number;
  /** 几笔**早就入过账了** —— 这是正常的 */
  alreadyCredited: number;
  /** 几笔**低于本站最低充值额** —— 这些一分钱都不会进,必须单独说 */
  belowMin: number;
  /** 其它跳过原因(地址不属于我方 / 该链未开放),正常情况下恒为 0 */
  otherSkipped: number;
}

export function emptyCounts(): RescanCounts {
  return { found: 0, credited: 0, confirming: 0, alreadyCredited: 0, belowMin: 0, otherSkipped: 0 };
}

/**
 * 把入账函数的判定结果记到对应那一栏。
 *
 * ── 它修的是什么(盘点 #4)────────────────────────────────────────────────
 * 改之前只有一个 `skipped`,把 `creditCryptoTransfer` **所有**的"没入账"都收进去:
 * 早就入过 / **低于最低充值额** / 地址不是我方的 / 该链未开放。
 * 而路由拿这个数说的是「这个地址上的到账记录都已经入过账了,没有遗漏」——
 * 于是一笔低于最低额、**一分钱都没进**的转账,系统告诉玩家"已经入过账了"。
 * 玩家于是等着钱到,而它永远不会到,也不会有任何人再看这件事。
 *
 * 所以这里按原因分栏:**谁也别替谁说话**。
 */
export function tallyRescan(out: RescanCounts, r: { status: string; reason?: string }): void {
  out.found++;
  if (r.status === 'credited') { out.credited++; return; }
  if (r.status === 'confirming') { out.confirming++; return; }
  if (r.reason === 'below_min') { out.belowMin++; return; }
  if (r.reason === 'already_credited') { out.alreadyCredited++; return; }
  out.otherSkipped++;
}
