# T8c 实机验收 · 差错台抽屉里看得到「T+7 复核发现」

日期:2026-09-28。本卡不改页面,只核:复核轮新建的单,运营在差错台详情抽屉的快照区**看得到**「T+7 复核发现」字样。

## 做法

- 服务:`rm -rf .next` → `PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p 3187`(指向 `betting_test`)。
- 访问域名用 `t8c-live.localhost:3187`,**不用 `localhost`** —— cookie 按主机名不分端口,往 `localhost` 注入后台会话 cookie 会覆盖同一浏览器里别的会话在 `localhost:3000` 等端口上的后台登录。
- 夹具(一次性脚本,只建在自己新建的租户 `e2e-t8c-live-*` 里):真实入口 `creditCryptoTransfer` 入账一笔 5 USDT 的 Nile 充值 → 经差错台真实建单函数 `openOrRecur` 开一张 `reorg` 单,去重键 / 我方快照 / 对方快照 / 操作人与 E2E ③ 真实路径(`runCryptoRecheckRound` RECHECK_T7)产出的**逐字段相同**(对照 `e2e-recheck-run2.log` 第 30 行);再建一个只有 `recon.manage` 权限的后台操作员与会话,cookie 注入浏览器。
  - 这张单**不是**跑复核轮造出来的(真实路径要起 TronGrid 桩,已由 E2E ③ 覆盖);实机核的是渲染层:这份快照在抽屉里长什么样。
- 视口 1440 × 900,打开 `/admin/reconciliation/exceptions` → 点该行「查看」打开详情抽屉。

## 看到的(抽屉文本原样节选)

```
差错单 · cmuk2e7750…
严重
待处理
维度	D01	细类	重组撤销
…
对方(theirsSnapshot)
detail	T+7 复核:链上已查不到这笔充值(重组撤销或回执失败),钱已入账
detectedBy	RECHECK_T7
pointQuery	not_found
detectedByLabel	T+7 复核发现
```

「T+7 复核发现」在快照区可见;细类显示为「重组撤销」,严重度「严重」。零 console 报错(`read_console_messages onlyErrors` 为空)。

## 量测(1440px,DOM 量测)

快照区是 **antd `Descriptions`**(`<table>` 两列:键 `th` / 值 `td`),**不是 antd `Table`** —— 所以没有 `scroll.x` 这个配置项,抽屉里也没有任何 `.ant-table`(`antTableInDrawer: false`)。如实量了能量的:

| 量 | 值 |
|---|---|
| 抽屉宽 | 780px;抽屉 body `scrollWidth / clientWidth` = 770 / 770(无横向滚动) |
| 对方快照表列宽 | 键列 135px · 值列 220px |
| 对方快照表 `scrollWidth / clientWidth` | 355 / 355(无横向溢出);外层 Descriptions 357 / 357 |
| 行高 | `detail` 57px(值 60 字折成两行)· `detectedBy` 37 · `pointQuery` 37 · `detectedByLabel` 37 |

## 收尾

- dev 服务 `pkill` 掉、`rm -rf .next`;dev 服务自动生成的 `next-env.d.ts`(开跑前工作树里没有,gitignore)已删;`tsconfig.json` 与开跑前 `cmp` 一致(未被 next 改写)。
- 夹具租户用 `purgeTenants` 删除,删后 `countTenantRows` 回查:残留表 0 张 · 租户 0 个(`live-cleanup-recheck.log`,EXIT=0)。第一次删除时出现过一条 `ReconExceptionNote_exceptionId_fkey` 外键报错,是清理器按表顺序逐轮删、下一轮自然消掉的(与 E2E 收尾同一现象),回查为 0。
- 浏览器:视口复位为 desktop,自己开的标签页已关。窗格里另有一个开跑前就存在的 `localhost:3187` 标签页(不是本会话开的),没有动它。
