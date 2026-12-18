/**
 * 账本自洽核对的**判据层**(纯函数,无 IO,可直接喂数据跑)。
 *
 * ── 为什么需要它(2026-08-24 生产级差距评估,A 块维度 2)────────────────────
 * 评估当天查实的是一个**分层**的事实,三句话说清:
 *  ① **写入时**的平衡是硬的 —— `postJournal` 里借贷不相抵直接抛,余额只能经它改
 *     (全仓 grep 过,零处绕过);
 *  ② **事后**没有任何东西在核对 —— `Account.balance` 是个**缓存列**(每次
 *     `increment` 累加出来的),它与该账户全部分录求和是否一致,**从来没有人算过**;
 *  ③ 于是「零系统性资损」这条验收标准**无法证明**,只能祈祷。
 *
 * 当天随手写的那条自洽查询,十秒钟就在测试库里查出 4 个账户对不上、合计 $6,161。
 * **那是端到端夹具留下的,不是产品缺陷** —— 但它恰好说明这条检查有多便宜,
 * 而且确实一处都没有。
 *
 * ── 为什么判据在这一层 ────────────────────────────────────────────────────
 * 取数要打数据库(`ledgerAudit.ts`,带 `server-only`),测试文件 import 它会在
 * import 阶段整个中止(本仓库 2026-08-05 因此有 14 个测试文件覆盖为零)。
 * 判据留在那边 = 只能 grep 源码,而 grep 证明不了谓词此刻会返回什么(纪律 ②ˣ)。
 */

// T17:差额展示从"最小单位"换成美元。`money.ts` 同样是纯层(无 IO、无 server-only),
// 两边都是判据/展示的纯函数,import 不会把 prisma 之类的重依赖拽进来。
import { formatUsdCents } from './money';

// ── 批三 v2 的口径变化(2026-08-25)────────────────────────────────────────
// 漂移检查从"全部账户"收窄为**只查有主账户**(userId 非空:USER/REFERRAL/RAKEBACK/BONUS,
// 都是逐笔实时增量):无主系统账户的余额自批三起是定时快照
// (不再逐笔实时更新),快照落后于分录是**新常态**,按旧口径查会恒报 critical。
// 无冗余则无漂移 —— 系统账户没有第二份实时数据可以不一致,对它们要防的
// 不再是"漂移",而是"快照停摆"(见 systemSnapshotAgeMs / SNAPSHOT_STALE_MS)。

/** 一次核对取到的事实。**只放事实,不放结论** —— 结论归下面的判据函数。 */
export interface LedgerAuditFacts {
  /** 参与核对的账户数。放进来是为了**防空转**:0 不该被当成"全都对"。 */
  accountsChecked: number;
  /** 缓存余额与分录求和对不上的账户数。 */
  driftedAccounts: number;
  /** 上述差额的绝对值合计(最小单位)。 */
  driftAbsMinor: bigint;
  /** 借贷不相抵的凭证数(理论恒为 0 —— 写入时就拦了)。 */
  unbalancedEntries: number;
  /**
   * **跨租户的凭证数**(理论恒为 0)。2026-09-01 盘点加。
   *
   * 同一天 `postJournal` 已改成收账户对象并当场比对租户,写入时就拦得住;
   * 这一条守的是**别的入口**:数据修复脚本、将来的迁移、以及任何绕过它的裸 SQL。
   * 资金隔离是产品目标里的三条不可谈判之一,而它此前**没有任何事后核对**。
   */
  crossTenantEntries: number;
  /**
   * **重复的系统账户组数**(理论恒为 0)。2026-09-01 盘点加(L4 第三步)。
   *
   * `@@unique([tenantId, type, currency, userId])` 对系统账户**不生效** ——
   * Postgres 视 NULL 互不相等,而系统账户恰好没有主人。应用层用 advisory lock 补着,
   * 但绕过 `getOrCreateAccount` 的插入(数据修复、迁移)能造出两行。
   *
   * ⚠️ **判据不能复用「余额 vs 分录求和」**:劈成两行之后**两行各自都是自洽的**,
   * 那条查不到。要数的是「无主账户按 (租户, 类型, 币种) 分组有没有 >1 行」。
   * 后果不是资损(分录仍相抵、按分录求和的报表全对),而是**监控面失真** ——
   * 对账页用 `findFirst` 取一行显示「外部净头寸」,会只看到其中一半。
   */
  duplicateSystemAccountGroups: number;
  /**
   * 玩家账户里余额为负的个数。
   *
   * **这不是异常,所以不报警**:冲正(法币拒付/结算失败)会把已花掉的钱推成负数,
   * 那是「我们被欠的债」,设计上允许(`postJournal` 的 `allowNegative`)。
   * 放进事实里只为让它可见 —— 按它报警会让某些租户**永远**挂着一条,
   * 而一页里只要有一行永远亮的,整页就没人看了。
   */
  negativeUserAccounts: number;
  /** 这一轮扫了多久(毫秒)。用来在数据量长上来之前就给出信号,见下方 SLOW_MS。 */
  durationMs: number;
  /**
   * 最老的系统账户快照距今多久(毫秒);null = 库里还没有系统账户。
   *
   * 批三 v2 起,系统账户余额不再实时更新,由 `system-balance-rollup` 每 5 分钟重算。
   * 这个字段是那条任务**静默停摆**的兜底信号 —— 任务抛错有批一的告警,
   * 但"根本没被调度"这种停法只有从数据侧看快照多久没动才发现得了。
   */
  systemSnapshotAgeMs: number | null;
}

/**
 * 这条检查是**全表扫**:`Posting` 按账户求和。现在数据量小,一次几十毫秒;
 * 而按日活 10 万估算,账本明细每年数十亿行,那时它会从"顺手跑一下"变成"跑不完"。
 *
 * **不预先造增量设施**(项目改动策略:答不上"存量多少行"就不建),
 * 改成让**它自己在变慢时喊出来** —— 超过这个时长就报降级,提示改成增量核对
 * (`Account.updatedAt` 已经在,按"上次核对之后被动过的账户"筛即可走索引)。
 * 这样"该改了"这件事不依赖任何人记得,与项目里「知识必须落到会红的东西上」同一条。
 */
export const SLOW_MS = 60_000;

/**
 * 系统账户快照多久没刷算"汇总任务停了"。任务 5 分钟一跑,2 小时 = 连续漏 24 轮 ——
 * 足够宽,正常抖动(单轮失败会重试)绝不误报;真停了也在当天的核对里必然报出来。
 */
export const SNAPSHOT_STALE_MS = 2 * 3_600_000;

export type AuditLevel = 'ok' | 'warn' | 'critical';

export interface AuditVerdict {
  level: AuditLevel;
  /** 给告警与服务状况页共用的一句人话。 */
  detail: string;
}

/**
 * 判据。两条会报严重,一条会报注意:
 *
 * · **借贷不相抵** → 严重。账本的根本不变量破了,报表、对账、财务口径全部失去意义。
 * · **缓存余额与分录对不上** → 严重。玩家看到的余额、能提走的钱,读的都是缓存列;
 *   它与分录不一致时,**账目看起来完全正常**,只有算一遍才知道 —— 正是本项目
 *   定义的最坏形态(静默)。
 * · **扫得太慢** → 注意。不是错,是"这条检查快要不管用了"的提前量。
 */
export function auditVerdict(f: LedgerAuditFacts): AuditVerdict {
  const parts: string[] = [];
  if (f.unbalancedEntries > 0) {
    parts.push(`${f.unbalancedEntries} 条凭证借贷不相抵 —— 账本的根本不变量破了`);
  }
  if (f.crossTenantEntries > 0) {
    parts.push(
      `${f.crossTenantEntries} 条凭证跨了租户(账户属于别的租户)`
      + ' —— 资金隔离被破,而这类凭证合计仍为零、看起来完全正常',
    );
  }
  if (f.duplicateSystemAccountGroups > 0) {
    parts.push(
      `${f.duplicateSystemAccountGroups} 组系统账户出现重复行(同租户同类型同币种多于一行)`
      + ' —— 余额被劈成两半,对账页只会显示其中一半',
    );
  }
  if (f.driftedAccounts > 0) {
    parts.push(
      // T17:平台侧差额从"最小单位"换成美元 —— 运营读不出「616100 最小单位」是多是少。
      // `formatUsdCents` 喂最小单位(分),`driftAbsMinor` 正是这个形状(见字段注释)。
      `${f.driftedAccounts} 个账户的余额与分录对不上(差额绝对值合计 ${formatUsdCents(f.driftAbsMinor)})`
      + ' —— 玩家看到的余额读的就是这个缓存列,不一致时账目看起来完全正常',
    );
  }
  if (parts.length) return { level: 'critical', detail: parts.join(';') };

  const warns: string[] = [];
  if (f.systemSnapshotAgeMs !== null && f.systemSnapshotAgeMs > SNAPSHOT_STALE_MS) {
    warns.push(
      `系统账户的余额快照已 ${Math.round(f.systemSnapshotAgeMs / 3_600_000)} 小时没刷新`
      + ' —— 汇总任务(system-balance-rollup)多半停了;后台看到的庄家/外部余额停在旧值',
    );
  }
  if (f.durationMs > SLOW_MS) {
    warns.push(
      `账本核对跑了 ${Math.round(f.durationMs / 1000)} 秒(阈值 ${SLOW_MS / 1000}s)`
      + ' —— 数据量长上来了,该把全表扫改成按 Account.updatedAt 的增量核对',
    );
  }
  if (warns.length) return { level: 'warn', detail: warns.join(';') };
  return { level: 'ok', detail: `核对 ${f.accountsChecked} 个玩家侧账户,全部自洽` };
}

// ── 负债口径 ────────────────────────────────────────────────────────────────

export interface TenantLiability {
  tenantId: string;
  slug: string;
  /** 该租户全部玩家账户余额之和(最小单位,USD 本位)。 */
  playerLiabilityMinor: bigint;
  playerAccounts: number;
}

/**
 * 「平台欠玩家多少钱」。
 *
 * 单独抽出来是因为它是**偿付能力**的一半 —— 另一半(链上实际持有多少)
 * 在当前托管模型下平台**算不出来**:玩家的充值地址平台全知道(都由租户 xpub 派生),
 * 但**出款国库的地址平台不知道**,那把私钥在租户自己的签名器里。
 *
 * 所以这一版**只交付负债这一半,并明确说出另一半算不出来** ——
 * 报一个「资产 ≥ 负债」的结论而其中资产是残缺的,比不报更糟:
 * 租户把充值地址的钱归集到国库之后,可见资产会掉到接近 0,
 * 那条检查就会**永远**报"资不抵债",于是很快没人再看它。
 */
export function totalLiability(rows: TenantLiability[]): bigint {
  return rows.reduce((s, r) => s + r.playerLiabilityMinor, 0n);
}
