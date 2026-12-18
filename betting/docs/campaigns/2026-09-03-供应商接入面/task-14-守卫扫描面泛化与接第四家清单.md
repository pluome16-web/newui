# task-14 · 守卫扫描面泛化 + 《接一家新供应商要动哪几处》清单

## 1. 背景

见 task-13 §1(同一条 PO 追加要求的另一半)。

task-13 收的是**代码里的分发点**;**你这一单收的是「守卫自己按厂商各写一份」这个病**,
以及把「接一家新供应商要动哪几处」落成一份**会被守卫钉住的**清单。

盘点 #15 已实证这个病:`test/betLimits.test.ts` 标题写「三个下注入口」却只扫 cg + pp,
EliteHubz 靠 `elitehubz.test.ts` 另一条兜着 —— **第四家漏加时全绿**。
守卫按厂商各写一份,等于每加一家都要有人记得去加一条守卫;而忘了的表现是**全绿**。

## 2. 范围 + 明确不做

**范围**
- 把按厂商各写一份的守卫,扫描面改成**从 `*_PROVIDER` 常量动态枚举**
- 出一份 `docs/integrations.md` 的新小节(或独立文件)《接一家新供应商要动哪几处》
- **一条总守卫**:新增 `*_PROVIDER` 常量而没在各登记表里登记 → 红,且**说得出缺哪张表**

**明确不做**
- 不改 `src/**` 的产品代码(守卫红了要报给 PO 转对应任务,**不要自己顺手改**)
- **不碰 `test/regressionCoverage.test.ts`**(task-10 的)
- **不碰 `test/gameHall.test.ts` / `test/playerNav.test.ts`**(在途那条线的)
- 不与 task-11 抢同一个文件 —— 先跟 PO 确认 task-11 已合完再动

## 3. 交付物

**要泛化扫描面的守卫**(先跑一遍数全,别只信这份清单):
```
grep -rln "CRYPTOGAME_PROVIDER\|ELITEHUBZ_PROVIDER\|PP_PROVIDER\|'cryptogame'\|'elitehubz'\|'pragmatic'" test/
```
已知起点:`test/betLimits.test.ts`(盘点 #15 点名)· `test/gameState.test.ts` ·
`test/upstreamCatalogSync.test.ts`。

**照抄的形状**(`test/providerCapabilities.test.ts:43`):
```
const src = readFileSync('src/lib/providerGames.ts', 'utf8');
const consts = [...src.matchAll(/export const \w*_PROVIDER = '([^']+)'/g)].map((m) => m[1]);
assert.ok(consts.length >= 2, `前置断言:只扫到 ${consts.length} 个供应商常量,扫描面塌了`);
for (const p of consts) { /* 逐个查表 */ }
```
**两条不能省**:① **前置断言**防扫描面塌了空转;② **逐个 `for` 循环各断言一次**,
不许写成 `some` —— 合并的那一刻,守卫守的就从「每一家」变成了「还剩至少一家」。

**清单文件**要列全:接一家新供应商必须动的每一处(适配器目录 / 钱包路由 / 登记表 ×N /
分类映射 / 拨测 / 拒收记录点 / E2E)。
⚠️ **清单本身要被守卫钉住** —— 光写文档不算数(本项目已多次证明「知识写在文档/注释里等于没写」)。
做法:清单里每一项对应总守卫里的一条断言,**两边条目数相等**。

## 4. 完成判据(= 验收考纲)

- [ ] 数出来的按厂商各写一份的守卫**逐条**改成动态枚举;每条都有前置断言
- [ ] **总守卫**已写:新增 `*_PROVIDER` 常量而未登记 → 红,报错说得出**缺哪张表**
- [ ] **证伪(本单核心)**:加一个假的 `export const FOURTH_PROVIDER = 'fourth'` 到
      `providerGames.ts`,不做任何其它登记 → **逐张表各红一条**,把完整输出贴进回复;
      然后逐张补登记,确认红的条数逐条减少到 0 —— 这证明的是「清单是全的」
- [ ] 清单文件条目数 **等于** 总守卫的断言条数(一条断言钉住这个相等)
- [ ] `npm run typecheck && npm test` 绿;看 **`# tests` 总数**不只看 `# fail`
- [ ] `npm run docs:check` 绿

## 5. 文件触碰面

`test/betLimits.test.ts` · `test/gameState.test.ts` · `test/upstreamCatalogSync.test.ts` ·
`test/`(新的总守卫)· `docs/integrations.md`

⚠️ **与 task-11 撞 `test/`** —— 不可同时派,排在 task-11 之后。
⚠️ **与 task-12 撞 `docs/integrations.md`** —— 不可同时派。

## 6. 规矩摘要

**并行会话**:提交只 `git add` 自己动过的路径,**禁 `git add -A`**;
**在途那条线的七个文件一律不碰**(`src/app/globals.css` · `TopBar.tsx` · `HallBrowser.tsx` ·
`src/components/ui/icons.tsx` · `test/gameHall.test.ts` · `test/playerNav.test.ts` · `tsconfig.json`)。
报「推没推」前先 `git fetch`;**合 master / 推远端只等 PO 点头**。

**本单涉及的敏感目录 rule(动手前读)**
- `.claude/rules/change-discipline.md` —— 本单整单就是它第 ② 条的应用:
  「如果明天完全失忆,这条知识还起作用吗?」
- 特别读:「②ᶻ″ 扫全仓的守卫按 `git ls-files` 取集合 = 对每一批新代码都是瞎的」——
  扫全仓走 `test/scanFiles.ts`;「②ᵃ 负向断言在锚点消失时恒真」—— 走 `test/sliceAt.ts` 的 `regionFrom`;
  「②ˣ 源码守卫分不出『字符串还在,但它指的东西变了』」—— 判定口径要喂真实数据跑

**证伪纪律**:备份用 `cp`,**恢复那条命令里不许出现 `git`**;每次证伪各 `cp` 一份新的;
**改后缀不算破坏锚点,要改前缀**;**构建与证伪串行**。

## 7. 验收方式

- **自验**:第 4 节逐条;**证伪那条的完整输出必须贴全**(逐张表红 → 逐条补 → 归零)
- **第三方验收**:战役收口的关卡验收会话会**重跑那个「加第四家常量」的证伪** ——
  那是本单唯一真正的交付判据
- 本单**无须浏览器实机**
