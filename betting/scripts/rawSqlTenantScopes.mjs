/**
 * **裸 SQL 的租户作用域登记表**(2026-09-09,战役 T05 · 裁决 D-66)。
 *
 * ── 它补的是哪个洞 ────────────────────────────────────────────────────────
 * Prisma 那条路上,不带租户条件的集合查询必须登记在 `src/lib/crossTenantSweeps.ts`,
 * 守卫 `test/tenantScopeGuard.test.ts` 会拦。**裸 SQL(`$queryRaw`/`$executeRaw`)
 * 完全不在它的视野里** —— 两条路能读的数据一模一样,一条有登记表和守卫,
 * 另一条加一句什么都不会发生(盘点 `docs/inventory/audit-2026-09-07-E2裸SQL-分诊.md` R-1)。
 * 那些语句的正当性此前只写在各自文件的注释里,而**注释在下次重构时不会红**。
 *
 * ── 为什么另起一张,不扩容 crossTenantSweeps ────────────────────────────────
 * 三处对不上,硬塞会把两张表都弄糊:
 * ① **键不同**。那张按 (文件, 函数, Prisma 模型) 定位;裸 SQL 没有「模型」这个东西,
 *    一个函数里可能有四条不同的 SQL,只能按**语句正文**定位(本表的 `anchor`)。
 * ② **判据不同**。那张的头一条自问是「它是不是定时任务 / 维护清扫」;
 *    本表里最典型的两类(实例→中心的机器上报、平台级供应商表)两条都不是。
 * ③ **那张表明写「别用登记表把『跨租户跑、单租户可见』盖过去」** —— 这条**继续适用**,
 *    见下面的「登记的判据」。
 * 两边互相指路:`crossTenantSweeps.ts` 头部有一行指向这里。
 *
 * ── 登记的判据(加条目前先自问)────────────────────────────────────────────
 * ① **这条 SQL 靠什么挡住租户身份?** 写不出来就不是「有意为之」,是缺陷 ——
 *    不许用「平台报表」四个字带过。判平台一律看 `tenantId === null`(`adminScope.isPlatform`),
 *    **`isSuper` 不算**(租户也有租户超管)。
 * ② **它读出来的东西,会不会出现在某一个租户的页面上?** 会 = 隔离缺陷,不许登记。
 * ③ **`gate.must` 必须是那道闸的原文片段**,守卫会去 `gate.file` 里找它 ——
 *    闸被删/改名时这条登记会红,而不是静默变成一张过期通行证。
 * ④ **闸必须和这条 SQL 有关系**(2026-09-10,T14 · 关卡验收 F-1)—— 三种任占其一:
 *    同文件 · 在调用链上(调用这条 SQL 所在函数的那个函数里,可逐层上溯,
 *    或它调用的本文件守门函数里)· `prisma/schema.prisma` 的 `model X` 整句
 *    (X 是这条 SQL 碰的表、确实没有 tenantId 列,且只限 platform-table / global-reference 两档)。
 *    T05 版只核「这句话在那个文件里存在」,于是**随便借一句真话就能过** ——
 *    验收会话借了调度器里的 `return rollupSystemBalances()` 给一条跨租户读全表玩家的 SQL 当闸,全绿。
 *    闸只出现在注释里不算;条目数**不冻结**(裸 SQL 登记会随功能合理增长)。
 *
 * ── 怎么加一条 ────────────────────────────────────────────────────────────
 *   node scripts/scan-rawsql-tenant.mjs        # 未登记的会列在「未登记命中」里
 * 照它给的 file / anchor 抄一条进来,填 basis + gate + reason。
 * `anchor` 必须**只命中这一条语句**(守卫断言「恰好一条」)——
 * 一条登记盖住两条语句的话,删掉其中一条照样绿(纪律 ②⁷)。
 *
 * ⚠️ 本表是 `.mjs` 而不是 `src/lib/*.ts`:它同时被**扫描器**(node 直接跑,进不了 TS)
 * 与**守卫**(tsx)import,判定与登记必须是同一份 —— 抄第二份必然漂(纪律 ②⁗)。
 */

/**
 * 隔离轴。**枚举而不是自由文本** —— 自由文本写着写着就都变成「平台的」了。
 * 守卫断言:每条的 basis 都在这张表里,且**每一档都真的有人用**
 * (没人用的档 = 上一次删条目时忘了删档,下一个人会以为还有这么一类)。
 */
export const SCOPE_BASES = {
  instance: '按**实例**隔离(自托管实例 → 中心汇聚)。租户维度在 payload 里,表本身按 instanceId 分区',
  'center-admin': '中心运维专用:密钥只在中心、从不下发给实例,实例驱动不了它',
  'platform-table': '平台级表,**本来就没有租户维度**(供应商凭据 / 供应商日结单)',
  'global-reference': '全局参照数据 / 全局诊断计数器,不含任何租户业务数据',
  'instance-replication': '实例级复制发件箱,按 seq 单调成链,天生全实例一条',
  'scheduled-sweep': '定时任务全平台扫一遍,结论按租户分键后才落到租户页面',
  'row-scoped': '按行收敛到一个账户/一个人,收敛点自带租户(源码正则表达不了,故逐条签字)',
}

/**
 * @typedef {object} RawSqlScope
 * @property {string} file    仓库相对路径
 * @property {string} anchor  归一化 SQL 正文里的片段,**只许命中这一条语句**
 * @property {keyof typeof SCOPE_BASES} basis
 * @property {{ file: string, must: string, note: string }} gate  挡住租户身份的那道闸
 * @property {string} reason  为什么它可以不带租户条件
 */

/** @type {RawSqlScope[]} */
export const RAW_SQL_SCOPES = [
  // ── 全局参照 / 全局诊断 ──────────────────────────────────────────────────
  {
    file: 'src/lib/acquisition.ts', anchor: 'INSERT INTO "SystemState"',
    basis: 'global-reference',
    gate: { file: 'src/lib/acquisition.ts', must: 'const isPlatform = opts.tenantId == null', note: 'acquisitionHealth:只有平台侧(tenantId === null)才读这两个计数' },
    reason: '获客采集被丢弃的次数,按原因分桶 +1。`SystemState` 只有 key/value/updatedAt,'
      + '**没有租户维度**;key 来自代码常量 `ACQ_DROP_KEYS`,不是外部输入。'
      + '读侧 `acquisitionHealth` 只在 isPlatform 时取它,租户后台拿到的是 null',
  },
  {
    file: 'src/lib/geoip.ts', anchor: 'FROM "GeoIpRange"',
    basis: 'global-reference',
    gate: { file: 'prisma/schema.prisma', must: 'model GeoIpRange', note: '模型里没有 tenantId 列 —— DB-IP 公开数据集导入的全局参照表' },
    reason: 'IP → 国家。`GeoIpRange` 是导入的公开数据集,**构造上不含任何租户数据**,'
      + '「无租户条件」正是它该有的样子。返回值是一个国家码',
  },

  // ── 实例 → 中心(隔离轴是 instanceId,不是 tenantId)────────────────────
  {
    file: 'src/lib/centralIngest.ts', anchor: 'INSERT INTO "CentralEvent"',
    basis: 'instance',
    gate: { file: 'src/app/api/central/ingest/route.ts', must: 'if (!authorizeInstance(req, parsed.data.instanceId))', note: '中心签发的 Ed25519 许可证令牌验签,并断言 token.instanceId === 声称的 instanceId' },
    reason: '中心侧落库实例推上来的事件。`CentralEvent` 没有 tenantId 列,隔离维度是 `instanceId`。'
      + '实例 A 拿不到实例 B 的许可证令牌(只有中心私钥能签),所以伪造/投毒跨不过实例边界 ——'
      + '与隔离规则里「三方 token 必须断言 user.tenantId === token.tenantId」是同一形状',
  },
  {
    file: 'src/lib/centralIngest.ts', anchor: 'INSERT INTO "CentralSnapshotRow"',
    basis: 'instance',
    gate: { file: 'src/app/api/central/snapshot/route.ts', must: 'if (!authorizeInstance(req, parsed.data.instanceId))', note: '同 ingest:按实例许可证令牌鉴权' },
    reason: '中心侧落库实例推上来的全量快照行,与上一条同一条隔离轴、同一道闸',
  },
  {
    file: 'src/lib/centralIngest.ts', anchor: 'SELECT DISTINCT ON (pk) pk, op, payload',
    basis: 'instance',
    gate: { file: 'src/lib/centralIngest.ts', must: 'export async function reconstructCentralTable(', note: '全仓零调用方(2026-09-10 T14 核:src/ scripts/ test/ 皆无),没有任何接口或任务驱动它' },
    reason: '按 instanceId + table 折叠事件流重建某张表的当前态(可重建性证明)。'
      + 'WHERE 里带的是 `"instanceId" =`,收窄到调用方传进来的那一个实例。'
      + '⚠️ **勘误(2026-09-10 T14)**:T05 原把闸登记成 ingest 接口的许可证验签,而那个接口**从不调用**这个函数 ——'
      + '正是 F-1 那种「借一句真话当闸」,新判据当场查出。它现在全仓零调用方,真正的闸不存在;'
      + '**PO 2026-09-10 定:保留,不删** —— 别当死代码清掉。'
      + '谁把它接到接口或任务上,闸必须改成那个调用方的鉴权(判据是「同文件 / 调用链」,到时这条同文件登记要跟着换)',
  },
  {
    file: 'src/lib/centralRecon.ts', anchor: "r.kind = 'deposit'",
    basis: 'center-admin',
    gate: { file: 'src/app/api/central/recon/route.ts', must: 'if (!centralAdminAuthorized(req))', note: 'CENTRAL_ADMIN_SECRET 只在中心、从不下发给实例,实例驱动不了对账' },
    reason: '中心侧链上对账取该实例待核的充值单。按 `"instanceId" =` 收窄;'
      + '触发它需要中心专用密钥,任何实例(以及任何租户)都拿不到',
  },
  {
    file: 'src/lib/centralRecon.ts', anchor: "r.kind = 'payout'",
    basis: 'center-admin',
    gate: { file: 'src/app/api/central/recon/route.ts', must: 'if (!centralAdminAuthorized(req))', note: '与充值那条同一个接口、同一把中心专用密钥;实例侧没有这把钥匙' },
    reason: '同一轮对账的出款那一半:按 `"instanceId" =` 收窄到该实例的提现单,'
      + '与充值那条同一条隔离轴、同一道闸 —— 触发它需要中心专用密钥,实例与租户都拿不到',
  },
  {
    file: 'src/lib/centralRecon.ts', anchor: "lower(payload->>'tokenContract') AS contract",
    basis: 'center-admin',
    gate: { file: 'src/app/api/central/recon/route.ts', must: 'if (!centralAdminAuthorized(req))', note: '同一个对账接口的地址级汇总步骤,仍由中心专用密钥把住入口' },
    reason: '按地址汇总该实例已入账的链上金额,用于与链上实际到账比对。同一条隔离轴、同一道闸',
  },
  {
    // T16(D13,2026-09-25):三态计数(一致/不一致/核不了/待判)——`runRecon` 收尾时
    // 调 `reconTally` 算的全量计数,`gate` 隔一层调用(route → runRecon → reconTally),
    // 仍在「调用链可逐层上溯」的判据内(rule multi-tenant-isolation.md)。
    file: 'src/lib/centralRecon.ts', anchor: 'WITH dep AS (',
    basis: 'center-admin',
    gate: { file: 'src/app/api/central/recon/route.ts', must: 'if (!centralAdminAuthorized(req))', note: '同一个对账接口的三态计数汇总步骤(`reconTally`,由 `runRecon` 调用),仍由中心专用密钥把住入口' },
    reason: '按 `"instanceId" =` 收窄,把该实例充值 / 出款两类候选按 verdict 分组计数,喂服务状况页与 runRecon 返回值。'
      + '与上面三条同一条隔离轴、同一道闸 —— 触发它需要中心专用密钥,任何实例与租户都拿不到',
  },

  // ── 实例级复制发件箱(OutboxEvent 没有租户维度,按 seq 成链)──────────────
  {
    file: 'src/lib/reporting.ts', anchor: 'CREATE OR REPLACE FUNCTION outbox_capture()',
    basis: 'instance-replication',
    gate: { file: 'src/app/api/internal/report/route.ts', must: 'secretEquals(header, process.env.WATCH_TICK_SECRET)', note: '实例内部 tick,由本机 report-worker 带 WATCH_TICK_SECRET 调用;非 instance 模式直接 400' },
    reason: '安装采集触发器:业务行一变就在**同一个事务里**写一条 OutboxEvent。'
      + '它对所有业务表一视同仁(租户表也在内),这正是「整机复制」的定义;'
      + '敏感列由 `CAPTURE_REDACT` 在 SQL 里剔除。`OutboxEvent` 无 tenantId 列',
  },
  {
    file: 'src/lib/reporting.ts', anchor: 'DELETE FROM "OutboxEvent"',
    basis: 'instance-replication',
    gate: { file: 'src/app/api/internal/report/route.ts', must: 'secretEquals(header, process.env.WATCH_TICK_SECRET)', note: '清理与推送在同一个内部 tick 接口,同样要 WATCH_TICK_SECRET + instance 模式' },
    reason: '按保留期清理已送达的发件箱行(保留链头)。发件箱是实例级的一条链,按租户切没有意义',
  },
  {
    file: 'src/lib/reporting.ts', anchor: "WHERE status = 'pending' ORDER BY seq ASC",
    basis: 'instance-replication',
    gate: { file: 'src/app/api/internal/report/route.ts', must: 'secretEquals(header, process.env.WATCH_TICK_SECRET)', note: '取批与挂链在同一个内部 tick 里;非 instance 模式这个接口直接 400' },
    reason: '取一批待发事件挂哈希链。链按 seq 单调,分租户就没有链了',
  },
  {
    file: 'src/lib/reporting.ts', anchor: 'SELECT hash AS h FROM "OutboxEvent"',
    basis: 'instance-replication',
    gate: { file: 'src/app/api/internal/report/route.ts', must: 'secretEquals(header, process.env.WATCH_TICK_SECRET)', note: '取链头是挂链的一步,与取批在同一个事务、同一个内部 tick 入口' },
    reason: '取当前链头。全实例只有一个链头,这正是它不能带任何条件的原因',
  },
  {
    file: 'src/lib/reporting.ts', anchor: 'SET "prevHash" =',
    basis: 'instance-replication',
    gate: { file: 'src/app/api/internal/report/route.ts', must: 'secretEquals(header, process.env.WATCH_TICK_SECRET)', note: '写回链值是挂链的最后一步,入口与取批 / 取链头完全一致' },
    reason: '把算好的链值写回该行(`WHERE seq =` 按行收敛,只是 seq 不在 by-id 档的列清单里)',
  },
  {
    file: 'src/lib/reporting.ts', anchor: "SET status = 'sent' WHERE seq IN",
    basis: 'instance-replication',
    gate: { file: 'src/app/api/internal/report/route.ts', must: 'secretEquals(header, process.env.WATCH_TICK_SECRET)', note: '中心 ack 之后由同一个内部 tick 标记,入口仍是 WATCH_TICK_SECRET' },
    reason: '中心 ack 之后标记这批已送达。同上,按 seq 收敛到刚推走的那几行',
  },
  {
    file: 'src/lib/reporting.ts', anchor: 'FROM "${table}" t',
    basis: 'instance-replication',
    gate: { file: 'src/app/api/internal/snapshot/route.ts', must: 'secretEquals(header, process.env.WATCH_TICK_SECRET)', note: '实例内部一次性动作,同样要 WATCH_TICK_SECRET + instance 模式' },
    reason: '⚠️ **全仓风险最高的一条:整表导出,而且表名是拼出来的**。'
      + '跨租户是**目的** —— 一个实例把自己承载的全部数据作为基线推给中心。'
      + '三重约束:表名只能来自 `listBusinessTables()`(即 information_schema,不是外部输入)、'
      + '`CAPTURE_EXCLUDED_TABLES` 整表排除、敏感列由 `stripSql` 在 SQL 里剔除。'
      + '出口是 `POST /api/central/snapshot`,中心侧按实例许可证鉴权',
  },

  // ── 平台级表(本来就没有租户维度)────────────────────────────────────────
  {
    file: 'src/lib/elitehubzReconcile.ts', anchor: 'SELECT raw FROM "ProviderDailyStatement"',
    basis: 'platform-table',
    gate: { file: 'prisma/schema.prisma', must: 'model ProviderDailyStatement', note: '按 (provider, settleDate) 唯一,没有 tenantId 列 —— 平台↔游戏方的商务数据' },
    reason: '读改写日结单前的 `FOR UPDATE` 锁行(`raw` 是整包 jsonb,读改写必须在锁内,'
      + '与 `Tenant.config` 同一条教训)。日结单是**平台**与供应商之间的账,'
      + '租户维度在 `raw` 里按 byTenant 拆分',
  },
  {
    file: 'src/lib/providerIntegration.ts', anchor: 'FROM "ProviderIntegration" WHERE "provider"',
    basis: 'platform-table',
    gate: { file: 'prisma/schema.prisma', must: 'model ProviderIntegration', note: 'schema 原文写着「平台级表,没有 tenantId 是有意的 —— 供应商凭据归平台」' },
    reason: '保存供应商接入配置前的 `FOR UPDATE` 锁行(先锁后读,否则这个函数自己就是个丢更新)。'
      + '供应商凭据归平台,不按租户分',
  },

  // ── 定时任务:全平台扫一遍,结论按租户分键后才见人 ────────────────────────
  {
    file: 'src/lib/solvency.ts', anchor: 'INSERT INTO "SystemState" ("key", "value", "updatedAt") VALUES',
    basis: 'scheduled-sweep',
    gate: { file: 'src/lib/solvency.ts', must: 'await swapSolvencySnapshot(`solvency:${t.id}`, payload)', note: '唯一调用点在 runSolvencyCheck 的逐租户循环里,key 由本轮租户 id 拼出,不来自任何请求参数;读侧(平台偿付页 / 租户对账页)各按自己的规则只读 `solvency:<租户>`' },
    reason: '偿付能力核对每日一轮换写 `solvency:<租户>` 快照(T13b,2026-09-28):占位(不存在才插一行空值),让下一句的行锁一定锁得到一行。'
      + '`SystemState` 只有 key/value/updatedAt,**没有租户维度**;租户隔离在 key 里,key 只由定时任务自己的租户循环拼出',
  },
  {
    file: 'src/lib/solvency.ts', anchor: 'SELECT "value" FROM "SystemState" WHERE "key" =',
    basis: 'scheduled-sweep',
    gate: { file: 'src/lib/solvency.ts', must: 'await swapSolvencySnapshot(`solvency:${t.id}`, payload)', note: '唯一调用点在 runSolvencyCheck 的逐租户循环里,key 由本轮租户 id 拼出,不来自任何请求参数;读侧(平台偿付页 / 租户对账页)各按自己的规则只读 `solvency:<租户>`' },
    reason: '偿付能力核对每日一轮换写 `solvency:<租户>` 快照(T13b,2026-09-28):行锁读出写之前的旧快照,供「结论变了才发站内信」比较。'
      + '`SystemState` 只有 key/value/updatedAt,**没有租户维度**;租户隔离在 key 里,key 只由定时任务自己的租户循环拼出',
  },
  {
    file: 'src/lib/solvency.ts', anchor: 'UPDATE "SystemState" SET "value" =',
    basis: 'scheduled-sweep',
    gate: { file: 'src/lib/solvency.ts', must: 'await swapSolvencySnapshot(`solvency:${t.id}`, payload)', note: '唯一调用点在 runSolvencyCheck 的逐租户循环里,key 由本轮租户 id 拼出,不来自任何请求参数;读侧(平台偿付页 / 租户对账页)各按自己的规则只读 `solvency:<租户>`' },
    reason: '偿付能力核对每日一轮换写 `solvency:<租户>` 快照(T13b,2026-09-28):把本轮快照覆盖进去。'
      + '`SystemState` 只有 key/value/updatedAt,**没有租户维度**;租户隔离在 key 里,key 只由定时任务自己的租户循环拼出',
  },
  {
    file: 'src/lib/ledgerAudit.ts', anchor: 'AS drifted',
    basis: 'scheduled-sweep',
    gate: { file: 'src/lib/scheduler.ts', must: 'where: { key: `ledger-audit:${t.tenantId}` }', note: '调用它的定时任务把结论**逐租户各写一行**;租户对账页只读自己那行(读侧由 test/fundsHardening.test.ts ⑨-F 钉着)' },
    reason: '缓存余额 vs 分录求和的漂移检查。账本自洽核对**本来就要扫全平台**;'
      + '2026-08-31 盘点 #9 修掉的正是「跨租户跑、单租户可见」那一半 ——'
      + '现在结论逐租户各写一行 `ledger-audit:<tenantId>`,租户页面只读自己那行',
  },
  {
    file: 'src/lib/ledgerAudit.ts', anchor: 'AS age_ms',
    basis: 'scheduled-sweep',
    gate: { file: 'src/lib/scheduler.ts', must: 'where: { key: `ledger-audit:${t.tenantId}` }', note: '同一轮任务里逐租户分键落库;这条全局汇总只进平台侧,租户页只读自己那行' },
    reason: '无主系统账户快照的**新鲜度**(汇总任务静默停摆的兜底信号)。'
      + '它问的是「rollup 还在跑吗」,不是任何租户的钱',
  },
  {
    file: 'src/lib/ledgerAudit.ts', anchor: 'HAVING SUM(amount) <> 0',
    basis: 'scheduled-sweep',
    gate: { file: 'src/lib/scheduler.ts', must: 'where: { key: `ledger-audit:${t.tenantId}` }', note: '同一轮任务,结论同样逐租户分键落库之后才落到租户对账页' },
    reason: '借贷不相抵的凭证数,理论恒为 0 —— 非 0 说明有绕过 `postJournal` 的写入。'
      + '这个不变量是全库级的,按租户切就查不出跨租户的那种',
  },
  {
    file: 'src/lib/ledgerAudit.ts', anchor: "type = 'USER' AND balance < 0",
    basis: 'scheduled-sweep',
    gate: { file: 'src/lib/scheduler.ts', must: 'where: { key: `ledger-audit:${t.tenantId}` }', note: '同一轮任务的第四项,逐租户分键落库,可见面与前三条一致' },
    reason: '玩家负余额计数(冲正欠款是设计内的,只求可见)。与上面三条同一轮任务、同一条可见面',
  },
  {
    file: 'src/lib/systemBalanceRollup.ts', anchor: 'UPDATE "Account" a SET balance',
    basis: 'scheduled-sweep',
    gate: { file: 'src/lib/scheduler.ts', must: 'return rollupSystemBalances()', note: '全仓唯一调用方就是这条定时任务,没有任何 API 路由到得了它' },
    reason: '全平台**无主**系统账户(userId IS NULL)的余额快照重算,每 5 分钟一次。'
      + '跨租户是设计(money-and-ledger.md「无主系统账户的余额是快照」);'
      + '每一行只用**它自己的**分录求和(`WHERE p."accountId" = a.id`),不存在租户间取值串用。'
      + '⚠️ 别把 `accountId` 加进扫描器的 by-id 档来「消掉」这条 —— 子查询里那个 `accountId =`'
      + '会让整条被判成按行收敛,这条全平台写侧语句就静默放行了(实测过,理由写在扫描器里)',
  },
  {
    file: 'src/lib/promoDispatch.ts', anchor: 'FROM "EventDispatch" d JOIN "AnalyticsEvent"',
    basis: 'scheduled-sweep',
    gate: { file: 'src/lib/promoDispatch.ts', must: 's.legacyPending = await countLegacyPending()', note: '唯一消费方:写进任务摘要 → SystemState → 平台侧服务状况页;全仓再无第二处读它' },
    reason: '数投递队列里还积压多少条旧事件。`EventDispatch` **有 tenantId**,这条 GROUP BY 确实跨租户 ——'
      + '但返回值只是一个**整数计数**,按事件类型分组,不含任何租户标识,'
      + '且只出现在平台侧的服务状况页上',
  },
  {
    file: 'src/lib/reportTz.ts', anchor: 'FROM "Tenant"',
    basis: 'scheduled-sweep',
    gate: { file: 'src/lib/reportTz.ts', must: 'export async function widestTenantTzOffsetMin', note: '返回值是一个整数(分钟偏移),不含任何租户业务数据' },
    reason: '取**所有租户里最东**的时区偏移,好让平台报表的窗口把每个租户的 N 个整天都完整覆盖'
      + '(函数头注释 + ADR-42)。'
      + '⚠️ **已知口径问题,未修**(盘点 R-2):它被 `adminReports` 这类**租户侧**路径调用,'
      + '意味着 A 租户的报表窗口会随 B 租户新配的时区而变。泄露面是一个整数,不是资损也不是数据泄露,'
      + '所以没判缺陷;「单租户口径该不该也取最宽」是产品判断,已记 roadmap 等 PO 裁',
  },
  // 下面两条是 2026-09-18 扫描器收窄 by-id 档之后冒出来的(六合彩结算吞吐 T04 证伪 F5b 引出):
  // 原来 `id IN (SELECT …)` 被当成「按行收敛」放过,而子查询是**全表按时间取**,跨全平台。
  {
    file: 'src/lib/scheduler.ts', anchor: 'DELETE FROM "GameRound" WHERE id IN',
    basis: 'scheduled-sweep',
    gate: { file: 'src/lib/scheduler.ts', must: 'const cutoff = retentionCutoff(now);', note: '删除条件只有「早于统一保留期(180 天)」,不按任何租户取值;全仓唯一调用方是 detail-archive 定时任务,没有 API 路由到得了它' },
    reason: '历史明细归档:分批删 180 天前的自研游戏局(`GameRound`)。跨租户是**目的** —— 保留期全平台一条'
      + '(2026-08-26 用户定,口径见 detailRetention.ts 与 data-model.md「数据保留与分区口径」)。'
      + '报表金额一律对账本求和(账本永不删),所以删旧局不改变任何租户页面上的数;'
      + '返回值只是删除行数,进平台侧服务状况页。子查询 `id IN (SELECT id … LIMIT 5000)` 只是分批手段,不是按行收敛',
  },
  {
    file: 'src/lib/scheduler.ts', anchor: 'DELETE FROM "LotteryBet" WHERE id IN',
    basis: 'scheduled-sweep',
    gate: { file: 'src/lib/scheduler.ts', must: 'const cutoff = retentionCutoff(now);', note: '同一个任务、同一个保留期截点;另带 `status <> \'PENDING\'`,卡单证据不删' },
    reason: '同一轮归档的六合彩注单那一半:只删**终态**的旧注单(PENDING 是卡单证据,不删、另行计数报降级)。'
      + '与上一条同一个任务、同一个全平台保留期,返回值同样只是行数',
  },
  {
    file: 'src/lib/scheduler.ts', anchor: 'DELETE FROM "MiniGameRound" WHERE id IN',
    basis: 'scheduled-sweep',
    gate: { file: 'src/lib/scheduler.ts', must: 'const cutoff = retentionCutoff(now);', note: '同一个任务、同一个保留期截点' },
    reason: '同一轮归档的营销小游戏局(`MiniGameRound`,PRD 2026-09-19-minigames-wheel-chohan)。'
      + '与上两条同一个任务、同一个全平台保留期;报表金额对账本求和(账本永不删),返回值只是行数',
  },

  // ── 按行收敛,但收敛点正则看不出来 ────────────────────────────────────────
  {
    file: 'src/lib/ledger.ts', anchor: 'WITH ap AS',
    basis: 'row-scoped',
    gate: { file: 'src/lib/ledger.ts', must: 'export async function getOrCreateAccount', note: '`acc` 只能由它产出,返回的账户对象自带 tenantId' },
    reason: '玩家余额流水:CTE 先按 `p."accountId" = ${acc.id}` 收敛到**一个账户**,'
      + '后面的 join 全挂在这个 CTE 上。收敛点在 CTE 里、外层是 `WHERE TRUE`,'
      + '所以扫描器的 by-id 档(只看第一个 WHERE 后 120 字)判不出来 —— 逐条签字比放宽那条正则安全'
      + '(放宽会连带放过 systemBalanceRollup 的全平台写,实测过)',
  },
]

/** 这条语句(scanRepo 的一条 FLAG)命中了哪些登记项。 */
export function scopesFor(stmt) {
  return RAW_SQL_SCOPES.filter((s) => s.file === stmt.file && stmt.sqlFull.includes(s.anchor))
}
