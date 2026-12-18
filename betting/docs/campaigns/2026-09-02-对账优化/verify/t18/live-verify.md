# T18 第①段 · 对账总览实机验收(2026-09-29)

## 环境
- 工作区 `wt-t18`(分支 `campaign/recon-t18`,派单提交 `79f93e91`),`next dev -p 3186`,起前 / 关后都 `rm -rf .next`;库 = `betting_test`(经 `scripts/withTestEnv.mjs`)。
- 起 dev 前指向本机死端口 `http://127.0.0.1:9` 的变量(值不打印,L-212):`RPC_URL_ETH` `RPC_URL_ARB` `RPC_URL_ARBSEPOLIA` `RPC_URL_TRON` `RPC_URL_NILE` · `ALCHEMY_URL_*` · `INFURA_URL_*` · `TRONGRID_URL_*` · `TRONGRID_URL` · `TRONSCAN_API_BASE` `TRONSCAN_API_BASE_NILE` · `ETHERSCAN_API_BASE` · `CENTER_URL` · `OPS_ALERT_WEBHOOK` · `LLM_BASE_URL_CLAUDE` `LLM_BASE_URL_OPENAI` `LLM_BASE_URL_OPENROUTER`。置空:`TRONGRID_API_KEY` `TRONSCAN_API_KEY` `ETHERSCAN_API_KEY` `PLATFORM_ADMIN_HOST`(TRON 节点变量刻意不置空而指向死端口 —— 置空会回退公开地址)。
- 夹具:E2E 同款的停住版(自建租户 A / B / p4,窗口日 2031-05-01..03),进程内先 import 再删平台第三方 key、装非本地请求拦截;收尾「结论 / 熔断 / 调节表 / 差错单按租户回查为 0」,末行 `EXIT=0`。独立回查:`e2e-t18-*` 租户 0 · 2031 年窗口的 `ReconRun` 0 · 调节表 0。
- 量测:本机 Chrome `--headless=new` + CDP;管理员会话 token 只写进被忽略的临时文件,经 `Network.setCookie` 注入,未打印。页面 `/admin/reconciliation?from=2031-04-04&to=2031-05-03`(30 天)。

## 量测(最终版)

| 视口 | 页面横滚 | 日历可视宽 | 日历表宽 = scroll.x | 日列宽 | 表头高 | 行高(去重) | 行数 | 控制台 |
|---|---|---|---|---|---|---|---|---|
| 1350 | 无(文档宽 1340) | 1058 | 2160 = 240 + 30×64 | 64 | 45 | 47 | 12 | 仅 favicon 404(首次加载,与本页无关) |
| 1440 | 无(1430) | 1148 | 2160 | 64 | 45 | 47 | 12 | 0 |
| 1920 | 无(1910) | 1628 | 2160 | 64 | 45 | 47 | 12 | 0 |

12 行 = 10 个进日历的维度 + D01 展开后的 2 条链(TRON / NILE)。日历横滚挂在表内,页面本身不横滚。

## 实机当场发现并修掉的(第一版量出来的)
1. **日列宽 56 时表头折行**:「04-04」这类字形宽的日期折成两行,表头高 66 → 日列档 `COL.calDay` 改 64,表头单行 45。
2. **行高不齐 48 / 46**:有色标的格(antd Tag)与留空格(span)高度不同 → 每格包进同一个定高 22 的居中框,有没有色标都一样高,行高统一 47。
3. **D07 卡片日期误导**:第一版写区间内最近一天,旁边是红色「有金额不符」,会被读成那天有金额不符 → 改写最近一个有金额不符的那天(E2E ② 加一条断言钉住)。

## 各块结论(1440 截图 + DOM 读取)
- 页头「对账总览」+「刷新」;侧栏「对账 → 对账总览」选中;旧页三条跳转提示已无。
- 待办:我的差错 2 · 待认领 2 · 待复核 1 · 超期 1(与夹具一致);「卡在半路的钱去资金监控看」只给链接。
- 维度卡片:D01 不一致(TRON 一致 / NILE 不一致)· D02 降级(连续 2 轮核不了)· D03 已熔断 · D04 区间内没跑过(TRON 一致、NILE 没跑 → 整卡不绿)· D05 / D06 / D21 区间内没跑过(mock-fiat-bank「未接入对账」)· D07 有金额不符(sgpay 2031-05-01)· D22 / D23 平 · D08 按批次核对。**只有「一致 / 平」是绿**。
- 日历:D01 · 05-01 不一致、05-02 部分没跑、05-03 留空;D03 熔断格;D04 部分没跑;D07 整行有灰格(读时汇总,每天都有值)、05-01 红;没跑的日子留空。
- 充提按状态三栏正常渲染(待支付 1 笔 · 已加值 1 笔;提现两栏为空写「—」)。

## 链接落地(1440,每个都开一次)
| 链接 | HTTP | 选中菜单 | 控制台 |
|---|---|---|---|
| /admin/reconciliation/monitor | 200 | 资金监控 | 0 |
| /admin/reconciliation/exceptions | 200 | 差错台 | 0 |
| /admin/reconciliation/crypto?tab=deposit / withdrawal / sweep / balance | 200 ×4 | 加密渠道对账 | 0 |
| /admin/reconciliation/fiat?tab=recheck / balance / daily / fee | 200 ×4 | 法币渠道对账 | 0 |
| /admin/reconciliation/close | 200 | 余额调节 | 0 |
| /admin/reconciliation/fiat?tab=statement | 200 | 法币渠道对账 | 1(antd `addonBefore` 弃用告警,已在 ACCEPTED 登记表里,非本卡引入) |

## 收尾
- 夹具已删净并回查为 0(见上);3186 已停,端口无监听;`.next` 已删。

# T18 第②段 · 金额指标与数据源块实机验收(2026-09-29)

## 环境
- 工作区 `wt-t18b`(分支 `campaign/recon-t18b`,派单提交 `fb7da3ef`),`next dev -p 3192`(改后)/ `-p 3193`(改前对照,代码 = `git archive fb7da3ef`,只用于 ⑫ 托管页对照),起前 / 关后都 `rm -rf .next`;库 = `betting_test`(经 `scripts/withTestEnv.mjs`)。
- 起 dev 前指向本机死端口 `http://127.0.0.1:9` 的变量(值不打印,L-212):`RPC_URL_{ETH,ARB,ARBSEPOLIA,TRON,NILE}` · `ALCHEMY_URL_*` · `INFURA_URL_*` · `TRONGRID_URL_{ETH,ARB,ARBSEPOLIA,TRON,NILE}` · `TRONGRID_URL` · `TRONSCAN_API_BASE` `TRONSCAN_API_BASE_NILE` · `ETHERSCAN_API_BASE` · `CENTER_URL` · `OPS_ALERT_WEBHOOK` · `LLM_BASE_URL_CLAUDE` `LLM_BASE_URL_OPENAI` `LLM_BASE_URL_OPENROUTER`。置空:`TRONGRID_API_KEY` `TRONSCAN_API_KEY` `ETHERSCAN_API_KEY` `ELITEHUBZ_API_KEY` `KYC_API_KEY` `CRYPTOGAME_SECRET_KEY` `PP_SECRET_KEY` `AWS_ACCESS_KEY_ID` `AWS_SECRET_ACCESS_KEY` `PLATFORM_ADMIN_HOST`(TRON 节点变量刻意不置空而指向死端口)。
- 夹具:停住版一个 `e2e-t18-live-*` 租户(UTC+8,已开启 NILE / ARBITRUM;30 天窗口的 D01 / D02 结论含漏跑日;4 张未关闭单[+$1,234.56 · −$500.00 · 金额未知 · +$9.99];20 张区间内关闭 / 自愈的单;一行法币调节表 + 一张确认不追回;四个数据源经真实 `recordSourceAttempt` 写入;本租户 TronScan key 经真实 `setTronScanApiKey` 加密存入),进程内先 import 再删平台第三方 key。收尾 `purgeTenants` + 回查:残留表 0 · `e2e-t18-*` 租户 0 · 数据源行 0。
- 量测:本机 Chrome `--headless=new` + CDP;会话 token 只写进被忽略的临时文件,经 `Network.setCookie` 注入,未打印。页面 `/admin/reconciliation?from=2031-04-04&to=2031-05-03`。

## 量测(最终版)

| 视口 | 页面横滚 | 块顺序 | 指标格高(去重) | 趋势表 可视宽 / 表头高 / 行高 | 不追回表 | 数据源表 可视宽 / 表宽 = scroll.x / 表头高 / 行高 | 表头折行 | 控制台 |
|---|---|---|---|---|---|---|---|---|
| 1350 | 无(文档宽 1340) | 待办 · 金额指标 · 维度卡片 · 对账日历 · 数据源 · 充提按状态 | 97 | 1058 / 45 / 46 | 1058 / 45 / 46 | 1058 / 1470 = 270+120+170+130+240+240+180+120 / 45 / 49 | 无 | 仅 favicon 404(首次加载,与本页无关) |
| 1440 | 无(1430) | 同上 | 97 | 1148 / 45 / 46 | 1148 / 45 / 46 | 1148 / 1470 / 45 / 49 | 无 | 0 |
| 1920 | 无(1910) | 同上 | 97 | 945 / 45 / 46(与不追回表并排) | 671 / 45 / 46 | 1628 / 1628(拉伸)/ 45 / 49 | 无 | 0 |

## 实机当场发现并修掉的(第一版量出来的)
1. **数据源名字被截掉关键半句**:名字列按 `COL_NAME`(180)时,「Tron Nile (测试网) · 同源节点 / 第三方(TronScan)」只显示到「同源…」「第三…」,两行分不出来 → 名字列改 `COL_NAME + COL.num`(270,余额调节页金额列先例),三宽都完整显示。
2. **黄灯旁边一片「—」**:「30 小时没成功过」「从没尝试过」这两种黄 / 灰,最近一次尝试不是失败,「失败原因」列是空的,运营看不出为什么黄 → 列名改「原因」,没失败时写判据给的原因(「已 30 小时没有成功过」「这个数据源从没被尝试过」,橙字);E2E ⑪ 原有断言照过。
3. **趋势表「金额未知」列一格写「0 / 1」读不出哪个是哪个** → 表头改「金额未知(增 / 关)」、列宽 `COL.money`,三宽表头单行 45。

## 各块结论(1440 截图 + DOM 读取)
- 金额指标六格:未核平 · 严重 $1,734.56(3 张未关闭,其中 1 张金额未知(不当 0))· 一般 $9.99 · 今日新增(2026-09-29)4 张 $1,744.55 · 1 张金额未知 · 今日关闭(含自愈)0 张 · 自动匹配率(按笔数)99.4%(1044 / 1050 笔一致 · D01 D02 D03 D05)· 平均处理时长(人工关闭)16.5 小时 / 16.5 小时(区间内关闭 4 / 12 张,与夹具手算一致)。
- 每日新增 / 关闭:30 天、最新在上、每页 10 行;确认不追回累计:法币 · sgpay −12.34 CNY,计入 1、折不进 0。
- 数据源五行:Arbitrum One · 同源节点 降级(已 30 小时没有成功过)· Arbitrum One · 第三方(Etherscan)未启用(从没成功过 · key 未配置 · 最近一轮 还没跑过)· Tron Nile · 同源节点 健康(额度:上一轮扫 40 / 计划 50,容量 40,截掉 10 · 每轮请求预算 300 · key 未配置(可选))· Tron Nile · 第三方(TronScan)降级(60.0%(3/5) · 原因 = 最近一次失败原文 · key 已配置(本站)· 回落同源)· sgpay · 通道余额查询 健康(key 不适用)。
- 返回体检查:不含 `tronScanApiKey` 字样、不含 key 原文。

## 链接落地
| 链接 | HTTP |
|---|---|
| /admin/reconciliation/crypto?tab=deposit(链上数据源行) | 200 |
| /admin/reconciliation/fiat?tab=balance(余额查询行) | 200 |
| /admin/reconciliation/close(确认不追回通道) | 200 |

## 收尾
- 夹具已删净并回查为 0(见上);3192 / 3193 已停,端口无监听;`.next` 与改前导出目录已删;无头 Chrome 已退出。
