# T01 · 法币充值(SGPay 代收)盘点 —— 只盘不修

> 粘进一个**新会话**的第一条消息。本单自包含,不需要别的对话上下文。

## 1. 背景

法币充值(SGPay 代收)是一个独立战役做出来的:PRD `docs/prd/2026-09-02-fiat-deposit-sgpay.md`,
任务单与联调记录在 `docs/campaigns/2026-09-02-法币充值支付/`,合入提交 `f2e2a7b`(服务端整条链 +
玩家端六态支付流 + E2E 28 组),task-05 收口于 `13e24ab`。生产验收 4 笔**待部署**(PO 已定暂不推远端)。
2026-09-01 的资金板块盘点当时把法币划在范围外、写明「下一轮盘」—— 那一轮直到今天没来。
**这条收钱链路从合入起没有任何独立的第三方看过。** 你就是那个第三方。

## 2. 范围 · 明确不做

**盘**(三端 × 六维,格式对齐 `docs/inventory/audit-2026-09-01-资金板块.md`):
- 服务端:`src/integrations/sgpay.ts` · `sgpaySign.ts` · `sgpayCallback.ts` · `sgpayPoll.ts` · `src/lib/fiatPay.ts` · `src/lib/sgpaySpec.ts`,以及它们接进的充值/账本路径
- 玩家端:六态支付流 —— `src/app/(member)/wallet/deposit/page.tsx` · `src/app/(member)/wallet/WalletClient.tsx` · `src/components/wallet/DepositForm.tsx` · `src/components/WalletModals.tsx`
- 后台:`src/app/admin/config/SgpayConfigTab.tsx`(租户配置面)· `src/app/admin/deposits/DepositsClient.tsx` + `api/admin/deposits/[id]`(订单可见/可处置)· `api/admin/fiatpay/route.ts`
- 六维:**资金正确性**(回调重放/轮询与回调竞态的幂等锚 · 金额精度 · 汇率与币种折算 · 部分支付/超付)·
  **租户隔离**(商户号/密钥/订单全部租户作用域;回调按什么找租户)· **安全**(验签口径 · 回调来源 ·
  密钥存储走 `Tenant.config` 唯一写入口)· **可观测**(回调失败/轮询降级/验签失败有没有到人)·
  **玩家可见面**(六态文案与真实状态一致;失败态有下一步)· **运营可操作面**(卡单能不能查、能不能补)
- E2E 28 组(`scripts/e2e-fiat-sgpay.ts`):**至少抽 8 组读断言**,判「断言的是效果还是调用」

**不做**:不修任何东西(每条标严重度 + 建议修法即可,修复批 PO 拍板后另派)· 法币提现/代付(路线图明确不做)·
SGPay 侧账号与生产 4 笔验收(需部署)· 不重做联调(本地收银台是模拟,联调记录已写明)。

## 3. 交付物

`docs/inventory/audit-2026-09-04-法币充值.md` —— 冻结快照。头部照资金盘点那份写「这是冻结快照不是现状」;
问题清单逐条编号、严重度(🔴 静默吃钱 / 🟠 误判看不见 / 🟡 结构隐患 / ⚪ 观感)、状态;
「查出来但没做的」一节;「这轮验证到什么程度」一节(查了什么、**没查什么**、为什么)。

## 4. 完成判据

1. 开工先做能力自检(读 / 跑只读命令 / 连 `betting_test` / 开浏览器 / 写交付物目录),写进快照开头;
2. 每条问题带**复现方式或取证命令**,不接受「读代码觉得」;
3. 六维每一维都写明「查了什么、没查什么」—— 明示不看 ≠ 看过了没问题;
4. E2E 抽读 ≥ 8 组,逐组写「断言对象」;发现「断言调用不断言效果」的单列;
5. 玩家六态**真开浏览器**看过(dev 实例,本地收银台模拟),每态一句;
6. 零代码修改、零提交;
7. 快照落盘且 `npx tsx --test test/docFacts.test.ts test/retiredMechanisms.test.ts` 绿(`audit-` 前缀已豁免,红了说明写了退役机制名或数字口径,改措辞)。

## 5. 文件触碰面

只写 `docs/inventory/audit-2026-09-04-法币充值.md`。其余全部只读。可在 `betting_test` 上跑 `e2e-fiat-sgpay.ts`。

## 6. 规矩摘要

- 并行会话:**不 commit、不 push**(本任务零提交);`git checkout/restore/stash` 是销毁性命令,一次都不用;
  工作树里有别人的未提交文件,不碰;数据库只连 `betting_test`;**不在主工作树跑 `npm run build`**。
- 资金路径看 `.claude/rules/money-and-ledger.md`、隔离看 `multi-tenant-isolation.md`,先读再判。
- 汇报:业务语言先行;数字附取数命令;每轮带自曝(没有明写没有)。

## 7. 验收方式

PO 审快照,抽两条按你给的复现方式自己跑一遍;逐条拍板后修复批另派,修复批合入后走 `docs/review-protocol.md` 关卡,
**你这份快照就是那关的考纲**。
