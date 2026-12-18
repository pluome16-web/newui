# T04 · 运营配了费率,玩家表里得有这一行;同一页不许两个叫法(#3 + #10)

> 战役:`docs/campaigns/2026-09-04-增长与忠诚修复/plan.md` · 路:乙
> 本单**不在 PRD 里**(PRD 只覆盖四条资金/语义类)。做法按盘点报告 PO 逐条拍板的结果。

## 0. 第一步:把 T10 的分支合进 master(PO 2026-09-05 已批)

个人中心三页的页头修复提交在 `claude/keen-pike-5dd80e`(`7e61ead`,4 个路径),
**没进 master —— 也就是说那个修复目前对任何人都还没生效**。取证:
```
git show master:"src/app/(member)/account/page.tsx" | grep -c "hidden lg:block"
```
→ `1`(master 上还包着)

合进来。**合完守卫会红,那是它在正常工作**:

`test/memberCenter.test.ts` 的页头守卫有一张 `KNOWN` 表登记着这三页,并断言
「表里每一条**现在仍然中招**」。三页修好之后那条断言必然红,报错原文是
「这些页面已经修好了,请把它们从 KNOWN 表里删掉」。

**照它说的删掉那三行**(`wallet/addresses` / `account/profile` / `account`)。
**不许为了让测试变绿而放宽断言** —— 那张表的全部价值就在于「修好一页就会红,逼人清干净」;
放宽它等于把一张随手可加、修完不清的白名单留在那里,而那等于没有守卫。

合完自查:三页在 master 上都不再含 `hidden lg:block`;`npx tsx --test test/memberCenter.test.ts` 绿。

⚠️ 那条分支上还带着一个 `docs/CHANGELOG.md` 的改动。主树的 CHANGELOG 此刻可能也有别的会话的条目 ——
合的时候**只解决自己这一段的冲突,不要顺手重排别人的条目**。

---

## 1. 背景(零上下文可读)

同一个返水页上的两个毛病,都是**玩家看得见、而后台一切正常**:

**#3 · 运营给「自建二级分类」配的返水费率,计提照用,但玩家的返水比例表里没有这一行。**
玩家于是拿到一笔说不出理由的返水 —— 表里没有任何一行能解释它是怎么算出来的。
取证:
```
grep -rn "subcatsWithRebate" src/ test/
```
→ **只有定义那一行**:`src/lib/gamePlane.ts:187:export function subcatsWithRebate(...)`
—— **零消费方**,写出来就没人调过(本项目管这个叫「假配置面」:字段在、开关在、没人读)。

为什么厂商那一层有、自建二级那一层没有:2026-08-28 同一批加了 vendor 与 subcat 两层,
**守卫按层各写一条**,vendor 那条一路写到了玩家展示面,subcat 那条只写到解析与 zod。
取证:
```
sed -n '66,69p' test/gameVendorLevel.test.ts
```
→ ```
  assert.match(read('src/lib/vipView.ts'), /vendorsWithRebate\(tenant\)/,
    'VIP 返水表没补厂商行 —— 运营配了费率、玩家表里没有这一行,而返水照发');
```
**覆盖矩阵是人手填的,填漏一格不会红。**

**#10 · 同一页两个叫法。** 比例表写「Red Tiger」、明细写「REDT」;自建二级的明细直接显示**数据库 id**。
取证:
```
grep -n "providerLabel\|categoryLabel" src/lib/vipView.ts src/app/api/vip/rewards/route.ts
```
→ 比例表 `vipView.ts:93`:`rowKind === 'vendor' ? providerLabel(key) : categoryLabel(maps, key)`
→ 明细 `rewards/route.ts:48`:`categoryLabel(maps, groupKey, snapshot)` —— **只有一半**

而 `categoryLabel` 认不出 key 时**回落成 key 本身**:
```
sed -n '126,132p' src/lib/gameCategories.ts
```
→ `return maps?.byKey.get(key)?.label ?? BUILTIN_CATEGORIES.find(...)?.label ?? snapshot ?? key;`
—— 最后那个 `?? key` 就是玩家看到数据库 id 的地方。

## 2. 范围

### 2.1 #3 · 比例表的行来源改成「所有配了费率的层」一次算出

PO 已拍板:**一次算出**,**不要**照厂商那半再抄一遍自建二级。

- 抽一个「哪些层配了返水费率」的**统一来源**,把 `vendorsWithRebate` 与 `subcatsWithRebate`
  收进去(或让后者真的有消费方);
- `vipView` 的比例表从这个统一来源生成行,**层是数据、不是三段写死的分支**;
- 新增第三层时,**不补代码就应该自动出现在表里** —— 这是本条的验收方向。

### 2.2 #10 · 命名收成一处

- 比例表与明细**共用同一个取名函数**,不许一边 `providerLabel`、一边 `categoryLabel`;
- 自建二级要有真名字,**不许回落到数据库 id**。回落链的最后一环 `?? key`
  是给「分类被删了」兜底的,不该成为常态显示;
- ⚠️ **厂商显示名的唯一落点是 `src/app/games/providers.ts`**,`test/gameHall.test.ts` 扫描钉着 ——
  **不许在别处新写厂商字面量**。

### 2.3 守卫:从「按层各写一条」改成「从层清单动态枚举」

这是盘点给 #3 定的处置。现在的形态是每层手写一条断言,**漏写一层不会红**。
改成:枚举「有哪些定价层」,**逐层**断言它一路走到玩家展示面。

**证伪条款**:把其中任意一层从展示面拿掉 → 守卫必须红,**且报错要说得出是哪一层**。

### 2.4 明确不做

- **不动计提口径与费率解析顺序**(厂商层排在分组之前那条,`test/gameVendorLevel.test.ts` 已钉)。
  本单只改**展示面与取名**,一分钱的算法都不碰。
- **不碰 `gameVipTag`** —— 它和比例表同住 `vipView.ts`,但被两个游戏页消费,
  其中 `src/app/games/launch/[code]/page.tsx` **是别的会话的在途文件**(开工时重查)。
  改 `vipView.ts` 时确保 `gameVipTag` 的行为与签名不变。
- **不碰玩家返水页的开关文案**(T03 刚落地的「已停止计提但可领取」那套,已在 master)。
- 不做 #7 的后台 360 抽屉(那是 T08,依赖本单的读侧定型)。

## 3. 交付物

| 交付物 | 路径 |
|---|---|
| 统一的「配了费率的层」来源 | `src/lib/gamePlane.ts`(或新纯层文件) |
| 比例表按层生成 | `src/lib/vipView.ts` |
| 明细与比例表共用取名 | `src/app/api/vip/rewards/route.ts` + 取名函数所在文件 |
| 守卫升级为按层动态枚举 | `test/gameVendorLevel.test.ts` |
| 实机证据 | 见第 4 节。**文字证据即可**(页面文案 / DOM 断言),截图可选 —— 这个环境产不出 PNG |

> 触碰面是**跑血缘反查**列的,不是抄来的:改「返水行怎么生成」会连带
> `api/vip/route.ts`(比例表的唯一出口)· `providers.ts`(厂商字面量唯一落点,`gameHall` 扫描钉着)·
> `gameCategories.categoryLabel`(回落链)。**开工前确认这几处现在各是什么状态。**

## 4. 完成判据(逐条可判定)

- [ ] **#3 功能**:给一个自建二级分类配上返水费率 → 玩家返水比例表**出现这一行**,费率与配的一致。
- [ ] **#3 结构(证伪)**:把任意一层从展示面拿掉 → 守卫红,**且报错说得出是哪一层**。
- [ ] **#3 反向**:没配费率的层**不许**出现在表里(空行比缺行更让人困惑)。
- [ ] **#10 一致**:同一页的比例表与明细,同一个分组**显示同一个名字**(厂商行与自建二级行各验一次)。
- [ ] **#10 无 id 外泄**:自建二级的明细**不出现数据库 id**;分类被删的兜底路径仍然走得通(那才是 `?? key` 该管的事)。
- [ ] **不回归**:`gameVipTag` 行为与签名不变;两个游戏页照常渲染。
- [ ] 🖥 **实机**:玩家返水页同时看比例表与明细,**两处名字一致**;自建二级那一行有真名字。
- [ ] **守卫按落点各钉一条,不许合并成 `some`** —— 比例表与明细是两个会各自出错的单位。
- [ ] 收尾:`npm run typecheck && npm test` 绿 + `npm run docs:check` 绿。
      ⚠️ **判退出码,别用 `head` 看输出**(npm banner 正好占满前 3 行,`head -3` 恒定看不到错误)。

## 5. 文件触碰面

```
src/lib/vipView.ts
src/lib/gamePlane.ts
src/lib/gameCategories.ts        (只在取名回落链上;不改分类解析口径)
src/app/api/vip/rewards/route.ts
test/gameVendorLevel.test.ts
```

**甲路 T05 同时在跑**,它的触碰面是 `vipRewards.ts` · `rebateAccrual.ts` · `cronDegraded.ts` ·
`scheduler.ts` · `test/cronDegraded.test.ts` · 两份文档 —— **无交集**。
第三个会话在写 `src/app/games/launch/[code]/page.tsx` 等 —— **不要碰**。

## 6. 规矩摘要

1. **禁 `git add -A` / `git add .`**;只 add 自己动过的路径。不认识的路径一个都不碰。
2. **不动 schema**,不跑 `db push` / `prisma generate`(共享 Prisma 客户端,重写会波及别人正跑的实例)。
3. 验证与证伪**一律在独立 worktree**;主工作树里别人的在途文件一个都不许动,**含 `git stash`**。
   ⚠️ **独立 worktree 里没有 `node_modules` 与 `.env`** —— `npx` 会顺着目录往上解析、用到主检出的二进制。
   要么按文档软链,要么明确知道自己在用谁的。(2026-09-05 T10 实撞:以为隔离了,其实没有。)
4. **构建前先看有没有别的会话在跑 `deploy` / `next build`**(`ps aux | grep next`)—— 共用 `.next` 会互相破坏。
5. 报「推没推」前先 `git fetch`。**本单不推远端。**
6. 证伪:`cp` 备份与证伪修改**写在同一条命令里**,恢复那条命令里**不许出现 `git`**;
   每次证伪各自备份、用完即弃、不跨证伪复用;**构建与证伪串行**。
7. 证伪时**改前缀不改后缀**;守卫按名字匹配时先问「这个名字是不是别的名字的前缀」。

**敏感目录 rule**:`.claude/rules/frontend-aurora.md`(玩家端;厂商字面量唯一落点那条)·
`.claude/rules/change-discipline.md`

## 7. 验收方式

- **本单自验**:第 4 节逐条,🖥 那条要有文字证据;守卫升级要贴证伪结果(红在哪一行、报的是哪一层)。
- **指挥官核实**:交付物与判据逐条复查,不信转述。
- 本单属乙路,不进甲路那次资金关卡验收。
