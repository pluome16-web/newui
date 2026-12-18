# PRD · 守卫并表 G1 / G2 / G3(战役「开发速度优化」T09)

## 元信息
- 编号/日期:T09 · 2026-09-11
- 提出人 / 负责人:PO(战役 plan 已批)/ T09 执行会话
- 定稿日期:**2026-09-11 PO 批准**(§10 四问的裁决见该节末)。**定稿即冻结** —— 交付状态只看 `docs/CHANGELOG.md` 与战役 plan
- 关联:派单 `docs/campaigns/2026-09-11-开发速度优化/task-09-守卫合并三组.md` ·
  盘点 `docs/inventory/audit-2026-09-11-守卫盘点.md` §3(连勘误读)· 裁决 D-143 / D-149 / D-151 · 开放项 O-3
- 档位(D-151):**C 档**。跨 40+ 个测试文件、预计超一天,且要动两段规矩原文(§3.4)
- 清点基点:HEAD `fc5083b5`(T08 已在其中;T06 未合入)

> **一句话**:把「同一件事写在好几个测试里、改一处红一片」的三组守卫各并成一张登记表。
> **一条拦截都不少**,少的是「交接文档改一个标题字,六个不相干的测试块同时红」这种返修。

---

## 0. 关联与复用

| 已有模块 / 规则 | 关系 | 说明 |
|---|---|---|
| `test/providerRegistry.test.ts` | **复用形态** | 派单指定的样板:一张表 + 前置断言 + 每行一条断言、报错点名是哪一行 |
| `scripts/release-notes-ops.mjs` 的 `silentFailureSection` | **复用(G1 的 §3 锚点)** | 发布说明生成器本来就要切 §3,**它是这个锚点唯一的生产消费方**。G1 直接用它切,锚点从 7 份变 1 份(§3.1) |
| `test/sliceAt.ts` 的 `regionFrom` | 复用 | 其余小节照旧用它切,找不到锚点直接红 |
| `test/scanFiles.ts` 的 `repoFiles` | 复用,**不改** | 派单禁止改它(牵连 81 个文件) |
| `src/lib/retiredMechanisms.ts` + `test/retiredMechanisms.test.ts` | **扩展(G3)** | 新登 8 个名字;登记表的形状不变 |
| `scripts/rawSqlTenantScopes.mjs` · `test/scaleGuard.test.ts` 的 `ACCEPTED` | **不并进去** | 键不同:前者一行是「一条裸 SQL + 靠哪道闸隔离」,后者是「接受的规模债」,都不是「写法 → 允许的文件」。硬塞 = 一张表两种行 |
| T08 / T02 装的前置断言 | **不许丢** | G2 相交 **10** 个文件(派单写 9,漏了 `providerBetOrder`),逐处移植,见 §3.2 |

---

## 1. 背景与问题

T04 盘点给出三组「同一件事写在几处」的守卫。清点后的真实规模:

| 组 | 盘点写的 | 逐条清点的 | 差在哪 |
|---|---|---|---|
| G1 交接文档 | 13 个文件 | 13 个文件 · **静态事实 40 条 + 动态清单 5 组 + 结构事实 9 条** | 对得上 |
| G2 全仓唯一落点 | 「26 条」 | **26 个文件 · 41 条事实**(15 个文件各 1 条,11 个文件各 2–4 条)· 允许名单共 56 项 | 26 是文件数,不是事实数 |
| G3 退役名字 | 7 处 | 7 处 · **17 个名字 / 路径** | 盘点写「6 个名字没登记」,实为 12 个 |

G2 与 G3 有 3 条重叠(同一段断言两边都列了),归属见 §3.2。

## 2. 目标与非目标

**目标(可量)**
1. 三组各并成一张登记表,**并表前后被守住的事实条数一致**,差额逐条解释
2. G1:「§3 标题改一个字」红的测试块数,**改前实测 A 改法 6 / B 改法 1 → 改后 A 0 / B 1**(§3.1)
3. T08 / T02 装在被并站点上的前置断言,**逐处移植,一条不丢**,且逐处重跑它们的证伪
4. 被并掉的原断言**删除**(不许两份并存);留下的逐条写明为什么留;每组一条退休结论记进 `docs/decisions.md`

**非目标(明确不做)**
- ❌ 不借并表删任何一条拦截;**不改任何一条的扫描面、去注释方式、允许名单、精确 / 至多模式**
- ❌ 不碰 `prisma/` `package.json` `tsconfig.json` `CLAUDE.md` `test/scanFiles.ts` `docs/handover-deployment.md` 本体;
  `src/` 只动 `src/lib/retiredMechanisms.ts` 一个文件(G3 的宿主就在那里,见 §10 问题 3)
- ❌ 不做盘点 §3 末「同一源码文件被很多测试读」那一类(T04 已判不值得)
- ❌ 不翻「退休 0 个」那个案
- ❌ 不把「断措辞」改成「断行为」(盘点 #9)—— 本单只改「写在哪」,不改「断什么」

---

## 3. 设计

### 3.1 G1 · 交接文档登记表(宿主 `test/handover.test.ts`)

**并表前清点(逐个读码)**

| 原文件 | 切的哪一段(锚点原文) | 断的事实 | 条数 |
|---|---|---|---|
| `authHardening` ⑩ | 全文,**先按 `\n` 与 `<br>` 切段、滤掉含「勘误」的段** | 不许出现 `fly secrets set TRUSTED_PROXY` | 1 |
| `changelogCompleteness` ⑦ | §3 `indexOf('## 3. 漏了会')…'## 4.'` | 含 `scripts/changelog-completeness.mjs` · 含 `commit-msg` | 2 |
| `deployCleanTree` | 全文 + `### 部署脚本的两个逃生口`…`⚠️ **拿打包产物部署` | 全文含 `DEPLOY_ALLOW_DIRTY` · 那一节逐条含 `NON_BUILD` 的每个前缀(动态,今天 12 个) | 1 + 动态族 1 |
| `deployPipeline` | §3 `search(/^##\s*3\..*静默失效.*$/m)` 到下一个 `## ` | 含 `materialize-venues.ts` | 1 |
| `ehRefreshTokenClockKeys` | `### ⚠️ EliteHubz 换签名密钥`…`\n### ` | 含 填副 / 对方切 / 主副对调 / 清副 · 含「漏了会怎样」· 含 `apiKeySecondary\|副签名密钥` | 6 |
| `elitehubzIpWatch` | §3 → `### ⚠️ EliteHubz 上线:白名单切换`…`\n### ` | 11 个必含片段 | 11 |
| `fiatDepositSignals` FP-11 | `## 6. 上线前必须换掉的桩`…`## 7.` 里 `\| 法币收单` 那一行 + 全文 | 行含 `SGPay` · 行不含「接商之后还要补接线」· 全文含「SGPay 法币充值:租户一次性配置」 | 3 |
| `fundsHardening` | 全文 | 含 `ChainToken_one_payout_per_network` | 1 |
| `ledgerJournal` | `indexOf('账户归属键')` 起 4000 字 | 含「三段式」· 含 `SET NOT NULL` | 2 |
| `playerNo` ⑧ | 全文 | 建索引原文 · 核对命令 · `npm run playerno:backfill` | 3 |
| `stagedImportsResolve` ⑭ | §3(indexOf)+ §4 `## 4. 命令分类`…`## 5.` | §3 含新安装命令 · §3 不含旧安装命令 · §3 含 `staged-imports-resolve.mjs` · §4 含 `` `check:imports` `` | 4 |
| `venueMaterialize` ⑦ | §3(indexOf) | 含 `materialize-venues` | 1 |
| `handover`(宿主) | §3(indexOf ×2)、§4、§5 `## 5. 诚实交底`…`## 6.`、全文 | §5 含「数据库备份」· §3 含 `geoip:import` / `profile-backfill` / `seed` | 4 |
| **合计** | | **静态文本事实** | **40** |

| 另两类 | 内容 | 条数 |
|---|---|---|
| **动态族**(清单来自代码,运行时逐项展开) | 每个 npm 脚本都在 §4 分类 · §4 无幽灵命令 · 每个常驻进程都在全文 · 形如一次性动作的脚本都进 §3(以上宿主)· `NON_BUILD` 每个前缀都在逃生口那一节(deployCleanTree) | 5 族 |
| **结构事实** | §3 能被**发布说明生成器的正则**切出来 · §3 ≥ 50 行 · §3 不越界到 `## 4.`(以上 deployPipeline)· 白名单步骤表 ≥ 8 行 · 每一步都写了「漏了会怎样」(以上 elitehubzIpWatch)· 法币收单那一行存在(fiat)· 账户归属键那一段存在 · 「置非空」排在「发代码」之后(以上 ledgerJournal)· §5 不少于 300 字(宿主) | 9 |

各测试另有「这一节不少于 N 字」的长度前置断言(§3 > 500 ×3、§4 > 500、换钥节 > 800),并表后收进各小节的定义(每节一个下限)。

**并表后:静态 39 + 动态族 5 + 结构 9。静态少的 1 条就是下面 ③ 的去重,不是丢。**

**改前基线(判据 2,已实测)**:独立 worktree(HEAD `fc5083b5`)跑全量 `npm test`,对照组 4459/4459 绿;
只改 §3 标题里的一个字,各跑一遍全量:

| 改法 | 改了什么 | 红了哪些(测试块) | 块数 / 文件数 |
|---|---|---|---|
| A | 「漏了会」→「漏掉会」(**生成器不依赖**这几个字) | 宿主 ×2 · `changelogCompleteness` ⑦ · `stagedImportsResolve` ⑭ · `venueMaterialize` ⑦ · `elitehubzIpWatch` 守卫块 | **6 / 5** |
| B | 「静默失效」→「静默失灵」(**生成器依赖**这几个字) | `deployPipeline`「真实交接文档里 §3 还切得出来」 | **1 / 1** |

派单说的「5」= 宿主之外受 §3 标题影响的文件(A 里 4 个 + B 里 1 个),对得上。
**方向是反的**:A 改法红了 6 块,而发布说明生成器根本不受影响;真正会让生成器失明的 B 改法,只有 1 块在管。

**并表后的形状**

```ts
// ① 小节:锚点全文件只写这一次
const SECTIONS = {
  '§3':       { cut: (d) => silentFailureSection(d), min: 500 },   // 生成器的切法,见 ①
  '§4':       { cut: (d) => regionFrom(d, '## 4. 命令分类', '## 5.', …), min: 500 },
  '§5':       { cut: … '## 5. 诚实交底' → '## 6.', min: 300 },
  '§6.法币行': { cut: … §6 里以 '| 法币收单' 开头的那一行 },
  '换钥':      { cut: … '### ⚠️ EliteHubz 换签名密钥' → '\n### ', min: 800 },
  '白名单':    { cut: … §3 里 '### ⚠️ EliteHubz 上线:白名单切换' → '\n### ' },
  '逃生口':    { cut: … '### 部署脚本的两个逃生口' → '⚠️ **拿打包产物部署' },
  '归属键':    { cut: … 首次出现「账户归属键」起 4000 字(原口径原样保留) },
  '全文':      { cut: (d) => d },
  '全文去勘误': { cut: (d) => 按 \n|<br> 切段、滤掉含「勘误」的段 },
};
// ② 登记表:一行一个事实
const FACTS = [
  { id: 'G1-01', sec: '全文去勘误', not: /fly secrets set TRUSTED_PROXY/, why: '…', from: 'authHardening ⑩' },
  { id: 'G1-02', sec: '§3', has: 'scripts/changelog-completeness.mjs', why: '…', from: 'changelogCompleteness ⑦' },
  …
];
```

- **前置断言**:表不少于 39 行 · 每行的 `sec` 都在 `SECTIONS` 里 · 每个小节都切得出来且不短于 `min`(找不到锚点直接红,不切出空串)
- **每行一条 `test()`**,标题 = `G1-xx + 事实一句话 + 来自哪个原测试`,红的时候报告直接点名是哪一行
- 动态族与结构事实各一条具名 `test()`,用同一份 `SECTIONS`,**不再自己写锚点**

**① §3 用生成器的切法,不自己写锚点。** 这是 G1 收益的来源。改前 §3 的锚点有 7 份(宿主 2 份 + 其余 5 份),
真正承重的只有一份 —— `release-notes-ops.mjs` 的 `SECTION_HEADING`,它决定发布说明第五栏「一次性运维动作」能不能算出来。
改后:改到生成器认不出来的字 → **宿主那条前置断言红 1 次**,报错说「发布说明第五栏也跟着判不了了」;
改到生成器仍然认得的字 → **0 个红**,因为确实没有任何东西依赖那几个字。

**② 原测试怎么处理**:文档断言删掉,原位置留一行指针注释「交接文档里的 X 已并进 `test/handover.test.ts` G1-xx」——
功能的主人读自己的测试时,仍然知道这件事有人守、在哪守。整个测试块只剩文档断言的
(`changelogCompleteness` ⑦ · `deployCleanTree` 那一块 · `deployPipeline` 真文档那一块 · `ehRefreshTokenClockKeys` 换钥块 ·
`elitehubzIpWatch` 守卫块 · `fiatDepositSignals` FP-11 第一块 · `ledgerJournal` 那一块 · `venueMaterialize` ⑦)整块删;
混着别的断言的(`authHardening` · `fundsHardening` · `playerNo` ⑧ · `stagedImportsResolve` ⑭)只删文档那几行。

**③ 去重(我定的)**:`deployPipeline` 断 §3 含 `materialize-venues.ts`,`venueMaterialize` 断 §3 含 `materialize-venues` ——
同一节、同一件事,前者蕴含后者。并成一行(保留强的那条,`from` 两个都记)。拦截没有少:能让后者红的改动一定先让前者红。

**④ T08 与 G1 零相交**:G1 的 13 个文件里,T08 只碰过 `authHardening` 与 `fundsHardening`,碰的都是扫 `src/` 的地方(属 G2),
交接文档那几行没有 T08 的东西。

### 3.2 G2 · 全仓唯一落点登记表(新增 `test/singleSiteRegistry.test.ts`)

**并表前清点**:26 个文件里 **41 条**「写法 X 只许出现在名单内 / 一处都不许有」,允许名单共 **56 项**。
其中 10 条是**精确模式**(名单里的文件必须全部命中 —— 少一处也红),31 条是**至多模式**(名单外不许出现)。
逐条表(位置 · 过滤正则 · 写法原文 · 去注释方式 · 名单 · 前置断言现状)在清点件里,实现时随对照表一起落进战役目录。

**这 41 条不是同一个形状**,按「能不能一行写下」分三类:

| 类 | 条数 | 是什么 | 处置 |
|---|---|---|---|
| ① 固定写法 + 固定名单,扫全 `src` | 20 | `authHardening:56` · `betTriggerScope` · `clientIpSpec` · `ehDemoChannel` · `ehRefreshTokenClockKeys:266` · `fundsHardening:581` · `gameVendorLevel:484` · `negativeBalanceHold:279` · `providerBetOrder` · `providerIntegration` · `regressionCoverage:79` · `roundNoWiring` ×2 · `serverClockDay:257` · `tronRate` · `venuePage` · `vipXpCoef:290` · `wagerLiveConfig` · `walletGuards` ③ · `withdrawEntry` | **并**(推荐范围的主体) |
| ② 同上,但扫的是 `src` 的一个子集或连带 `scripts/` | 4 | `authHardening:209`(src/app+lib)· `fundsHardening:266`(后台页)· `fundsHold:224`(src+scripts)· `serverClockDay:318`(src+scripts) | **并**,扫描面走「命名扫描面」表(见下),见 §10 问题 1 |
| ③ 不是「一行」能写下的 | 14 | 名单由代码动态生成(`negativeBalanceHold:158` · `vipXpCoef:335`)· 写法由源码解析后拼出来(`fundsHardening:109` · `providerSourceSwap:156`)· 切出代码块再判(`fundsHold:190`)· 行级豁免词(`vipXpCoef:452`)· 按目录前缀或路径子串豁免(`categoryOverrides` · `serverClockDay:215`)· 行内两个条件同时成立(`memberCenter:400`)· 块注释状态机(`memberCenter:434`)· 自带扫描面过滤(`fiatRemainder`)· 遍历方式是 `readdirSync`(`preLaunchFixes2:292`)· 行级 `matchAll` 按行报(`gameVendorLevel:572`)· 名单被别的测试共用(`serverClockDay:74`) | **留在原处**,逐条写理由。硬塞进来要给登记表加 6–7 种栏位,表会比被并的测试还难读 |
| 与 G3 重叠 | 3 | `adminQueryFilter` ⑤(`DateRangeFilter`)· `preLaunchFixes2:226`(客服联系方式)· `providerSourceSwap:173`(字面密钥) | 归 G3 处理(§3.3):前两条进退役登记表,字面密钥留在原处 |
| **合计** | **41** | 20 + 4 + 14 + 3 | **去向:并进 G2 登记表 24 · 并进 G3 登记表 2 · 留在原处 15**(③ 类 14 + 字面密钥 1) |

实现开工时先用脚本从 41 条逐条出一张「去向」表,与这三个数对齐后才动手。

**并表后的形状**

```ts
// ① 命名扫描面:过滤正则只写在这里,每个面各带下界与已知实例(正则有分支的,每个分支至少一个)
const SCANS = {
  'src.ts':        { re: /^src\/.*\.ts$/,               min: 400, known: [ … ] },
  'src.ts+tsx':    { re: /^src\/.*\.(ts|tsx)$/,          min: 700, known: [ … ] },
  'src.app+lib.ts':{ re: /^src\/(app|lib)\/.*\.ts$/,     min: 200, known: ['src/lib/session.ts', 'src/app/api/account/sessions/revoke/route.ts'] },
  'admin.tsx':     { re: /^src\/app\/admin\/.*\.tsx$/,   min: 80,  known: [ … ] },
  'src+scripts':   { re: /^(src|scripts)\/.*\.(ts|tsx)$/, min: 800, known: [ … 两侧各一 ] },
};
// ② 登记表:一行一条事实
const SITES = [
  { id: 'G2-01', scan: 'src.ts', pattern: /persistentRateLimit\(…/, strip: 'blockAndLine',
    mode: 'atMost', allowed: ['src/lib/rateLimit.ts'], known: [ … ], why: '…', from: 'authHardening:56' },
  { id: 'G2-04', scan: 'src.ts+tsx', pattern: /AnalyticsEvents\.betSettled\(/, strip: 'blockAndLine',
    mode: 'exact', allowed: ['src/games/engine.ts', 'src/lib/lottery.ts'], exclude: ['src/lib/analyticsEvents.ts'], … },
  …
];
```

- **全仓只列一次文件、每个文件只读一次**(按需缓存);改前 26 个文件各自遍历,改后 1 次
- **每行保留原站点的去注释方式**:原来至少有 10 种写法,另有 4 条完全不去注释。统一成一种会改变好几条的判定
  (例:`tronRate` 故意避开 URL 里的 `//`,`fiatRemainder` 连字符串里的 `//` 也删)。
  所以登记表带一张 `STRIPPERS`,**逐字搬原站点的 helper**,每行点名用哪一个 —— 不改断什么
- **精确模式保留**(我定的):10 条精确行的价值正是「少一处也红」,退化成至多模式 = 删掉一个合法调用点零信号
- **每行一条 `test()`**,报错点名行号,并分开说「多了哪些文件(违规)」与「少了哪些文件(精确模式下的缺席)」

**前置断言 —— 怎么保证 T08 / T02 的一条不丢**

D-149 判死的形态是「某一行的过滤正则被改窄 → 另起的那份不跟」。新写法里**行不再有自己的过滤正则**,只能指向一个命名扫描面,
所以这个失效形态在结构上消失;剩下两种失效各钉一道:

1. **扫描面塌了**:每个命名扫描面各断下界 + 已知实例(每个分支至少一个)。**已知实例 = 原来各站点已知实例的并集**
2. **某一行指错了扫描面**:每行带 `known`,**逐字搬原站点的已知实例**,断言它们都在这一行所指的扫描面里。
   精确模式的名单文件本身也是已知实例(不在扫描面里 = 塌了或改名,单独报)

逐处移植清单(实现时逐条核):

| 原站点 | 谁装的 | 去处 |
|---|---|---|
| `authHardening:209` · `fundsHardening:581` · `gameVendorLevel:484` · `providerBetOrder:97` · `regressionCoverage:79` · `roundNoWiring:177` · `venuePage:155` · `vipXpCoef:290` | **T08** | 并进 G2 登记表,已知实例搬进该行 `known` + 并入所指扫描面 |
| `betTriggerScope:28` · `tronRate:79` · `withdrawEntry:86` | T02 | 同上 |
| `preLaunchFixes2:226`(客服) | T08 | 进 G3 登记表:已知实例搬进 `retiredMechanisms.test.ts` 的前置断言 |
| `adminQueryFilter:92` | T02 | 同上 |
| `categoryOverrides:119` · `gameVendorLevel:572` · `preLaunchFixes2:292`(及模块级那条) | T08 | **留在原处,一个字不动** |

**附带:两条死豁免,并表会暴露出来**。`serverClockDay:219` 豁免了 `src/lib/siteTime.ts`,而那条扫描面根本扫不到它;
`serverClockDay:83` 豁免了测试文件自己,同样不在扫描面里。「豁免必须存在」那条测试只查文件在不在,不查它在不在扫描面里,
所以一直没红。**这两条都在 ③ 类(留在原处),不在本单修**;新登记表加一条共享前置断言「每行的 `allowed` 都必须落在它的扫描面里」,
同形态以后不会再在登记表里出现。见 §10 问题 4。

**清点中发现的盘点件数字偏差**(冻结件,不改;记进对照表):`tronRate` 精确名单是 8 个不是 6 个 ·
`preLaunchFixes2` 的 `SRC_TS` 有 3 处在用不是 4 处 · 3 条的扫描面不到 400 个文件 · 行号漂了 3 处 ·
`vipXpCoef` ⑤ 标题写「固定的四处」而登记表只有 3 项。

### 3.3 G3 · 退役名字并进登记表

**并表前清点**:盘点列的 7 处,共 **17 个名字 / 路径**。已在登记表里的 5 个(`PromoShadowHit` + KYC 旧桩 4 个)。
对每个未登记的名字,按登记表守卫的判定逻辑**干跑了一遍**「登记之后会红在哪些行」(扫描面 1785 个文件;
现有登记名基线 0 红,与守卫当前为绿一致):

| # | 原测试 | 名字 | 原来的范围 | 登记后 | 处置 |
|---|---|---|---|---|---|
| 1 | `adminQueryFilter` ⑤ | `DateRangeFilter` | 全仓 ts/tsx,按**整个文件**豁免 | 只红在原断言自身 | **并**(登记表按行豁免,更严) |
| 2 | `adminSides` | `TENANT_ONLY_PATHS` | 只扫 `permissions.ts` | 原断言外**另红 6 行**:1 处 `src/` 注释 · 1 处**活战役**(`2026-09-09-系数按场馆定价/plan.md:59`)· 3 处测试注释 · `.claude/rules/admin-design.md:420` | **留在原处**:清理要碰 `src/` 与别的战役在途的 plan。另:`admin-design.md:420` 还在教人「跨页引用要改 `TENANT_ONLY_PATHS`」,**这是一条真的过期指引**,见 §3.4 |
| 3 | `capture` | `PromoShadowHit` · `bannerKey` | 只扫 `schema.prisma` | 前者已登记;后者 **0 红** | **并**(登记 `bannerKey`) |
| 4 | `fundsHardening` | 文件 `src/app/admin/StatusBadge.tsx` | `!existsSync` | 登记表只扫文本、**表达不了「文件不许存在」** | **留在原处**(我定的):不为 1 条事实给登记表加一种新栏位 |
| 5a | `preLaunchFixes2` KYC 段 | 4 个 | 列死的 9 个文件,代码行 | 已登记 | **并**(删那段循环;同一测试块里 `kyc.ts` 的存在性与风控因子清单**不属 G3,留**) |
| 5b | `preLaunchFixes2` 客服段 | `tenantSupportContact` 等 3 个 | 全仓 ts/tsx/mjs 非注释行 | 只红在原断言自身 | **并** |
| 6 | `providerSourceSwap` | `DEV_FALLBACK_SECRET` · `mock-pp-secret-key` | `src/` 代码 | 只红在原断言自身 | **留在原处**,理由见下 |
| 7 | `wagerVenueSpec` | 三个旧页名(**带书名号**) | src / scripts / test | `「经验比例」`多红 1 行(`test/vipXpCoef.test.ts:34`,那行写的是「已**取消**的『经验比例』旋钮」,而「取消」不在退役标记词里) | **并**,前提见 §10 问题 2 |

**并表后**:登记表 13 个(原 5 + 新登 8)· 留在原处 4 个(`TENANT_ONLY_PATHS` · 两个字面密钥 · `StatusBadge.tsx`)。**17 = 17**。

**登记表比原断言松的那一处,要明说**:登记表对**代码行**也认「同一行有退役标记词就放行」(标记词含单字「曾」、「不再」「删除」「不做」等),
而原断言 5a / 5b / 6 对代码行是一律不许。要有人把名字和标记词刻意写在同一行才会漏 —— 对大多数名字可以接受,**对两个字面密钥不接受**:
那条守的是「源码里不许有提交进仓库的开发默认密钥」,是安全闸,松一个字都不该拿去换「少一个测试」。所以 6 留在原处。

**附带发现**:`wagerVenueSpec` 的阻塞**已经解除**(返水按场馆定价战役 09-08 收口,目录已进 `CLOSED_CAMPAIGNS`),
而仍有三处写着「等收口」:`test/wagerVenueSpec.test.ts:458-464` 注释 · `src/lib/retiredMechanisms.ts:134-136` · 盘点 G3 表(冻结件,不改)。
前两处随登记一起改掉。

**盘点漏掉的同形断言**(否定式断言钉一个已删的名字):另有 9 处 —— `PpDemoSwitch` · `writeCustody`/`writeLlm` ·
`tokenRegistryState` · `defaultSlides`/`TextSlide` · `SweepAddresses.tsx` 与 `custody/addresses` 的存在性 ·
`playerNav` 的 13 个死名 · `lobbyFloors` 的 `.au-rail` · `gameVendorLevel` ⑩ 的 6 个导出 · `rebatePlayerView` 的 `resolveRebate`。
其中几个登记后会红在文档正文上,要先清理。**不在派单范围内**,见 §10 问题 4。

### 3.4 规矩原文与文档的修正(O-3 三处 + G3 附带一处)

| # | 在哪 | 现在写的 | 事实 | 修法 |
|---|---|---|---|---|
| ① | `.claude/rules/change-discipline.md:325` | 「**CLAUDE.md 与**指挥官协议 §3 都要求『commit 前先 `git diff --cached --stat`』」 | `CLAUDE.md` 从来没有这句;有的只是 `docs/commander-protocol.md:172` | 同一行后补:「⚠️ **勘误(2026-09-11,T09)**:`CLAUDE.md` 从来没有这一句,要求只写在指挥官协议 §3(`commander-protocol.md:172`)」。**原句不删**(勘误留痕约定) |
| ② | `.claude/rules/admin-design.md:420`(拆页纪律第 4 条) | 「跨页引用要一起改:`deploymentConfig.ts` 的 `href`、`TENANT_ONLY_PATHS`、图标表」 | `TENANT_ONLY_PATHS` 已删(`test/adminSides.test.ts` 钉着「不许回来」),照这条做的人会去找一张不存在的清单 | 同一行补:「⚠️ **勘误(2026-09-11,T09)**:`TENANT_ONLY_PATHS` 已删除,租户专属页现在由菜单登记决定(`permissions.ts`),这一项不用再改」 —— **准确说法实现前再核一遍 `adminSides` 的现行判据** |
| ③ | `docs/roadmap.md:104` | 挂着一条待办「`CLAUDE.md:208` 与 `review-protocol.md` §6 直接打架」 | 2026-09-08 已在 `CLAUDE.md` 里勘误掉(现行「并行会话」那节的「⚠️ 勘误(2026-09-08)」) | 按 roadmap 自己的写法划掉:`~~…~~ **已修(2026-09-08)**` + ✅,原文保留 |
| ④ | `docs/decisions.md` 索引表 | 停在 45 | 正文里有 ADR-46 / 47 / 48 | 补三行。⚠️ **排在 T06 合入之后**:T06 的分支正在同一处加第 49 行,现在改必冲突 |

①② 是规矩原文,按 D-151 要 PO 过目原文,见 §10 问题 3。

---

## 4. 验收标准(= 派单 §4 完成判据,逐条)

- [ ] **判据 1①**:三组「并表前 / 并表后」事实条数:
  G1 静态 40 → 39(去重 1)+ 动态族 5 + 结构 9 · G2 41 → 24 登记 + 2 进 G3 + 15 留 · G3 17 → 13 登记 + 4 留。差额逐条写进对照表
- [ ] **判据 1②**:三张登记表**每一行各破坏一次**(拿掉那个事实 → 必红),报错点名是哪一行 —— 逐行留证
  (G1:从文档副本里删掉那段原文 / 塞进被禁的那段;G2:往名单外的文件塞一处写法 / 精确行删掉名单里的一处;G3:在一个非豁免文件里写出那个名字)
- [ ] **判据 2**:「§3 标题改一个字」—— 改后 A 改法 0 块 / B 改法 1 块,且那 1 块的报错说得出「发布说明第五栏跟着失明」
- [ ] **判据 3**:§3.2 移植清单逐条:在新写法下重跑 T08 / T02 的证伪 —— 扫描面正则改成匹配不到 → 必红;删一个分支 → 必红;
  把某一行改指到别的扫描面 → 必红(新增的一道)
- [ ] **判据 4**:被并掉的原断言已删;留在原处的每一条在对照表里写了为什么留
- [ ] **判据 5**:`npm run typecheck` · `npm test` · `npm run docs:check` 三绿;`# tests` 总数的变化能被解释
  (改前 4459;删掉的测试块数 − 新增的登记行数与具名测试数,对得上)
- [ ] **判据 6**:每组一条退休结论,记进 `docs/decisions.md`:并进登记表的原断言满足 D-143 ②(同形态已有更上游的机器判据)→ 删除;
  留在原处的不退休。**记法**:`decisions.md` 记一条 ADR(原则 + 三组数字 + 对照表路径),逐条对照表放战役目录,不把几十行清单塞进 ADR

## 5. 改动点

- [ ] `test/handover.test.ts`:G1 宿主 —— `SECTIONS` + `FACTS` + 动态族 / 结构事实
- [ ] G1 另 12 个测试:删文档断言、留指针注释
- [ ] `test/singleSiteRegistry.test.ts`(新增):G2 登记表 —— `SCANS` + `STRIPPERS` + `SITES`
- [ ] G2 相关测试(约 20 个文件):删并掉的站点、留指针注释
- [ ] `src/lib/retiredMechanisms.ts`:新登 8 个名字 + 删掉「等收口」那段过期说明
- [ ] `test/retiredMechanisms.test.ts`:移植 `adminQueryFilter` / `preLaunchFixes2` 两处的已知实例前置断言
- [ ] G3 相关测试:删并掉的那一段(`adminQueryFilter` ⑤ · `capture` 的 `bannerKey` 与 `PromoShadowHit` · `preLaunchFixes2` 两段 · `wagerVenueSpec` 旧页名那一块)
- [ ] `.claude/rules/change-discipline.md` · `.claude/rules/admin-design.md`:各一行勘误(§3.4 ①②)
- [ ] `docs/roadmap.md`:划掉一行(§3.4 ③)
- [ ] `docs/decisions.md`:ADR 索引补 46–48 + 一条退休 ADR —— **排在 T06 合入之后**
- [ ] `docs/campaigns/2026-09-11-开发速度优化/`:并表对照表(逐条:原位置 → 登记行 id / 留在原处的理由)
- [ ] `docs/CHANGELOG.md`:一条
- 不涉及:schema · 服务 · 接口 · 后台 · 玩家端 · 权限 · 导航

**顺序**:G1 → G3 → G2(G2 最大,且 G3 要先接走与它重叠的 2 条)→ 文档 → T06 合入后补 `decisions.md`。
每组单独提交,组内证伪做完再进下一组。

## 6. 数据 / 隐私 / 合规

不涉及。只改测试、登记表与文档,不碰任何运行时行为与数据。

## 7. 风险与回滚

| 风险 | 表现 | 对策 |
|---|---|---|
| 并表时悄悄漏掉一条 | 守卫少了,全绿 | 判据 1① 前后计数 + 判据 1② 逐行破坏;对照表逐条可查 |
| 登记表自己空转(表被清空 / 某节切不出来 / 扫描面塌) | 全绿 | 前置断言:表不少于 N 行、每节切得出来且不短于下限、每个扫描面有下界与已知实例;这几条本身也各破坏一次 |
| 共享遍历把某一站点的去注释口径弄丢 | 命中变了,假红或假绿 | 每行逐字搬原 helper;实现时对 24 行各做一次「改前 / 改后命中集合相同」的对照 |
| 与 T06 在 `docs/decisions.md` 上冲突 | 合并冲突 | `decisions.md` 排在 T06 合入之后;其余部分与 T06 零相交 |
| 与在途会话撞文件 | 覆盖别人的未提交改动 | 每组开工前 `git status` 核那一组的文件;撞了的那个文件先跳过、报 PO |

回滚:纯测试与文档改动,按组 revert 即可,无数据后果。

## 8. 测试要点

- 所有证伪在独立 worktree 做(`git worktree add --detach` + 软链 `node_modules`),**不跑 `git worktree prune`**
- 每次证伪各 `cp` 一份新备份,恢复只用备份;每次红都核对报错点名的是不是被破坏的那一行(纪律 ②ᵉ)
- 判据 2 改后测量用同一个脚本、同一方法,两种改法各跑一次全量

## 9. 定稿前自查

- [x] **正确性**:只改测试的位置与写法,不改断言内容;扫描面、去注释方式、名单、精确 / 至多模式全部原样
- [x] **与既有模块重叠**:G1 复用生成器的切法,不另写第八份锚点;G2 另起的理由已写;G3 用现成登记表,不加栏位
- [x] **改动点连带完整**:G1 13 个文件、G2 41 条逐条归类、G3 17 个名字逐个干跑;T08 / T02 前置断言逐处有去处
- [x] **边界**:登记表空、小节切不出来、扫描面塌、名单文件不存在、行指错扫描面,各有前置断言
- [ ] **已知未决**:§10 四个问题

---

## 10. 需要 PO 定

1. **G2 并多少条** —— A(推荐)24 条:全 `src` 的 20 条 + 扫子集 / 连带 `scripts/` 的 4 条(走命名扫描面,不加别的栏位)·
   B 只并全 `src` 的 20 条 · C 41 条全并(要给登记表加动态名单、代码块抽取、行级豁免、路径前缀等 6–7 种栏位)。
   推荐 A:B 与 A 的实现成本几乎一样(多 4 个命名扫描面),C 会让登记表比被并的测试还难读。
2. **「经验比例」卡在哪** —— `test/vipXpCoef.test.ts:34` 那句「已取消的『经验比例』旋钮」会让登记红。
   A(推荐)把那行的「已取消」改成标记词里有的「已删除」(意思不变,登记表自己的约定就是「同一行用标记词说明它没了」)·
   B 把「取消」加进退役标记词表(**全局放宽**:所有登记名都多一个豁免词,而「取消」是常用词)·
   C 这一个名字不登记,留在 `wagerVenueSpec` 里(另两个照登)。
   推荐 A 的同时要说清:纪律 ②ᵈ 禁止「改措辞让守卫变绿」,这里不算 —— 那行本来就在说它没了,只是用了表外的词,改的是用词不是事实。你若认为算,选 C
3. **触碰面扩三处、改两段规矩原文** —— 派单 §5 没列、战役 plan O-3 把它们并进了本单:`src/lib/retiredMechanisms.ts`(G3 的宿主就在 `src/`)·
   `.claude/rules/change-discipline.md` 与 `admin-design.md` 各一行勘误(原文见 §3.4 ①②)· `docs/roadmap.md` 划一行。
   A(推荐)按 §3.4 原文全批 · B 只批 `retiredMechanisms.ts` 与 roadmap,两段规矩勘误另派 · C 都不扩,G3 只能停在「清点」
4. **清点中发现的范围外问题怎么归** —— 盘点漏掉的 9 处同形「名字不许回来」+ `serverClockDay` 两条死豁免。
   A(推荐)进 `docs/roadmap.md` 任务池一行,本单不做 · B 并进本单(约多 20 处改动,部分要先清文档正文)· C 不记

**PO 裁决(2026-09-11,原文见派单 §2「PO 对 PRD 四问的裁决」)**:
- Q1 → **A**(并 24 条);附加:留在原处的 15 条逐条写「断什么 · 为什么并进表会失真」,不许写描述性理由
- Q2 → **A**(那行改「已删除」);附加:标记词表旁加一行注释说明「取消」故意不在表内。B 否决
- Q3 → **A** 全批;两处规矩勘误原文贴进回报给 PO 过目才许合入
- Q4 → **拆开**:9 处名字进 roadmap 任务池;2 条形同虚设的豁免进战役开放项 **O-4**(不进 roadmap)
