# T04 · 快照接线 + 生效值总览标红 + E2E 夹具

> 战役 plan:`docs/campaigns/2026-09-09-系数按场馆定价/plan.md` · **考纲 = PRD(定稿冻结)**:
> `docs/prd/2026-09-08-turnover-coef-by-venue.md` —— 读完 **§3.3 / §7 风险①⑧**。
> 前置 **T01 `e1d6029` 已核实完成**。

> ⚠️ **本单已缩范围(裁决 D-82)**:原范围里的「v2 快照两形状」与「物化脚本写 `byGame`」
> **T01 顺手做掉了**(裁决 D-81 接受)。**别重做**,先读 `e1d6029` 的 diff 确认现状。
> ⚠️ **勘误 E-1**:PRD §3.3 的 `resolveWagerBpsFromScope` **函数名错了**,真正的三态样板是
> `src/lib/wagerVenueSpec.ts:178` 的 `resolveWagerBpsV2`。

## 1. 背景

未归属的游戏现在语义是 **0** —— 不返水、打码 0%、**经验也不涨**(PO 2026-09-09 改判)。这是三个旋钮第一次同向。

而未归属**对运营几乎是静默的**:生效值总览页是它**唯一的信号面**。本单把那个信号补齐,并把新路径的 E2E 覆盖补上。

## 2. 范围 + 明确不做

### 做
1. `src/lib/wagerVenueSpec.ts:173` 接线(**venueKey 就在同一个函数的参数里**,一行的事)。
2. 生效值总览:标红 + 文案改口径 + 那条接线。
3. **E2E 夹具**(PRD §7 风险⑧)。

### 明确不做
- **不重做 T01 已交付的快照形状与物化脚本**。
- 不碰经验/计提接线(T02)、不碰接口与后台配置页(T03)、不碰文档知识库(T05)。

## 3. 交付物

### 3.1 快照接线(一行)
`resolveWagerBpsV2` 里 `coefBpsOf(scope.coef ?? {}, gameCode)` 现在传的是 `{ venueKey: undefined }`。**venueKey 就在这个函数自己的参数里**(第 ③ 步在用),接上即可。三态语义与本函数既有的三态**完全一致**,照它自己那套写。

### 3.2 生效值总览:标红 + 文案

现在标红只说「不返水、打码贡献 0%」。**未归属现在还多一样后果:经验也不涨。**

- 文案改成三样齐:**不返水 · 打码 0% · 经验也不涨**。
- 说清**是哪一步没做**,并保留既有的「去『游戏管理 · 场馆』页补行或启用对应的场馆行」。
- 那条 `coefBpsOf` 的 TODO 接线:`attributeGame` 是**同步**的、拿不到「查库失败」档,所以这里只会是 `string | null`(T01 交回)。

⚠️ 这张表**取不回来时不许静默留空** —— 既有代码已经处理过(「下面显示的不是『没有未归属』,是『没看到』」),别改坏它。

### 3.3 E2E 夹具(**本单最容易被忽略、也最危险的一条**)

现有两个夹具**都是平表**:
```
scripts/e2e-rebate-venues.ts:239   turnoverCoef: { [G.coef]: 5000 }
scripts/e2e-wager-venue.ts:45      turnoverCoef: { baccarat: 5000 }
```
兼容读会让它们**照常全绿** —— 而它们测的全是**旧路径**,`byVenue` 那条新路**一条 E2E 都没走过**。这正是「绿的理由与要验的东西无关」。

**两条都要做,不是二选一**:
- **`e2e-wager-venue.ts` 的平表故意留着**,并在夹具旁写明「**这是 legacy 形状,故意的,别改成新形状**」—— 它是兼容读的唯一 E2E 载体;
- **`e2e-rebate-venues.ts` 转成新形状**(`byVenue` 配一行 + `byGame` 配一条例外),**并加一条「新游戏进该行、不做任何配置就继承行价」的用例** —— 那是整个战役的核心目的。

⚠️ 若新增 E2E 文件,**必须登进回归聚合器** `scripts/test-rewards.mjs`(守卫钉着「写了不跑等于没写」)。

## 4. 完成判据

- [ ] `resolveWagerBpsV2` 传真实 `venueKey`;`grep -rn "TODO(T02/T03/T04)" src/lib/wagerVenueSpec.ts` 归零。
- [ ] 总览标红文案含**三样后果**;「取不回来」那一档仍然说得出「不是没有,是没看到」。
- [ ] **E2E:新形状那条真的走了 `byVenue`**(断言取值来自行价,不是例外、不是默认)。
- [ ] **E2E:新游戏进已定价的行,零配置继承行价** —— 战役核心目的,单独一条。
- [ ] **E2E:legacy 平表那条仍然绿**,且夹具旁写明「故意留旧」。
- [ ] 新增/改动的 E2E 都在 `scripts/test-rewards.mjs` 里。
- [ ] **证伪**:把 `e2e-rebate-venues` 的行价删掉 → 「自动继承」那条必须红。
- [ ] `typecheck` · `npm test` · `docs:check` 全绿,**`; echo "EXIT=$?"` 收尾,不许接 `head`**。已知别条战役 2 条红,**不是你的**。
- [ ] E2E 跑在 **`betting_test`**,**绝不对 `betting`(生产库)做任何写入**。

## 5. 文件触碰面
```
src/lib/wagerVenueSpec.ts(一行)
src/app/admin/game-plane/GamePlaneForm.tsx · src/app/api/admin/game-plane/effective/route.ts
scripts/e2e-rebate-venues.ts · scripts/e2e-wager-venue.ts · scripts/test-rewards.mjs
test/
```
⚠️ 指挥官查的,不是全部。**差异当场说,以你查出来的为准。**

## 6. 规矩摘要
① 只 `git add` 自己动过的路径,禁 `-A` / `.`;**add 与 commit 同一条命令**。
② 证伪在**独立 worktree**;主树别人的在途文件一个不许动,**含 `git stash`**。
③ 恢复**只用改动前那一刻 `cp` 的备份**,命令里**不许出现 `git`**。
④ **不要跑 `npm run build`**。⑤ 开工与收尾各跑一次 `ls node_modules | wc -l`。
⑥ **T02 / T03 可能在并行** —— 不认识的路径不碰。

## 7. 验收方式
指挥官对提交跑判据 + 复核证伪。条款就是第 4 节。

## 回报请写清
1. 逐条自评;2. 证伪记录;3. E2E 新增/改动清单 + 聚合器登记位置;4. 触碰面差异;5. 依赖目录两次计数;6. **自曝**,没有就明写「这轮没有」。
