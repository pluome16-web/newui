# T24 · 风控告警页:待处理按「严重度 → 等待最久」排序 · 新增「持续」列 · 详情格展开成中文名 + 美元

> 战役「风控与审计整改」批 2(风控案件模型)第四张。**T21(加 `lastHitAt` 列)· T22(行为型改案件累加)已合。** 派单模式:自动。档位 **B**(读侧排序 + 后台页两层,不碰资金 / 判定)。受战役附加约束 3 管。
> **规格 = 已批 PRD**:`docs/prd/2026-09-18-risk-case-model.md` §3.3 · §4 · §5(PO 2026-09-19 批;台账 D-343 / D-344 / D-345;盘点 D-310 ① 告警详情)。**本单不重新设计;PRD 与本单冲突时以 PRD 为准,冲突本身停下来报。** 任务单里写了「发现 X 就停下来报」的地方,就停下来报,不要自己做一个大的替代方案。

## 1. 背景

告警页(`/admin/risk`,`src/app/admin/risk/RiskClient.tsx`)现在:待处理按「严重度降序、创建时间降序」排 —— 老的高危案件被新的挤下去;没有任何地方能看出一个案件是「刚出现」还是「已经持续了两天」(T22 之后行为型案件会反复命中、只更新最近命中时间);详情格 `renderDetail` 直接拼「英文键: 值」,金额是「分」为单位的裸数(`amount: 25000`),运营读不懂(D-310 ①;roadmap 两行:「告警详情原样显示英文字段名与以分为单位的数」与「对冲告警详情一格只露出原因,名字 / 两面 / 金额要悬停才看得见」,改的是同一个渲染函数)。

## 2. 范围 + 明确不做

### 做(逐条对应 PRD §3.3)

1. **排序**(`src/lib/adminRiskList.ts#listRiskFlags`):「待处理」(`status = OPEN`)页签按**严重度降序、再按创建时间升序**(等待最久的在前),末尾补 `id` 保翻页稳定;「已处理」「全部」页签保持**原来的**排序(严重度降序、创建时间降序、`id` 降序)。**筛选面只写一次、列表与总数共用**(现有注释里的纪律,别改坏);计数口径 `countOpenRiskFlags` 不变(顶栏待办与角标读同一个)。接口 / 读侧返回里加 `lastHitAt`(ISO 字符串或 null),**不改处置接口**(`src/app/api/admin/risk/route.ts` 的 POST 一字不动)。
2. **「持续」列**(`RiskClient.tsx`):表格加一列。**按类型的种类判,不按字段是否为空判**:行为型(用 T22 已导出的种类判定函数,`src/lib/riskTypeLabels.ts`)显示「首次 `createdAt` → 最近一次」(相对时间;`lastHitAt` 为空则最近一次回落 `createdAt`,此时可显示「刚出现」这类占位说法,你定,保持人话);**事件型一律占位「—」**。**一格内元素数量恒定**(admin-design 头号规则:有值就两样,没有值要占位,不许整个消失)。列数 ≤ 8,**宽度走档位常量**(`src/lib/adminColumnWidths.ts`,先量再定:档位是起点不是答案);`RISK_TABLE_X`(文件里 `scroll.x` 的常量)必须**恰好等于各列宽之和**,`test/riskWithdrawalUi.test.ts` 钉着两者相等(改列时两处同改)。
3. **详情字段表 + 渲染**(D-310 ① · PRD §3.3):
   - 新增一张**按类型登记的「详情字段表」**(纯层,无 IO、无 `server-only`,放 `src/lib/riskTypeLabels.ts` 旁的新文件,如 `riskDetailSpec.ts`,**客户端组件要能引**):每种 `RiskFlagType` 登记要给运营看的**关键字段** → **中文名 + 格式**(金额分 → 美元 · 美元数 → `$` · 计数 → 整数 · 时间 → 租户时区 · 是非 → 是 / 否 · 文字原样);标明哪几个是「一眼要看的」(直接展开在格子里),其余进悬停 / 展开。**每种可写入风控标记的类型都必须有一条**(类型层穷举 —— `RISK_TYPE_LABELS` 里的新类型没登记详情编译不过;`high_risk_user` 只作提现复核原因不建标记,按 T22 的登记口径处理并写明)。
   - **实现时对着每种类型的真实写入处逐个核 `detail` 的键**(不许凭印象):`src/lib/risk.ts` 里各 `raiseFlag` 调用点(大额投注 / 高频投注 / 大额充值 / 充值高频 / 大额提现 / 异常提现 / 过账套现 / 多账户 / 对冲 / 大额中奖 / 退单 / `bonus_leak` / 作废后来账 / `promo_review` / `risk_eval_error` …)与几处直接写库(`manualDepositRun.ts` 的 `manual_credit` · `unanchoredCredit.ts` · `risk.ts` 的欠款 · `withdrawals.ts` 的出款争用)。**金额单位**每个键各不相同(有的 `usd` 是美元数、有的 `amount` / `*Cents` 是最小单位的字符串、币种在 `currency`),**渲染必须走共享金额外壳**(`money.formatUsd` / `formatUsdCents` 或后台的 `fmtUsd`,**不许自己拼 `$`**;`formatUsd` 喂小数串、`formatUsdCents` 喂分,喂错的形态是 `$820,530.00` 而不是报错 —— 每个金额键写清用哪个)。非美元币种(如 CNY 单)按币种显示,别硬拼美元。
   - **对冲告警**(roadmap 那一行的诉求):A、B 各是谁、押的哪两面、各多少钱**直接展开在格子里**,不要悬停才看得见(T09 已把玩家名按 A、B 与两面、金额逐位对齐,渲染要保持逐位对齐的形态,先读 `lotteryHedge.ts` 的 `buildHedgeAlert` 与 `test/` 里钉着它的守卫)。
   - **没登记的键**(将来新增而漏登记 / 老数据带着别的键)**只出现在悬停 / 展开里、按键名原样**兜底,不许消失也不许挤进格子。
   - 渲染函数放纯层(输入类型 + `detail` + 时间格式化器 → 输出 `{ 直接展开的文本, 悬停 / 展开的键值对 }`),`RiskClient` 只负责画;已处理行的「处置:结论 · 详情」组合保持原样(现有格式)。**时间字段按租户时区**(`useAdminTime`,不是浏览器时区;ADR-42)。
4. **roadmap 移出两行**(`docs/roadmap.md`,按该文件**头部的约定**整行移出并在移出处注明「已由战役『风控与审计整改』批 2 T24 承接,合入 `<提交号>`」或文件约定的写法):「风控告警页:对冲告警详情一格只露出原因…」与「风控告警页把打标详情原样显示成英文字段名与以『分』为单位的数」。**只动这两行**(T22 已经加了另外两行,别碰)。
5. **守卫与测试**(每项各一条,不合并;纯函数按真实数据形状喂,纪律 ②ˣ):
   - 详情字段表**穷举**:每种类型都有登记(类型层 + 单测集合相等);每个登记项的格式合法。
   - **渲染**喂**真实形状**(从各写入处的真实 `detail` 构造):金额分 → 美元(如 `25000` → `$250.00`)、美元数 → `$`、时间按租户时区(给两个不同时区断言不同输出)、非美元币种、对冲告警逐位对齐、未登记键进悬停且原样、`detail` 为空对象 → 「—」。
   - **排序**:待处理页签严重度降序 + 等待最久在前(同严重度两条不同 `createdAt`,老的在前);「已处理」「全部」保持原排序;翻页稳定(同一时刻建的一簇 `id` 决定顺序,两页之间不重复不丢)。
   - **持续列**:行为型显示「首次 → 最近一次」、`lastHitAt` 空回落 `createdAt`;事件型「—」;元素数量恒定。
   - **列宽**:`RISK_TABLE_X` = 各列宽之和(既有守卫),新列写了 `width` 且取自档位常量。
   - **接线**(钉调用点,纪律 ②⁗):`RiskClient` 的详情格调用的是纯层渲染函数(不再有自己拼「键: 值」的 `renderDetail`);读侧返回带 `lastHitAt`;`listRiskFlags` 的 OPEN 分支用新排序。

### 明确不做

- **不做**认领 · 结论三选一 · 结案联动 · 超时催办(PO 判不做;结论仍是现有的必填文字,T05 已做必填 + 已结不可再结)。
- **不改**处置接口、`raiseFlag` 与任何写入路径(T22)、风险档(T23)、顶栏待办与首页的计数口径。
- **不改**提现审核页对 `reviewReasons` 的展示(那是提现单上的原因,不是告警详情);不改玩家侧;不新增权限 / 配置项 / 页面;不动 schema。
- 不顺手改告警页别的形态(筛选、按钮、弹窗、分页组件);只加一列、改排序、换详情渲染。

## 3. 交付物与取证

- `src/lib/adminRiskList.ts`(排序 + `lastHitAt`)· `src/lib/riskDetailSpec.ts`(新,详情字段表 + 渲染,纯层)· `src/app/admin/risk/RiskClient.tsx`(持续列 · 详情渲染 · `RISK_TABLE_X`)· `src/lib/adminColumnWidths.ts`(仅当需要新档位常量)· 守卫 / 单测 · `docs/roadmap.md`(移出两行)· `docs/flows.md`(告警页一段)· `docs/product-architecture.md`(风控那一行补告警页)· 证伪留档 `docs/campaigns/2026-09-18-风控与审计整改/verify/t24/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | T21 已做 |
| 业务流程 → `docs/flows.md` | ✅ | 告警页:排序、持续列、详情展开 |
| 新模块 → `docs/modules.md` | ✅ | 新文件后跑 `npm run docs:sync` |
| 功能状态 → `docs/product-architecture.md` | ✅ | 风控那一行补告警页(案件累加 / 计分 T22 / T23 已写) |
| 功能清单 → `docs/features.gen.py` `ROWS` | 视情况 | 若已有「风控告警」一行则补描述(排序 / 持续 / 详情),没有则不新增行;改了就跑 `npm run features` 并提交 xlsx |
| 后台页面 → `docs/operations.md`「后台页面的实机验收」 | ✅ 照做 | 见第 4 节 |
| `docs/roadmap.md` | ✅ | 只移出做 4 那两行 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(master 以你开工时的提交为准,指挥官核过)

```
$ sed -n 20,75p src/lib/adminRiskList.ts           ← listRiskFlags:orderBy severity desc, createdAt desc, id desc;返回字段(无 lastHitAt)
$ sed -n 60,82p src/app/admin/risk/RiskClient.tsx  ← RISK_TABLE_X 与 renderDetail(直接拼「键: 值」)
$ sed -n 205,300p src/app/admin/risk/RiskClient.tsx ← 列定义:类型 / 严重度 / 用户 / 详情 / 时间 / 操作,各列 width
$ grep -n "RISK_TABLE_X" test/riskWithdrawalUi.test.ts   ← 「两者相等」的守卫
$ grep -n "raiseFlag({" -A7 src/lib/risk.ts | grep "detail"   ← 各类型 detail 的真实键
$ sed -n 40,70p src/lib/adminColumnWidths.ts       ← 档位常量
$ grep -n "对冲告警详情\|原样显示成英文字段名" docs/roadmap.md   ← 要移出的两行
```

## 4. 完成判据(= PRD §4 告警页那一条)

### 先证明测量工具是对的
- 新守卫与新断言**两个方向都要断**:拿掉修复必红 · 构造的正常样例必绿;fixture 用**构造的真实形状** `detail`。
- 回报给出新旧 `# tests` 总数(基线以你开工时实测为准)并解释差值。

### 行为
1. 待处理页签:严重度降序 + 等待最久在前;其余页签排序不变;翻页稳定。
2. 「持续」列:行为型「首次 → 最近一次」(空回落 `createdAt`),事件型「—」,元素数量恒定;`RISK_TABLE_X` = 列宽之和。
3. 详情:每种类型都有登记;关键字段用中文名展开;金额按美元(走共享金额外壳);时间按租户时区;对冲告警 A / B / 两面 / 金额直接展开且逐位对齐;未登记键进悬停原样。
4. 处置接口与写入路径**一字不动**(git diff 核);既有守卫 / E2E 全绿,改锚只随形状改、意图不变(回报 ② 逐条列出);隔离守卫(`test/tenantScopeGuard.test.ts` · `test/rawSqlTenantGuard.test.ts`)绿。
5. roadmap 那两行已按文件约定移出。

### 实机(后台页 `/admin/risk`,必做;在你自己的实例上用 `betting_test` 数据)
- **造一批各类型的真实标记**(行为型:大额投注 / 大额充值 / 多账户 / 对冲;事件型:人工入账待复核 / 欠款 / 出款争用 / 大额中奖 …,可用各写入口的服务函数或既有夹具)后打开告警页:排序是否符合;「持续」列两种形态;详情格逐类型看**中文名 + 美元**;对冲告警的 A / B / 两面 / 金额。
- **1350 与 1920 两种宽度**各记一份:各列实测宽度、`scroll.x` 数值、行高是否逐行一致(admin-design 判据数字;新列不能把别的列挤变形);控制台零报错(属性类水合告警只有 `next dev` 才打印,在 `next dev` 上看,见 `docs/operations.md`「后台页面的实机验收」末尾勘误表)。截图或 DOM 证据路径写进回报 ②。**读 DOM 时选择器要选对**(先确认看到的是你要看的元素,再下结论)。

### 证伪(≥ 8 份,各一份留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`,纪律 ②⁵;**证伪一律顺序跑**)
- F1 OPEN 页签排序改回创建时间降序 · F2 「已处理 / 全部」误用新排序 · F3 去掉 `id` 兜底(翻页不稳)· F4 事件型也显示「持续」· F5 `lastHitAt` 空时不回落 · F6 新列不写 `width` / `RISK_TABLE_X` 不等于列宽之和 · F7 详情字段表漏登记一种类型 · F8 金额按「分」当美元直接显示(`$25000`)· F9 时间用浏览器时区而非租户时区 · F10 对冲告警不再逐位对齐 / 折进悬停 · F11 未登记键消失(不进悬停)· F12 `RiskClient` 重新自己拼「键: 值」。
- 每份核错误文案点名了被拆的那一项(纪律 ②ᵉ);「没走到那一行」不算证伪(纪律 ②‴ · ②⁶)。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;改动 / 新增的 E2E(如有)在 `betting_test` 上跑一遍末行 `EXIT=0`。

## 5. 文件触碰面

- 写:`src/lib/adminRiskList.ts` · `src/lib/riskDetailSpec.ts`(新)· `src/app/admin/risk/RiskClient.tsx` · `src/lib/adminColumnWidths.ts`(仅新增档位常量,若需要)· `test/` 下新守卫 / 单测与因形状改锚的既有守卫(`riskWithdrawalUi.test.ts` · `adminDesign.test.ts` 等,只改锚、意图不变)· `docs/roadmap.md`(仅两行)· `docs/flows.md` · `docs/product-architecture.md`(仅风控那一行)· `docs/features.gen.py` + xlsx(视情况)· `docs/modules.md`(仅 `docs:sync`)· `docs/campaigns/2026-09-18-风控与审计整改/verify/t24/`
- **不碰**:`src/lib/risk.ts`(写入路径,T22)· `src/lib/riskProfile.ts`(T23)· `src/app/api/admin/risk/route.ts` · `src/lib/withdrawals.ts` · `src/app/admin/withdrawals/` · 玩家侧 · `prisma/` · `docs/CHANGELOG.md` · `.claude/rules/`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **后台页动手前读 `.claude/rules/admin-design.md`**:一格里元素数量恒定(没有值占位「—」)、每列写 `width` 走档位常量、`scroll.x` = 列宽之和、金额 / 时间走共享外壳(`usdCell` / `fmtUsd` / `timeCell` / `fmtDateTime`,页面不许自拼)、状态标签走 `StatusTag`、成功 toast 讲结果失败透出原因。
- 玩家端 / 后台的金额只有一个口径:`money.formatUsd` / `formatUsdCents`,**页面不许自己拼 `$`**(`test/usdDisplayGuard.test.ts` 钉着后台之外的落点,后台也照此办)。
- 运营可见文案不写 markdown;业务拒绝用 `DomainError` 子类。
- **共享库**:`betting_test` 是共用的,造的租户 / 玩家 / 标记用完删掉,清理挂在「跑完」上;不许清空任何全局表(`test/e2eSharedDbScope.test.ts`);起实例用自己的端口(建议 3112 起),`PLATFORM_ADMIN_HOST=` 置空。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止;`grep --include=*.ts` 要加引号。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。
- 回报第 ③ 段有**范围 / 口径 / 与既有冲突 / 真金**类问题:选择题 + 你的推荐,不自己猜。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 7 条要告警页实机证据(1350 / 1920 列宽 · `scroll.x` · 行高 · 各类型详情),第 8 条逐条对本单第 4 节;附加约束 3:指挥官在合并提交上独立复跑 typecheck 与相关测试,逐份 `tail` 证伪留档核点名。
- 批 2 关卡验收(G2)会把本单纳入回看范围。
