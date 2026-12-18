# T02 · 自动建 `vendor` 场馆行(块 A)

> 战役 plan:`docs/campaigns/2026-09-07-返水按场馆定价/plan.md` · PRD(冻结,别改):`docs/prd/2026-09-07-rebate-venue-split.md`
> **前置 T01 已完成**(提交 `de2dce3`)。本单与 T03 / T05 **可并行**,三者触碰面无交集。

## 1. 背景

T01 建好了场馆表(`RebateVenue`:一行一个场馆,租户作用域)和「一款游戏落哪一行」的判定,
但**表是空的** —— 现在每款游戏都落不到任何行,也就是「未归属」。

PO 裁定(PRD D-11 选 c):**`vendor` 行由系统自动维护** —— 游戏目录里每出现一个新的
(厂商, 一级类别) 组合,就自动建一行,返水各等级**显式 0**、打码 100%、结算日结,标「自动」,
**可禁用、不可删**(删了下次同步又会建回来)。运营只做三件事:改行上的数、手加 `subcat` 行、手加 `games` 行。

**为什么不做「默认行」**:PRD §3.2 明写不做。自动行是每格真值的普通行,只是**建行这个动作不用人做** ——
这与「默认层」的区别是:默认层是运行时兜底(看不见、猜不到),自动行是一条看得见、改得动、禁得掉的真行。

本单**不动任何计费代码**(计提仍走五层继承链),只让场馆表自己长出来。

## 2. 范围 + 明确不做

### 做
1. **三方目录同步**每次跑完,为目录里出现的每个 (厂商, 一级) 建齐 `vendor` 行,**幂等**(重复同步不重复建)。
2. **自研游戏注册处**同理(伪厂商 `inhouse`)。
3. 同步 summary 写「建了 N 行 / 未归属 M 款」,并把 `cronDegraded` 判据接上。
4. 若跨租户扫,登记进 `crossTenantSweeps.ts` 并写清理由。
5. **根因修(PO 2026-09-07 裁定,战役裁决 D-21)**:让租户自建的一级分类也有稳定标识,
   使那类分类下的游戏能落到场馆行 —— 详见第 3.4 节。

### 明确不做
- **不碰计费**:`rebateAccrual.ts` / `rebate.ts` / `gamePlane.ts` / `gameCategories.ts` 一行不动。
- **不做页面**(T05)、**不做系数**(T03)、**不做物化脚本**(T06)。
- (原「等 PO 裁定」那一支**已解禁**:PO 2026-09-07 裁定**根因修**,已并入本单第 3.4 节,**要做**。)

## 3. 交付物

> 每条都附取证命令与 2026-09-07 输出。**开工前逐条重跑** —— 这棵树上有别的会话在写。

### 3.1 挂在两个钩子上

**三方目录同步**(每 24h 一次):
```
grep -n "elitehubz-catalog-sync" src/lib/scheduler.ts
grep -n "syncEliteHubzCatalog" src/integrations/elitehubz/catalog.ts
```
→ `scheduler.ts:132` 的 job key `elitehubz-catalog-sync`,`run()` 调 `syncEliteHubzCatalog()`;
函数定义在 `src/integrations/elitehubz/catalog.ts:85`,返回 `EhSyncResult`。

**自研游戏注册处**:
```
grep -n "^export const GAMES" src/games/registry.ts
```
→ `8:export const GAMES: GameDef[] = [diceDef, limboDef, coinflipDef, plinkoDef];`(四款,伪厂商 `inhouse`)

### 3.2 建行走 T01 的服务层,不要自己写 Prisma

T01 已交付服务层,**照它的导出面调**:
```
grep -nE "^export (async )?(function|const|interface|class)" src/lib/venues.ts
```
→ `VenueError` · `listVenues(tenantId)` · `gameVenueFacts(...)` · `venueOfGame(...)` ·
`createVenue(tenantId, input)` · `updateVenue(tenantId, key, patch)` · `deleteVenue(tenantId, key)` · `_clearVenueCacheForTest()`

纯层常量也在:
```
grep -n "INHOUSE_VENDOR\|VENUE_RULES" src/lib/venueSpec.ts
```
→ `27:VENUE_RULES = ['games','subcat','vendor']` · `38:INHOUSE_VENDOR = 'inhouse'`

⚠️ **自己写一份建行逻辑 = 两份判定必漂**。服务层里已经有重叠校验与缓存失效,绕过它就都没了。

### 3.3 幂等 + summary + 降级判据

**幂等锚**:`(tenantId, vendorKey, categoryKey)` 已是数据库唯一约束(T01 落的):
```
sed -n "$(grep -n '^model RebateVenue ' prisma/schema.prisma | cut -d: -f1),/^}/p" prisma/schema.prisma | grep "@@unique"
```
→ `@@unique([tenantId, key])` · `@@unique([tenantId, vendorKey, categoryKey])` · `@@unique([tenantId, subCategoryId])`

所以「重复同步不重复建」由数据库保证,应用层用 `skipDuplicates` 或先查后建都行,**但不许 catch P2002 当成功了事** ——
本仓库对 P2002 有明确规矩:先查归属再决定(money-and-ledger「无缝钱包撞唯一约束」那节)。

**summary 与降级判据**:
```
grep -n "DEGRADED_OF" src/lib/cronDegraded.ts
grep -n "'elitehubz-catalog-sync'" src/lib/cronDegraded.ts
```
→ `97:export const DEGRADED_OF: Record<string, DegradedPredicate>`,`151:` 已有该任务的判据,**在它上面加条件,别新写一个 key**。

⚠️ **「正常的不许黄」和「该黄的要黄」一样重要**(change-discipline 那条,已实撞):
「这次没有新组合、建了 0 行」是**常态**,不许标黄;该黄的是「建行失败了 N 行」。
一页里只要有一行永远黄的,整页就没人看了。

### 3.4 根因修:给租户自建的一级分类生成稳定标识(PO 已裁定,**本单要做**)

**问题**:租户自建的一级分类**没有稳定 key**,所以那类分类下的游戏解析不出 `categoryKey`,
建不出场馆行 → 在新模型里静默变成「不返水 + 打码 0%」。取证:
```
sed -n "$(grep -n 'export async function POST' src/app/api/admin/game-categories/route.ts | cut -d: -f1),+15p" src/app/api/admin/game-categories/route.ts | grep -n "create\|data:"
```
2026-09-07 输出:`data: { tenantId, label: parsed.data.label, sortOrder: … }` —— **没有 `key`**。
schema 侧:`GameCategory.key` 是 `String? @unique`,而 `ensureBuiltinCategories` 只给内置分类种 key
(`src/lib/gameCategories.ts:55` `create: { key: c.key, …, tenantId: null }`)。

**PO 裁定(2026-09-07):根因修** —— 建自建分类时生成稳定标识,让那类分类也能有场馆行。
理由:这不是一次性的迁移差异,是**将来每个建自建分类的租户都会踩**的常设陷阱。

**要做两半**:
① **建分类时生成**(`src/app/api/admin/game-categories/route.ts` 的 POST);
② **回填存量**:已有的自建分类补上标识(一次性、可重跑)。

**生成方案**:用 `t_` 前缀 + 该分类的 id。两条约束都满足:
- **不许撞内置键**。内置只有 8 个,全是纯字母:`grep -oE "key: '[a-z]+'" src/lib/gameCategories.ts | sort -u`
  → `boardcard cryptoindex egame fishing inhouse live lottery sports`。`t_` 前缀不可能撞。
- **`key` 是全局 `@unique`**(不是按租户唯一),所以生成值必须全局唯一 —— 用 id(cuid)天然满足。

**⚠️ 这一改对旧五层继承的影响 —— 指挥官已验证过,是行为中性的**(取证如下,你可以复核但不必重做):
```
grep -n "?.key ??" src/lib/gameCategories.ts        # → 224: group: maps.byId.get(cat.id)?.key ?? undefined
grep -n -A4 "export function rebateKeysOf" src/lib/gamePlane.ts
```
- 今天:自建分类 → `group: undefined` → `groups[undefined]` 不匹配 → 落**默认层**;
- 改后:自建分类 → `group: 't_xxx'` → `groups['t_xxx']` **也不匹配**(没人配过它)→ 仍落**默认层**。**同一个结果。**
- **返水比例表不会凭空多出行**:`rebateKeysOf` 读的是 **config 里配了什么**(`LAYER_KNOBS[layer](planeCfg(tenant))`),
  不是「有哪些分类」—— 所以给分类补 key 不会让比例表多一行。

**⚠️ 一处需要你验、我没验的(标注:未验证 · 推断)**:`categoryLabel`(`gameCategories.ts:132`)的兜底链是
`byKey.get(key)?.label ?? BUILTIN.find(...) ?? snapshot ?? key` —— **最后一档会把 key 本身当标签显示**。
如果某处显示路径拿不到 label,合成标识 `t_cm3x9...` 可能**漏到界面上给运营/玩家看见**。
开工时**自己验一次**:`byKey` 有没有把租户私有分类装进去;没有的话补上,或让那条兜底不显示 `t_` 开头的值。

## 4. 完成判据

- [ ] **PRD §4「自动建行」**:同步进一家新厂商 → 其每个一级类别自动出现一行 `vendor` 场馆,返水各等级 **0**、打码 100%、标「自动」;**再次同步不重复建**;删除自动行**被拒**,禁用允许。
- [ ] 自研四款游戏同样有自动行(伪厂商 `inhouse`)。
- [ ] **禁用后不复活**:禁用一行 → 再同步一次 → 它仍是禁用状态(不是被重建成启用)。**这条要真跑一次同步验**。
- [ ] summary 有「建了 N 行 / 未归属 M 款」;`cronDegraded` 在**建行失败**时标黄,在**建了 0 行**时**不标黄**(两个方向各证伪一次)。
- [ ] 跨租户扫的话已登记 `crossTenantSweeps.ts` 且写清理由(守卫会拒「同上」那种理由)。
- [ ] **计费零变化**:`gamePlane.ts` / `rebateAccrual.ts` / `gameCategories.ts` 零改动(`git show --stat` 自证)。
- [ ] **根因修 ①**:新建一个租户自建一级分类 → 它有稳定标识,且**不与 8 个内置键相撞**。
- [ ] **根因修 ②**:回填脚本对存量自建分类可重跑;跑完**没有任何自建分类的标识为空**。
- [ ] **根因修 · 行为中性**:回填前后,把一个「游戏在自建分类里」的租户的返水生效值**逐位对照**,必须相同
      (旧五层此时仍在跑,这条验的是「补标识没有偷偷改价」)。
- [ ] **根因修 · 不漏到界面**:合成标识不会作为标签显示给人看(见 3.4 末尾那条)。**实机看一眼分类管理页**。
- [ ] **自建分类下的游戏现在建得出场馆行了**:跑一次同步 → 那类 (厂商, 自建一级) 也有自动行。
- [ ] 收尾:`npm run typecheck` · `npm test` · `npm run docs:check` 全绿,**用 `; echo "EXIT=$?"` 收尾,不许接 `head`**。
- [ ] 每条守卫**写完立刻证伪**;证伪前 `cp` 当时那一刻的备份,**恢复命令里不许出现 `git`**。

## 5. 文件触碰面

```
src/integrations/elitehubz/catalog.ts    ← 同步完建行
src/games/registry.ts 或其注册路径        ← 自研四款建行(只加钩子,不改游戏定义)
src/lib/venues.ts                        ← 可能加一个「批量确保行存在」的导出(建议加在这里而不是散在钩子里)
src/lib/cronDegraded.ts                  ← 在已有 key 的判据上加条件
src/lib/crossTenantSweeps.ts             ← 若跨租户扫
src/app/api/admin/game-categories/route.ts ← 根因修 ①:建分类时生成稳定标识
src/lib/gameCategories.ts                ← 根因修:byKey 装不装租户私有分类(见 3.4 末)⚠️ 只动这一处,别碰 gamePlaneKeys
scripts/                                 ← 根因修 ②:回填脚本(一次性、可重跑)
docs/handover-deployment.md              ← 回填脚本要登记成「漏了会静默失效」的一次性动作 ⚠️ 别的会话在途,见文末
test/                                    ← 新守卫
```
**不许出现在提交里**:`gamePlane.ts` · `rebateAccrual.ts` · `api/admin/tenant/route.ts` · 任何 `src/app/admin/` 页面。

**并行**:T03 与 T05 同时在跑。**它们都不碰上面这些文件**;若你发现要碰,停下来问 PO(说明触碰面排错了)。

## 6. 规矩摘要

**并行会话四条**:① 提交只 `git add` 自己动过的路径,禁 `-A` / `.`;② **`git commit` 前先 `git diff --cached --stat`**,确认没有别人的路径(本仓库实撞两次,一次带走整单工作);③ 验证与证伪在**独立 worktree**,主树别人的在途文件一个不许动(**含 `git stash`**);④ 报「推没推」前先 `git fetch`。

**本单专属**:
⑤ **新增任何「会被计数的东西」要反查登记表**(指挥官上一轮漏过,教训见 plan §16):
  新增**表** → `src/lib/reporting.ts` 捕获归属名单 + `docFacts`;新增**路由** → `docs/product-architecture.md` 的路由计数;
  新增 **`e2e-*` 脚本** → `scripts/test-rewards.mjs` 聚合器(`regressionCoverage` 守卫在数)。
⑥ **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**;在途的一份都不碰,退回收口单 T08 并在回报里写明。

**动手前读**:`.claude/rules/change-discipline.md` · `.claude/rules/multi-tenant-isolation.md`(建行要带租户作用域)。

## 7. 验收方式

指挥官**对着提交核**(协议 §6 / L-16):干净 worktree 检出你的提交跑 typecheck + `git show --stat` 数新增文件。
**所以新文件记得 `git add`** —— 漏 add 的表现正是「你这边全绿、干净检出必红」。
条款就是第 4 节。本单无页面,**不需要浏览器实机**。

## 回报请写清
1. 逐条对第 4 节自评(满足/不满足 + 证据);2. 每条守卫的证伪记录;3. **跳过了多少款未归属游戏**(D-21 那一支);
4. 触碰面与第 5 节的差异(多了哪个、为什么)—— 派单漏了是指挥官的问题,当场说;5. **自曝**,没有就明写「这轮没有」。

---

## ⚠️ 开工前必读:在途文件

2026-09-07 指挥官实测,与本单触碰面相交的**别的会话在途改动**:

| 文件 | 对你的影响 |
|---|---|
| `docs/handover-deployment.md` | 根因修的回填脚本要登记进去 |
| `docs/features.gen.py` / `.xlsx` | 收口单 T08 会碰,你多半不用动 |

**做法(上一战役 D-18 实撞过)**:
1. **开工前自己再跑一次 `git status --porcelain`** —— 上面是快照,几分钟就会变;
2. 非碰不可时**绝不 `git add <整个文件>`** —— 那会把别人的改动一起提交,归属全乱且零报错
   (本仓库实撞两次,一次某单的提交带走了另一单的全部工作)。只暂存自己那一块:
   `git diff -U0 -- <file> | grep "^@@"` 看清有几块 → 把自己那块导成 patch → `git apply --cached`;
3. **提交前 `git diff --cached --stat`**,逐条确认每个路径都是你的;
4. 拆不干净就**退回收口单 T08**并在回报里写明,别硬拆。
