# T17 · 共用展示原语 · 实机验收记录(2026-09-24)

> 读者:租户对账页 = 租户运营(中心托管与自托管同一份代码);平台偿付页 = 平台运营(只在中心托管部署存在)。
> 实例:`node scripts/withTestEnv.mjs -- npx next dev -p 3217`(库址自动换成 `betting_test`,端口 3217,不占 PO 的 3000,也避开 T2 用过的 3200)。
> 夹具:`scripts/adminLiveFixture.ts up --prefix t17ax-`,一次性租户 `t17ax- fixture tenant`(id `cmuf9oac30000jlufcw04xj29`),操作员 A(租户超管)+ P(平台超管)。

## 1. 造数据(只在自己的夹具租户下,`t17-stage.ts` 临时脚本,未提交)

四个阶段,每步都真跑一遍 `runLedgerAudit()`(与生产定时任务 `scheduler.ts` 的 `ledger-audit` 同一段逻辑,不是编造数字),只把**自己租户**那一行写进 `SystemState`:

1. **baseline**:租户刚建好,0 个玩家账户;`EXTERNAL` 账户余额设为 `-12345`(分),验证负数格式化。
2. **matched**:建一个玩家 + 经 `postJournal` 记一笔充值,余额与分录天然一致。
3. **corrupt**:直接改这个账户的余额(绕开 `postJournal`)制造漂移;同批建一笔 `CANCELLED` 的提现单据(验证状态词翻译)。
4. **stale**:把 `EXTERNAL` 账户 `updatedAt` 拨到 20 分钟前(> 2×5 分钟)、`ledger-audit`/新写的 `solvency` 快照 `at` 拨到 3 天前(> 2×24 小时)。

## 2. 快照读数原语(#4):完整日期 + 相对时间,超过 2 个周期标黄「已过期」

| 位置 | 周期 | baseline(刚写入) | stale(拨回) |
|---|---|---|---|
| 对账页「截至」(EXTERNAL 净头寸) | 5 分钟(`system-balance-rollup`) | `截至 09-24 16:27 · 刚刚` | `截至 09-24 16:09 · 20 分钟前 · 已过期`(黄) |
| 对账页「截至」(链上可见资产/偿付能力) | 24 小时(`solvency-check`) | — | `截至 09-21 16:29 · 3 天前 · 已过期`(黄) |
| 对账页「核对于」(账本自洽,非 critical 分支) | 24 小时(`ledger-audit`) | `核对于 09-24 16:28 · 刚刚`(matched 阶段截图) | `核对于 09-21 16:29 · 3 天前 · 已过期`(黄,另建一次 `level='ok'` + 旧 `at` 的临时状态单独截图验证,因为 critical 分支不走这条文案) |
| 平台偿付页「最后核对」 | 24 小时(`solvency-check`) | — | `09-21 08:29 · 3 天前 · 已过期`(黄) |

**扫链心跳**(第 5 处落地点)取不到调度周期(它是常驻进程心跳,不在 `scheduler.ts` 的任务表里)—— 按 #4 的口径只把 `T.time`(只有时分秒)换成 `T.dateTime`(完整日期时刻),不判新鲜度,新不新鲜仍只看既有的 `h.watcherStale` 阈值:实测显示 `2026-09-12 20:45`(红色,因为这条夹具租户从没起过 watcher,心跳行本来就不存在/很旧,与本单无关的既有行为)。

## 3. 三态标签原语(#10):对象数为 0 不许绿色

| 场景 | 对账页「账本自洽」 | 平台偿付页「账本自洽」列 |
|---|---|---|
| baseline(0 个玩家账户) | **灰色「无对象」**(不是绿色「自洽」) | 同一租户行同样显示灰色「无对象」;另外两个**真实存量租户**(`e2e-catov`、`e2e-home`)分别是 `accountsChecked:0 → 无对象` 与 `ledger:null → 还没核对过`,证明这不是只对夹具数据生效 |
| matched(1 个账户,一致) | **绿色「自洽」** | — |
| corrupt(1 个账户,漂移) | **红色「对不上」+ 差额 $9.99** | 同一租户行同样显示红色「有异常」;另两个存量租户(`e2e-fixture` accountsChecked:5、`test1` accountsChecked:4)也是红色「有异常」,`还没核对过`(`solvency`/`ledger` 为 null 的三个存量租户)显示灰色占位 |

## 4. 金额原语(#16 一半 · #17②):平台侧差额换成美元,负号在 `$` 外

- 需要关注」提示栏:`🔴1个账户的余额与分录对不上(差额绝对值合计 $9.99)`(此前是 `999 最小单位`);同一段文案会话之前在 `test/ledgerAudit.test.ts` 里已按 `formatUsdCents` 单测钉过,这里是端到端复核。
- `EXTERNAL` 净头寸 `-12345` 分:页面显示 `-$123.45`(负号在 `$` 外面),不是旧形态的 `$ -123.45`。

## 5. 对账页杂项(#17①③④⑥)

- ①「提现(按单据态)」的 `CANCELLED` 状态显示为**「已取消:1 笔 $10.00」**,不是原始枚举 `CANCELLED`。
- ③ 内部代号已消失:「EXTERNAL 余额(净头寸)」→「外部资金净头寸」;「M2 signer」→「自动出款签名器」;提示文案「signer 未配置(出款走 M1 手动回填)」→「未配置自动出款签名器(提现由运营人工打款后回填交易记录)」。
- ④ 页头「对账管理」在页面最上方,「资金对账与监控」卡片在其下方。
- ⑥ 漂移标题按真实个数:本例 `driftedAccountsTotal=1=driftDetails.length`,走未截断分支「1 个账户的缓存余额与分录求和对不上(实时查询,按差额排序)」;截断分支(`共 N 个,下面列出差额最大的 20 个`)已在单测(`test/reconciliationDisplayGuard.test.ts` 之外,行为由代码走查确认)覆盖,未在实机造出 >20 条漂移(代价过高,不值当)。

## 6. T2 遗留:错误边界自动复位(D-433)

拦截 `/api/admin/reconciliation/funds` 的下一次响应,把 `driftDetails[0].accountId` 改成 `null`(触发「账户」列 `render: (v) => v.slice(0,10)` 抛 `TypeError`),点「刷新」:

- 立即:「账本漂移明细」单独显示「这一块加载失败 / Cannot read properties of null (reading 'slice')」,同一张卡片其余部分(净头寸、负债、账本自洽、扫链心跳、签名器状态)与页面其余区块不受影响。
- **约 30 秒后,不刷新页面,这一块自己恢复正常**(漂移明细表重新显示,账户/金额与刷新前一致)—— 这正是 D-433 要补的行为:此前接住错误后没有任何东西会让它恢复,只能手动刷新整页。

## 7. 控制台与布局

- `read_console_messages onlyErrors`:两页都只有已登记接受的 `[antd: Input] addonBefore is deprecated`(`.claude/rules/admin-design.md` 登记表),零意外报错。
- 1440 宽度下量得:对账页漂移明细表 `scroll.x` 仍是 950(`COL.shortId*2+COL.tag*2+COL.money*3`,本单未改这几列),容器拉伸到 1070px;平台偿付页表格列宽声明合计 960(180+130×4+110+150),同样按比例拉伸,`clientWidth` 1132px。**本单没有改动这两张表的列宽定义**,数值与改动前一致。
- 行高:平台偿付页数据行实测 57.8px。

## 8. 收尾

- `node scripts/withTestEnv.mjs -- npx tsx scripts/adminLiveFixture.ts down --prefix t17ax-` → 回查残留全 0(`operators/roles/sessions/tenants/rateWindows/notificationReads`)。
- `SystemState` 没有 `tenantId` 列,不在夹具脚本的通用残留扫描范围内 —— 手动删除了本次写入的 `ledger-audit:<tenantId>` 与 `solvency:<tenantId>` 两行(键里带着已被清理的夹具租户 id,回查 `count` 为 0)。
- 开发服务器进程已停,3217 端口已释放;临时脚本 `t17-stage.ts` 已删除,未提交。
- 证伪日志(两条展示守卫,各自末行 `EXIT=1`,已用字节级 `cp` 备份/恢复,恢复命令不含 `git`):
  - `falsify-1-snapshotAt-reverted.log`(守卫①:把「截至」改回裸 `T.time(...)`,点名 `ReconciliationClient.tsx:163`)
  - `falsify-2-audittristate-reverted.log`(守卫②:平台偿付页「账本自洽」改回手写三元表达式,点名 `SolvencyOverviewClient.tsx` 找不到 `auditTriState(`/`<AuditTag`)
