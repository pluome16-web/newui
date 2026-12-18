# task-06 · 块 A 主体:对方取消一局时,玩家的钱真的退得回来

> 战役 plan 的 T06,依据已批 PRD `docs/prd/2026-09-05-elitehubz-production-readiness.md` **§3.1**。
> **地基已在**:判定层 `src/lib/ehRefundSpec.ts`(提交 `323ee77`)已经把「退多少、允不允许负余额」算好了,本单只做**接线 + 记账 + 行为验证**。

## 1. 背景

EliteHubz 的 `/refund` 与 `/reopenround` 现在被整个拒掉(906)。取证:
`grep -n "REJECTED_ACTIONS" "src/app/api/integrations/elitehubz/wallet/[action]/route.ts"` → `new Set(['refund','refreshtoken','promowin','wallet','reopenround'])`。

后果(盘点 #1,🔴):对方取消或作废一局,**玩家被扣的钱永远回不去**;打码、VIP 经验、推广返佣也不回退;对方收到 906 之后怎么处理未知(重试风暴或直接标坏账,两边状态永久分叉)。

## 2. 范围 + 明确不做

**范围**

1. 路由 `REJECTED_ACTIONS` 里**摘掉 `refund` 与 `reopenround`**,其余三个(`refreshtoken` / `promowin` / `wallet`)**保持 906 + 计数**(它们是 T07 / T10)。
2. `src/integrations/elitehubz/wallet.ts` 实现两个动词,**判定一律调 `ehRefundSpec`,不在钱包里另判一遍**:
   - `/refund` 四个子类型(`4 Cancel round` · `9 Cancel round transaction` · `17 Unsettle` · `8 Adjust`);`11 Release reserve` **仍 906 + 计数**;
   - `Win` 的 `Type 3 Resettle`(`RefundPreviousWin=true` 时先收回该局上一笔 WIN 再派新 WIN);
   - `/reopenround`(`Type 18`,`RestorePrevWin` 两种)。
   ⚠️ **`8 Adjust` 的正数**:`ehRefundSpec` 会返回 `needsUnanchoredGate: true` —— **本单先按「拒绝并计数」处理**,并在代码里写明「T07 落地后改走阈值闸」。**不许本单顺手把无锚入账做了**(那是 T07,而且它要写风控标记与保护态)。
3. **记账**:走 `postJournal`,`ADJUSTMENT` 类型、`HOUSE ↔ USER` 两腿;收回派彩时 `USER −` 且**显式 `allowNegative: true`**;`allowNegative` **只许出现在退款族这几个函数体内**(守卫钉住)。
4. **幂等**:`txRef = {厂商码}:{GameRoundId}:{TransactionId}:{Type}`(演示批口径,不可逆);撞 `(provider, txRef)` 唯一约束**先查归属**(`walletConflict.findOwnTx`)—— **同一玩家的重复 → 返回首次结果;别人的交易号 → 拒**。**绝不 `code === 'P2002'` 后直接 return 成功**。
5. **锁与上限**:锁原 BET/WIN 行(`SELECT … FOR UPDATE`)后算 Σ 已退,上限 = **未退回部分**;并发两笔退款不许双退。形状照 `src/integrations/cryptogame/wallet.ts:376 cgRollback`(它是本项目最成熟的样板,连注释一起读)。
6. **四样副作用只经 `reverseRoundEffects`**(`src/lib/roundReversal.ts:88`,四样逐样表态、缺一样编译不过):打码 · VIP 经验 · 返佣 · 返水。比例传 **累计已退 / 原注额**(不是本次额)—— 传本次额的话两笔退完本金全退而打码残留(2026-07-29 实测复现过)。
7. **事件**:冲正后该局的 `round.settled` **不重发**;返佣走整局冲(局锚经 `providerCapabilities` 算,不许手拼)。
8. **E2E**:`scripts/e2e-elitehubz.ts` 加场景 ⑨ 起,**每条独立断言**。

**明确不做**
- 不做 `/wallet`、`/promowin`(T07);不做 `/refreshtoken` 与时钟偏差、双密钥(T10);不做悬单报表(T09);
- **不碰 `src/lib/withdrawals.ts` / `deposits.ts` / 后台页 / 玩家页**(那是 T08 —— 它与本单**碰同一个 `elitehubz/wallet.ts`,已排成串行,本单先做**);
- 不改 `ehRefundSpec` 的判定口径(它已按对方文档四个 Explainer 复算通过;真发现它错了**先报回来**,别在钱包里绕过去);
- 不改 schema。

## 3. 交付物

- `src/app/api/integrations/elitehubz/wallet/[action]/route.ts`(摘两个动词)
- `src/integrations/elitehubz/wallet.ts`(两个动词 + Resettle)
- `scripts/e2e-elitehubz.ts`(新场景)
- 守卫:`allowNegative` 只在退款族函数体内 · 判定只调 `ehRefundSpec`(钱包里不许出现第二套金额算法)· `REJECTED_ACTIONS` 与 `UNSUPPORTED_SINKS.elitehubz.shape` 的说明同步
- `docs/CHANGELOG.md` · `docs/flows.md`(**新增业务流程与账本副作用必须回写**)· `docs/product-architecture.md`(EH 状态)· `docs/features.gen.py` 的 `ROWS`(新增已实现功能)

**取证(派单时已跑)**
- `grep -n "export function" src/lib/ehRefundSpec.ts` —— 判定层的入口在这里,**先读它的签名再动手**
- `sed -n 376,470p src/integrations/cryptogame/wallet.ts` → `cgRollback` 全貌(锁行 → Σ 已退 → 上限 → `postJournal` → `providerTransaction` → `reverseRoundEffects`)
- `grep -n "export async function reverseRoundEffects" src/lib/roundReversal.ts` → `:88`
- `awk '/^model ProviderTransaction \{/,/^\}/' prisma/schema.prisma` → `type String // BET | WIN | REFUND`;`@@unique([provider, txRef])`;`refundsTxRef` 上挂着 PP 遗留的唯一约束(**cryptogame 的多笔回滚把它恒置 NULL**,EH 照做,理由见 schema 注释)
- 对方文档 v1.19.4 §2.7 / §2.12 在本机 `~/Documents/project/baowang/游戏对接/`,**不许拷进仓库**

## 4. 完成判据

**每条独立断言,不许 `some` 合并。**

- [ ] 四个子类型各一条正向:`Cancel round`(退本金 **且** 收回该局全部派彩)· `Cancel round txn` · `Unsettle` · `Adjust` 负数
- [ ] **对方文档四个 Explainer 走 HTTP 全链路**各一条,最终余额与文档数字一致(总赢 100 / 总赢 100 / 余额 50 / 余额 0)——**这与 `ehRefundSpec` 的单测不是一回事**:那边验判定,这边验**接线**(纪律 ②⁗:函数写对、接错地方,故障形态一模一样)
- [ ] 负余额:收回派彩使玩家余额转负 → **成功**;同一玩家随后 `deduct` → **拒**(P-6)
- [ ] 多笔退款:两笔合计 = 原注 → 都成功;第三笔 → 拒
- [ ] 同笔重投 → 返回首次结果、**账本零新增分录**
- [ ] 他人 `TransactionId` 撞号 → **拒**(不是当成功)
- [ ] `Release reserve` → 906 且经 `recordUnsupported` 落计数
- [ ] `Adjust` 正数 → 拒 + 计数(T07 之前的临时口径),代码里写明将来改走阈值闸
- [ ] 冲正后四样副作用都回退:断言 `reverseRoundEffects` 的**返回值**(不许只断余额)
- [ ] `round.settled` 不因冲正重发(一条)
- [ ] 守卫三条各**当场证伪**一次,回报写「拆了什么、红在哪条」
- [ ] `npm run typecheck && npm test` 绿、`npm run docs:check` 绿、`scripts/e2e-elitehubz.ts` 全绿,**贴退出码**
- [ ] 文档四份都回写(CHANGELOG / flows / product-architecture / features.gen.py)

**本单无渲染层产出,不需要浏览器实机**(后台与玩家页在 T08)。

## 5. 文件触碰面

`src/app/api/integrations/elitehubz/wallet/[action]/route.ts` · `src/integrations/elitehubz/wallet.ts` · `scripts/e2e-elitehubz.ts` · `test/`(守卫)· `docs/CHANGELOG.md` · `docs/flows.md` · `docs/product-architecture.md` · `docs/features.gen.py`。
**不碰** `prisma/` · `src/lib/withdrawals.ts` · `src/lib/deposits.ts` · `src/lib/ehRefundSpec.ts` · 任何页面 · `cryptogame/**`。
⚠️ **T08 与本单碰同一个 `elitehubz/wallet.ts`,已排成串行,T08 在本单合入后才派** —— 若你发现该文件已有别人的在途改动,**立刻报回来**(教训 L-21)。

## 6. 规矩摘要

并行会话四条(CLAUDE.md「并行会话」节):只 `git add` 自己动过的路径,**禁 `-A` / `.`**;验证与证伪在独立 worktree,主树里别人的在途文件一个不动、含 `git stash`;不碰 schema;收尾判据红了先查是不是自己造成的。
必含两条(协议 §3):① 要写的四份 `docs/*.md` **开工前逐份 `git status` 查**,在途的一份都不碰、退回收口单并写明;② `git commit` 之前 `git diff --cached --stat`。见 `MERGE_HEAD` / `UU` 先报回来(L-18)。
敏感目录必读:`src/lib/CLAUDE.md` · **`.claude/rules/money-and-ledger.md`**(金额只用 BigInt 最小单位禁浮点 · 余额变动只经 `postJournal` · 每条凭证借贷相抵 · **冲正写反向分录不改状态位** · **无缝钱包撞唯一约束必须先查归属** · 幂等要么给 `idempotencyKey` 要么写 `repeatable`)· `.claude/rules/change-discipline.md`(动手前列「这次验证把什么恒定住了」;**改了写入点先列消费方**)。
E2E 改 `betting_test` 的供应商接入行**必须经 `scripts/providerIntegrationFixture.ts`** —— 它 2026-09-06 起会取占用标记,别的会话同时在跑就当场失败(`d767496`)。
证伪恢复只用**字节级备份**,每次各 `cp` 一份新的,恢复命令里**不许出现 `git`**。

## 7. 验收方式

指挥官核实,**对着提交做**(临时 worktree 检出跑 typecheck + `git show --stat` 数新增文件)。条款 = 本单第 4 节。
本单是**资金路径**,收口时会进关卡验收会话的考纲。
