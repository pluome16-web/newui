# X3 · 接口层回归补跑 · 结果

原始日志在同目录(`.log` 不入库)。

HTTP 层共 47 步:绿 47,红 0。跑于 2026-12-25(UTC),构建对应基线 `ce4b32e`,测试库 `betting_test`,实例端口 3101。

## 怎么跑的

- 临时脚本读 `scripts/test-rewards.mjs` 原文,只去掉进程内步骤、并把「遇红就停」改成「记下继续」;步骤清单、实例环境变量、测试库地址、加密密钥补齐都是原文那一份。没有改聚合器。
- 步骤齐不齐另查一遍:用语法树读 `httpSteps`,与运行日志里的步骤名比集合 —— 47 对 47,没有缺的,没有多的。

## 改了什么

| 脚本 | 原来 | 现在 |
|---|---|---|
| `e2e-approval-wiring-http.ts` | 手写周期键 `2026-W19`,产品认不出,拒发 | `previousPeriodTz` 按夹具租户时区算上一周 |
| `e2e-v2-me-columns.ts`(同类) | 返现两期的键是 `x16-p1-…` / `x16-p2-…` | 同一个函数算上一周与再上一周 |

第二处原来是绿的:它直调发放函数,那条路不解析周期键。断言一条没放宽。VIP 礼金的周期键是另一族(产品不反解),没动。

## 证据

| 项 | 结果 |
|---|---|
| 改之前单跑「审批闸接线行为用例」 | 红,与聚合器那次同一句「周期(2026-W19)无法识别」 |
| 改之后连跑两遍 | 两遍都绿(10 个动作 + 2 个放松来源 × 三态) |
| 证伪:`applicationWindowRefusal` 恒拒 | 红在 `[promo.applicationApprove\|闸开]`;换回原构建复跑绿 |
| `e2e-v2-me-columns.ts` 单跑 | 绿(21 组断言),夹具残留 0 |
| 三绿 | `# tests` 10366(没有新增),fail 0,todo 15,skipped 2;typecheck、docs:check 过 |

证伪没有重新构建:复制一份构建产物,在副本里让编译后的那个函数第一行就返回拒绝,用 `NEXT_DIST_DIR` 指向副本起实例。`src/` 与原构建都没动。

## 逐步结果

| # | 步骤 | 脚本 | 结果 | 用时 |
|---|---|---|---|---|
| 1 | 后台营销活动 HTTP E2E | `e2e-admin-promo-rules.ts` | 绿 | 4.3s |
| 2 | 后台营销预算 HTTP E2E | `e2e-admin-reward-budgets.ts` | 绿 | 2.4s |
| 3 | 供应商关闭语义 HTTP E2E | `e2e-provider-integration.ts` | 绿 | 20.2s |
| 4 | 后台调整余额 HTTP E2E | `e2e-admin-adjust.ts` | 绿 | 3.6s |
| 5 | 资金类审计同事务 HTTP E2E | `e2e-audit-same-tx-http.ts` | 绿 | 5.1s |
| 6 | 原因必填 HTTP E2E(标记打款失败 / 撤销奖金;已下线的整期冲正须被拒) | `e2e-reason-required-http.ts` | 绿 | 2.2s |
| 7 | 人工入账统一入口 HTTP E2E | `e2e-manual-deposit-http.ts` | 绿 | 18.5s |
| 8 | 操作员账号安全 HTTP E2E | `e2e-operator-security-http.ts` | 绿 | 8.0s |
| 9 | 审批闸接线行为用例 HTTP E2E | `e2e-approval-wiring-http.ts` | 绿 | 21.6s |
| 10 | 审批语义行为用例 HTTP E2E | `e2e-approval-semantics-http.ts` | 绿 | 35.7s |
| 11 | 六合彩封盘后作废权限边界 HTTP E2E | `e2e-lottery-void-approval-http.ts` | 绿 | 2.7s |
| 12 | 放松管控判定 HTTP E2E | `e2e-control-weakening-http.ts` | 绿 | 2.4s |
| 13 | 拆单配置面 HTTP E2E | `e2e-split-withdrawal-http.ts` | 绿 | 2.3s |
| 14 | 放松管控审批接线 HTTP E2E | `e2e-control-relax-http.ts` | 绿 | 8.2s |
| 15 | 六合彩与托管并入放松管控 HTTP E2E | `e2e-lottery-custody-relax-http.ts` | 绿 | 11.8s |
| 16 | 熔断记录放行重跑接口 HTTP E2E | `e2e-crypto-recon-circuit.ts` | 绿 | 5.6s |
| 17 | 法币费率核对与合同费率配置 HTTP E2E | `e2e-fiat-recon-d21.ts` | 绿 | 54.4s |
| 18 | 商户出金登记 HTTP E2E | `e2e-fiat-merchant-withdrawal.ts` | 绿 | 20.7s |
| 19 | 六合彩期次赔率 HTTP E2E | `e2e-lottery-http.ts` | 绿 | 3.3s |
| 20 | 六合彩历史开奖导入 HTTP E2E | `e2e-lottery-history.ts` | 绿 | 7.4s |
| 21 | 六合彩期次列表 HTTP E2E | `e2e-lottery-draw-list.ts` | 绿 | 6.9s |
| 22 | 三张列表服务端分页 HTTP E2E | `e2e-admin-list-paging.ts` | 绿 | 2.9s |
| 23 | 后台奖金逐笔记录排除现金返现占位行 HTTP E2E | `e2e-admin-bonus-list-placeholder.ts` | 绿 | 6.2s |
| 24 | 六合彩玩法规则 HTTP E2E | `e2e-lottery-rules.ts` | 绿 | 4.0s |
| 25 | 模拟法币通道生产闸 HTTP E2E | `e2e-mock-fiat-http.ts` | 绿 | 2.2s |
| 26 | /v2 租户开关路由守卫 HTTP E2E | `e2e-v2-switch.ts` | 绿 | 2.7s |
| 27 | 行为埋点 /api/track HTTP E2E | `e2e-track.ts` | 绿 | 2.8s |
| 28 | 获客来源采集 HTTP E2E | `e2e-acquisition.ts` | 绿 | 5.3s |
| 29 | 客户评级 L1–L4 端到端 | `e2e-user-scoring.ts` | 绿 | 6.1s |
| 30 | 差错台批量 / 驳回原因 HTTP E2E | `e2e-recon-exceptions-http.ts` | 绿 | 5.3s |
| 31 | 不明来款认领与挂账 HTTP E2E | `e2e-recon-unidentified-inflow.ts` | 绿 | 13.0s |
| 32 | 资金追踪只读页 HTTP E2E | `e2e-recon-trace.ts` | 绿 | 6.1s |
| 33 | 余额调节页 HTTP E2E | `e2e-recon-close-page.ts` | 绿 | 4.0s |
| 34 | 对账总览 HTTP E2E | `e2e-recon-overview.ts` | 绿 | 7.3s |
| 35 | 客服代建单 HTTP E2E | `e2e-recon-support-claim.ts` | 绿 | 20.5s |
| 36 | 资金监控页 HTTP E2E | `e2e-recon-monitor.ts` | 绿 | 7.3s |
| 37 | 偿付发信 E2E | `e2e-solvency-notify.ts` | 绿 | 6.5s |
| 38 | 资金安全页 HTTP E2E | `e2e-recon-safety-page.ts` | 绿 | 6.1s |
| 39 | 法币渠道对账页 HTTP E2E | `e2e-fiat-recon-page.ts` | 绿 | 3.0s |
| 40 | 法币渠道对账三个只读页签 HTTP E2E | `e2e-fiat-recon-tabs.ts` | 绿 | 31.2s |
| 41 | 加密渠道对账四个页签 HTTP E2E | `e2e-crypto-recon-tabs.ts` | 绿 | 4.6s |
| 42 | 对账历史回补接口 HTTP E2E | `e2e-recon-backfill.ts` | 绿 | 2.5s |
| 43 | 加密渠道对账取数范围与地址明细 HTTP E2E | `e2e-crypto-recon-scanplan.ts` | 绿 | 21.9s |
| 44 | 法币渠道对账日汇总页签 HTTP E2E | `e2e-fiat-recon-daily.ts` | 绿 | 6.2s |
| 45 | 归集验真失败差错处置 HTTP E2E | `e2e-sweep-exception.ts` | 绿 | 3.7s |
| 46 | 资金托管·第三方 key 接口(TronScan / Etherscan)HTTP E2E | `e2e-chain-evidence-thirdparty-http.ts` | 绿 | 2.2s |
| 47 | 内部入口 HTTP E2E | `e2e-internal-endpoints.ts` | 绿 | 3.1s |
