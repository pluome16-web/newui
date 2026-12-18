# task-03 · SGPay 服务端接入 + 租户配置面

> 战役:法币充值支付(`docs/campaigns/2026-09-02-法币充值支付/plan.md`)。
> 本单自包含,可直接粘进新执行会话。
> **规格 = 已批准的 PRD**:`docs/prd/2026-09-02-fiat-deposit-sgpay.md`(v3,PO 2026-09-02 终审通过,
> 真金 Q1–Q9 已复确认)。本单不复述 PRD,只定边界、顺序与判据;实现细节以 PRD 为准,
> **发现 PRD 与代码现实打架时不许自行改 PRD**(定稿即冻结)—— 报 PO 转指挥官裁决。

## 1. 背景

法币充值(SGPay 代收)PRD 已定稿。本任务交付服务端整条链 + 租户后台配置面:
适配器、建单分支、回调入账、兜底轮询、配置区块、后台运营面、schema 索引、单测/E2E。
玩家端(DepositForm 六态)是 task-04,不在本单。

**开工前置(第 0 步,先做)**:PRD 与法币材料现在分散两处 ——
材料在主工作树**本地** master(`fcd1a6e`/`ba2a818`),PRD 在分支
`claude/fiat-payment-material-intake-37ffc8`(提交 `4a57750`),且该分支分叉在材料之前,
**两处各缺一半**。⚠️ **PO 已明令:不合并进 master、不推远端**(2026-09-02)。做法:
1. 从本地 master 建本单的任务分支(如 `claude/fiat-sgpay-impl`)并开工作树;
2. 在**任务分支上**合入 `claude/fiat-payment-material-intake-37ffc8`
   (方向是「PRD 分支 → 任务分支」,master 本身不动;两边触碰面无交集,预期零冲突,
   有冲突停下报 PO);
3. 自检:任务工作树里 `docs/prd/2026-09-02-fiat-deposit-sgpay.md` 与
   `docs/法币充值/README.md` 都能读到,再开工;
4. 全程**不碰 master、不 push**;收尾报分支名 + 提交号,合入与推送的时机归 PO。

## 2. 范围 + 明确不做

**做**(对应 PRD §5 改动点,除玩家端三行):
- `prisma/schema.prisma`:`DepositOrder` 新增 `@@index([channel, status])`(纯新增索引);
- `src/lib/sgpaySign.ts`(纯,零 IO/零 server-only)+ `src/lib/sgpay.ts`(server-only HTTP 客户端);
- `src/lib/deposits.ts` 建单 sgpay 分支 + `creditFiatDeposit` 三处 `channel==='sgpay'` 限定扩展;
- 配置写入 `patchFiatPay` + 掩码视图 + `assertSafeOutboundUrl` + 敏感变更告警;
- 回调路由 sgpay 分支 + mock↔sgpay 双向 channel 断言 + `ipRateLimit`;
- `scheduler.ts` 轮询 cron + `DEGRADED_OF` + `crossTenantSweeps` 登记;
- 后台:custody 页「法币支付 · SGPay」配置区块 + deposits 列表列/详情/MISMATCH 筛选/EXPIRED 反查按钮;
- `deploymentConfig.ts` 登记;`/api/wallet/deposit` GET 通道清单接口(task-04 的玩家 UI 会消费,接口归本单);
- 单测 + E2E(PRD §8 打桩方案,进聚合器)+ 本单触到的文档回写(见第 4 节判据)。

**明确不做**:
- 玩家端 UI(`DepositForm` 六态、CNY 格式化展示、`usdDisplayGuard` 扩展)—— task-04;
- 真金联调 —— task-05(本单全部走 stub/betting_test);
- 动 mock 法币与结算单导入路径的行为(PRD 红线:那两条路一行不改,回归必须全绿);
- 改 PRD(冻结;歧义走裁决)。

## 3. 交付物

1. 实现代码 + 测试,提交在第 0 步建的任务分支上(**收尾时报分支名 + 提交号**;
   不合 master、不 push,时机归 PO —— 可能压着等 task-04 一起);
2. E2E 脚本 `scripts/e2e-fiat-sgpay.ts`(名字可调)且**聚合器已登记**;
3. 文档回写:`data-model.md`(经 `docs:sync`)、`flows.md` 充值链路、`integrations.md`
   (支付渠道行从「桩」改「已接 SGPay,联调待 task-05」)、`handover-deployment.md`
   (新 cron + `TRUSTED_PROXY`/`PAYMENT_WEBHOOK_SECRET` 注入 + 租户一次性配置动作)、
   `CHANGELOG.md` 一条。`product-architecture.md` 状态行等 task-05 联调过再动。

## 4. 完成判据

- [ ] `npm run typecheck` && `npm test` && `npm run docs:check` 全绿(**退出码判,不截断输出**);
- [ ] PRD §4 验收标准中除「实机三条·玩家六态」「两种形态渲染」外的**全部条目**逐条落实
      (幂等×5 / 锁牌价含 fxRate / 旧路径回归 / 验签常数时间+示例值 / fail-closed 全集 /
      启用后持续校验 / mock↔sgpay 互斥 HTTP 级 / 迟到回调顺序化等价 / 10117 不黄 /
      隔离四条 / 权限审计告警),E2E 在聚合器里真跑;
- [ ] schema 改动:`npx prisma generate` + **betting 与 betting_test 两库都 `db push`**;
- [ ] 合入清单五条(CLAUDE.md)逐条过:幂等锚 / 租户作用域 / 运营点得到 / 失败有信号 /
      新字段有消费方 —— 在收尾汇报里逐条写结论;
- [ ] **后台两页浏览器实机**(custody 配置区块、deposits 列表新列与筛选)——
      按 `docs/operations.md`「后台页面的实机验收」,零 console 报错;🖥️ 此条必须开浏览器;
- [ ] 新 cron 在 `crossTenantSweeps.ts` 登记且理由具体(守卫拒「同上」);
- [ ] 第 0 步完成:任务分支同时含材料(`fcd1a6e`/`ba2a818`)与 PRD(`4a57750`)两条祖先线,
      master 未被动过、未发生任何 push(`git log master -1` 仍是开工前那个提交)。

## 5. 文件触碰面

`prisma/schema.prisma` · `src/lib/`(sgpaySign/sgpay/deposits/配置写入/scheduler/crossTenantSweeps/
deploymentConfig)· `src/app/api/integrations/payments/` · `src/app/api/wallet/` · `src/app/admin/`
(custody、deposits 两页)· `scripts/`(E2E + 聚合器)· `test/` · 第 3 节列的文档。
**不碰** `src/app/(player)` `src/components/wallet/`(留给 task-04)。

## 6. 规矩摘要

- **并行会话**:提交只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`;不认识的路径不碰;
  报「推没推」前先 `git fetch`;禁裸 `git stash`。
- **敏感目录**:动 `src/lib/` 与 `prisma/` 前先读各自目录的 `CLAUDE.md`,以及
  `.claude/rules/money-and-ledger.md`(金额一律 BigInt 分;余额只经 `postJournal`;幂等表态;
  P2002 先查归属)、`.claude/rules/multi-tenant-isolation.md`(集合查询带租户条件,
  `tenantScopeGuard` 会扫)、`.claude/rules/change-discipline.md`(动手前列「验证恒定了什么」;
  写守卫当场证伪;证伪备份用 `cp` 不用 git)。
- **后台页**:动手前读 `.claude/rules/admin-design.md`(列宽走 `adminColumnWidths.ts` 档位、
  StatusTag 注册表、antd 不进 RSC、新页面图标与菜单同批 —— 本单不加新页,是扩展既有两页)。
- **E2E 只打 `betting_test`**,绝不碰 `betting` 生产库;密钥只进 `.env`。
- **Tenant.config 写入只走 `updateTenantConfig`**(锁内读改写;`test/tenantConfigWrites.test.ts` 钉着)。
- 每个功能点做完当场实机,不攒到最后。

## 7. 验收方式

- 谁验:指挥官核验(读代码/跑测试/查判据)+ **PO 实机抽验后台两页**;
- 条款:本单第 4 节(即 PRD §4 服务端子集);
- 🖥️ 需开浏览器的条款:第 4 节标 🖥️ 那条。
