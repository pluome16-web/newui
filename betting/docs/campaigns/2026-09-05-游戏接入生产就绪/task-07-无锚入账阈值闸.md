# task-07 · 对方凭空给玩家发钱时,超过额度要冻住并等人放行

> 战役 plan 的 T07,依据已批 PRD `docs/prd/2026-09-05-elitehubz-production-readiness.md` **§3.2**。
> **两块地基都在**:阈值判定 `src/lib/unanchoredCreditSpec.ts` 与保护态判定 `src/lib/fundsHoldSpec.ts`(提交 `323ee77`)已写好并有单测;退款族(`1b22637`)已把钱包的记账骨架铺好。本单**接线 + 记账 + 风控标记 + 告警**。

## 1. 背景

对方有三条通道可以**在没有前置下注的情况下**改玩家余额:`/wallet` 的 Credit(Type 16)· `/promowin`(Type 14,可正可负)· 退款里的 `Adjust` 正数。
前两个现在整个拒收 —— 取证:`grep -n "REJECTED_ACTIONS = " "src/app/api/integrations/elitehubz/wallet/[action]/route.ts"` → `new Set(['refreshtoken','promowin','wallet'])`;
`Adjust` 正数由 T06 暂时拒掉并在代码里写明「T07 落地后改走阈值闸」。

PO 已拍板阈值(P-2):**单笔 500 USD / 日累计 2000 USD**,超阈 = **入账 + 冻结提现 + 告警 + 人工放行**,阈值平台可配、租户可覆盖(Q2=C)。

## 2. 范围 + 明确不做

**范围**

1. 路由 `REJECTED_ACTIONS` 摘掉 `wallet` 与 `promowin`;**`refreshtoken` 仍 906 + 计数**(T10)。
2. `src/integrations/elitehubz/wallet.ts` 实现两个动词 + 接上 `Adjust` 正数:
   - **闸只管入账侧**:`/wallet` Credit(16)· `/promowin` 正数 · `Adjust` 正数;
   - **`/wallet` Debit(15)与 `/promowin` 负数走普通扣款**,防穿透,余额不足回 **301**(对方错误码表给了这一档,取证见对方文档 §2.11 的码表);
   - 阈值判定**一律调 `unanchoredCreditSpec`**,取值经 `effectiveProviderLimits`(租户覆盖 ?? 平台默认),**不许在钱包里另判一遍、也不许直接读配置**;
   - 日累计按**对方 `TransactionDate` 的 GMT+0 自然日**(P-11),**与拉单/勾对同一把尺子** —— 不许自己算日界;
   - `Reason` / `PromotionEventType` / `PromotionEventRefNo` / `PromotionEventName` **原样存**(存哪由你定:`ProviderTransaction` 若无合适列则进凭证 `metadata`;**不硬塞、不丢弃**,取舍写进 CHANGELOG)。
3. **超阈处置**(PRD §3.2,四件缺一不可):
   ① **照常入账**(拒收等于把对方已经发出的钱变没,两边账目永久对不上);
   ② 玩家进**资金保护态**,原因 `unanchored_credit` —— 判定调 `fundsHoldSpec`,**写**那三列(读方是 T08,本单只写);
   ③ `RiskFlag` 一行,`type='unanchored_credit'`,`severity` 按 PRD;
   ④ `reportCondition` 告警,**文案说得出是哪个玩家、多少钱、为什么冻**。
   **未超阈**:入账 + `RiskFlag` **LOW 级留痕**(裁决:留,便于事后按 `Reason` 汇总),**但不进未处置清单**(免得自相矛盾 —— 同一行写着「已核实无需处理」却挂在待办里,项目已栽过一次)。
4. **记账**:`ADJUSTMENT`,`HOUSE − / USER +`;**`ProviderTransaction.type` 用 `CREDIT`**(与 T06 新增的 `WINBACK`/`ADJUST` 同一族)。
   ⚠️ **新增字面值必须数消费方** —— 这正是 `task-20` 正在处理的那一类。**本单新增 `CREDIT` 时,自己走一遍同样的判据**:按「玩家净得了多少」聚合的消费方要认它,按「下注了多少」聚合的**不许**认它。数出来的结果写进回报;若与 T20 撞同一处文件,**先报回来**。
5. **幂等**:锚仍是 `{厂商码}:{GameRoundId}:{TransactionId}:{Type}`;撞唯一约束**先查归属**(同一玩家重复 → 返首次结果;他人交易号 → 拒)。
6. E2E:`scripts/e2e-elitehubz.ts` 续场景,每条独立断言。

**明确不做**
- 不做 `/refreshtoken`、时钟偏差、双密钥(T10);
- **不做保护态的读方**(提现拒绝、三家 deduct 拒绝、后台解除按钮、玩家端状态行)—— 那是 T08,**它与本单碰同一个 `wallet.ts`,已排成串行,本单先做**;
- 不碰 `unanchoredCreditSpec` / `fundsHoldSpec` 的判定口径(发现错了**先报回来**);
- 不碰 `prisma/`(三列已由 T05 建好);
- 不碰 `cashback.ts` / `promoSubscribers.ts`(T20 在动)。

## 3. 交付物

- `route.ts`(摘两个动词)· `src/integrations/elitehubz/wallet.ts`(两个动词 + `Adjust` 正数接闸)
- 风控标记与告警接线
- `scripts/e2e-elitehubz.ts` 续场景 · 守卫
- `docs/CHANGELOG.md` · `docs/flows.md` · `docs/product-architecture.md` · `docs/features.gen.py`

## 4. 完成判据

**每条独立断言。**

- [ ] 超单笔 / 超日累计 / 都不超,**三条**:三种都**照常入账**(余额真的增加),前两种进保护态 + `RiskFlag` HIGH + 告警,第三种只留 LOW 痕、**不进未处置清单**
- [ ] `/wallet` Debit 余额不足 → **301**(不是 500、不是 -1)
- [ ] `/promowin` 负数 → 普通扣款,不过阈值闸
- [ ] `Adjust` 正数 → 走阈值闸(T06 那个临时拒绝已拆掉)
- [ ] 日累计按对方 `TransactionDate` 的 GMT+0 日:构造一笔落在日界两侧,断言**归到对方那一天**
- [ ] 租户覆盖生效:同一笔金额,租户配了更严的阈值 → 超阈;租户留空 → 用平台默认。**两条**
- [ ] 同笔重投 → 返首次结果、账本零新增;他人交易号 → 拒
- [ ] `Reason` 与三个促销字段**存下来了**(读得回来)
- [ ] **新字面值 `CREDIT` 的消费方数过了**,结果写进回报
- [ ] 守卫各**当场证伪**
- [ ] `npm run typecheck && npm test` 绿、`docs:check` 绿、`e2e-elitehubz` 全绿,**贴退出码**

**本单无渲染层产出,不需要浏览器实机**(后台与玩家页在 T08)。

## 5. 文件触碰面

`src/app/api/integrations/elitehubz/wallet/[action]/route.ts` · `src/integrations/elitehubz/wallet.ts` · `scripts/e2e-elitehubz.ts` · `test/` · 四份 docs。
**不碰** `prisma/` · `src/lib/withdrawals.ts` / `deposits.ts` / 后台页 / 玩家页(T08)· `cashback.ts` / `promoSubscribers.ts`(T20)· `unanchoredCreditSpec.ts` / `fundsHoldSpec.ts`。
⚠️ T08 与本单碰同一个 `wallet.ts`,**已排成串行**;若发现该文件有别人在途改动,**立刻报回来**(L-21)。

## 6. 规矩摘要

并行会话四条:只 `git add` 自己的路径,**禁 `-A` / `.`**;证伪在独立 worktree,不动别人在途文件、含 `git stash`;不碰 schema;收尾红了先查是不是自己造成的。
必含两条(协议 §3):① 四份 `docs/*.md` **开工前逐份 `git status` 查**,在途的不碰、退回收口单;② `git commit` 前 `git diff --cached --stat`。见 `MERGE_HEAD` / `UU` 先报回来(L-18)。
敏感目录必读:`src/lib/CLAUDE.md` · **`.claude/rules/money-and-ledger.md`**(BigInt 最小单位禁浮点 · 只经 `postJournal` · 借贷相抵 · **撞唯一约束先查归属** · 幂等要么给键要么写 `repeatable`)· `.claude/rules/change-discipline.md`(**改了写入点先列消费方** —— 本单新增 `CREDIT` 时必须做,上一张单没做的后果就是 `task-20`)。
**失败必须有信号**:业务拒绝抛 `DomainError` 子类,不许裸 `Error`(裸 `Error` 会变成 HTTP 500 +「服务器错误」,真原因被吞掉,还把监控面的错误率灌进一批正常拒绝)。
E2E 改 `betting_test` 的接入行必须经 `scripts/providerIntegrationFixture.ts`(带占用标记)。
证伪恢复只用**字节级备份**,恢复命令里**不许出现 `git`**。

## 7. 验收方式

指挥官核实,**对着提交做**。条款 = 本单第 4 节。**资金路径**,收口时进关卡验收考纲。
