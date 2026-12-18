# T14 · 收尾:360 抽屉过期说法 + 未做项登进任务池

> 战役「注单编号与状态整改」第 14 单(收尾单)。**本单自包含**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-08-注单编号与状态/plan.md`(裁决 D-121 · D-133 ③ · D-139)。**从 master 起分支**(`eb16f63` 或更新)。

## 1. 背景

战役的露出已全部合入(后台 T06 · 玩家端 T07 · AI 客服与六合彩玩家页 T08 · AI 客服换源 T09)。收口前还剩两件:
- **用户 360 抽屉「三方注单明细」有三处过期说法**:还写着「只有 cryptogame 厅有,PP 厅没有」。实际上 EliteHubz 的注单也在拉(T06 回报 ④,
  `src/lib/cryptogameOrders.ts` 同时处理两家),而 PP 厅已于 2026-09-04 退役。运营看到这句会以为 EliteHubz 玩家的空白是正常的。
- **三件本战役不做的事要登进任务池**(`docs/roadmap.md`),否则收口后它们只活在台账里、没人会再看。

## 2. 范围 + 明确不做

### A · 360 抽屉的过期说法(三处)
- `src/app/admin/users/Profile360Drawer.tsx:124` 注释「覆盖面不对称必须写在脸上:只有 cryptogame 厅有,PP 厅没有」;
- 同文件 `:156` 空态文案「这位玩家在 cryptogame 厅没有注单记录 —— 也可能他只玩了 PP 厅或自研游…」(运营看得见的一句);
- `src/lib/adminRoundDetail.ts:18` 注释里引用的「与 360 画像里『只有 cryptogame 厅有…』」。
改成**如实描述当前拉单覆盖哪几家**:先取证(哪几家的注单会进 `ProviderBetOrder`、由谁拉)再写,**不要照派单猜**。
提到已退役的 PP 时,遵守已退役机制守卫(`test/retiredMechanisms.test.ts`)的规矩:同一行写明它已退役,或干脆不提。

### B · 任务池三条(`docs/roadmap.md`,照文件现有表格式「| 事项 | 规模 | 价值 | 说明 |」)
1. **平台(超管)跨租户按注单号查**(PRD §3.7;D-139,PO 2026-09-11 定进任务池):今天平台运营要进对应租户后台才能按号查。
2. **AI 客服三方旧单号兼容哪一版去掉**(D-133 ③):T09 换源后 `filters.id` 同时认旧的拉单表 id,保留一版;去掉时把 `legacyBetOrderBet` 与对应守卫一起删,版本由 PO 定。
3. **「超时」判据两处实现统一**(D-121):悬单表 `pendingRoundsSpec` 用 `<`、注单页 `adminRoundSpec` 用 `>=`,差一毫秒;下一次碰悬单表判据时收成一份。
放 Next 还是 Later 由你按价值定,每条写出处(裁决编号)。遵守 roadmap 顶部约定(只列未做的事)。

### 明确不做
- 不改任何判定代码(只改注释与一句空态文案);不改 360 抽屉的表格列;不改其它页面;不写 `docs/CHANGELOG.md`(D-73)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `src/app/admin/users/Profile360Drawer.tsx`(注释 + 空态文案)· `src/lib/adminRoundDetail.ts`(注释) |
| 2 | `docs/roadmap.md` 三条 |
| 3 | 实机记录 `docs/campaigns/2026-09-08-注单编号与状态/verify/task-14/实机记录.md`(§4) |

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 未做项 → 计划源 | ✅ | `docs/roadmap.md` 三条(§2 B) |
| 新增 / 改后台页面 | ✅ | 空态文案改了一句 → 按 `docs/operations.md`「后台页面的实机验收」看一眼(§4) |
| 改了 schema / 业务流程 / 新模块 / 功能状态 / 功能清单 / 知识库 / 交接文档 | ❌ | 本单只改注释、一句运营文案与计划源 |
| CHANGELOG | ❌(不归你) | D-73 |

### 取证(master `eb16f63`,2026-09-11,指挥官核过)

```
$ grep -rnE '只覆盖|cryptogame 厅|仅覆盖' src/
src/app/admin/users/Profile360Drawer.tsx:124:  * **覆盖面不对称必须写在脸上**:只有 cryptogame 厅有,PP 厅没有(对方无同类接口)。
src/app/admin/users/Profile360Drawer.tsx:156:  ? <Text type="secondary" …>这位玩家在 cryptogame 厅没有注单记录 —— 也可能他只玩了 PP 厅或自研游…
src/lib/adminRoundDetail.ts:18:  * … 与 360 画像里「只有 cryptogame 厅有 …
$ grep -nE '任务池|^## ' docs/roadmap.md
1:# 产品路线图 + 任务池(Now / Next / Later)       23:## ⏭ Next(留存 / 运营增强)       131:## 🗓 Later(差异化 / 规模化)
表格式:| 事项 | 规模(S/M/L) | 价值(🔴/🟡/🟢) | 说明 |
D-121(plan.md):悬单表 pendingRoundsSpec.ts:286 用 firstBetAt < cutoff,注单页 adminRoundSpec.ts:133 用 >=
```

## 4. 完成判据

- [ ] 三处说法与**当前真实的拉单覆盖面**一致;回报里写出你据以判断的取证(哪几家、谁拉)。
- [ ] `test/retiredMechanisms.test.ts` 与全量 `npm test` → `EXIT=0`(master 现在全绿,`# tests` 只增不减);`npx tsc --noEmit`、`npm run docs:check` → `EXIT=0`。
- [ ] roadmap 三条都在、各带出处;本单若新增守卫(非必须),守卫两个方向都要断(拿掉已知实例必红 · 构造反例必红)。
- [ ] **实机**(`next dev` + `betting_test`):打开一位没有三方注单的玩家的 360 抽屉,空态那一句显示新文案;本单**不改表格列** ——
  实机记录里写一句确认 360 抽屉的列宽 / 横滚(`scroll.x`)/ 行高与 T06 实测相同、控制台零报错。

## 5. 文件触碰面

```
src/app/admin/users/Profile360Drawer.tsx
src/lib/adminRoundDetail.ts
docs/roadmap.md
docs/campaigns/2026-09-08-注单编号与状态/verify/task-14/   (新,实机记录)
```
**不碰**其它 `src/` 文件、`prisma/`、任何派单与 plan、`docs/CHANGELOG.md`。

## 6. 规矩摘要

- 从 master 起分支,在自己的 worktree 里做;开工先 `git -C /Users/luckin/Documents/AI/betting-saas status --short -- <§5 每个路径>`,有在途就停下来回报(`docs/roadmap.md` 是多会话高频写入面,尤其要查)。
- 只 `git add` 自己动过的路径,禁 `-A`;暂存区校验与提交写在同一条命令里。
- 不合并、不推远端;不跑 `npm run build` / `prisma generate` / `db push`;实机只连 `betting_test`。
- 守卫红了三不许(②ᵈ);提到已退役机制的名字时同一行带退役说明。
- 复杂命令写成 `bash` 脚本、带 `set -euo pipefail`;变量紧挨中文或冒号时一律写 `${…}`。

### 提交
```
T14 收尾:360 抽屉拉单覆盖面说法更正 + 任务池三条(平台跨租户查号 · 旧单号兼容去留 · 超时判据统一)
```

## 7. 验收方式

指挥官按协议 §8.3 核;合入等 PO 点头。回报固定五段:① 做了什么(新文案原文)② 物证(命令末行带 `EXIT=`;实机记录路径)③ 停下来的问题(没有写「无」)④ 未做的与原因 ⑤ 自曝(没有写「这轮没有」)。
