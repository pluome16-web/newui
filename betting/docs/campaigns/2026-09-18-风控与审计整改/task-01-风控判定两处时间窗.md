# T01 · 风控判定两处时间窗:大户不再被「正常地玩」刷成高风险;退款扣除不再因时钟错位漏判

> 战役「风控与审计整改」批 0(止血)。派单模式:自动。档位 **B**(资金类:过账套现判定决定一笔提现是否转人工),受战役附加约束 3 管 —— 指挥官在提交上跑 typecheck,逐条复核证伪留档。
> 依据:盘点 `docs/inventory/audit-2026-09-18-风控与审计.md` #3(止血部分)· #19;裁决 D-311 ①(三种去重窗一起拉)· D-312(只吞同级或更低级命中),均在 `docs/campaigns/2026-09-18-风控与审计整改/plan.md` §3。

## 1. 背景

风险分(0–100)把**每一条**未处理的风控标记都计分(高 20 / 中 8 / 低 2),而有三种标记会随「正常地玩」反复落条:大额投注(去重 60 秒)、高频投注(去重 5 分钟)、大额中奖(去重 10 分钟)。结果是一个每把下 $100 以上的正常大户约 8 分钟就被判「高风险」,之后每笔提现强制人工、营销奖励被硬拦;每分钟下 30 注的自动旋转玩家约 40 分钟也一样。根治(一人一类一件案件、按类计分)在批 2;本单是止血:**三种去重窗一起拉到 24 小时**(PO 定),并且**去重只吞同级或更低级的命中** —— 否则先中一个中档大奖、之后的高危巨奖会被吞掉,庄家敞口预警跟着失声(指挥官裁 D-312)。

同一张单顺手修 #19:提现风控「充值后几乎不玩就提现」(过账套现)在算「已投注」时,下注合计只卡下界、三方退款回查却要求原下注早于「此刻」。数据库时钟与应用时钟差几秒时,刚下又被退款的注会算进下注、退款却不扣 —— 该转人工的套现单漏判。这也是 CI 上 `scripts/e2e-risk-detection.ts` ⑪「绕过三」偶发红最可能的来源。

## 2. 范围 + 明确不做

### 做

1. **三种去重窗 → 24 小时**:`evaluateBetRisk` 里的大额投注、高频投注,`evaluateBigWin` 里的大额中奖。
2. **去重只吞同级或更低级**(仅这三种类型):去重窗内已有同人同类未处理标记,且新命中的严重度**不高于**它 → 不落新标记、不通知;新命中**更高** → 照样落标记并通知运营。
   判定口径抽成**无 IO 的纯函数**并加单测(纪律 ②ˣ:判定口径要喂真实数据形状跑,不能 grep 源码),再用一条断言钉住接线(纪律 ②⁗)。严重度只有 LOW / MEDIUM / HIGH 三档,比较顺序自己定、写进纯函数。
3. **过账套现两侧共用同一个时间上界**:不变量是「**同一笔下注,要么同时进下注合计与退款扣除,要么都不进**」。改法你定(给下注侧各聚合加同一个上界,或给退款回查去掉上界),回报里写「我选了 X,因为 Y」。
4. **行为用例**(盘点新根因类 R-08「单次正确 ≠ 累积正确」):同一玩家在去重窗内持续命中,标记数不随时间增长;超过 24 小时再命中,落新的一条;中档之后来高危,落新的一条并通知。
5. `scripts/e2e-risk-detection.ts` ⑪ 补一条**确定性**用例:原下注的 `createdAt` 显式设成「此刻 + 几秒」,再被全额退款 → 必须打标并转人工(改前这条应当红)。

### 明确不做

- **六合彩开奖后的大奖标记**(`raiseBigWinFlagInTx`,`src/lib/lotteryPostSettle.ts` 调用)**不动**:它按期锚定、本来就刻意没有去重窗(`docs/flows.md:288`),改它会碰六合彩战役刚合入的锚定逻辑。
- 其余标记类型的去重窗不动(它们绑在单笔充值 / 提现上,不随持续游戏反复落条)。
- 风险分公式、案件模型、告警页 —— 批 2。
- 判定出错不再静默(`.catch(() => {})` 那几处)—— T06 / T07,**本单一处 `.catch` 都不改**。
- `docs/roadmap.md` 不碰(六合彩吞吐 T10 在改它;任务池里「查证:……漏扣刚发生的三方退款」那条由本战役 T09 按本单结果收口 —— 你在回报 ① 里写一句本单是怎么修的即可)。
- 不新建 E2E 脚本(非建不可:同单登记 `scripts/dbScriptScopes.ts` 与 `scripts/test-rewards.mjs`,并在回报里说明)。

## 3. 交付物与取证

- `src/lib/risk.ts`:三处去重窗 · 去重判定改调纯函数 · 过账套现时间上界
- 去重判定纯函数(新文件或放进既有纯模块,你定;新文件的话 `docs/modules.md` 走 `npm run docs:sync`)+ 单测 `test/<名>.test.ts`
- `src/lib/rebateAccrual.ts`(**仅当**你选「给退款回查去掉上界」时;它是返水日结与 VIP 活跃门槛共用的函数,改签名要列全调用方并证明它们行为不变)
- `scripts/e2e-risk-detection.ts`:第 2 节第 4、5 条的用例
- 证伪留档:`docs/campaigns/2026-09-18-风控与审计整改/verify/t01/`(**写在你自己 worktree 里的这个目录,不许写进指挥官或别的会话的 scratchpad** —— 上个战役两个子代理在同一个 scratchpad 里用同名脚本互相覆盖过,L-144)

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | 不动 schema,不新增模型 |
| 业务流程 / 账本副作用 → `docs/flows.md` | ✅ | `:198` 附近 `evaluateBetRisk` 那一段写明三种去重窗 24 小时 + 升级不吞;`:99` 附近提现风控段写一句过账套现的时间上界。**只改这两句**(六合彩吞吐 T10 也在改这份文件,改动面越小合并越不撞) |
| 新模块 / 新文件 → `docs/modules.md` | 视情况 | 新建纯模块文件时跑 `npm run docs:sync` |
| 功能状态 → `docs/product-architecture.md` | ❌ | 状态不变(风控告警仍是 ✅);**不碰**,T10 在改 |
| 功能清单 `docs/features.gen.py` | ❌ | 不新增 / 删除功能 |
| `src/lib/*` 资金逻辑 → 对应 `.claude/rules/*` | ❌ | 不改规则口径 |
| 玩家可见口径 → `docs/knowledge-base-player.md` | ❌ | 玩家不可见 |
| `docs/handover-deployment.md` | ❌ | 无新运维动作 / env |
| `docs/CHANGELOG.md` | ❌ | **子代理不写**,指挥官核过后写(plan §1a 第 11 条) |

### 取证(master `d699005c`,2026-09-18,指挥官逐条核过)

```
$ grep -rn "dedupeWindowMs:" src/lib
src/lib/risk.ts:434:        dedupeWindowMs: 60_000,          ← large_bet(evaluateBetRisk)
src/lib/risk.ts:457:        dedupeWindowMs: 5 * 60_000,      ← bet_velocity(evaluateBetRisk)
src/lib/risk.ts:473:    dedupeWindowMs: 10 * 60_000,         ← big_win(evaluateBigWin)
(其余 :201 :241 :562 :610 :667 :688 :706 :810 :870 :925 属于别的类型,本单不动)

$ sed -n 123,150p src/lib/risk.ts      ← raiseFlag:去重条件只有 userId / type / status OPEN / createdAt ≥ 窗口起点,不看严重度
$ grep -n "raiseBigWinFlagInTx" src/lib/risk.ts src/lib/lotteryPostSettle.ts
src/lib/risk.ts:509:export async function raiseBigWinFlagInTx(...) → raiseFlag(...不传 dedupeWindowMs..., tx)   ← 不动
$ grep -n "W = {" -A2 src/lib/riskProfile.ts   ← flagHigh: 20, flagMedium: 8, flagLow: 2(按条计分)
$ grep -n "betVelocity" src/lib/riskRulesSpec.ts
32:  betVelocity: { enabled: true, perMin: 30 },

$ sed -n 572,592p src/lib/risk.ts      ← 过账套现:now = new Date();下注侧五个聚合只有 createdAt: { gte: windowStart };
                                         退款 refundsByOriginalBetDay(tenant, windowStart, now, userId)
$ sed -n 507,512p src/lib/rebateAccrual.ts
      AND b."createdAt" >= ${start}::timestamptz AT TIME ZONE 'UTC'
      AND b."createdAt" <  ${end}::timestamptz AT TIME ZONE 'UTC'     ← 退款回查有上界,下注侧没有:不对称
$ grep -n "⑪" scripts/e2e-risk-detection.ts | head -3
169:    // ── ⑪ 充值后投注不足(穿透):下了又退回的注不许算成已投注
$ grep -rn "evaluateBetRisk\|evaluateBigWin" src | grep -v "^src/lib/risk.ts"   ← 调用方 8 处(自研 play · 六合彩下注 · cryptogame · EliteHubz),本单不改调用方
```

## 4. 完成判据

### 先证明测量工具是对的
- 新加的每条单测 / E2E 断言,**两个方向都要断**:拿掉修复必红 · 构造的正常样例必绿。fixture 用构造的数据,不拿真实库里的行当唯一样本。
- 回报里给出新旧 `# tests` 总数并解释差值(只看 `# fail` 会把「有文件没跑起来」看成绿)。

### 行为
1. 大额投注 / 高频投注 / 大额中奖三种:去重窗内同级或更低级再命中 → 标记数不变、不通知;更高级命中 → 多一条、通知;超过 24 小时 → 多一条。三种类型**各自**有断言(不许合成「至少一种」,纪律 ②⁷)。
2. 其余类型的去重窗行为不变(至少抽一种,如大额提现,断言仍按原窗口)。
3. 六合彩开奖后大奖标记路径行为不变(`test/lotteryPostSettle.test.ts` 保持绿,不许改它的断言)。
4. 过账套现:原下注 `createdAt` 在「此刻」之后几秒、被全额退款 → 打标并转人工;第 2 节第 3 条的不变量有单测或 E2E 直接断言。
5. `scripts/e2e-risk-detection.ts` 在 `betting_test` 上**连跑 5 轮全绿**,每轮末行 `EXIT=0` 留档(验「偶发红」消失;5 轮是下限,不是证明,回报里如实说)。

### 证伪(每份报错点名被拆的那一项,≥ 4 份,各一份留档,末行 `EXIT=1`)
- 把大额投注去重窗改回 60 秒 → 第 1 条大额投注那条断言红
- 把「升级不吞」拿掉(去重不看严重度)→ 升级那条断言红
- 把高频投注或大额中奖任一的窗口改回原值 → 该类型那条断言红
- 恢复时间上界的不对称 → 第 4 条红
- **每份证伪都要核错误文案点名了被拆的那一项**(纪律 ②ᵉ);点不到名的红按「没证伪」处理。证伪恢复只用改前那一刻 `cp` 的字节级备份,恢复命令里不许出现 `git`(纪律 ②⁵)。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` 末行 `EXIT=0`;`npm test` 末行 `EXIT=0`;`npm run docs:check` 末行 `EXIT=0`。

## 5. 文件触碰面

- 写:`src/lib/risk.ts` · 去重判定纯函数(新文件或既有纯模块)· `test/` 下对应新测试 · `scripts/e2e-risk-detection.ts` · `src/lib/rebateAccrual.ts`(仅当第 2 节第 3 条选了改它)· `docs/flows.md`(只两句)· `docs/modules.md`(仅 `docs:sync` 生成)· `docs/campaigns/2026-09-18-风控与审计整改/verify/t01/`
- **不碰** `src/lib/lotteryPostSettle.ts` · `src/lib/riskProfile.ts` · `docs/roadmap.md` · `docs/product-architecture.md` · `docs/CHANGELOG.md` · `prisma/` · 任何页面。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里(纪律 ②ᶠ)。
- 敏感目录:`src/lib/`(资金 / 认证)—— 先读 `src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md`。金额只用 BigInt;风控标记的 `type` 只收登记过的 `RiskFlagType`(`src/lib/riskTypeLabels.ts`)。
- 告警与站内信文案不写 markdown(`test/noMarkdownLiterals.test.ts`)。
- **共享库**:`betting_test` 是共用的,造的用户 / 标记 / 订单用完删掉,清理写在「跑完」上而不是「跑绿」上;不许清空任何全局表(`test/e2eSharedDbScope.test.ts`)。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止;含反引号或 `$` 的脚本先用带引号的 heredoc 写成文件再跑。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 8 条逐条对本单第 4 节;附加约束 3:指挥官在合并提交上独立复跑 typecheck,逐份 `tail` 证伪留档核点名。
- 批 2 关卡验收(G2)会回头看本单拉长的去重窗是否随案件模型退役。
