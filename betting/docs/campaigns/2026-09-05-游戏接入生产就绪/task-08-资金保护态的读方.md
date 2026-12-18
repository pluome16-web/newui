# task-08 · 冻结标记现在写下去了,但还没有人读它

> 战役 plan 的 T08,依据已批 PRD `docs/prd/2026-09-05-elitehubz-production-readiness.md` **§3.3**。
> **地基与写侧都在**:判定层 `src/lib/fundsHoldSpec.ts` + 玩家三列(`323ee77`);写侧由 T07 落地(`82d5c33`)。
> **本单是这条链的最后一段,也是它第一次真的挡住什么。**

## 1. 背景

T07 上线后,对方凭空给玩家发的钱超过额度时,玩家身上会被打上「资金保护态」三列。**但至今没有任何代码读它** —— 标记有了,提现照样能提、注照样能下。

T07 的回报原文:「这一轮只把冻结标记『写下去』,还没有人『读它』…… 在 T08 落地之前,标记有了但拦提现那一步还没有」。

**这正是本项目最警惕的形态**:后台显示玩家「已冻结」、告警也发了,而玩家该干什么还干什么 —— **看起来正常而实际不设防**。

判定口径已经写好且有单测(`fundsHoldSpec`):进保护态 / 抵平自动解除 / `unanchored_credit` 永不自动解除 / 不变,四条。**本单只接线,不许另判一遍。**

## 2. 范围 + 明确不做

**范围 —— 四个读方 + 一个写方,少一个这条链就是断的**

1. **提现入口** `src/lib/withdrawals.ts` 的 `requestWithdrawal`:开头判,拒绝抛 `WithdrawalError`(它是 `DomainError` 子类,原因能透出;**裸 `Error` 会变成 HTTP 500 +「服务器错误」,真原因被吞掉**)。
   **文案不许指方位**(FP-04:移动端右下角没有那个客服按钮,而服务端不知道屏宽)—— 说「联系在线客服」,不说「点右下角」。
2. **三家钱包的扣款路径**:EliteHubz / cryptogame 各一处(PP 已退役),在**幂等短路之后**判,拒绝回各自码表里的「玩家不可用」档,**不是 500**。
   ⚠️ 顺手落一条低余额信号?**不要** —— 那是「余额不足」的信号,保护态是另一回事,混在一起会让玩家看到「去充值」的弹窗而其实充值也解不开。
3. **抵平自动解除**:`src/lib/deposits.ts` 的入账路径(加密确认 / 归集 / 法币)落账后调一次判定;余额 ≥ 0 且原因是 `negative_balance` → 清空三列(**同事务**)。`unanchored_credit` **不解除**。
4. **后台**:用户列表一档状态标签 + 详情抽屉「解除资金保护」按钮(二次确认 + **原因必填**,服务端校验非空含纯空白)。权限用 `users.manage`(**不是 `users.view`** —— 「能查看 ≠ 能放行」,与「能封号 ≠ 能发钱」同一条)。解除要写审计。
5. **玩家端**:账户页一行状态,说清「账户处于资金保护中,提现与下注暂不可用,请联系在线客服」。用 `--au-*` 令牌,不写裸色值。

**明确不做**
- 不改 `fundsHoldSpec` 的判定口径(发现错了**先报回来**);
- 不碰 `/refreshtoken`(T10)· 不碰悬单(T09)· 不碰结算页(T14);
- 不碰 `prisma/`(三列已在);
- 不做「玩家自助解除」;
- 不碰 `src/lib/providerTxnNet.ts`(`task-21` 在动)。

## 3. 交付物

- `src/lib/fundsHold.ts`(IO 层,新;**读写都经它,不许各处直接碰那三列**)
- `src/lib/withdrawals.ts` · `src/lib/deposits.ts` · 两家 `wallet.ts` 各一处
- 后台用户列表 + 详情抽屉 + 解除接口 · 玩家账户页一行
- 守卫:**四个读方逐处各钉一条**(纪律 ②⁷:一条断言盖四处,少一处照样绿)+ 「那三列只经 `fundsHold.ts` 读写」
- E2E:`scripts/e2e-elitehubz.ts` 续场景(冻住 → 提现被拒 → 下注被拒 → 充值抵平 → 恢复)
- `docs/CHANGELOG.md` · `docs/flows.md` · `docs/product-architecture.md` · `docs/knowledge-base-player.md`(**玩家可见口径改了必须同步**,按它顶部约定**不写具体数值**)· `docs/features.gen.py`

## 4. 完成判据

**每条独立断言。**

- [ ] **四个读方各一条**:提现被拒 · EliteHubz 扣款被拒 · cryptogame 扣款被拒 · 后台看得见状态。**逐处,不许合并**
- [ ] 拒绝**透得出原因**:提现抛 `WithdrawalError`(不是裸 `Error`);两家钱包回各自码表的业务码(**不是 500、不是 -1**)
- [ ] **抵平自动解除**:负余额 → 冻住 → 充一笔到 ≥ 0 → 三列清空、能提现能下注。一条走完
- [ ] **`unanchored_credit` 不自动解除**:充值抵平后仍冻着;后台点「解除」后才放开。两条分开
- [ ] 解除:原因**空白被拒**(服务端);写了审计;权限 `users.view` 的操作员**点不到**
- [ ] 🖥 **浏览器实机(必须)**:① 后台用户列表状态标签 + 抽屉解除按钮(点一次真解开)· ② 玩家账户页那行状态 · ③ 玩家提现页被拒时的文案。**三处截图**,昼夜各看一眼;**文案里不许出现方位词**(`grep` 一遍「右下角/左上角」)
- [ ] 守卫各**当场证伪**
- [ ] `npm run typecheck && npm test` 绿、`docs:check` 绿、`e2e-elitehubz` 全绿,**贴退出码**。⚠️ typecheck 前先 `rm -rf .next`(教训 L-23)

## 5. 文件触碰面

`src/lib/fundsHold.ts`(新)· `src/lib/withdrawals.ts` · `src/lib/deposits.ts` · `src/integrations/elitehubz/wallet.ts` · `src/integrations/cryptogame/wallet.ts` · 后台用户页与接口 · 玩家账户页 · `scripts/e2e-elitehubz.ts` · `test/` · 五份 docs。
**不碰** `prisma/` · `providerTxnNet.ts` · `fundsHoldSpec.ts` · 结算页 · 悬单。

## 6. 规矩摘要

并行会话四条:只 `git add` 自己的路径,**禁 `-A` / `.`**;证伪在独立 worktree,不动别人在途文件、含 `git stash`;**本单不碰 schema**;收尾红了先查是不是自己造成的。
必含两条(协议 §3):① 五份 `docs/*.md` **开工前逐份 `git status` 查**,在途的不碰、退回收口单;② `git commit` 前 `git diff --cached --stat`。见 `MERGE_HEAD` / `UU` 先报回来(L-18)。
敏感目录必读:`src/lib/CLAUDE.md` · `.claude/rules/money-and-ledger.md` · `.claude/rules/admin-design.md`(**后台页动手前必看**:动钱/不可逆用 Modal 二次确认 + 关键数字回显 + 原因必填;业务拒绝抛 `DomainError`)· `.claude/rules/frontend-aurora.md`(**玩家端**:`--au-*` 令牌、不写裸十六进制、**文案不指方位**、每页一个 h1)。
E2E 改接入行必须经 `scripts/providerIntegrationFixture.ts`(带占用标记)。
证伪恢复只用**字节级备份**,恢复命令里**不许出现 `git`**。

## 7. 验收方式

指挥官核实,**对着提交做**;第 4 节那条浏览器实机**单独标出**,回报必须附三张截图。**资金 + 玩家可见面**,进关卡验收考纲。
