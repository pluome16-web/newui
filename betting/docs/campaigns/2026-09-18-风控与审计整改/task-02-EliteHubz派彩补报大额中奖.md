# T02 · EliteHubz 三条派彩补报大额中奖:庄家敞口预警在这几条路上不再是瞎的

> 战役「风控与审计整改」批 0(止血)。派单模式:自动。档位 **B**(跨三方钱包与守卫两层,不改记账)。
> 依据:盘点 `docs/inventory/audit-2026-09-18-风控与审计.md` #6;草稿 R0-3;`docs/campaigns/2026-09-18-风控与审计整改/plan.md` §2 T02。

## 1. 背景

「大额中奖」是庄家敞口预警:单笔派彩超过阈值就给运营落一条风控标记并发站内信。EliteHubz(三方聚合商)有几条会往玩家账户打彩金的回调,其中**普通派彩**(`ehWin`)与**下注派彩合一**(`ehBetNSettle`)都报了大额中奖,而**一次性结算派彩**(`ehComplete` 带 TotalPayout)、**重新结算派新彩**(`ehResettle`)、**Type 8 调整入账正数**(`ehRefund` 的 Adjust 分支)都没报 —— 对方走这三条路时中多少都不会有告警。盘点只点了前两条;指挥官按「资金方向」数同类时发现第三条:入账步骤登记表(`test/providerCreditSteps.ts`)早已把 Type 8 调整入账正数归为「局内派彩」方向(09-15 T01b 返修),它和另外两条是同一类。

修法不是逐处补,是把「局内派彩必须报大额中奖」做成登记表的一个维度:登记表已经按资金方向给每个入账步骤表态「挂不挂作废检查、挂不挂无锚入账检查」,守卫按表断言函数体真的长那样,并按方向校验表态本身。本单给它加第三个维度,新增的入账步骤漏了报大额中奖就红。

## 2. 范围 + 明确不做

### 做

1. **三处补报大额中奖**:`ehComplete`(仅当本次确实入账、金额 > 0)· `ehResettle`(报的是本次派新彩那条腿的金额)· `ehRefund` 的 Type 8 调整入账正数分支。
   **位置照抄 `ehWin` 的写法**(`wallet.ts:813-816`):**事务提交之后**、`try { … } catch { /* never break settlement */ }` 包住、`source: \`eh:${game.ext}\``;**幂等重放与 P2002 撞号分支不报**(重复回调不许重复告警)。
2. **登记表加第三个维度**:`CreditStep` 加一个与 `voidGate` / `unanchoredGate` 同形的表态字段(名字你定,如 `bigWinGate`),每行逐项表态 + 一句理由。方向约束写进校验:
   - `roundPayout`(局内派彩)**必须** `gate: true`;
   - `unanchoredCredit`(`/wallet` Credit · `/promowin`)与 `principalBack`(退回本金)**必须** `gate: false` —— 促销派奖与退本金不是游戏结果,不是庄家敞口。
   检查器按表断言:`gate: true` 的函数体里有 `evaluateBigWin(` 调用;`gate: false` 的里没有(同一 `fn` 多行时沿用文件头里已写明的那条多行口子)。cryptogame 的 `cgWin` 已经报了(`cryptogame/wallet.ts:448`),登记 `gate: true`。
3. **行为用例**:三处各一条「派彩超过阈值 → 落一条 `big_win` 标记」,并各一条「同一回调重放 → 不多落」。放进已有的 `scripts/e2e-elitehubz.ts`(或 `scripts/e2e-wallet-fund-gates.ts`,你定)。**每条用一个新造的玩家** —— T01 正在把大额中奖的去重窗拉到 24 小时,复用同一个玩家会被去重吞掉而假绿 / 假红。

### 明确不做

- 大额中奖的判定本身(阈值、严重度、去重窗)—— T01 在改,本单只加调用。
- `evaluateBigWin` 出错仍然吞掉(`catch {}`)—— 让它计数、接到服务状况是 T07 的事,本单照现有写法。
- 资金入口总登记表(下注风控 · 充值风控 · 提现风控等)—— 批 1 T12,在本单的维度之上扩。
- 不改记账、不改幂等键、不改作废检查与无锚入账检查。
- 不新建 E2E 脚本(非建不可:同单登记 `scripts/dbScriptScopes.ts` 与 `scripts/test-rewards.mjs`)。

## 3. 交付物与取证

- `src/integrations/elitehubz/wallet.ts`:三处调用
- `test/providerCreditSteps.ts`:新维度 + 每行表态 + 方向校验 + 检查器
- 消费它的守卫 `test/walletFundGates.test.ts`:新维度的断言(逐行各自一条断言,不许合成「至少有一处」,纪律 ②⁷)
- `scripts/e2e-elitehubz.ts` 或 `scripts/e2e-wallet-fund-gates.ts`:第 2 节第 3 条的用例
- 证伪留档:`docs/campaigns/2026-09-18-风控与审计整改/verify/t02/`(写在你自己 worktree 里的这个目录,不许写进任何 scratchpad,L-144)

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | 不动 schema,不新增模型 |
| 业务流程 → `docs/flows.md` | ✅ | `:1008` 附近「局内派彩(派彩 / 完结 / 重新结算 / cryptogame 派彩)必须挂……」那一段补一句「并且必须报大额中奖」。**只改这一处**(T01 与六合彩吞吐 T10 也在改这份文件) |
| 新模块 → `docs/modules.md` | ❌ | 不新增 `src/` 文件 |
| 功能状态 → `docs/product-architecture.md` | ❌ | 不碰(T10 在改) |
| 功能清单 `docs/features.gen.py` | ❌ | 不新增 / 删除功能 |
| `.claude/rules/money-and-ledger.md`「无缝钱包的检查登记按资金方向」那节 | ✅ | 在那节补一句「局内派彩另须报大额中奖,登记在同一张表」 |
| 玩家可见口径 / handover / CHANGELOG | ❌ | 玩家不可见;无运维动作;CHANGELOG 指挥官写 |

### 取证(master `d699005c`,2026-09-18,指挥官逐条核过)

```
$ grep -n "evaluateBigWin" src/integrations/elitehubz/wallet.ts
11:import { evaluateBetRisk, evaluateBigWin, raiseNegativeBalanceFlag } from '@/lib/risk';
661:      try { if (tenant) await evaluateBigWin({ ... payoutAmount: winCents, source: `eh:${game.ext}` }); } catch { /* never break settlement */ }   ← ehBetNSettle
815:      if (tenant) await evaluateBigWin({ ... payoutAmount: amount, source: `eh:${game.ext}` });                                                  ← ehWin(包在 813-816 的 try/catch 里,事务之后)
$ grep -n "^export async function eh" src/integrations/elitehubz/wallet.ts
831:export async function ehComplete   983:export async function ehRefund   1068:export async function ehResettle   (另有 ehWin 686 · ehBetNSettle 506)
$ awk 'NR>=831 && NR<=956' src/integrations/elitehubz/wallet.ts | grep -n "TotalPayout\|replayDuplicate"
14:  if (existing) return replayDuplicate(...)                                 ← 幂等短路(对应文件第 844 行附近)
18:  const credit = body.CreditToWallet === true ? ehToCents(str(body.TotalPayout ?? '0')).cents : 0n;
$ awk 'NR>=983 && NR<=1067' src/integrations/elitehubz/wallet.ts | grep -n "isAdjustPositive"
14:  const isAdjustPositive = type === EH_REFUND_TYPE.ADJUST && amountCents !== null && amountCents > 0n;
$ awk 'NR>=1068 && NR<=1114' src/integrations/elitehubz/wallet.ts | grep -n "planEhResettle\|ehApplyPlan"
23:      const plan = planEhResettle({ amountCents: amount, refundPreviousWin, rows });
27:      const applied = await ehApplyPlan(tx, ctx, plan);
$ grep -n "evaluateBigWin" src/integrations/cryptogame/wallet.ts
448:      if (tenant) await evaluateBigWin({ ... source: `cg:${game.ext}` });   ← cgWin(363 起)
$ sed -n 60,70p test/providerCreditSteps.ts   ← MoneyDirection = 'roundPayout' | 'unanchoredCredit' | 'principalBack'
$ grep -n "fn: '" test/providerCreditSteps.ts   ← 11 行:ehWin · ehBetNSettle · ehComplete · ehResettle · ehWallet · ehPromoWin · ehRefund×2 · ehReopenRound · cgWin · cgRollback
$ grep -rln "providerCreditSteps" test   ← test/walletFundGates.test.ts(另 betLimits / ehDoublePayGuards / providerLandings 引用)
```

## 4. 完成判据

### 先证明测量工具是对的
- 新检查器**两个方向都要断**:拿掉已知实例必红(删 `wallet.ts:815` 那一行 → `ehWin` 那一条红)· 构造反例必红(给一个 `principalBack` 行加上 `evaluateBigWin(` 调用 → 方向校验红)。fixture 用构造的源码字符串,不拿真实文件当唯一样本。
- 前置断言:检查器扫到的 `gate: true` 行数 ≥ 6(`ehWin` · `ehBetNSettle` · `ehComplete` · `ehResettle` · `ehRefund` Adjust · `cgWin`),写下限不写等号;扫到 0 要红。
- 回报给出新旧 `# tests` 总数并解释差值。

### 行为
1. `ehComplete`(TotalPayout 超阈值)· `ehResettle`(派新彩超阈值)· `ehRefund` Type 8 正数(超阈值)三处**各自**落一条 `big_win` 标记,`detail` 里的来源是 `eh:<游戏>`;同一回调重放不多落。
2. `ehComplete` 不入账(`CreditToWallet` 不为 true 或金额 0)时不报。
3. 已有的 `ehWin` / `ehBetNSettle` / `cgWin` 大额中奖行为不变。

### 证伪(每份报错点名被拆的那一项,≥ 4 份,各一份留档,末行 `EXIT=1`)
- 删掉 `ehComplete` 里新加的调用 → 守卫红且点名 `ehComplete`,E2E 那条也红
- 删掉 `ehResettle` 里新加的调用 → 同上点名 `ehResettle`
- 删掉 Adjust 分支里新加的调用 → 同上点名 Type 8
- 把某个 `roundPayout` 行的表态改成 `gate: false` → 方向校验红
- 每份核错误文案点名了被拆的那一项(纪律 ②ᵉ);恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`(纪律 ②⁵)。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` 末行 `EXIT=0`;`npm test` 末行 `EXIT=0`;`npm run docs:check` 末行 `EXIT=0`;改动的 E2E 脚本在 `betting_test` 上跑一遍末行 `EXIT=0`。

## 5. 文件触碰面

- 写:`src/integrations/elitehubz/wallet.ts` · `test/providerCreditSteps.ts` · `test/walletFundGates.test.ts` · `scripts/e2e-elitehubz.ts` 或 `scripts/e2e-wallet-fund-gates.ts`(二选一)· `docs/flows.md`(只一处)· `.claude/rules/money-and-ledger.md`(只一句)· `docs/campaigns/2026-09-18-风控与审计整改/verify/t02/`
- **不碰** `src/lib/risk.ts`(T01 在改)· `src/integrations/cryptogame/` · `docs/product-architecture.md` · `docs/roadmap.md` · `docs/CHANGELOG.md` · `prisma/` · 任何页面。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里(纪律 ②ᶠ)。
- 规则文本(`.claude/rules/*.md`)改动按 CLAUDE.md 至少 B 档、**原文要 PO 过目**:回报 ① 里把新增那句原文单独贴出来,指挥官转 PO。
- 敏感面:三方钱包是资金入口 —— 先读 `.claude/rules/money-and-ledger.md`「无缝钱包」三节;报告警永远不许打断结算(best-effort,事务之后)。
- 告警文案不写 markdown(`test/noMarkdownLiterals.test.ts`)。
- **共享库**:`betting_test` 是共用的,造的玩家 / 局 / 标记用完删掉,清理挂在「跑完」上;不许清空任何全局表(`test/e2eSharedDbScope.test.ts`)。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 8 条逐条对本单第 4 节。
- 规则文本那一句由 PO 过目后才合入(合入前指挥官转给 PO)。
