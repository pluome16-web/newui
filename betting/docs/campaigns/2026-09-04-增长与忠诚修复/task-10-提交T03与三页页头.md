# T10 · 把 T03 提交掉,并修好守卫拓出来的三页页头

> 战役:`docs/campaigns/2026-09-04-增长与忠诚修复/plan.md` · 路:乙
> **本单很小,但两件事都对时机敏感**:改动裸在共享工作树里越久,被别的会话卷走的概率越大。

## 1. 背景(零上下文可读)

**这个工作树里同时有三个会话在写。** 一次 `git add -A` 就会把别人未提交的工作卷进你的提交,
归属全乱且**零报错** —— 本仓库 2026-09-01 实撞过一次。所以本单的第一件事是**精确点名提交**。

上一张单(T03)已经由指挥官逐项核实完成:关了 VIP 开关之后玩家仍能领走已挣到的返水、
可领 $0 时按钮不再骗人、签到页移动端回得去个人中心。守卫 28 条全绿(指挥官自己跑过,退出码 0)。
**PO 已拍板提交。**

第二件事:T03 装那条页头守卫时**数同类**,又抓出三页同一形态 —— 页头被包在
「只在宽屏显示」的容器里,而页头内部的返回箭头自带「只在窄屏显示」,**两个条件互斥,
箭头在任何屏宽都不出现**。移动端没有左菜单,那两页因此**回不去个人中心**。
桌面有左菜单,肉眼完全看不出来,所以它活了很久。

## 2. 范围

### 2.1 提交 T03(**清单已由指挥官逐路径查实,照抄,不要自己数**)

```
git add \
  "src/app/(member)/checkin/page.tsx" \
  "src/app/(member)/rebate/RebateCenter.tsx" \
  "src/app/api/vip/rebate/claim/route.ts" \
  src/lib/rebateClaimSpec.ts \
  test/memberCenter.test.ts \
  test/rebateSwitchSemantics.test.ts \
  "docs/campaigns/2026-09-04-增长与忠诚修复/task-03-实机验收记录.md"
```

**七条,一条不多一条不少。** 两个「看起来该带上、但绝对不许带」的:

| 不许提交 | 为什么 | 取证 |
|---|---|---|
| `src/lib/rebateClaim.ts` | **归甲路 T02**(裁决 D-10)。那段改的是「冲正把已领走的返水减掉之后,那一行欠着怎么算」,而**冲正函数是 T02 刚写出来的** —— 单独提交它是有害的:`<>` 会圈进永远不该出现的行 | `grep -n "^export async function reverseRebateForAnchors" src/lib/rebateAccrual.ts` → 存在,且该文件是 T02 的在途改动 |
| `docs/CHANGELOG.md` | **裁决 D-11**:此刻同一个文件里混着**第三个会话**的条目(「三方游戏页面自己刷新」)。整文件提交 = 把别人的条目记到本单名下 | `git diff -- docs/CHANGELOG.md \| grep "^+## "` → 两个 `## 2026-09-04` 标题 |

**提交信息**(照抄,末行不许删):

```
T03:关了返水开关,玩家已经挣到的那笔钱还能领走(审计 #4 + #11 + #9)

租户关掉 VIP 开关时,停掉的只是新的计提 —— 已计提未领的返水照常显示、照常能领,
与同体系的返佣开关口径一致(referralConfig:「开关是运营策略,不是没收工具」)。
顺带:门槛配成 0 时可领 $0 的按钮不再亮着(判定进纯层 rebateClaimSpec);
签到页页头去掉屏宽包裹,移动端返回箭头恢复、整页有了 h1。

Co-Authored-By: Claude Opus 5 <noreply@anthropic.com>
```

**只提交,不推远端。** 推送要 PO 单独点头(本项目推 master 会触发自动发布,而甲路 T02
的 schema 改动还在途)。

### 2.2 三页页头(PO 2026-09-04 逐页拍板)

| 页面 | 怎么改 | 为什么这么改 |
|---|---|---|
| `src/app/(member)/wallet/addresses/page.tsx` | **去掉页头外面那层屏宽容器**,与签到页同一改法 | 移动端要能回得去个人中心 |
| `src/app/(member)/account/profile/page.tsx` | 同上 | 同上 |
| `src/app/(member)/account/page.tsx` | **不加可见大标题**,改为补一个 **`sr-only` 的 h1** | `/account` 是个人中心**落地页**,返回箭头本来就不该有(`memberRoutes` 排除了它);它丢的只是移动端的 h1,读屏软件播报不出页名。补 sr-only 不占版面,**绕开「移动端多占一行」那个产品取舍** —— 这是 PO 的选择,别自作主张改成可见标题 |

`sr-only` 是本项目既有写法(`.claude/rules/frontend-aurora.md`:「没有可见大标题的页面用 `sr-only`」),
不要自己发明类名。

### 2.3 改完必须清登记表(**这条最容易忘,忘了守卫就废了**)

`test/memberCenter.test.ts` 里那条页头守卫有一张 `KNOWN` 表,登记着这三页,
并且**断言「表里每一条现在仍然中招」**。你把它们修好之后,那条断言会红,报错文案是
「这些页面已经修好了,请把它们从 KNOWN 表里删掉」。

**照做:三条全删,`KNOWN` 变成空表**(或按语义保留空对象 + 一句注释说明它为什么留着)。
不许为了让测试变绿而放宽断言 —— 那张表的价值就在于「修好一页守卫就会红,逼人清表」。

### 2.4 明确不做

- **不碰甲路 T02 的任何文件**:`prisma/schema.prisma` · `src/lib/{roundReversal,roundReversalSpec,rebateAccrual,vipRewards,lottery,cryptogameRecon,rebateClaim}.ts` ·
  `src/integrations/cryptogame/wallet.ts` · `test/{referralReversal,wagerReversal,roundReversal}.test.ts`。
- **不碰第三个会话的文件**:`src/app/games/launch/[code]/page.tsx` · `src/app/globals.css` ·
  `src/lib/{analyticsEvents,analyticsSpec,deploymentConfig,eventTypes}.ts` ·
  `test/{gameHall,playerNav,eventTypes,analyticsArchive,providerBatch20260807,providerOnboarding,gameFrameFreeze}.test.ts`。
- **不推远端**。
- 不改返水的展示口径与命名(#3 / #10)—— 那是下一张单 T04。
- 不修「重复领取时报『服务器错误』」那句错话 —— 已登记进 T09(plan §8 的 P-2)。

## 3. 交付物

| 交付物 | 路径 |
|---|---|
| T03 的提交 | 一条 commit,恰好 7 个路径(`git show --stat` 自证) |
| 三页页头 | `(member)/wallet/addresses/page.tsx` · `(member)/account/profile/page.tsx` · `(member)/account/page.tsx` |
| 登记表清空 | `test/memberCenter.test.ts` 的 `KNOWN` |
| 实机证据 | 见第 4 节。**文字证据即可**(页面文案 / DOM 断言 / 跳转后地址),截图可选 —— 这个环境产不出 PNG |

## 4. 完成判据(逐条可判定)

- [ ] **提交精确**:`git show --stat HEAD` 恰好 7 个路径;**`rebateClaim.ts` 与 `CHANGELOG.md` 不在里面**。
- [ ] **没卷走别人**:提交后 `git status --porcelain` 里,甲路与第三个会话的在途文件**一条不少**(提交前后各存一份对比)。
- [ ] 🖥 **两页真修**:窄屏(≤1023px)进 `/wallet/addresses` 与 `/account/profile` —— 返回箭头**看得见、点得回个人中心**。
- [ ] 🖥 **落地页**:窄屏进 `/account` —— **没有**返回箭头(本来就不该有),但整页**有且只有一个 h1**(可以是 `sr-only`)。
- [ ] **桌面不回归**:三页在 ≥1024px 下的观感与改前一致。
- [ ] **登记表已清空**:`KNOWN` 里不再有这三页;**证伪** —— 把其中一页改回被包住的样子,守卫必须红。
- [ ] 收尾:`npm run typecheck` 绿 + `npx tsx --test test/memberCenter.test.ts` 绿。
      ⚠️ **判退出码,别用 `head` 看输出**(npm banner 正好占满前 3 行,`head -3` 恒定看不到错误)。
      ⚠️ 全树 `npm test` 现在有红,**那些红来自甲路 T02 的在途文件,不是你的** —— 先查归属再修。

## 5. 文件触碰面

```
src/app/(member)/wallet/addresses/page.tsx
src/app/(member)/account/profile/page.tsx
src/app/(member)/account/page.tsx
test/memberCenter.test.ts
+ 提交 T03 已列的那 7 个路径
```

甲路 T02 正在跑,触碰面见 §2.4 第一条 —— **无交集**。

## 6. 规矩摘要

1. **禁 `git add -A` / `git add .`**;只 add 第 2.1 节列出的路径与本单自己改的那几个。不认识的路径一个都不碰。
2. **不跑 `db push` / `prisma generate`** —— 甲路 T02 正在改 schema,跑了会把他们未提交的模型建进库里。
3. 验证与证伪**一律在独立 worktree**;主工作树里别人的在途文件一个都不许动,**含 `git stash`**。
4. 报「推没推」前先 `git fetch`。**本单不推**。
5. 凡要写的 `docs/*.md`,开工前逐份 `git status` 查,在途的一律不碰。
6. 证伪:`cp` 备份与证伪修改**写在同一条命令里**,恢复那条命令里**不许出现 `git`**;每次证伪各自备份,不复用。

**敏感目录 rule**:`.claude/rules/frontend-aurora.md`(个人中心页头、`sr-only`、屏宽形态守卫要拆开钉)。

## 7. 验收方式

- **本单自验**:第 4 节逐条,两条 🖥 要有文字证据。
- **指挥官核实**:提交的路径数与内容由指挥官复查(`git show --stat`),不信转述。
