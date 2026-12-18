# T2 · 对账页白屏单修 · 实机验收记录(2026-09-24)

> 读者:本页只有租户后台;中心托管与自托管实例同一份代码,同一套结论适用。
> 实例:`node scripts/withTestEnv.mjs -- npx next dev -p 3200`(库址自动换成 `betting_test`,端口 3200,不占 PO 的 3000)。
> 夹具:`scripts/adminLiveFixture.ts up --prefix t02wb-`,一次性租户 `t02wb- fixture tenant`(id `cmuf05adb0000v81b2ynelug5`)。

## 1. 造漂移(在自己的夹具租户下)

- 建一个玩家 `t02wb-drift-user` + 一个 USD 钱包账户,`balance = 2033614n`(= $20,336.14)、不建任何 `Posting`(`postings_sum = 0`)。
- 真跑一次 `runLedgerAudit()`(与生产定时任务 `scheduler.ts` 的 `ledger-audit` 同一段逻辑,不是编造数字),只把**自己租户**那一行写进 `SystemState`(`ledger-audit:<tenantId>`),不碰别的租户的快照行。
- 结果:`driftedAccounts: 1`,`driftAbsMinor: "2033614"`,与 `docs/roadmap.md` 里记录的复现值(`20336.14`)同一量级、同一形态。

## 2. 有漂移的租户打开页面:不再白屏(行为判据 1)

登录 `t02wb-a@fixture.test`(租户超管,持 `recon.manage`)打开 `/admin/reconciliation`:

- 页面正常渲染,`需要关注` 提示、`账本自洽:对不上 · 差额 $20,336.14`、漂移明细表均正常显示,**无白屏**。
- 接口 `/api/admin/reconciliation/funds` 返回:
  ```json
  {"accountId":"cmuf07ws10005ifavfyu4fcfs","type":"USER","currency":"USD",
   "userId":"cmuf07et10002ptsrk8w127vf",
   "balanceUsd":"20336.14","postingsSumUsd":"0.00","diffUsd":"20336.14"}
  ```
- 页面漂移明细表三列的 DOM 文本(`read_page` 摘录):`缓存余额 = "$20,336.14"`、`分录求和 = "$0.00"`、`差额 = "$20,336.14"` —— **与接口的美元串完全相等**(同一个数,不是四舍五入近似)。
- 控制台(`read_console_messages onlyErrors`):只有已登记接受的 `antd: Input addonBefore is deprecated` 一条(`.claude/rules/admin-design.md` 的登记表),**没有 `SyntaxError` / `Cannot convert … to a BigInt`**,零意外报错。

## 3. 无漂移页面与列宽 / scroll.x:未改(合入清单判据)

- 默认宽度下量得:漂移明细表 `scroll.x` 实测 **950px**,与公式 `COL.shortId*2 + COL.tag*2 + COL.money*3`(160×2+120×2+130×3=950)完全一致 —— 与改动前的写法逐字节相同,本单**没有改任何列宽或 `scroll.x` 常量**。
- 1440 宽度下(`resize_window` 1440×900)重量:表格整体按比例拉伸到 **1070px**(容器变宽后的正常拉伸行为,`.claude/rules/admin-design.md` 已记录的既有行为),各列声明宽度(`160/120/120/160/130/130/130`)属性值不变,行高未变,控制台同样零意外报错。
- 上半块(资金对账与监控)与下半块(导入结算文件、对账批次)的既有内容与本单改动前一致(截图见下,未改动过的区块渲染正常)。

## 4. 上半块三态(行为判据 3)

| 态 | 触发方式 | 结果 |
|---|---|---|
| 加载中 | 首次进入 | `<Card loading>` 骨架屏,不再是此前的"整块消失"(`if (!d) return null`) |
| 无权限 | 操作员 C(角色权限被收回 `recon.manage`)点「刷新」触发接口 403 | 卡片内显示「没有权限查看这一块 / 无权限」,**不是空白**;其余页面(对账管理、导入结算文件、对账批次)正常 |
| 失败 | 浏览器内拦截 `fetch('/api/admin/reconciliation/funds')` 令其 reject(模拟断网) | 卡片显示「加载失败 / 网络错误,稍后自动重试」+「重试」按钮;其余块不受影响 |
| 恢复 | 拦截解除后点「重试」(与 30 秒轮询同一条 `load()`) | 立即恢复正常显示(漂移明细、统计等全部回来) |

「无权限」这一态的说明:`pageGuard('recon.manage')` 拦在页面服务端渲染那一层,操作员一开始就没有权限时会被整页拦下(与本单代码无关,是既有行为)。本单三态钉的是**打开时有权限、之后被收权限**这一条真实场景(角色被改、或 session 权限中途变化)——用一个持 `recon.manage` 的新角色登录成功后,把角色权限收回,再点刷新,复现的正是接口 403、客户端要处理这一刻的行为。

## 5. 错误边界:单块抛错不带走整页(行为判据 4,证伪②的实机版)

浏览器内拦截接口响应,把 `driftDetails[0].accountId` 改成 `null`(触发「账户」列 `render: (v) => v.slice(0,10)` 抛 `TypeError: Cannot read properties of null (reading 'slice')`),点「刷新」触发重渲染:

- 结果:**只有**「账本漂移明细」那一块显示 —— `「账本漂移明细」这一块加载失败` / `Cannot read properties of null (reading 'slice')`;
- 同一张「资金对账与监控」卡片里,EXTERNAL 余额、欠玩家负债、账本自洽、扫链心跳、M2 signer、充值/提现统计、各链扫描状态**全部正常显示,未被带走**;
- 页面下半部分(对账管理 / 导入结算文件 / 对账批次)**正常显示,整页不白**。

这与自动化证伪②(`docs/campaigns/2026-09-02-对账优化/verify/t02/falsify-2-error-boundary-removed.log`,去掉错误边界后同一条结构断言转红)互相印证:结构守卫证明"包裹关系还在",这里的实机操作证明"包裹关系真的接住了异常"。

## 6. 收尾(实机部分)

- 停开发服务器进程,`down` 夹具并回查残留为 0(见下方「建库/删库回查」)。
- 视口已用 `resize_window preset:"desktop"` 还原。
