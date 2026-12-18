# T01 · 场馆表与归属纯层(块 A 地基)

> 战役:`docs/campaigns/2026-09-07-返水按场馆定价/plan.md`(任务台账 T01)
> PRD(定稿冻结,**不要改它**):`docs/prd/2026-09-07-rebate-venue-split.md`
> 原型(后台形态照它落地):`docs/prototypes/2026-09-07-rebate-three-knobs-split.html`
> **本单是块 A 第一张单,后面三单(T02 / T03 / T05)都等它。**

---

## 1. 背景

租户后台现在有一页「游戏返水规则」(`/admin/game-plane`),一页管三个旋钮:**返水费率**、
**打码贡献**(某游戏的投注算多少进奖金打码进度)、**VIP 经验比例**。三者共用一条**五层运行时继承链**
(逐游戏 → 自建二级 → 厂商 → 一级分类 → 默认层),留空就往上一层找。

PO 要把它换成亚洲盘通行的做法:先有一张**场馆表**(运营维护,一行一个场馆),
三个旋钮各自一页、各自按场馆定价。整件事分 A / B / C 三阶段交付(PRD D-9),**本单是 A 阶段的地基**:
只建场馆表和「一款游戏属于哪个场馆」的判定,**不动任何计费代码,不动任何页面**。

场馆行有三种(PRD §3.2):
- `vendor` —— 厂商 × 一级类别(如「PP · 老虎机」),**由系统自动维护**,本单只建模型,自动建行是 T02;
- `subcat` —— 运营自建的二级分类(如「快开厅」),复用现有 `GameSubCategory`;
- `games` —— 指定几款游戏单独成一行。

命中多行时优先级 `games` > `subcat` > `vendor`;**每款游戏恰好落一行,或不落任何行**(不落 = 未归属,
语义在 A 阶段后续单里生效:不返水、打码 0%)。

---

## 2. 范围 + 明确不做

### 做

1. **两个新模型**入 `prisma/schema.prisma` + `npx prisma generate` + **betting 与 betting_test 两库都 `db push`**。
2. **归属纯层** `src/lib/venueSpec.ts` —— 判定「一款游戏落哪一行」与三条重叠拒绝规则,**无 IO、无 `server-only`**,配单测。
3. **服务层** `src/lib/venues.ts` —— 查库拿到归属所需的一级/厂商/二级,喂给纯层;场馆表的增删改查。
4. **后台 CRUD 接口** `src/app/api/admin/venues/`(权限 `games.manage`,PRD D-13)。
5. **归宿清单** `task-01-归宿清单.md` —— 逐条写明现有守卫与 E2E 夹具在 A/B/C 三阶段各自的去向(PRD §8 要求「A 阶段开工前先列出每一条的归宿,不许『先删了再说』」)。

### 明确不做(这些是后面的单,本单碰了就是超范围)

- **不碰任何计费代码**:`rebateAccrual.ts` / `rebate.ts` / `bonus.ts` / `vipXp.ts` 一行不动。
- **不碰 `gamePlane.ts` 与 `gameCategories.ts` 的任何导出签名** —— 打码与经验要用它们到 C 阶段。
- **不加任何 `Tenant.config` 的 zod**(`turnoverCoef` 归 T03、`rebate` 归 T04、`wager` 归 T09)。
  理由:zod 收了字段而没有代码读它、也没有入口改它,就是 CLAUDE.md 点名的**假配置面**。
- **不做自动建 `vendor` 行**(T02)、**不做任何后台页面**(T05)、**不做物化脚本**(T06)。
- **不建「默认行」**(PRD §3.2 明写不做):`venueOf` 不许有任何兜底分支。

---

## 3. 交付物

> 下面每条「改 X 的 Y」都附了取证命令与它 2026-09-07 的输出。**开工前逐条重跑一遍** ——
> 这棵树上常有别的会话在写,事实会变(教训 L-05:PRD 写的是意图,派单要的是落点)。

### 3.1 `prisma/schema.prisma` —— 两个新模型

**`RebateVenue`**(租户作用域,非空 `tenantId`),字段按 PRD §3.2:
`id` · `tenantId` · `key`(稳定标识,不可改)· `name`(展示名,可改)· `categoryKey`(一级类别,**必填,一行只属于一个一级**)· `rule`(`vendor` / `subcat` / `games`)· `vendorKey?` · `subCategoryId?` · `sortOrder` · `enabled` · **`autoManaged`**(自动行标记)· 时间戳。
约束:`@@unique([tenantId, key])` · `@@index([tenantId, categoryKey])`,并对同规则重叠各加一条唯一约束(见 3.2 的规则③)。

> `autoManaged` 这个名字 PRD 没定,只写了「自动行标『自动』,可禁用、不可删」——
> 名字你定,在 schema 注释里写清它管的是「可禁不可删」这条语义。

**`RebateVenueGame`**(`games` 规则的成员):`tenantId` · `venueId` · `gameCode` + **`@@unique([tenantId, gameCode])`**。

取证 —— **仓库里已有一个一模一样形状的先例,照它抄,连注释的写法一起**:
```
sed -n 632,645p prisma/schema.prisma
```
2026-09-07 输出(节选):`GameSubCategoryMember` 有 `tenantId` 冗余列 + `@@unique([tenantId, gameCode])`,
上方注释原文写着为什么要冗余存一份:

> 只靠 `(subCategoryId, gameCode)` 唯一的话,同一款游戏能同时进两个自建二级,
> 而费率解析那一层只会取到其中一个 —— 取到哪个看运气,且不报错。

**差别只有一处**:`GameSubCategoryMember.tenantId` 可空(null = 平台级),
而 `RebateVenue` / `RebateVenueGame` 的 `tenantId` **非空** —— 场馆表没有平台级(PRD §3.2「租户作用域」)。

**Tenant 反向关系要加**。取证:
```
sed -n 30,42p prisma/schema.prisma
```
→ `Tenant` 尾部有一串反向关系(`gameCategories GameCategory[]` / `gameSubCategories GameSubCategory[]` 等),新模型照此加进去。

**改完必做**(CLAUDE.md「改动后」):`npx prisma generate` + **两库都 `db push`** + 同步 `docs/data-model.md`。
`data-model.md` 里模型清单是自动生成块,**别手写计数**:
```
grep -n "AUTO:inventory" docs/data-model.md
```
→ `158:<!-- AUTO:inventory:start -->` / `166:<!-- AUTO:inventory:end -->`,跑 `npm run docs:sync` 重生成。

⚠️ **`db push` 前置**(CLAUDE.md 并行会话那条,2026-09-04 实撞过):
```
git diff HEAD -- prisma/schema.prisma
```
必须为空(2026-09-07 16:35 指挥官核过,为空)。不为空说明别人也在改 schema,**停下来问 PO**,
别把对方未提交的模型一起建进两个库。

### 3.2 `src/lib/venueSpec.ts` —— 归属纯层(无 IO、无 `server-only`)

**这一条是本单最容易做错的地方,先读完再动手。**

`gameCategories.ts` 第 1 行就是 `import 'server-only'`。取证:
```
grep -n "server-only" src/lib/gameCategories.ts src/lib/rebateAccrual.ts src/lib/rebateClaimSpec.ts src/lib/vipStipendSpec.ts
```
2026-09-07 输出:
```
src/lib/gameCategories.ts:1:import 'server-only';
src/lib/rebateAccrual.ts:1:import 'server-only';
src/lib/rebateClaimSpec.ts:1:// 返水领取的**判定口径**(纯层:无 IO、无 server-only,所以能真跑单测)。
src/lib/vipStipendSpec.ts:3:// VIP 周/月礼金的**发放判定**(2026-09-05 PRD)。纯层:无 IO、无 server-only,
```
前两个是**真的 import**,后两个只是注释里写着「无 server-only」。
在 `tsx --test` 下,import 链上只要有 `server-only` 就会抛,**整个测试文件一条断言都不跑**,
而汇总只报 fail 数、看不出来(change-discipline「测试跑得起来 = 覆盖存在」那一行,一次查出 14 个零覆盖文件)。

**所以 `venueSpec.ts` 不许 import `gameCategories.ts`、`prisma`、或任何带 `server-only` 的模块。**
它收的是**已经查好的输入**,照 `rebateClaimSpec.ts` / `vipStipendSpec.ts` 的形状写。

要实现的判定:

① **`venueOf(rows, game)`** —— 给定该租户的场馆行 + 这款游戏已解析出的 `{ gameCode, categoryKey, vendorKey?, subCategoryId? }`,返回**恰好一行或零行**。优先级 `games` > `subcat` > `vendor`。**不许有任何兜底/默认分支。**

② **六合彩按 `lotteryCode` 归并**(PRD §3.2 审查 #9):`hk6:tema` 与 `hk6:zhengma` 必须落同一行,`venueOf` 对 `hk6:*` 先归并再匹配。

⚠️ **这里有一个坑,不点破你多半会踩**:判定已经有一份现成的 `isLotteryMeteringCode`,
但它长在一个带 `server-only` 的文件里,**纯层引不动**。取证:
```
grep -n "server-only" src/lib/games.ts ; grep -n -A3 "export function isLotteryMeteringCode" src/lib/games.ts
```
2026-09-07 输出:
```
src/lib/games.ts:1:import 'server-only';
21:export function isLotteryMeteringCode(code: string): boolean {
22-  const i = code.indexOf(':');
23-  return i > 0 && LOTTERY_CODES.has(code.slice(0, i));
```
函数本身只有 3 行、纯得不能再纯,只是**住错了地方**。

**做法:把 `LOTTERY_CODES` 与 `isLotteryMeteringCode` 抽进一个无 `server-only` 的纯模块,
`games.ts` 从它 re-export(对外签名一个字不变),`venueSpec.ts` 引新模块。**
这正是 change-discipline 纪律 ②ᶜ 说的那件事(「发现某个承重函数没有测试时,先问一句:
是没人写,还是写了跑不起来」),`src/lib/fundsMath.ts` 就是上一次这么抽出来的。

**不许在 `venueSpec.ts` 里自己再写一份归并判定** —— 两份判定必漂,而漂了之后
「玩家在返水页看到的行」与「计提真正落的桶」会对不上,两处代码单看都对。

⚠️ 抽取会动 `src/lib/games.ts`(**不在第 5 节触碰面里**)。这是本单唯一允许的越界,
条件是:**只搬不改**、对外签名不变、并在回报里单独说明。改不动就停下来问 PO,别自己写第二份。
③ **建行时的重叠拒绝**(三条):同一 `vendorKey + categoryKey` 只能一行 · 同一 `subCategoryId` 只能一行 · 同一游戏码只能进一个 `games` 行。前两条建议同时落成数据库唯一约束(应用层与 DB 各一道),第三条由 `RebateVenueGame` 的 `@@unique([tenantId, gameCode])` 保证。

④ **`games` 行跨一级拒绝**:所列游戏必须同属一个一级,否则保存被拒(PRD §4)。

⑤ **伪厂商 `inhouse`**:自研与六合彩没有厂商,用 `inhouse` 当厂商键(PRD §3.2)。

⑥ **「二级只在它挂着的那个一级下才生效」这条判据必须保留。** 取证:
```
sed -n 218,224p src/lib/gameCategories.ts
```
2026-09-07 输出(原文节选):

> ⚠️ **二级只在它挂着的那个一级下才计费**(2026-08-29 修)。成员关系是存下来的,而一级可以事后改:
> 骰子从「彩票 · 测试彩票」被移到「原创」之后,那条成员行还在,于是它人在原创厅、返水却按测试彩票那档算 —— 错价、且零报错。

`venueOf` 匹配 `subcat` 行时必须带上同一条判定(二级的父一级 == 该游戏解析出的一级)。

### 3.3 `src/lib/venues.ts` —— 服务层

带 `server-only`,负责:查该租户的场馆行(**每条查询必须带 `tenantId`**)· 查这款游戏的一级/厂商/二级并喂给纯层 · 场馆表的增删改查 · 按 PRD §7 风险表做**按租户整表缓存、写时失效**。

现有的「查一款游戏的一级/厂商/二级」逻辑在 `gamePlaneKeys`,**照抄它的查法但不要改它**:
```
sed -n 193,226p src/lib/gameCategories.ts
```
2026-09-07 输出要点:一次查两侧取租户那条(`OR: [{ tenantId }, { tenantId: null }]`,注释原文「分两次查的形态是『有人只加了平台那半』」)· 三方游戏一次查询同时取 `category` 与 `vendorCode ?? provider`。

⚠️ **`gamePlaneKeys` 本单一个字都不许改** —— 它有 11 个调用点,打码与经验要用到 C 阶段。取证:
```
grep -rln "gamePlaneKeys(" src
```
2026-09-07 输出(11 个):`api/admin/game-plane/effective/route.ts` · `games/engine.ts` · `integrations/cryptogame/wallet.ts` · `integrations/elitehubz/wallet.ts` · `lib/cryptogameRecon.ts` · `gameCategories.ts` · `lottery.ts` · `pendingRounds.ts` · `rebateAccrual.ts` · `vipRewards.ts` · `vipView.ts`

### 3.4 `src/app/api/admin/venues/` —— 后台 CRUD

权限 **`games.manage`**(PRD D-13)。取证两把钥匙都已存在、不新增权限键:
```
grep -n "games.manage\|settings.manage" src/lib/permissions.ts | head -3
```
→ `35: { key: 'games.manage', label: '游戏上架管理', group: '游戏' }` · `62: { key: 'settings.manage', … }`

CRUD 形态照现有的自建二级接口抄:
```
ls src/app/api/admin/game-subcategories/ src/app/api/admin/game-categories/
```
→ `game-subcategories/route.ts` + `members/route.ts`;`game-categories/route.ts` + `[id]/`

**拒绝要抛 `DomainError` 的子类,不许抛裸 `Error`**(admin-design rule):裸 `Error` 会变成
HTTP 500 + 一句「服务器错误」,而真实原因(「这个厂商在这个一级下已经有一行了」)被吞掉。
先例 `src/lib/rebateClaim.ts:21` 的 `RebateClaimError extends DomainError`。

⚠️ **本单不进菜单、不加图标**(那是 T05 连页面一起做)。只交接口。

### 3.5 `task-01-归宿清单.md` —— 存量守卫与夹具的去向

PRD §8 要求:「A 阶段开工前先列出每一条的归宿,不许『先删了再说』」。逐条写明每一份在 **A / B / C** 哪一阶段、**改写还是退役**、**谁来改**。

**对象一:六个 E2E 夹具**(直接写 `config.gamePlane`)。取证:
```
grep -n "gamePlane" scripts/e2e-cryptogame.ts scripts/e2e-lottery.ts scripts/e2e-promo-wiring.ts scripts/e2e-rewards-concurrency.ts scripts/e2e-round-reversal.ts scripts/e2e-settle-batch.ts
```
2026-09-07 输出:
```
e2e-cryptogame.ts:161        gamePlane: { groups: { cryptoindex: { rebate: {…matrix: { '0': 1000 } } } } }
e2e-lottery.ts:153           gamePlane: { groups: { lottery:     { rebate: {…matrix: { '0': 100  } } } } }
e2e-promo-wiring.ts:65       gamePlane: { default: { rebate: {…matrix: { '0': 1000 } } } }
e2e-rewards-concurrency.ts:274 gamePlane: { default: { rebate: {…matrix: { 0: 50 } } } }
e2e-round-reversal.ts:28/32  gamePlane: { default: { rebate: {…matrix: { 0: 50 } } } }  (两处:realtime + daily)
e2e-settle-batch.ts:66       gamePlane: { default: { rebate: {…matrix: { '0': 100 } } } }
```
⚠️ **四个用的是 `default` 层,而新模型里没有「默认行」**(PRD §3.2 明写不做)。
所以这四个夹具**不能只是改个键名**,必须换成「建一行真的场馆行」。清单里逐个写清换成哪种行。
**本单只写清单、不改夹具** —— 改是 T03 / T04 的事(它们改计提,红的就是这些)。

⚠️ **PRD §8 在这里写错了对象**:它点名 `e2e-cryptogame-settlement` 与 `e2e-refund-wagering`,
而这两个各 0 处命中。取证:
```
grep -c gamePlane scripts/e2e-cryptogame-settlement.ts scripts/e2e-refund-wagering.ts
```
→ 两个都是 `0`。按上面那六个真实的写清单,PRD 冻结不改(勘误已记在 plan §11)。

**对象二:PRD §8 点名的六个测试文件**。取证:
```
for f in test/vip.test.ts test/gameVendorLevel.test.ts test/categoryOverrides.test.ts test/promoRules.test.ts test/vipStipendGate.test.ts test/playerRewardsPanel.test.ts; do printf "%-34s 行数:%-5s gamePlane命中:%s\n" "$f" "$(wc -l < $f)" "$(grep -c gamePlane $f)"; done
```
2026-09-07 输出:
```
test/vip.test.ts                   行数:260   gamePlane命中:17
test/gameVendorLevel.test.ts       行数:534   gamePlane命中:10
test/categoryOverrides.test.ts     行数:246   gamePlane命中:3
test/promoRules.test.ts            行数:534   gamePlane命中:2
test/vipStipendGate.test.ts        行数:589   gamePlane命中:3
test/playerRewardsPanel.test.ts    行数:315   gamePlane命中:0
```
`playerRewardsPanel.test.ts` 零命中 —— 清单里写明它为什么仍在名单上(或者不在)。
`vipStipendGate.test.ts` 那 3 处是 T16 刚交付的经验门槛接线,**C 阶段跟着改口径,不是删**。

---

## 4. 完成判据(逐条可判定)

引用 PRD §4 的条目编号,不重抄条款。

- [ ] **PRD §4「分桶唯一」**:纯层单测覆盖四种组合(只命中 `vendor` / 只命中 `subcat` / 只命中 `games` / 一个都不命中)+ 三条重叠拒绝。
- [ ] **PRD §4「优先级」**:同一游戏同时命中三种 → 取 `games`;去掉 `games` 行 → 取 `subcat`;二级被挪到别的一级 → **不再命中该 `subcat` 行**(3.2 第⑥条那条判据)。
- [ ] **PRD §4「一行一个一级」**:`games` 行所列游戏跨一级 → 保存被拒。
- [ ] **PRD §4「成员唯一由数据库保证」**:同一游戏码插进第二个 `games` 行 → **唯一约束**拒绝(不是应用层拒绝)。这条要真的往 `betting_test` 插一次验,不能只跑单测。
- [ ] **PRD §4「六合彩归并」**:`hk6:tema` 与 `hk6:zhengma` 落同一行。
- [ ] **没有兜底**:`venueOf` 源码里不存在任何默认/兜底分支;一款不落任何行的游戏返回零行而不是某个默认行。**配一条守卫**。
- [ ] **纯层真的能跑**:`venueSpec.ts` 不 import 任何带 `server-only` 的模块;`npm test` 里 `venueSpec.test.ts` 的断言数 > 0(不是文件存在就算)。
- [ ] **隔离**:`RebateVenue` / `RebateVenueGame` 的全部查询带 `tenantId`;`npm test` 里 `tenantScopeGuard` 绿。
- [ ] **两库同步**:`betting` 与 `betting_test` 都 `db push` 过,两库都能查到新表。
- [ ] **归宿清单交付**:六个 E2E 夹具 + 六个测试文件,**每一条都有阶段与去向**,没有「待定」。
- [ ] 收尾判据(CLAUDE.md):`npm run typecheck` 绿 · `npm test` 绿 · `npm run docs:check` 绿 · `docs/data-model.md` 已回写。
  ⚠️ 跑验证命令**不许接 `head`**,用 `; echo "EXIT=$?"` 收尾(纪律 ①″:npm 的 banner 正好占满前 3 行,`head -3` 恒定看不到 tsc 的错误)。

**每条守卫写完立刻证伪**(纪律 ②′):把它守的东西拆掉,看它红不红;不红就不是守卫,是注释。
证伪前先 `cp` 一份**当时那一刻**的备份,恢复只用这份备份,**恢复命令里不许出现 `git`**(纪律 ②⁵,已复发三次)。

---

## 5. 文件触碰面

```
prisma/schema.prisma                     ← 加两个模型 + Tenant 反向关系
src/lib/venueSpec.ts                     ← 新建(纯层)
src/lib/venues.ts                        ← 新建(服务层)
src/app/api/admin/venues/route.ts        ← 新建(+ 可能的 [id]/route.ts)
test/venueSpec.test.ts                   ← 新建
src/lib/lotteryCodes.ts(名字你定)        ← 新建;只搬 LOTTERY_CODES + isLotteryMeteringCode
src/lib/games.ts                         ← 仅改 import/re-export 那两行(见 3.2 ②),签名不变
docs/data-model.md                       ← 回写(AUTO 块跑 docs:sync,别手写)
docs/campaigns/2026-09-07-返水按场馆定价/task-01-归宿清单.md  ← 新建
```

**不许出现在你提交里的**:`src/lib/gamePlane.ts` · `gameCategories.ts` · `rebateAccrual.ts` ·
`api/admin/tenant/route.ts` · 任何 `src/app/admin/` 页面 · 任何 `scripts/e2e-*.ts`。
碰到了说明超范围了,停下来问 PO。

**并行情况**:本单是块 A 第一张,**同时没有别的 A 单在跑**。T02 / T03 / T05 等你完成后才派。

---

## 6. 规矩摘要

**并行会话四条(CLAUDE.md)**:
1. 提交只 `git add` 自己动过的路径,**禁 `git add -A` / `git add .`**;不认识的路径不碰。
2. **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径 ——
   `git commit` 交的是整个暂存区,不是你刚 add 的那几个。本仓库实撞过两次,一次带走了另一单的全部工作。
3. 验证与证伪一律在**独立 worktree** 做(`git worktree add --detach <临时目录> <提交>` + 软链 `node_modules`);
   主工作树里别人的在途文件一个都不许动,**含 `git stash`**。
4. 报「推没推」前先 `git fetch`。

**本单专属两条**:
5. **`db push` 前先 `git diff HEAD -- prisma/schema.prisma` 确认为空**(见 3.1)。
   证伪期间若临时覆盖过 `schema.prisma`,**那几秒里绝不跑 `db push` / `generate`** ——
   库会被打回旧结构,而 schema 文件恢复后库不会跟着恢复、事后查无实据。
6. **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**;在途的一份都不碰,退回收口单(T08)并在回报里写明。
   2026-09-07 16:35 实测在途文档 5 份:`docs/commander-protocol.md` · `docs/deployment-config.md` ·
   `docs/campaigns/2026-09-03-供应商接入面/诊断-*.md` · `docs/inventory/` 两份未跟踪。
   **`docs/data-model.md` 当时不在途**,但开工前自己再查一遍。

**敏感目录 rule(编辑时自动加载,动手前读)**:
- `prisma/CLAUDE.md` —— 本单动 schema,必读。
- `.claude/rules/multi-tenant-isolation.md` —— 新模型的每条查询都要带租户作用域。
- `.claude/rules/change-discipline.md` —— 动手前先列「这次验证把什么恒定住了」。
- `.claude/rules/admin-design.md` —— 只在写接口的拒绝路径时用到(`DomainError` 那条)。

---

## 7. 验收方式

- **谁验**:指挥官会话(本战役 plan 的持有者),经 PO 转交。
- **怎么验**:按**提交**核,不按工作树核(协议 §6,教训 L-16 ——
  供应商接入面那次主树四项全绿、干净 checkout 必红,master 坏了两个半小时)。
  指挥官会 `git worktree add --detach <临时目录> <你的提交>` 在里面跑 typecheck,
  并 `git show --stat <提交>` 对着第 5 节的文件清单逐个数新增文件。
  **所以:新文件记得 `git add`** —— 漏 add 的表现正是「你这边全绿、干净检出必红」。
- **条款在哪**:就是本单第 4 节。
- **本单不需要浏览器实机**(没有页面);T05 做场馆页时才实机。

## 回报时请写清

1. 逐条对第 4 节判据自评(满足 / 不满足 + 证据);
2. **每条守卫的证伪记录**(拆了什么、红了没有);
3. 归宿清单里**你判断不了、需要 PO 定**的条目(如果有);
4. 触碰面与本单第 5 节的差异(多了哪个文件、为什么)—— 派单的触碰面是我按血缘反查列的,
   漏了就是我的问题,当场说,别默默扩大范围;
5. **自曝**:这一轮踩的坑,没有就明写「这轮没有」。
