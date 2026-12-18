# T13a 实机:平台偿付页 + 租户旧对账页(只验不出错、核不了不绿、金额按美元)

**环境**:工作区 `wt-t13a`,`PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p 3175`(起前、关后都 `rm -rf .next`),库 `betting_test`。
**夹具**:`scripts/adminLiveFixture.ts up` 建五个前缀租户 `tqa- … tqe-`(各一名租户超管;`tqa-` 另建平台超管 P),
`.tmp-t13a/live-seed.ts up` 在里面造数(每家玩家 $100、待领返佣 $12、返水 $3;`tqb` 真实法币入账 $300;`tqc` 国库 USDT 挂一张未关冻结单),
再**真实跑一轮** `runSolvencyCheck(桩, …, { onlyTenantIds: 五个租户 })` 写快照(桩按(链, 地址, 合约)返回;`tqe` 的 Arbitrum Sepolia 整条抛错)。
**看页面**:本机无头 Chrome + CDP(`.tmp-t13a/cdp-live.mjs`,`Network.setCookie` 注入会话,等表格出行后取 DOM 文字 / 标签 class / console 与 4xx),截图在 `.tmp-t13a/shots/`(不入库)。
**HTTP 层**:`live-http-check.log`(22 条,`EXIT=0`)。

## 平台偿付页 `/platform/solvency`(平台超管)

| 租户 | 标签(颜色) | 链上可见资产 | 欠玩家 |
|---|---|---|---|
| tqa(覆盖) | 资产覆盖负债(green) | $500.00 | $115.00 |
| tqb(有法币入账) | 核不了 · 有法币入账(blue) | $10.00 | $415.00 |
| tqc(资不抵债,含冻结) | 资不抵债(red) | $0.00 | $115.00 |
| tqd(没有已知地址) | 核不了 · 没有已知地址(default 灰) | — | $115.00 |
| tqe(部分链没查到) | 核不了 · 部分链没查到(orange) | ≥ $10.00 | $115.00 |

- 「核不了」三种一个都不是绿色;顶部「需要处理」列出 tqc 的资不抵债原文(金额全部按 `$x.xx`,含「另有冻结资产 $10.00 已从可用资产中扣除」)。
- **旧快照兼容(真实存量)**:共享库里别的会话留下的 7 行旧快照(`level: skipped`、无 `unverifiedReason` 字段,只读数过)在页上显示为「核不了 · 没有已知地址」(灰),页面不报错。
- console:1 条 `Failed to load resource: 404`,来源经网络面查实是 `/favicon.ico`(dev 实例无站点图标,与本单无关);无其他报错。

## 租户旧对账页 `/admin/reconciliation`(各租户超管)

| 租户 | 「链上可见资产」 | 颜色 | 「需要关注」 | console |
|---|---|---|---|---|
| tqa | $500.00 | 绿(`rgb(82,196,26)`,仅 ok) | 无 | 0 |
| tqb | $10.00 | 无色(不绿) | 「核不了 · 有法币入账:… 累计净入金 $300.00 …」原文 | 0 |
| tqc | $0.00 | 红 | 「🔴 资不抵债:… 缺口 $115.00(另有冻结资产 $10.00 …)」 | 0 |
| tqd | 未配地址 | 无色 | 「偿付能力核对当前不生效 —— 核不了 · 没有已知地址 …」 | 0 |
| tqe | ≥ $10.00 | 无色 | 无(部分链没查到在资产格下方说明,照旧) | 0 |

- 「欠玩家(负债)」卡已是新口径:tqa $115.00 = 玩家 $100 + 待领返佣 $12 + 待领返水 $3;tqb $415.00(法币入账后玩家余额 $400)。
- 分项的完整展示(待领返佣 / 返水 / 冻结 / 净入金单独成格)不在本卡(T13b / T28)。

## 谁看得到(`live-http-check.log`)

未登录打两个接口 → 401 / 401;租户超管打平台偿付接口 → 403;平台超管打租户对账接口(tenantOnly)→ 403;
五个租户超管各自只读到本租户的级别与原因(tqb 超管读到的是自己的「有法币入账」,不是 tqa 的「覆盖」)。

## 收尾(`live-teardown.log`,`EXIT=0`)

dev 实例已停(3175 端口占用 0)、`.next` 已删;五个租户的 SystemState 键按租户 id 删后剩 0 行;
`adminLiveFixture.ts down` ×5 后 `check` ×5 残留全 0;会话 token 文件与无头 Chrome 配置目录已删。
