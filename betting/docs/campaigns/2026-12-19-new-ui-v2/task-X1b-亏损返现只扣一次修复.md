# X1b · 亏损返现「同一笔现金只扣一次」修复(第二段 · C 档 · T2 · 真金)

> 本战役范围外的真金单(台账 D-686 / D-687 / D-688)。**PRD 已由 PO 批**:`docs/prd/2026-12-19-cashback-double-deduct.md`(修法 A;§-1 各问的 PO 答复已填进表)。复现留档:`docs/campaigns/2026-12-19-new-ui-v2/verify/X1/repro.md`。派单模式:自动(协议 §8)。

## 1. 背景

周期结算现金档(亏损返现 · 救援金 · 累计存款阶梯)发出的一笔现金,在下一期净亏里被 ②a(`RewardGrant` 现金)与 ②b(占位 `BonusGrant`)各扣一次,下一期返现少发。X1 第一段已在私有库复现(对照组 1 倍、实验组 2 倍、下一期实发 6160 而应为 6405)。PO 批修法 A:**只改净亏 ②b 那条查询,排除 `sourceType='cashback'` 的占位行,写法对空值安全;写入侧(占位行与幂等锚)一行不动;上线即生效,不设开关。**

## 2. 范围 + 明确不做

做(照 PRD §5 逐条):
1. `src/lib/cashback.ts` `netLossByUser` 的 ②b where:加 `OR: [{ sourceType: null }, { sourceType: { not: 'cashback' } }]`(或等价、对 NULL 安全的写法);上方注释写清为什么、与 `promoGrantCore.ts` 占位行是一对。
2. `src/lib/promoGrantCore.ts` 占位行那段注释补一句「这一行被净亏 ②b 排除,见 cashback.ts」(**只改注释**)。
3. `test/netLossDeduction.test.ts` ④′:改写那句「互不重叠」的注释与断言(②b 区段含 cashback 排除且含 `sourceType: null` 分支);**新增**一条源码守卫:全仓 `grantLockedBonus(` 调用点不得传 `sourceType: 'cashback'`(钉住修法 A 的标记前提)。
4. 真库 E2E:新文件 `scripts/e2e-cashback-single-deduct.ts`(登记 `scripts/dbScriptScopes.ts`,并接进 `scripts/test-rewards.mjs` 聚合器 —— `test/regressionCoverage.test.ts` 会查),做法照 X1 复现脚本:经 `runSweepExecutorForTenant` 发放;对照组锁定档、实验组现金档,断言两组扣减都 = 发放额(1 倍);下一期真结算实发 = 「只扣一次」算出的金额;另加 PRD §4 的两条边界(`sourceType` 为空的 ACTIVE 锁定奖金仍被扣 · 人工调额与 EXPIRED/CANCELLED 仍不扣)。扣减从 `netLossByUser` 返回值反推,不在测试里自己算 ②a / ②b。夹具自建租户、跑完清(异常出口也清),回查为 0。
5. 文档:`docs/flows.md` 「现金与锁定分两条查、互不重叠」那句按 PRD §5 改写,消费方清单按 `repro.md` §4 校正,旁边指回本 PRD;`docs/CHANGELOG.md` 一条(写明「下一期返现会变大,回到应得」)。
6. 实机:`/promotions` 上一个亏损返现活动的预估数,修前修后各看一眼(PRD §5 玩家可见口径那一行)。

不做:改写入侧(占位行、幂等锚)· ROI 报表的重复计(PO 定另开单 X2)· 存量补发(PO 定先在生产只读量级再定,不在本单)· 加开关 · `prisma/`。

## 3. 交付物

见第 2 节 1–5;实机与证伪的关键行进回报。

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 业务流程 / 账本副作用 → `docs/flows.md` | ✅ | 第 2 节第 5 项 |
| 充提 / 账本 / 隔离逻辑 → `flows.md` + rules | ✅ | 只读聚合口径;`.claude/rules/` 不改(无相关条文),写明已核 |
| 动了发放规则 / 活动展示口径 → 打开 `/promotions` 看一眼 | ✅ | 第 2 节第 6 项 |
| 玩家可见口径 → `knowledge-base-player.md` | ❌ | 规则本来就是扣一次,文字不变(PRD §5) |
| 新增 npm 脚本 / 运维动作 → `handover-deployment.md` | ❌ | 只新增一条 E2E,不加运维动作 |
| `docs/CHANGELOG.md` | ✅ | 一条 |

## 4. 完成判据

**档位 C · T2**(理由:真金发钱口径,5 个消费方,其中 2 个直接决定发多少钱)。
**基线 `# tests` = 9706**(指挥官在 `ebc26ad` 合并树全量实测;之后到派单提交只有文档改动)。**已知红(17 条)**:15 条 `# TODO PO 2026-09-24` +「反方向:src/components 下每个文件都被 frontend-aurora 或 admin-design 覆盖」·「反方向:玩家端文件都被 frontend-aurora 覆盖(新建目录忘了登记会静默丢规则)」(规则 `paths:` 两行,PO 定到 /v2 战役收口再改,**本单不许碰 `.claude/`**)。收尾 `not ok` 清单(去编号)逐条贴,须与这 17 条相同。

先证明测量工具是对的:
- E2E 在修复**之前**的代码上先跑一次(把修复那一行用字节级备份临时还原),实验组必须红、错误文案点名「被扣 2 倍」,对照组仍绿 —— 证明这条 E2E 抓得到原缺陷;然后恢复修复再跑,全绿。两次原文都贴。

证伪(PRD §8 四条,每条字节级备份 → 拆 → 跑 → 恢复 → `cmp` 回读,报错文案点名被拆项;备份文件名以 `.log` 结尾,恢复命令里不许出现 `git`):
- **F1** 还原 `cashback.ts` 的修复 → E2E 红在「实验组被扣 2 倍」(可与上面「先证明」合并,贴一次即可);
- **F2** 修复写成 `{ not: 'cashback' }`(漏空值分支)→ 边界用例「`sourceType` 为空的锁定奖金仍被扣」红,且源码守卫红;
- **F3** 修复写成排除所有 `COMPLETED` → 已打完码的真锁定奖金那条用例红;
- **F4** 在某个 `grantLockedBonus(` 调用点改传 `sourceType: 'cashback'` → 新源码守卫红。

收尾:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,末行 `EXIT=`,写「9706 + 新增 = 终数」;E2E 新文件单独跑两遍贴末行;再跑一次既有 `scripts/e2e-promo-basis-scope.ts` 与 `scripts/e2e-promo-sweep-executor.ts`(同一函数的既有消费方 E2E),贴末行。

## 5. 文件触碰面

- 写:`src/lib/cashback.ts`(仅 `netLossByUser` ②b 的 where 与其注释)· `src/lib/promoGrantCore.ts`(仅注释)· `test/netLossDeduction.test.ts` · `scripts/e2e-cashback-single-deduct.ts`(新)· `scripts/dbScriptScopes.ts`(登记一行)· `scripts/test-rewards.mjs`(接一行)· `docs/flows.md`(那一句与消费方清单)· `docs/CHANGELOG.md`(一条)
- 只读:全仓;`docs/prd/2026-12-19-cashback-double-deduct.md` · `docs/campaigns/2026-12-19-new-ui-v2/verify/X1/repro.md`
- **不碰** 写入侧任何发放代码 · `prisma/` · `.claude/` · `src/app/` · 其余 `src/lib/`
- **敏感目录**:`src/lib/`(资金;先读 `src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md`)
- 端口:实机 `/promotions` 用 **3620–3629**。

## 6. 规矩摘要

- C 档动手前显式 Read `.claude/rules/change-discipline.md`,在回报里写一句「本次验证把什么维度恒定住了」(至少:时钟 / 共享夹具 / 并发)。
- 数据库:E2E 与实机只连 `betting_test`;夹具自建租户 + 独有标记,跑完清(含异常出口),回查为 0。**5432 不通就停下报,不许启动或停止任何 Postgres 簇。**
- 只 `git add` 第 5 节列的文件;add + 校验 + commit 写在同一条命令里。`.tmp-X1b/` 不入库。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份(②⁵);判绿只认退出码(①″);证伪红了核报错文案点名被拆项(②ᵉ)。
- 金额只用 BigInt;不许 `number` 参与。

## 7. 验收方式

指挥官按协议 §8.3 核验(T2):读 diff(`cashback.ts` 的改动应只有 ②b where 与注释)· 逐条对第 4 节 · 复证 1 份证伪 · 合并树全量重跑 · 新 E2E 在合并树上跑一遍。合入后由指挥官告诉 PO:修复已在仓库、存量量级要在生产只读跑 PRD §6.2 ①(需要有生产只读权限的人来跑)。
