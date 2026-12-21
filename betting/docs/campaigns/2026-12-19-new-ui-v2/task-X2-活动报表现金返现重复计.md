# X2 · 活动数据下钻 / 活动 ROI 报表:周期结算现金不再重复计(B 档 · T1 · 不动钱)

> 本战役范围外的报表单(台账 D-688:PO 在亏损返现 PRD §-1 第 1 问选「另开 B 档单」)。前置:X1b 已合入(它装了「`grantLockedBonus(` 不许传 `sourceType: 'cashback'`」的源码守卫,本单的判别前提靠它站着)。派单模式:自动(协议 §8)。

## 1. 背景

周期结算现金档(亏损返现 · 救援金 · 累计存款阶梯)每发一笔现金,会写两行:`RewardGrant`(现金原语,真花出去的钱)与一行占位 `BonusGrant`(`sourceType='cashback'`、`COMPLETED`、`amountCents = convertedCents = 发放额`,只当幂等锚用,`src/lib/promoGrantCore.ts:170-180`)。
报表把这两行各算一次:X1 复现里同一笔 3500 在「活动数据下钻」(`src/lib/promoRuleStats.ts:214-223`)锁定侧与现金侧各出现一次;在「活动 ROI 报表」(`src/lib/tenantReports.ts:~300`)该规则行 `granted=converted=cash=3500`,ROI 按「已转真金 + 现金」排序(`:386`、`:425`),**这条活动的花费显示成 7000**。证据:`verify/X1/repro.md` §5。不动钱,但运营靠它判断哪条活动贵、该不该关。

口径已由 PO 定(D-688 批的修法 A 的同一条判别):**`sourceType='cashback'` 的 `BonusGrant` 是占位锚,不是锁定奖金**;花费只记在现金侧(`RewardGrant`)一次。

## 2. 范围 + 明确不做

做:
1. **先数同类(必做,先于改代码)**:列出全仓 `src/` 里读 `BonusGrant` 做**金额 / 计数聚合**的每一处(Prisma 与裸 SQL 都算,含 `src/lib/promoGrantSql.ts` 的 `LOCKED_GRANT_AGG` 及其所有使用者、`promoRuleStats.ts` 的锁定侧聚合与锁定趋势、`tenantReports.ts` 的 ROI 规则行与概览合计),每处一行:文件:行号 · 读者是谁(后台报表 / 玩家可见 / 发钱判定)· 占位行会不会被算进去 · 会的话是重复计还是只计一次。写进 `verify/X2/readers.md`。
2. **只修「后台报表」类读者**:活动数据下钻(锁定侧聚合 + 锁定趋势 + 其它把锁定侧与现金侧相加的地方)与活动 ROI 报表(规则行 + 概览)。排除写法对空值安全(`sourceType IS NULL OR sourceType <> 'cashback'`,或等价)。若改 `LOCKED_GRANT_AGG` 本身,则它的每个使用者都要在第 1 项表里判过。
3. 测试:纯层 / 源码守卫按「改了的每一处各一条断言」(②⁷,不合并成一条正则);**真库 E2E** 一条:自建租户,经 `runSweepExecutorForTenant` 发一笔周期结算现金(照 `scripts/e2e-cashback-single-deduct.ts` 或 X1 复现脚本的夹具),再发一笔普通锁定奖金(`sourceType` 为空)作对照;断言下钻与 ROI 两处:现金那笔只计一次(花费 = 发放额)、对照锁定奖金照常计入锁定侧。新文件登记 `scripts/dbScriptScopes.ts` 并接进 `scripts/test-rewards.mjs`。夹具跑完清(含异常出口),回查为 0。
4. 实机:后台「活动数据」下钻页与「活动 ROI」报表页,修前修后各截一张(同一夹具数据),放 `verify/X2/`。
5. 文档:`docs/CHANGELOG.md` 一条(写明「报表里周期结算现金类活动的花费会变小,回到实际值」);如 `docs/flows.md` 或报表口径文档里有「锁定侧 + 现金侧 = 花费」之类的说法,按新口径改并指回本卡。

不做 / 遇到即停:
- **第 1 项若发现「玩家可见」或「发钱判定」类读者也把占位行算进去 → 停下报**(那是范围 / 真金题,PO 的;净亏 ②b 那一处 X1b 已修,不算)。
- 不改写入侧(占位行、幂等锚)· 不改 `prisma/` · 不补存量 · 不加开关 · 不碰 `src/lib/cashback.ts`。

## 3. 交付物

见第 2 节 1–5;`verify/X2/readers.md`(数同类表)· `verify/X2/` 修前修后两页截图(PIL 压到宽 1400、128 色、单张 <300 KiB)· E2E 两遍末行进回报。

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 业务流程 / 账本副作用 → `docs/flows.md` | 视第 2 节第 5 项 | 只读报表口径;有相关说法才改,没有写明已核 |
| 新增 / 改后台页面 → 按 operations.md 实机验收 | ✅ | 第 2 节第 4 项(页面不改,口径改,仍要看) |
| 动了活动展示口径 → 打开 `/promotions` 看一眼 | ❌ | 只动后台报表;若第 1 项查出玩家可见读者 → 停下报 |
| 玩家可见口径 → `knowledge-base-player.md` | ❌ | 不涉及玩家 |
| 新增 npm 脚本 / 运维动作 → `handover-deployment.md` | ❌ | 只新增一条 E2E |
| `docs/CHANGELOG.md` | ✅ | 一条 |

## 4. 完成判据

**档位 B · T1**(理由:跨 2 层 —— 服务层聚合 + 后台报表展示,不动钱、不动 schema)。
**基线 `# tests`** = 派单时指挥官写在派单提示里的那个数(X1b 合入树的实测终数);**已知红 17 条**同 X1b 卡(15 条 `# TODO PO 2026-09-24` + 规则 `paths:` 两条「反方向」),收尾 `not ok` 清单去编号逐条贴,须与这 17 条相同。**本单不许碰 `.claude/`。**

先证明测量工具是对的:
- E2E 在**修复之前**的代码上先跑一次(用字节级备份临时还原那几处改动),现金那笔必须红、错误文案点名「花费被算成 2 倍」,对照锁定奖金那条仍绿;恢复后再跑全绿。两次原文都贴。

证伪(每条字节级备份 → 拆 → 跑 → 恢复 → `cmp` 回读;备份文件名以 `.log` 结尾,恢复命令里不许出现 `git`;报错文案要点名被拆项):
- **F1** 还原下钻那处的排除 → 下钻断言红(ROI 断言仍绿);
- **F2** 还原 ROI 那处的排除 → ROI 断言红(下钻仍绿)—— F1/F2 分开做,证明两处各有自己的断言;
- **F3** 排除写成 `<> 'cashback'`(漏空值)→ 对照锁定奖金那条红。

收尾:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,末行 `EXIT=`,写「基线 + 新增 = 终数」;新 E2E 单独跑两遍贴末行。

## 5. 文件触碰面

- 写:`src/lib/promoRuleStats.ts` · `src/lib/tenantReports.ts` · `src/lib/promoGrantSql.ts`(仅当第 2 项决定改 `LOCKED_GRANT_AGG`)· `test/` 下新增或既有的对应测试文件 · `scripts/e2e-promo-report-single-count.ts`(新)· `scripts/dbScriptScopes.ts`(一行)· `scripts/test-rewards.mjs`(一行)· `docs/CHANGELOG.md` · `docs/flows.md`(视需要)· `docs/campaigns/2026-12-19-new-ui-v2/verify/X2/`
- 只读:全仓;`verify/X1/repro.md` · `docs/prd/2026-12-19-cashback-double-deduct.md`
- **不碰** `src/lib/cashback.ts` · 发放写入侧 · `prisma/` · `.claude/` · `src/app/`(页面不改,只改它读的聚合)
- **敏感目录**:`src/lib/`(先读 `src/lib/CLAUDE.md`;裸 SQL 改动后跑 `node scripts/scan-rawsql-tenant.mjs`,租户条件一个都不许少)
- 端口:实机 **3630–3639**。

## 6. 规矩摘要

- 数据库:E2E 与实机只连 `betting_test`;夹具自建租户 + 独有标记,跑完清(含异常出口),回查为 0。**5432 不通就停下报,不许启动或停止任何 Postgres 簇。**
- 只 `git add` 第 5 节列的文件;add + 校验 + commit 写在同一条命令里。`.tmp-X2/` 不入库。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份(②⁵);判绿只认退出码(①″);一条断言不盖多个落点(②⁷)。
- 金额只用 BigInt。

## 7. 验收方式

指挥官按协议 §8.3 核验(T1):读 diff · 对第 2 节第 1 项的数同类表抽查 3 处文件:行号 · 复证 F1 或 F2 一份 · 合并树全量重跑 · 看两页修前修后截图。
