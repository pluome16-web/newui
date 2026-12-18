# T24 · 提现风控「充值后投注不足」不再被「下注再撤单 / 被退款」绕过

> 战役「六合彩修复」第 24 单(**C 档**:资金风控闸)。**本单自包含**,新会话零上下文可直接开工。
> **执行位置:worktree**(不在本地主工作树)。理由:改的是提现风控判定,必须与主树在途工作隔开;本批 T15 / T06 / T08 / T18 并行在跑;卡片若开在主工作树,也要先 `git worktree add` 建独立目录;成果落在分支上,由指挥官核验、PO 批准后合入 master。
> 依据 **PRD `docs/prd/2026-09-13-withdrawal-pass-through-refunds.md`(PO 2026-09-13 已批,定稿冻结,D-221)** —— **先完整读 PRD**,本派单只补「怎么落地」与「哪些坑」。依赖 T11 ✅(有效注条件 `src/lib/lotteryValidBet.ts` 已在 master)。

## 1. 为什么要做(业务语言)

提现时有一道检查:时间窗内有充值、而投注不到充值额的一定比例,提现就转人工审核(防「充了不玩就提」)。它统计投注不看结果 —— 玩家充 $100、下六合彩 $100、封盘前撤单拿回本金,再提现,**不会转人工审核**(T11 已在测试库复现)。三方游戏被退款的下注同理;自研游戏作废的局也没被排除(当前无写入路径,预防)。

## 2. 事实(指挥官与 PRD 复审已核,行号以你开工时为准,自己复核)

| # | 位置 | 现状 |
|---|---|---|
| ① | `src/lib/risk.ts` `evaluateWithdrawalRisk` 穿透检查(`rules.passThrough.enabled` 那段)| 三处聚合:自研 `gameRound` 按 `createdAt`、三方 `providerTransaction` `type: 'BET'`、六合彩 `lotteryBet` —— **都没有状态或退款条件**;注释写「行为口径:按 createdAt 全量,含未结算注单」 |
| ② | 默认值 | 开 / 30% / 72 小时(`riskRulesSpec.ts`),运营在后台「风控规则」页可改 —— **本单不改** |
| ③ | 调用方 `src/app/api/wallet/withdraw/route.ts` | 评估抛错 → `forceReview`(fail-closed)—— **不改** |
| ④ | 六合彩有效注 | `validLotteryBetWhere()`(排除 `CANCELED` / `VOIDED`,和局与待开奖照算,D-158);文件头写「三个接线点」,`test/lotteryValidBet.test.ts` 登记三处 —— `risk.ts` 是**第四处** |
| ⑤ | 三方退款 | `refundsByOriginalBetDay(tenantId, start, end, userId?)`(`src/lib/rebateAccrual.ts`):回查原 BET 行按**原下注时间**归窗;返水日结与 VIP 活跃门槛在用 |
| ⑥ | 自研 | `RoundStatus` 有 `VOID`,但生产代码建局恒为 `SETTLED`(`src/games/engine.ts`),`VOID` 只出现在测试夹具 —— 「绕过二」只能靠夹具构造 |
| ⑦ | 详情展示 | 打标 `detail` 唯一读者是风控告警页 `RiskClient.tsx` 的 `renderDetail`,原样显示 `英文键名: 值` —— **PO 定页面不改** |
| ⑧ | E2E | `scripts/e2e-risk-detection.ts` 已登记聚合器,**不覆盖穿透检查**;收尾清理不删充值单、三方流水、六合彩注单与期次、注单号 |

## 3. 要做的(按 PRD §3)

1. **三处取数改口径**(窗口 `now − windowHours` 到 `now`):自研只算 `SETTLED`;三方 = 窗口内 BET 减 `refundsByOriginalBetDay(tenantId, windowStart, now, userId)`,扣完不低于 0;六合彩展开 `validLotteryBetWhere()`。**退款查询失败必须抛出**,不许吞成 0。
2. **打标 `detail` 加三个扣除字段**(自研作废 · 三方退款 · 六合彩撤单作废,字符串形式与现有字段一致);运营通知文案不变。
3. **有效注接线登记加第四处**:`lotteryValidBet.ts` 文件头与 `test/lotteryValidBet.test.ts` 同批改。
4. **单测逐处钉**:三个来源各一条接线断言,撤掉任一处的排除条件必红并点名那个来源(不许合成「至少有一处」,纪律 ②⁷)。
5. **E2E**(`scripts/e2e-risk-detection.ts`):PRD §4 七条;**先补收尾清理**(充值单、三方流水、六合彩注单与期次、注单号),两条出口都清。
6. **核一次提现接口的 fail-closed 有没有守卫钉住**:没有就补一条(撤掉 `forceReview` 必红)。
7. 改 `risk.ts` 那句旧注释;`docs/flows.md` 约第 277 行「风控频次 / 穿透流水……按 createdAt 行为口径」改成「六合彩按有效注、自研只算已结算、三方扣回退款」。

### 明确不做
- 不改阈值 / 时间窗 / 开关默认值,不改其它风控规则;不改提现接口;**不改风控告警页**(PO 定);
- 不改有效注口径本身;不改 `refundsByOriginalBetDay` 的 SQL;不回溯历史提现;不改 schema、不新增模型。

### 文档回写(照 `CLAUDE.md` 的 Doc Maintenance 表;**不新增模型**)
| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 业务流程 / 风控口径 | ✅ | `docs/flows.md` 那一句(T18 也改这份文件的另一段,开工前 `git status` 看在途) |
| 规矩文本 | 核一次 | `.claude/rules/money-and-ledger.md` 若写了提现风控口径,要改的原文写进回报交 PO 过目,不直接提交 |
| 后台页面 / 玩家口径 | ❌ | 不改页面(PO 定);玩家无感知 |
| CHANGELOG | ❌ | 指挥官写(D-169) |

## 4. 完成判据

- [ ] **先证明测量工具是对的**:修前在 `betting_test` 按 PRD §4 三条绕过各造一次,贴出「没有打标、没有转人工」的原文;对照组(不下注直接提)必须打标。复现不出来先查为什么(三方与自研要用夹具直接写流水 / 作废局)。
- [ ] **两个方向都要断**:① 修后三条绕过都转人工,`detail` 对应扣除字段 = `10000`;② 正常下注不误伤,和局与待开奖照算;③ 原注在窗外、退款在窗内 → 不扣;④ 退款查询抛错 → `evaluateWithdrawalRisk` 抛出;⑤ 单测:逐处撤掉排除条件必红并点名。每次证伪报错要点名被拆的那一项。
- [ ] **隔离**:另一个租户同名玩家的退款 / 作废不影响本租户判定。
- [ ] 全量:`npx tsc --noEmit` / `npm test`(开工实测基线)/ `npm run docs:check` 全 `EXIT=0`;回归 `SKIP_HTTP=1 npm run test:rewards` 一轮,风控检测那一步的断言数与修前对照。

## 5. 文件触碰面

```
src/lib/risk.ts                            (只动穿透检查那段与注释)
src/lib/lotteryValidBet.ts                 (只改文件头接线点说明)
test/lotteryValidBet.test.ts               (接线登记加第四处)
test/<新:穿透检查逐处接线守卫>.test.ts
scripts/e2e-risk-detection.ts              (新用例 + 收尾清理补表)
docs/flows.md                              (一句)
docs/campaigns/2026-09-11-六合彩修复/verify/t24/   (新)
```
**不碰**:`src/app/api/wallet/withdraw/route.ts`(除非补 fail-closed 守卫需要只读引用)· `src/app/admin/risk/` · `src/lib/rebateAccrual.ts` · `prisma/` · `.claude/rules/*`(改法交 PO 过目)· `docs/CHANGELOG.md`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- src/lib/risk.ts src/lib/lotteryValidBet.ts test/lotteryValidBet.test.ts scripts/e2e-risk-detection.ts docs/flows.md` —— 有在途就停下来回报。
- **从当前 master 起分支**(显式写 `master`),独立 worktree,软链 `node_modules` 与 `.env`。
- **Bash 工具是 zsh**:变量不拆词,测试文件逐个写;`$变量` 紧挨 `:` 或中文写 `${变量}`;采证 `cmd > f 2>&1; echo "EXIT=$?"`;正文含反引号或 `$` 的脚本先用带引号的 here-doc 写成文件再跑。
- 提交进仓库的脚本不许写死本机绝对路径;只 `git add` 自己的路径,暂存区校验与 commit 同一条命令;不合并、不推、不动 master;守卫红了三不许一必须;证伪各自 `cp` 新备份,恢复不用 git、恢复后 `cmp`;e2e 不裸跑,写库只在 `betting_test`。

### 提交
```
提现风控「充值后投注不足」排除作废 / 退款 / 撤单:自研只算已结算 · 三方扣回退款 · 六合彩按有效注;三处逐处钉住
```

## 7. 验收方式

- 指挥官在独立 worktree 检出提交,试合到当前 master 跑三绿 + 回归,读修前复现、证伪与 E2E 物证,按 §4 逐条对。
- **回报固定五段**:① 做了什么 ② 物证 ③ 停下来的问题 ④ 未做的与原因 ⑤ 自曝。**第一句声明档位与理由。**
