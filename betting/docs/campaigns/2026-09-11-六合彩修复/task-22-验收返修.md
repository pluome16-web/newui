# T22 · 包 A 关卡验收返修:F-1 / F-2 / F-3 / F-4

> 战役「六合彩修复」验收返修单(**B 档** · 一处守卫 + 两处后台页 + 两句文案,不碰资金逻辑、不动 schema)。**本单自包含**,新会话零上下文可直接开工。
> 来源:`docs/reviews/REVIEW-六合彩包A-2026-09-12.md`(🟡 有条件通过)。PO 2026-09-12 定:**三条都修**(裁决 D-197)。
> **从 master 起分支**(取当前 master,不要用 `origin/master` —— 远端现在解析不了,缓存的旧线少十几个提交),在自己的 worktree 里干活。

## 1. 四件事

### F-1 · 「口径只有一份」没有被守卫钉住(🟡 防复发)

验收会话做了这个考题:**保留全部原调用**,只在 `LotteryDrawsClient.tsx` 里**另加**一份自己写的判定(还故意含明令禁止的 `SETTLING` 档):

```ts
function canVoidSecondSource(status: string): boolean {
  return status === 'CLOSED' || status === 'ENTERED' || status === 'OPEN' || status === 'SETTLING';
}
```

```
npm test   EXIT=0   # tests 4786 / # pass 4786 / # fail 0     ← 全绿
```

原因:守卫 ⑧a(`test/lotteryVoidRequest.test.ts:215`)断的是**「文件里出现过 `canDrawAction(`」**——它保证「还在调那张表」,不保证「没有别的来源」。**删一处会红,加一处照样绿**,而加法方向正是这类断言的盲区。

**这是同一形态第二次**(第一次是 T05 的 ⑬「两项都从同一个读口取数」,当时的修法是**枚举式**:`assert.deepEqual(lotteryFetches, ['/api/admin/lottery/todo-count'])`)。按本仓库「同一形态第二次出现就升级成机器判据」的规矩,这次要装。

要做的:

- 把 ⑧a 改成**枚举式**:两个后台页里「按期次状态决定某个动作可不可用」的来源**必须恰好是动作表**,新增第二来源要红。参照 `test/lotteryTodo.test.ts` ⑬ 的写法(用别的原理算出来的事实 + `deepEqual` 一个完整清单,而不是 `match` + 计数)。
- **有一处例外必须显式登记、不许静默放过**:开奖管理页用 `st === 'ENTERED' && canReview` 决定审核按钮的**显隐**,而**置灰**仍走 `explainDrawAction`。验收会话核过这是**有意的**(直接用动作表会让按钮消失,而规范要求「点不动的按钮要说得出为什么」),喂数据跑也确认两者今天一致。**登记它 + 写清理由**,别把它当缺陷改掉。
- **数同类**:`test/lotteryTodo.test.ts` 的 ⑧⑨⑩ 是同一形状(「调了共用读函数」),验收会话**按形态推断为真但未实测**。你去实测一遍(同样的注入手法),同形就一起改成枚举式;不同形就在回报里说明为什么。
- **两个方向都要断**:拿掉已知实例必红 · **按上面那段注入第二来源也必红**,且报错文案点名新来源(纪律 ②ᵉ)。

### F-2 · 期次管理页「结算中」那一行操作列是空格子(⚪ 体验)

实测元素数:其余状态的行 3 / 2 / 1 个按钮,**`SETTLING` 那行 0 个**。而**同一批交付的开奖管理页对同一状态渲染了占位**(`src/app/admin/lottery/LotteryClient.tsx:175-180`):`<Tooltip title="结算中:…"><Text type="secondary">—</Text></Tooltip>`。

同一条规矩(`.claude/rules/admin-design.md`:**一格里元素的「数量」不许随数据变,没有值时要占位渲染「—」,不能整个消失**)做了一处、漏了一处 —— 纪律 ②⁷ 的形态。

要做的:期次管理页对 `SETTLING` 渲染同款占位 + 说明(文案按那一页的语境写,**别照抄**开奖管理页那句 —— 见 F-3,那句本身要改);加一条守卫钉**两页对同一状态都有占位**(两页各钉一条,不许合并成「至少有一处」)。

### F-3 · tooltip 指着租户够不着的页(🟡 运营预期)

`src/app/admin/lottery/LotteryClient.tsx:177` 那句结尾写着:

> 「…超过十分钟还没完成时,**「服务状况」页会亮黄灯**。」

实测:租户的 `/admin/services` 里「降级」字样出现 **0 次**,页面顶部反而明写「(后台定时任务由平台统一运行,在平台后台查看)」;代码侧一致 —— `src/lib/serviceHealth.ts:549` 把 `cron: await cronHealth()` 放在 `platform:` 那一路,与 `tenants:` 分开。**黄灯在平台侧,而被这句话指路的人在租户侧、进不去平台后台。**

与本战役 T02 刚修掉的「服务状况页教运营去作废,而封盘后作废按钮根本不存在」是同一形态:**指路话指向一个自己够不着的地方**。

要做的(**本单只改这一句文案**):

- 改成**不指向租户够不着的页**、也**不指方位**(玩家端那条「说入口的名字,不指方位」的判据在后台同样适用):说清「超过十分钟仍未完成属异常,平台侧会收到告警」并给租户运营一个**他做得到的动作**(例如联系平台运维),别让他去翻一个看不到那条信息的页面。
- ⚠️ **不许**顺手去改租户侧服务状况页让它显示这条降级 —— 「该不该让租户看到六合彩结算滞留」是**产品决定**,PO 已定并进 **T06**(那一单本来就是「每条降级声明处置方(平台 / 租户),声明为租户的必须能指到租户后台落点」)。本单碰了就是替 T06 做决定。

### F-4 · 冲正站内信「只押和局」那一档有重复句(⚪ 文案)

`src/lib/lotteryDrawActions.ts:223` 那一档拼出来的正文是:

> 第 X 期已整期冲正(开奖结果有误)。本期您的投注 $a、派彩 $b(含和局退回的本金)均已撤销,**本期已整期冲正**,您的余额不受影响。详情见…

`body` 开头已经说过「已整期冲正」,`netCents === 0n` 那档的 `tail` 又说了一遍。另外两档的 `tail`(`余额增加 $X。` / `余额减少 $X。…`)不重复。

要做的:去掉那半句重复(只留「您的余额不受影响。」这类表述),**三档措辞各钉一条守卫**。⚠️ **那条「净额为 0 不许写『本金已退回』」的判据不许动** —— 它是 T02 用一次真缺陷换来的(代码注释里写着理由),改文案时别把它一起抹掉。

## 2. 明确不做

- 不改租户侧服务状况页、不碰 `src/lib/serviceHealth.ts`、不碰 `src/lib/cronDegraded.ts`(F-3 的产品决定与那 6~14 处 markdown 星号都归 **T06**);
- 不动 `prisma/schema.prisma`,不跑 `prisma generate` / `db push`;
- 不碰 `src/lib/lottery.ts` 的结算 / 作废逻辑(本单一行资金代码都不改);
- 不改开奖管理页那处「显隐用状态、置灰用表」的写法(F-1 里说明的那个**有意**例外);
- 不写 `docs/CHANGELOG.md`(B 档一条,由指挥官在合入时写);
- 不碰 `docs/reviews/REVIEW-六合彩包A-2026-09-12.md`(验收报告定稿即冻结)。

## 3. 交付物

| # | 交付物 |
|---|---|
| 1 | `test/lotteryVoidRequest.test.ts`(⑧a 改枚举式 + 例外登记)· 可能还有 `test/lotteryTodo.test.ts`(数同类的结果) |
| 2 | `src/app/admin/lottery-draws/LotteryDrawsClient.tsx`(F-2 占位)· `src/app/admin/lottery/LotteryClient.tsx`(F-3 文案) |
| 3 | `src/lib/lotteryDrawActions.ts`(F-4 文案)+ 三档措辞守卫 |
| 4 | 证伪摘要 + 实机记录 `docs/campaigns/2026-09-11-六合彩修复/verify/task-22/` |

### 文档回写(照 Doc Maintenance 表逐行过,回报里逐行说命中没命中)

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| schema / 业务流程 / 新模块 / 新功能 | ❌ | 都不动 |
| **玩家侧规则 / 状态词 / 口径** | **要判** | F-4 改的是**发给玩家的站内信正文**。去 `docs/knowledge-base-player.md` 看有没有「整期冲正」相关说法与它对得上;有就同步,没有按它顶部的写法约定判断要不要补 |
| 新增 / 改后台页面 | ✅ | 实机(§4) |
| CHANGELOG | ❌ | 指挥官写 |

## 4. 完成判据

- [ ] F-1:**注入第二来源必红**,且报错点名新来源;拿掉已知实例也必红(**两个方向都要断**)。例外那一处有显式登记与理由。`lotteryTodo` 的同类实测过,结论写进回报。
- [ ] F-2:两页对 `SETTLING` 都渲染占位,**各钉一条守卫**(不合并);实测两页该行元素数都 ≥1。
- [ ] F-3:那句话不再指向租户看不到的页,也不指方位;改完**自己去租户后台读一遍那句话**,确认它说的动作租户做得到。
- [ ] F-4:三档措辞各有守卫;「净额为 0 不许写『本金已退回』」那条判据仍在、仍会红。
- [ ] 全量验证:`npx tsc --noEmit` → `EXIT=0`;`npm test` → `EXIT=0`(`# tests` 基线 **4786**,只增不减);`npm run docs:check` → `EXIT=0`;`npx tsx scripts/e2e-lottery.ts` → `EXIT=0`。**判绿只认退出码**,采证写 `cmd > f 2>&1; echo "EXIT=$?"`(纪律 ①″)。
- [ ] **实机**(碰后台页,不许免):`betting_test` + 自建租户,看两页 `SETTLING` 那一行的占位与 tooltip 文字;量两页在 **1350 / 1920** 两档的**各列宽度**、**`scroll.x`**(横滚有无)、**行高**,与 T14 基线(期次管理 1037 / 1607;开奖管理 1079 / 1649、行高 44.6)逐格比对,对不上先解释差在哪。记端口、`NEXT_DIST_DIR`、起实例时的提交哈希(纪律 ①′)。夹具跑完删掉并回查残留为 0;**本机 `betting` 库不许碰**。
- [ ] ⚠️ **控制台那一半要用 `next dev` 看**:生产构建下属性类水合失败与 antd 弃用告警**一个字都不打**(`docs/operations.md` 的勘误)。本单的实机请用开发构建跑一次两页,把控制台原文贴进实机记录 —— 这正是验收会话没能验的那一半(PO 已定补)。

## 5. 文件触碰面

```
test/lotteryVoidRequest.test.ts · test/lotteryTodo.test.ts(条件)
src/app/admin/lottery-draws/LotteryDrawsClient.tsx
src/app/admin/lottery/LotteryClient.tsx
src/lib/lotteryDrawActions.ts
docs/knowledge-base-player.md(条件,见回写表)
docs/campaigns/2026-09-11-六合彩修复/verify/task-22/  (新)
```
**不碰**:`src/lib/lottery.ts` · `src/lib/serviceHealth.ts` · `src/lib/cronDegraded.ts` · `prisma/` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `docs/reviews/` · `plan.md`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- src/ test/` —— 有在途就停下来回报。
- **只 `git add` 自己动过的路径**,暂存区校验与 `git commit` 写在同一条命令里(纪律 ②ᶠ)。
- 不合并、不推远端、不动 master;不在共享 `.next` 上 `build`;实机只连 `betting_test`。
- 守卫红了三不许一必须(纪律 ②ᵈ);证伪各自 `cp` 新备份,恢复命令里不许出现 `git`(纪律 ②⁵)。
- ⚠️ **远端现在解析不了**(`git fetch` 全失败),建 worktree 时显式写 `master` 或提交哈希,别用 `origin/master`。

### 提交
```
T22 验收返修:口径唯一性改枚举式守卫 · 结算中那行补占位 · 两句文案(F-1~F-4)
```

## 7. 验收方式

- 指挥官在独立 worktree 检出你的提交跑四项,读守卫与证伪摘要、读实机记录(含开发构建下的控制台原文)。
- **回报固定五段**:① 做了什么 ② 物证(逐条 `EXIT=`;F-1 注入证伪的报错文案;实机记录路径与列宽/行高)③ 停下来的问题 ④ 未做的与原因 ⑤ 自曝。**第一句声明档位(B)与理由。**
