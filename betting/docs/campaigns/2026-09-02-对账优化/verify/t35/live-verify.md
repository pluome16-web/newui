# T35 归集处置改走差错服务 · 实机验收记录

> 2026-09-25 补证据轮。以下只写这一轮亲眼看到、亲手量到的数字;记不清的数值都重新打开页面量了一遍,没有凭印象补写。
> 环境:`node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p 3101`(库指向 `betting_test`,`PLATFORM_ADMIN_HOST` 置空),起前 / 关后均 `rm -rf .next`,全程未跑 `build`。
> 夹具:`scripts/adminLiveFixture.ts up --prefix t35b`(租户 `t35b fixture tenant`,操作员 A=`t35ba@fixture.test`(仅 `recon.manage`)、B=`t35bb@fixture.test`(`recon.manage`+`approvals.review`)),配合临时脚本(验收完已删除,未提交)给该租户种了两行 `SweepRecord` MISMATCH:一行「链上没有这笔交易」(theirs_missing / CRITICAL)、一行「金额不符,链上 500000 回报 1000000」(amount_diff / NORMAL)。

## 读者一句

这份记录给要核实「归集处置改走差错服务」这个功能是否真的在浏览器里工作的人看 ——
不是看代码逻辑对不对(那是 E2E 的事),是看运营点开这个页面时,看到的字、点的按钮、
弹出的窗口是不是任务卡里说的那样。

## 路径一:一般单(金额不符)直接关闭

1. 用操作员 A(仅 `recon.manage`,无审批权限)登录,打开 `/admin/sweep`。
2. 「验真失败(未处置)」显示 **2 笔**,两行都带「差错单 cmuh2si0…/cmuh2si1…」链接,点得到差错台。
3. 点金额不符那一行的「处置」→ 弹出 Modal「处置验真失败」,标题下方原样带出 `tx` 与失败原因
   (「金额不符:链上 500000,回报 1000000(最小单位)」);说明区提示语准确区分了「链上核不到」
   要走复核、「金额不符」按一般处理可直接关闭。
4. 处置原因下拉选「确认不追回」,说明填一句人话理由,点提交。
5. **结果**:无需第二人介入,提交后该行立刻从列表消失,「验真失败(未处置)」计数从 2 变为 **1**。
6. 落库核对(直接查 `betting_test`):对应 `ReconException` 状态 `CLOSED`,`SweepRecord.acknowledgedAt`
   已写入具体时间戳,`ReconExceptionNote` 只有一条「关闭:确认不追回 — <我填的理由>」,没有重复写入。

## 路径二:严重单(链上核不到)转复核

1. 仍是操作员 A,点「链上没有这笔交易」那一行的「处置」→ Modal 同样先带出失败原因原文。
2. 处置原因选「已转技术处理」(该行 `diffMinor` 为空,「确认不追回」在这类单子上不适用,
   这条已经在服务层 E2E 里验过;实机这里选的是页面上三个选项里语义最贴的一个),填理由提交。
3. **结果**:提交后该行状态标成「已提交复核」(黄色标签),「验真失败(未处置)」计数**仍是 1**(严重单在批准前不算处置完)。
4. 落库核对:`ReconException` 状态 `PENDING_REVIEW`,`reviewApprovalId` 已写,`SweepRecord.acknowledgedAt` 仍为空。
5. 切到操作员 B(带 `approvals.review`)的会话(浏览器里直接换 cookie,不重新登录),打开「审批管理 → 审批待办」,
   看到一条「差错单复核关闭」待办,内容原样带出维度 D03、细类 `theirs_missing`、差额与我填的原因。
   点「批准」→ 二次确认弹窗「确认批准?达到所需人数后会立即执行。」→ 确认。
6. **批准后回到 `/admin/sweep`**:「验真失败(未处置)」计数从 1 变为 **0**。落库核对:该 `ReconException`
   状态变 `CLOSED`,`SweepRecord.acknowledgedAt` 这时候才写入(与「批准后才真正生效」的断言一致)。

## 计数变化(汇总)

| 时点 | 验真失败(未处置) |
|---|---|
| 两行种入后 | 2 笔 |
| 一般单直接关闭后 | 1 笔 |
| 严重单批准后 | **0 笔** |

## 控制台报错

`/admin/sweep` 页面整个验收过程中,`console.error` 级别只出现两条,且是同一条反复出现的两种:
- `Warning: Instance created by `useForm` is not connected to any Form element.` —— 与 T35 无关的老噪音,
  已在前一轮确认 `/admin/users` 等完全没碰过的页面同样报这条(全站约 19 个用 `Form.useForm()`
  顶层 + `Modal destroyOnHidden` 这个写法的组件共有的问题)。
- `Warning: [antd: message] Static function can not consume context like dynamic theme.` —— 本轮新留意到,
  一并查了一下:`grep -rl "message\.\(success\|error\|warning\|info\)(" src/app/admin` 命中 **63 个文件**,
  `SweepClient.tsx` 用的是全站 63 个组件共用的同一种旧写法(静态调用 `message.xxx()`,不是 `App` 组件的
  context 版本),不是 T35 新写的代码引入的新问题。
两条都是**全站基线噪音**,不是这次改动引入的新报错;本轮验收过程零新增报错。

## 归集页表格:列宽 / 横滚 / 行高

**T35 没有给归集页任何表格加列**(`git diff fadc46e6~1 fadc46e6 -- src/app/admin/sweep/SweepClient.tsx`
里搜 `columns`/`dataIndex`/`width` 的新增行为空,「关联差错单号」显示在 MISMATCH 卡片列表里,不是表格列)。
按要求量了一次「历次归集记录」表当前的实测数字(浏览器视口 800px 宽,`betting_test` 夹具里这张表当时有 1 条真实批次记录):

- 列宽(px):时间 170 · 链 120 · 笔数 90 · 归集金额 130 · 验真 180 · 批次 120 · 操作 110
- 表头行高:45px;数据行高:66px
- 横向滚动:`.ant-table-content` 的 `scrollWidth=920` > `clientWidth=716`,该视口下确有横滚;
  源码里 `scroll={{ x: ... }}` 的四处计算式(第 341/420/459/503 行)在这次改动前后逐字节未变。

## 中心托管 / 自托管 各一句

- **中心托管**:这次改动全在应用层(服务函数 + 一个 API 路由 + 一个 Modal),不涉及任何托管形态特有的
  配置或进程,Fly 上跑的中心实例升级后行为与本轮验收一致,不需要额外动作。
- **自托管**:同样是纯应用层改动,租户自己起的实例升级到这个版本后立刻生效,不依赖信号器/扫链进程
  (`bs-signer`/`bs-watch`)做任何配合,不需要自托管运维额外操作。

## 夹具删除后回查

```
node scripts/withTestEnv.mjs -- npx tsx scripts/adminLiveFixture.ts down  --prefix t35b
清理后残留 {"operators":0,"roles":0,"sessions":0,"tenants":0,"rateWindows":0,"notificationReads":0}

node scripts/withTestEnv.mjs -- npx tsx scripts/adminLiveFixture.ts check --prefix t35b
残留回查 {"operators":0,"roles":0,"sessions":0,"tenants":0,"rateWindows":0,"notificationReads":0}
EXIT=0
```

两次回查(`down` 自带的一次 + 单独再跑一遍 `check`)都是全零,退出码 0。种数据与查库用的两个临时脚本
(`scripts/tmpLiveSeedT35b.ts`、`scripts/tmpLiveCheckT35b.ts`)以及 `scratchpad/t35live-*` 两个文件已在
验收结束后删除,没有提交。
