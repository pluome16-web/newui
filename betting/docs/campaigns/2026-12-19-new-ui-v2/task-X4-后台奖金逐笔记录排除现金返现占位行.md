# X4 · 后台「奖金发放记录」与下钻抽屉的逐笔记录:不再列出周期结算现金的占位行(B 档 · T1 · 不动钱)

> 本战役范围外的小单(台账 D-693:PO 答 §7 Q5 选 A「只改后台逐笔记录,玩家奖金中心与 AI 客服不动」;D-696:PO 答 §7 Q8 选 A「独立的『奖金发放记录』页一起去掉」)。前置:X2 已合入 `cddeb90`,共用判别 `LOCKED_GRANT_ROWS` 在 `src/lib/promoGrantSql.ts:64`。派单模式:自动(协议 §8)。

## 1. 背景

周期结算现金档(亏损返现 · 救援金 · 累计存款阶梯)每发一笔现金,除了真正的现金记录外,还写一行占位 `BonusGrant`(`sourceType='cashback'`、`COMPLETED`,只当幂等锚用)。X2 已让报表不再把它当锁定奖金,但后台逐笔记录还把它当成一条「已完成奖金」列出来:活动数据下钻抽屉上方总览是 0 笔,下面列表仍有 1 条,与抽屉脚注「逐笔记录只含锁定奖金 —— 现金发放不产生奖金行」(`src/app/admin/promo-rules/RuleStatsDrawer.tsx:242`)矛盾。

列表来自 `src/app/api/admin/bonus-grants/route.ts`(`:96` 组 `where`,列表与总数共用),前端组件 `src/app/admin/promo-rules/BonusGrants.tsx` **同时用于**下钻抽屉(带 `?ruleId=`)与营销管理下的独立菜单「奖金发放记录」(`/admin/bonus-grants`)。PO 定两处一起排除(Q8 A)。

口径(D-688 / X2 同一条):**`sourceType='cashback'` 且 `ruleId` 非空的 `BonusGrant` 是占位锚,不是锁定奖金**;旧 Campaign 时代没有 `ruleId` 的 `sourceType='cashback'` 行照常列出(不补存量)。

## 2. 范围 + 明确不做

做:
1. **先数同类(先于改代码)**:`src/app/api/admin/bonus-grants/` 下每个处理函数(列表 GET、`[id]` 下的 GET / DELETE 等)与 `BonusGrants.tsx` 调用的每个接口,每处一行:文件:行号 · 做什么 · 占位行会不会出现 / 被操作 · 本单改不改。写进 `verify/X4/readers.md`。
2. **判别只许一份,两种写法要钉成同一个**:列表走 Prisma 查询构造器,不能直接用 `Prisma.sql` 片段。在 `src/lib/promoGrantSql.ts` 里紧挨 `LOCKED_GRANT_ROWS` 导出一个等价的 Prisma `where` 片段(例如 `LOCKED_GRANT_WHERE`),注释写明二者是同一条判别的两种写法;**加一条测试用真值表钉住两者一致**(`sourceType` ∈ {null, 'cashback', 'deposit'} × `ruleId` ∈ {null, 非空} 六种组合,在 `betting_test` 自建租户里各造一行,两种写法选出的行集合必须相同)。
3. 列表 GET 的 `where`(`:96`)并上该片段;列表与总数仍共用同一个 `where`(页脚条数与列表一致)。搜索分支(`:80-89`,按来源名搜「亏损返现」等)也要经同一个 `where`,不许绕开。
4. 第 1 项若查出 `[id]` 的取单 / 作废能直接按 id 操作占位行:**只记进 readers.md,不改**(列表里已经点不到;改它要判「作废一条占位锚会怎样」,属于真金题)。
5. 测试:真库 E2E 一条:自建租户,经 `runSweepExecutorForTenant` 发一笔周期结算现金(照 `scripts/e2e-promo-report-single-count.ts` 的夹具)+ 一笔普通锁定奖金 + 一行旧 Campaign 时代的 `sourceType='cashback'`、`ruleId` 为空的奖金;经 HTTP 打列表接口,断言 ① 带 `ruleId` 时占位行不在列表里、总数 = 列表条数;② 不带 `ruleId`(独立页)同样不在;③ 普通锁定奖金与旧时代那行都在;④ 搜「亏损返现」只出旧时代那行。外加 ⑤ 未登录 401 · 无 `marketing.manage` 权限 403 · 别的租户看不到。新文件登记 `scripts/dbScriptScopes.ts` 并接进 `scripts/test-rewards.mjs`。夹具跑完清(含异常出口),回查为 0。
6. 实机(后台页,按 `docs/operations.md`「后台页面的实机验收」):同一夹具数据,**下钻抽屉**与**独立「奖金发放记录」页**修前修后各截一张,放 `verify/X4/`。
7. 文档:`docs/CHANGELOG.md` 一条(写明「后台两处逐笔记录不再列出周期结算现金的占位行;这类现金请在交易记录里看」);抽屉脚注若仍准确就不改,核过写进回报。

不做 / 遇到即停:
- **玩家奖金中心历史与 AI 客服奖金查询不动**(Q5 A 明确不改)。第 1 项若查出它们与后台共用同一个改动点 → 停下报。
- 不改写入侧(占位行、幂等锚)· 不改 `prisma/` · 不补存量 · 不碰 `src/lib/cashback.ts` · 不改 `LOCKED_GRANT_ROWS` 本身的判别(只在旁边加等价写法)。

## 3. 交付物

见第 2 节 1–7;`verify/X4/readers.md` · 四张截图(PIL 压到宽 1400、128 色、单张 <300 KiB)· E2E 两遍末行进回报。

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 业务流程 / 账本副作用 → `docs/flows.md` | ❌ | 只读列表口径,不动链路;若 flows 写了「发放记录含现金返现」之类说法就改 |
| 新增 / 改后台页面 → 按 operations.md 实机验收 | ✅ | 第 2 节第 6 项 |
| 动了活动展示口径 → 打开 `/promotions` 看一眼 | ❌ | 不动玩家面 |
| 玩家可见口径 → `knowledge-base-player.md` | ❌ | 玩家奖金中心不动 |
| 新增 npm 脚本 / 运维动作 → `handover-deployment.md` | ❌ | 只新增一条 E2E |
| `docs/CHANGELOG.md` | ✅ | 一条 |

## 4. 完成判据

**档位 B · T1**(理由:跨 2 层 —— 接口查询 + 后台列表;不动钱、不动 schema)。
**基线 `# tests` = 9717**,已知红 17 条(15 条 `# TODO PO 2026-09-24` + 规则 `paths:` 两条「反方向」),收尾 `not ok` 清单去编号逐条贴,须与这 17 条相同。**本单不许碰 `.claude/`。**

先证明测量工具是对的:E2E 在修复之前的代码上先跑一次(字节级备份临时还原),① ② 必须红、文案点名「占位行出现在逐笔记录里」,③ ④ ⑤ 仍绿;恢复后全绿。两次原文都贴。

证伪(每条字节级备份 → 拆 → 跑 → 恢复 → `cmp` 回读;备份文件名以 `.log` 结尾,恢复命令里不许出现 `git`;报错文案要点名被拆项):
- **F1** 只从总数的查询里拿掉片段(列表留着)→ 「总数 = 列表条数」那条红;
- **F2** Prisma 片段里漏掉 `ruleId 为空` 那一支 → 真值表测试与 ③(旧时代那行)红;
- **F3** Prisma 片段漏掉 `sourceType 为空` 那一支 → 真值表测试与 ③(普通锁定奖金)红。

**后台实机证据**(缺一项按未完成):两页修后截图上,列表各列**实测列宽**与表头不折行、中文名不竖排;表格给了 `scroll.x`(取 `BonusGrants.tsx:170` 的 `sumColumnWidths`)且窄窗口下能横向滚动;**行高**与修前一致(不因空列表 / 少一行而变形)。三项在回报里各写一行实测值(DevTools 量的像素或 `getBoundingClientRect` 输出)。

收尾:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,末行 `EXIT=`,写「基线 + 新增 = 终数」;新 E2E 单独跑两遍贴末行。

## 5. 文件触碰面

- 写:`src/lib/promoGrantSql.ts`(只加等价片段与注释)· `src/app/api/admin/bonus-grants/route.ts` · `test/` 下对应测试 · `scripts/e2e-admin-bonus-list-placeholder.ts`(新)· `scripts/dbScriptScopes.ts`(一行)· `scripts/test-rewards.mjs`(一行)· `docs/CHANGELOG.md` · `docs/flows.md`(视需要)· `docs/campaigns/2026-12-19-new-ui-v2/verify/X4/`
- 只读:全仓;`verify/X2/readers.md` · `src/app/admin/promo-rules/`(页面不改)
- **不碰** `src/app/api/admin/bonus-grants/[id]/` · 玩家奖金中心 · AI 客服 · `src/lib/cashback.ts` · 发放写入侧 · `prisma/` · `.claude/`
- **敏感目录**:`src/lib/`(先读 `src/lib/CLAUDE.md`)
- 端口:实机 **3710–3719**。

## 6. 规矩摘要

- 数据库:E2E 与实机只连 `betting_test`;夹具自建租户 + 独有标记,跑完清(含异常出口),回查为 0。**5432 不通就停下报,不许启动或停止任何 Postgres 簇。**
- 只 `git add` 第 5 节列的文件;add + 校验 + commit 写在同一条命令里。`.tmp-X4/` 不入库。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份(②⁵);判绿只认退出码(①″);一条断言不盖多个落点(②⁷);合入清单第 6 条「两套并存」:两种写法哪一份是口径源、为什么不能只留一份、靠哪条测试保持一致,写进 `promoGrantSql.ts` 注释。
- 金额只用 BigInt。

## 7. 验收方式

指挥官按协议 §8.3 核验(T1):读 diff · 抽查 readers.md 2 处 · 复证 F2 或 F3 一份 · 合并树全量重跑 · 看四张截图与三项实测值。
