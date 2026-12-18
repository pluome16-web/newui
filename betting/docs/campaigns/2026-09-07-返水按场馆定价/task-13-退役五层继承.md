# T13 · 退役五层继承(块 C 第二张,**战役最后一张实现单**)

> 战役 plan:`docs/campaigns/2026-09-07-返水按场馆定价/plan.md` · PRD(冻结,别改):`docs/prd/2026-09-07-rebate-venue-split.md` §0
> **三个旋钮已全部搬走**:返水(块 A)· 打码贡献(块 B)· 成长值(T12 `9dfcf00`)。
> 本单把那条**没人再读的五层继承链**拆掉。做完只剩收口。
> **单独派。**

## 0. 这一单的性质:删代码,而删代码最坏的失败是**静默**

前面十二张单都是「换一条路」,本单是「拆掉旧路」。本项目对这件事有一条硬纪律
(`.claude/rules/change-discipline.md` 纪律 ②″,**原文写着它是实撞出来的**):

> **删掉冗余路径之前,先问「剩下那条有测试吗」。**
> 2026-07-25 实测:删掉直调、跑全量回归 14 套全绿;**把订阅者的 handler 整个掏空,还是全绿**。
> 冗余在时零覆盖无所谓,冗余一删,唯一路径就是裸奔 —— 而它断掉的形态是**静默停发**。
> 判据是**动作**:每删一条冗余路径,**当场把留下的那条拆一次,看红不红**。

**本单要拆的每一条路,都要照这条做一遍。** 判据在第 4 节。

## 1. ⚠️ 有一半**不许删** —— 先把它钉住

**PRD §0 明写**:存量奖金的 `wageringGameScope` 快照**不迁移**,
**旧解析器保留到最后一笔存量奖金过期**。

所以「v1 快照怎么解析」这一支**必须活着**,而它长在 `gamePlane.ts` 里。
⚠️ **我没有替你判断哪些符号属于这一支** —— 见第 2 节,那是本单第一件事。

## 2. 第一件事:逐个导出分类(**不是我告诉你,是你查出来**)

`src/lib/gamePlane.ts` 的导出,以及它们**在本仓库其余地方的引用**(2026-09-08 实测,原样贴出):

| 导出 | 引用它的文件(不含 `gamePlane.ts` 自己) |
|---|---|
| `wagerScopeSnapshot` | `src/lib/vipRewards.ts` · `src/lib/promoRules.ts` · `scripts/e2e-wager-venue.ts` · `scripts/e2e-venue-materialize.ts` · `test/wagerVenueSpec.test.ts` · `test/promoRules.test.ts` · `test/vip.test.ts` |
| `promoWagerScope` | `src/lib/promoSweepExecutor.ts` · `src/lib/promoInvocationExecutor.ts` · `src/lib/promoExecutor.ts` · `scripts/e2e-promo-operability.ts` · `test/wagerVenueSpec.test.ts` |
| `resolveWagerBpsFromScope` | **只有 `test/wagerVenueSpec.test.ts` · `test/vip.test.ts`** |
| `xpForBet` | `src/lib/vipXp.ts` · `src/lib/vipRewards.ts` · `src/lib/lottery.ts` · `scripts/e2e-promo-siblings.ts` · `test/vipXpCoef.test.ts` · `test/vip.test.ts` |
| `resolveRebate` | `src/app/api/admin/game-plane/effective/route.ts` · `src/lib/vipView.ts` · 4 个 test |
| `rebateRowKeys` | **`src/lib/retiredMechanisms.ts`** · `test/rebatePlayerView.test.ts` · `test/gameVendorLevel.test.ts` |
| `gameXpBps`(3)· `rebateSource`(4)· `effectiveKnob`(3)· `REBATE_LAYERS`(2)· `gameWagerBps`(2)· `scopedWagerStep`(3)· `gamesWithOwnRebate`(2)· `rebateKeysOf`(1)· `planeKeysOfRow`(3)· `gameOwnRebate`(1) | 只数了个数,**你自己列** |

`gamePlaneKeys(` 的调用点(9 个文件):
`api/admin/game-plane/effective/route.ts` · `games/engine.ts` · `integrations/cryptogame/wallet.ts` ·
`integrations/elitehubz/wallet.ts` · `lib/cryptogameRecon.ts` · `lib/gameCategories.ts` · `lib/lottery.ts` ·
`lib/pendingRounds.ts` · `lib/wagerPlayerView.ts`

**你要产出的第一份东西是一张分类表**,每个导出归三类之一,**每一类都要给出判定它的命令与输出**:

| 类 | 含义 | 处置 |
|---|---|---|
| **A · 还活着** | 生产路径真的在读它 | **留着**,并说明为什么(尤其 v1 快照那一支) |
| **B · 只剩测试/脚本在引用** | `src/` 里没有生产调用点 | **谨慎删** —— 先按纪律 ②″ 证伪一次「留下的那条」 |
| **C · 死的** | 一个引用都没有 | 删 |

⚠️ **我给的上表是 grep 的原始输出,不是分类。**
「某个文件引用了它」**不等于**「生产路径在读它」—— 可能是注释、类型、或已经改道的旧调用。
**逐个打开看**(上一张单实撞:我把 `plan.vipXp` 读成「存下来的值」,而它是调用方现算的;
我数出 36 条守卫要求跟着改,而它们把那个函数注入成桩、根本看不见口径变化)。
**你查出来的与我上表不一致时,以你的为准,并在回报里点出来。**

## 3. 我注意到两处、但**没有下结论**的东西

**① `生效值总览` 页此刻还显示一列「返水(五层)」。** 取证:T12 实机报告里的表头是
`游戏 / 归属场馆 / 归属原因 / 有效投注系数 / 返水(五层)`,而 `resolveRebate` 的引用里
正有 `api/admin/game-plane/effective/route.ts` 与 `src/lib/vipView.ts`。
**问题**:五层退役之后这一列显示什么?**这是产品判断,不是我能替你定的** ——
选项大致是「换成场馆表算出来的生效值」或「整列去掉」。**在回报里说你选了哪个、为什么**,
若你判断该由 PO 定就写清楚、别自己拍。

**② `src/lib/retiredMechanisms.ts` 引用了 `rebateRowKeys`。** 那是**退役词登记表**本身 ——
它很可能正把这个符号登记成「不许回来」。**删符号之前先读那一处**:
删错了会让守卫恒真(它扫的名字不存在了),那比不扫更糟。

## 4. 完成判据

- [ ] 🔴 **分类表已产出**:每个导出归 A/B/C,**每条带判定命令与输出**;`gamePlaneKeys` 9 个调用点同样逐个分类。
- [ ] 🔴 **v1 快照解析仍然成立**(PRD §0):一笔 `v` 缺失的存量奖金,打码进度推进与本单**改动前逐位相同**。**真拿一笔旧快照跑。**
- [ ] 🔴 **每删一条路,当场把留下的那条拆一次看红不红**(纪律 ②″)。**逐条贴证伪记录** —— 只写「删了、全绿」不算数,那正是这条纪律说的假绿。
- [ ] **`config.gamePlane` 的 zod 与合并逻辑**:处置写清楚。⚠️ 那条 PUT 对它是**按层整块替换**,
      而**存量租户的库里还有这份数据** —— 删 zod 之后它就再也写不进去了,但**已有的值还在**。
      说清「留着不读」还是「连数据一起清」,后者要回答「存量有多少行、谁来清、什么时候清」(改动策略那三问)。
- [ ] **生效值总览那一列**已处置(见 3.①),且**页面仍然能回答「哪些游戏未归属 / 系数为 0」** ——
      那是这两件静默事故的唯一信号面,不许在这一单里弄丢。
- [ ] **退役词登记**:代码面把三个旧页名与「五层继承」「默认层」钉住。
      ⚠️ **文档面那一半留给收口单**(战役目录还活着,台账与派单里必然原样写着旧名 —— 那是决策记录不是活指引)。
      **别为了让守卫绿去改台账。**
- [ ] **「有效投注系数」补进部署指南的配置清单**(收口清单第 6 条):它**一个旋钮决定三样钱**
      (返水计提 / 打码进度 / 成长值),而新租户上线时运维在清单上找不到它。
      ⚠️ `docs/deployment-config.md` 是**生成物**,改源 `deploymentConfig.ts`;那份 md **可能是别人的在途文件**,开工前 `git status` 查。
- [ ] **文档收口**:`change-map.md`「改返水/打码/成长要动哪几层」· `data-model.md` · `flows.md` · `product-architecture.md` 按新链路改写。
- [ ] **四块回归全绿**:`e2e-settle-batch` · `e2e-refund-wagering` · `e2e-venue-materialize` · `e2e-rebate-venues` · `e2e-wager-venue`。
- [ ] 收尾:`typecheck` · `npm test` · `docs:check` 全绿,**`; echo "EXIT=$?"` 收尾,不许接 `head`**。
      **基线在你开工那一刻的干净检出上量**(命令与数字写进回报),收尾对比**没有新增红**。
      ⚠️ 已知:别条战役的台账在**已提交状态**上有 2 条红,**主树是绿的**(对方修复未提交)——**那不是你的**(L-46)。
- [ ] 守卫**写完立刻证伪**;`cp` **当时那一刻**的备份,**恢复命令里不许出现 `git`**。

## 5. 文件触碰面

```
src/lib/gamePlane.ts             ← 拆五层那部分;**v1 快照那一支按第 1 节留着**
src/lib/gameCategories.ts        ← gamePlaneKeys 的去留(它是 9 个调用点的源头)
src/app/api/admin/tenant/route.ts ← config.gamePlane 的 zod 与合并
src/app/api/admin/game-plane/effective/route.ts · src/lib/vipView.ts ← 生效值总览那一列
src/lib/retiredMechanisms.ts     ← 退役词登记(代码面那一半)
src/lib/deploymentConfig.ts      ← 系数进配置清单(收口清单 #6)
上表里判成 B/C 的那些文件        ← 逐个处置
docs/change-map.md · data-model.md · flows.md · product-architecture.md
test/ · scripts/e2e-*            ← 夹具与守卫跟着改
```
**不许出现在提交里**:返水与打码的**判定逻辑** —— `rebateAccrual.ts` · `rebate.ts` · `venues.ts` · `venueSpec.ts` ·
`turnoverCoef.ts` · `wagerVenueSpec.ts` · `wagerScopeView.ts` · `wagerPlayerView.ts` · `materialize-venues.ts`。
⚠️ **只禁逻辑,不禁文案** —— 这几个文件里的注释/文案若因本单改名而过期,**改它是对的**
(本战役已两次判定通过:D-74 / D-79),在回报里贴逐行 diff 自证零逻辑改动即可。

⚠️ **第 2 节那张表是 grep 原始输出,不是我的分类。差异当场说,以你查出来的为准。**

## 6. 规矩摘要

① 只 `git add` 自己的路径,**禁 `-A` / `.`**;
② **`git add` 与 `git commit` 写在同一条命令里**(L-43);
③ 证伪在**独立 worktree**,主树别人的在途文件一个不许动(**含 `git stash`**);
④ **worktree 清理只用 `git worktree remove --force`**,绝不对其路径 `rm -rf`。

**本单专属**:
⑤ **开工与收尾各跑一次 `ls /Users/luckin/Documents/AI/betting-saas/node_modules | wc -l`**,写进回报;不一致立刻停手上报(L-31)。
⑥ **绝不对生产库跑写操作**;验证在 `betting_test`,**命令行显式指定 `DATABASE_URL`**。
⑦ **`docs/*.md` 开工前逐份 `git status` 查**;在途的不碰。**CHANGELOG 归指挥官写**(D-73)。
⑧ **要判一个 `*.gen.*` 产物新不新,读文件、不跑脚本**(L-34)。
⑨ **删任何东西前跑血缘 grep,并打开命中处读上下文** —— grep 告诉你名字出现在哪里,**不告诉你它在那里是什么**(L-48,上一张单实撞两次)。
⑩ 动 `vipXp` / `vipRewards` / `lottery` / `promo*` 前读 `src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md`。

## 7. 验收方式

- 指挥官**对着提交核**(干净 worktree 检出跑三项判据 + `git show --stat`)。
- **生效值总览页由 PO 实机看**(它是两件静默事故的唯一信号面)。
- C 阶段收口后**不另开关卡验收**(PO 的 Q3 定案);**CHANGELOG 由指挥官写**。
- 条款就是第 4 节。

## 回报请写清
1. **那张分类表**(第 2 节,每条带命令与输出);2. 逐条对第 4 节自评(**三条 🔴 各贴记录**);
3. **每删一条路的证伪记录**(纪律 ②″);4. **生效值总览那一列你怎么处置的、为什么**;
5. **`config.gamePlane` 存量数据怎么办**;6. 触碰面差异(**当场说;我的表与你跑的不一致以你的为准**);
7. 依赖目录两次计数;8. **自曝**,没有就明写「这轮没有」。
