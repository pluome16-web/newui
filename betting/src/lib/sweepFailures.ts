/**
 * 「一个租户失败不许拖垮整轮」这件事,本项目做对了 —— 每条巡检类定时任务都 catch 住
 * 单租户异常继续跑。**代价是它被写成了「不留痕」**:任务本身从不抛异常,
 * 调度器只记 `ok = run() 有没有抛`,于是服务状况页恒绿,
 * 而失败的形态恰恰是「这个租户的玩家这个月没收到返水/礼金」。
 *
 * ── 这个模块存在的理由 ────────────────────────────────────────────────────
 * 2026-08-11 全平台盘点一次查出 **5 条**同一形状的任务(返水日结 / VIP 周·月·生日礼金 /
 * 风控巡检),而当天早上我刚给六合彩修过同一条 —— **修完没数同类**。
 * 再往前:8-07 修 cryptogame 那两条时也没数到六合彩。
 * 同一条纪律连着三次靠人去记,三次都漏。所以这次把它收进一个共用件:
 *   · 五个调用点用同一个计数器 → 形状不会各写各的;
 *   · `test/cronDegraded.test.ts` 能钉「发钱类任务必须用它、且必须有降级判据」
 *     → 第六条任务加进来时漏了会红,不再依赖谁记得。
 *
 * ── 两层失败,不是一层(2026-09-05 盘点 #5)────────────────────────────────
 * 上面那一轮只数了**租户级**:整个租户抛出来才算一次。而这几条任务真正的形状是
 * 「逐个玩家发钱」,逐个那一层各自 catch 掉之后同样不留痕 ——
 *   · `rebateAccrual` 日结:`catch { continue; }`(逐个「用户×分组」)
 *   · `vipRewards` 周/月礼金/生日:`.catch(() => false)`(逐个玩家)
 * 于是「这个租户里 30 个玩家的返水没发」在页面上与「一切正常」完全同形:
 * 租户没抛,`tenantErrors` 是 0,判据读的又只有它。
 *
 * 所以计数分成两层,**判据要能分别读到**:
 *   · `tenantErrors` —— 整个租户塌了(那个租户的玩家一分钱没拿到);
 *   · `itemErrors`   —— 租户跑完了,但里面 N 个玩家/N 个分组没发出去。
 * 两者的处置动作不同(前者查那个租户的库/配置,后者查那几个人),文案也要分开写。
 *
 * ⚠️ **`noteItem` 只记「本该成事却没成」的失败**。幂等竞态输掉(行已存在、钱没少发)
 * 不许记 —— 那是正常状态的一部分,按它标黄会让这一行永远黄着,而一页里只要有一行
 * 永远黄的,整页就没人看了,真信号被埋在里面。
 *
 * ── 口径 ──────────────────────────────────────────────────────────────────
 * **只报事实,不下结论。**「几条算故障」属于运维口径,写在 `cronDegraded.ts` 的
 * `DEGRADED_OF` 表里(那个文件头注释有这条约定)。这里只负责数,和留一句首例错误 ——
 * 首例是给运维的下手线索,没有它,「3 个租户失败」这句话无法开始排查。
 *
 * 无 IO、无 `server-only` —— 后者会让 import 它的测试文件整个中止(纪律 ②ᶜ)。
 */

export interface SweepFailures {
  /** 这一轮里有多少个租户整体失败了(它们的玩家一分钱没拿到)。 */
  tenantErrors: number;
  /** 首个租户级错误摘要,不含堆栈。 */
  firstError: string | null;
  /**
   * 租户跑完了,但里面有多少个**逐项**发放失败(逐玩家 / 逐分组)。
   * 这些人该拿的这一轮没拿到,而租户级计数看不见他们。
   */
  itemErrors: number;
  /** 首个逐项错误摘要。与 `firstError` 分开 —— 两层的排查方向不同。 */
  firstItemError: string | null;
}

export interface FailureNoter extends SweepFailures {
  /** 租户级 catch 里调它。**catch 照旧不阻断,但不再不留痕。** */
  note(e: unknown): void;
  /** 逐项(逐玩家/逐分组)catch 里调它。幂等竞态输掉的不许记 —— 那不是失败。 */
  noteItem(e: unknown): void;
}

const summarize = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export function failureNoter(): FailureNoter {
  const n: FailureNoter = {
    tenantErrors: 0,
    firstError: null,
    itemErrors: 0,
    firstItemError: null,
    note(e: unknown) {
      n.tenantErrors++;
      if (n.firstError === null) n.firstError = summarize(e);
    },
    noteItem(e: unknown) {
      n.itemErrors++;
      if (n.firstItemError === null) n.firstItemError = summarize(e);
    },
  };
  return n;
}

/** 摊平进 summary。字段名是 `DEGRADED_OF` 按名字读的契约,改名要连判据一起改。 */
export function failureSummary(n: SweepFailures): SweepFailures {
  return {
    tenantErrors: n.tenantErrors,
    firstError: n.firstError,
    itemErrors: n.itemErrors,
    firstItemError: n.firstItemError,
  };
}
