# task-18 · 退役「PP 电子」(数据面 + 文档收口)

> **单任务**,接在 **task-17(代码面)之后**。PO 2026-09-04 拍板大档退役。
> ⚠️ **本单不许在 `betting`(生产库)上执行任何写操作** —— 只产出 SQL 交 PO,自己只在 `betting_test` 上验。

## 1. 背景

见 task-17 §1。代码面退役之后,库里还留着 PP 电子的痕迹:

| 对象 | 生产库 `betting` 现存(2026-09-04 只读点过) | 怎么处置 |
|---|---|---|
| `ProviderGame` provider='pragmatic' | **8 款** | **删**(目录行,非资金数据) |
| `TenantGame` 指向那 8 款且 published | **1 款**(test1) | **删/下架** |
| `ProviderGameToken` provider='pragmatic' | **13 枚** | **删**(启动令牌,1 小时过期的临时物) |
| `ProviderTransaction` provider='pragmatic' | **20 笔**(BET 10 计 41500 · WIN 10 计 33728) | **🔴 绝对保留** |
| 相关账本分录 | **12 条** | **🔴 绝对保留** |
| `SystemState` 的 `ppDemo.adminOn` 等键 | 视 task-17 结果 | 删(开关已无消费方) |

**为什么流水与账本一行都不能删**:那是**真实发生过的资金事实**(即便是联调数据)。
账本是双分录、按分录求和推导余额与报表 —— 删任何一条都会让历史余额算错,而且**账目仍然"平"**,查不出来。
`.claude/rules/money-and-ledger.md`:冲正都只能写反向分录,不许改状态位,更不许删。

**顺带的后果要写清楚**:目录行删掉之后,那 20 笔流水的 `gameCode` 会指向一个**不存在的游戏** ——
后台「游戏记录」页要能容忍(显示原始码即可,不许 500)。**这一条要实测**。

## 2. 范围 + 明确不做

**范围**
- 产出一支**幂等、可反复跑、带 dry-run** 的清理脚本(照 `scripts/rewards-backfill.ts` 那种形状),
  只删目录/上架/令牌三类行,**明确不碰流水与账本**
- 在 `betting_test` 上真跑一遍(先 dry-run 看清单,再执行,再复跑确认幂等)
- **把对 `betting` 的执行交给 PO**:给出准确的命令与预期影响行数,写进 `docs/handover-deployment.md`
  的「漏了会静默失效」那节(它是**一次性运维动作**)
- 文档收口:`docs/product-architecture.md`(状态唯一来源)· `docs/integrations.md` ·
  `docs/deployment-config.md` 的源 `deploymentConfig.ts`(PP 那几个 env 项现在连"已退役"都不该留)·
  `.env.example` · `docs/features.gen.py` 的 `ROWS` · `docs/knowledge-base-player.md`(玩家侧口径:
  以前能看到的那款没了)· `docs/roadmap.md`(盘点 #9 可以移出)· `docs/CHANGELOG.md`
- **`src/app/globals.css` 顶部那块旧 Nova 令牌**:它是专门给 `play/pp` 外壳与 `MockPPGame` 留的
  (`.claude/rules/frontend-aurora.md` 明写),那两个东西已被 task-17 删掉 →
  **这块令牌现在可以删了**。⚠️ **但那个文件搜索线在途** —— 开工时 `git status` 看它还在不在途:
  在途就**只在回复里点名并写进 roadmap**,不要动

**明确不做**
- **不删 `ProviderTransaction` 与任何账本分录**
- 不在 `betting` 上跑任何写操作
- 不碰 EliteHubz 下的 Pragmatic Play 厂牌数据

## 3. 完成判据

- [ ] 清理脚本:**dry-run 默认**,要显式参数才真删;**幂等**(跑第二遍影响 0 行);
      脚本开头断言连接串,**在 `betting` 上直接拒绝执行**(照 `scripts/e2e-solvency.ts:26` 的反向)
- [ ] 脚本里有一条**硬断言**:执行前后 `ProviderTransaction` 与 `JournalEntry` 的行数**必须不变**
      (变了就整体回滚并报错)—— 这是本单最重要的一条
- [ ] 在 `betting_test` 上:dry-run 清单正确 → 执行 → 复跑影响 0 行 → 流水与分录行数前后一致(贴数字)
- [ ] **实测**:删完目录行之后,后台「游戏记录」页面对那 20 笔"孤儿 gameCode"**不报 500**
      (🖥 这一条要开浏览器,或至少打接口看响应)
- [ ] `docs/handover-deployment.md` 已加这条一次性动作,写明命令、预期行数、**漏做的表现**
- [ ] 文档逐份回写;`npm run docs:check` 绿
- [ ] `npm run typecheck && npm test` 退出码 0
- [ ] `docs/CHANGELOG.md` 最上方独立成段;`npm run check:changelog` 绿
- [ ] **给 PO 的交付**:一段可直接执行的命令 + 预期影响行数 + 回滚说明(目录行可由目录同步重建吗?
      **PP 已无适配器,重建不了 —— 这一点必须明说**,所以执行前建议 PO 先备份那三张表的相关行)

## 4. 文件触碰面

`scripts/`(新清理脚本)· `docs/{handover-deployment,product-architecture,integrations,knowledge-base-player,roadmap,CHANGELOG}.md` ·
`docs/features.gen.py` · `src/lib/deploymentConfig.ts` · `.env.example` · 可能 `src/app/globals.css`(见上,视在途状态)

## 5. 规矩摘要

**并行会话**:提交只 `git add` 自己动过的路径,**禁 `git add -A`**;在途文件清单同 task-17 第 6 节。
**合 master / 推远端只等 PO 点头(PO 已说:先别推)**。

**必读 rule**:`.claude/rules/money-and-ledger.md`(**本单的红线全在这里**)· `.claude/rules/change-discipline.md`
(尤其「①‴ 拿量下结论前先问这批数据是什么」——那 20 笔是联调数据,但**它们仍是真实的账本事实**)。

**绝不**:重置或对 `betting` 跑任何破坏性操作;删账本分录或流水;`git add -A`。

## 6. 验收方式

- **自验**:第 3 节逐条;**「流水与分录行数前后一致」必须贴前后数字**
- **谁验**:PO —— 且 **`betting` 上的执行由 PO 亲自做**,本单只交付脚本与命令
