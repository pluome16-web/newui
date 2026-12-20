# X3 · 玩家画像「奖金完成率 / 拿奖后复充」不再把周期结算现金的占位行当成锁定奖金(B 档 · T1 · 不动钱)

> 本战役范围外的小单(台账 D-693:PO 答 §7 Q4 选 A「另开小单,同一条判别排除」)。前置:X2 已合入 `cddeb90`,共用判别 `LOCKED_GRANT_ROWS` 在 `src/lib/promoGrantSql.ts:64`。派单模式:自动(协议 §8)。

## 1. 背景

周期结算现金档(亏损返现 · 救援金 · 累计存款阶梯)每发一笔现金,除了真正的现金记录外,还写一行占位 `BonusGrant`(`sourceType='cashback'`、`COMPLETED`,只当幂等锚用,`src/lib/promoGrantCore.ts:170-180`)。X2 已让后台报表不再把它当锁定奖金。

玩家画像 `src/lib/profileMetrics.ts` 的 `bonusMetrics`(`:110` 起)还在把它算进去,三处受影响:
- `:116-123` 完成率:`total` / `terminal` / `completed` 都会多算一笔「已完成」→ 完成率被抬高;
- `:164` 小样本门槛 `terminal < 3`:占位行能把一个本该「数据不足」的玩家推过门槛,让整条「奖金健康」轴出分;
- `:124-134` 拿奖后复充:占位行进分母(以及可能命中分子)。
默认这些只进「奖金健康」轴(后台展示),但租户可以把它配进「价值」轴 → 价值档 → 活动圈人条件,**间接影响发钱**,所以 PO 判要修。

口径已由 PO 定(同 X2 / D-688 的判别):**`sourceType='cashback'` 且挂在规则上(`ruleId` 非空)的 `BonusGrant` 是占位锚,不是锁定奖金**;排除写法与 `LOCKED_GRANT_ROWS` 同一条。`:136-145` 的「营销依赖度」读账本到账(现金真到手,`COST_REASONS` 口径),**不在本单范围**,不许动。

## 2. 范围 + 明确不做

做:
1. **先数同类(先于改代码)**:`src/lib/profile*.ts` 与画像引擎读 `BonusGrant` 做计数 / 金额的每一处,每处一行:文件:行号 · 进哪个轴 · 占位行会不会被算进去 · 本单改不改。写进 `verify/X3/readers.md`。X2 的 `verify/X2/readers.md` 已列过的非画像读者不用重列。
2. 修 `bonusMetrics` 的完成率查询(`:116-123`)与复充查询(`:124-134`):复用 `LOCKED_GRANT_ROWS`(表别名要对上 —— 第一条查询现在没写别名,改时补 `g`),**不要另写一份判别**(口径只许一份)。
3. 测试:纯层 / 源码守卫按「改了的每一处各一条断言」(②⁷);**真库 E2E** 一条:自建租户,一个玩家有 2 笔普通锁定奖金(终态)+ 若干笔周期结算现金占位行(照 X2 的 `scripts/e2e-promo-report-single-count.ts` 发现金的夹具),断言 ① 该玩家仍是「数据不足」(占位行不帮他过门槛)② 再补 1 笔普通终态奖金后完成率 = 只按普通奖金算的值 ③ 复充分母不含占位行。新文件登记 `scripts/dbScriptScopes.ts` 并接进 `scripts/test-rewards.mjs`。夹具跑完清(含异常出口),回查为 0。
4. 实机:后台玩家画像页(或画像抽屉)看同一夹具玩家修前修后各一张,放 `verify/X3/`;页面不改,只看口径是否落到界面上。
5. 文档:`docs/CHANGELOG.md` 一条(写明「领过周期结算现金的玩家,奖金完成率回到只按锁定奖金算的值;小样本玩家可能从有分变回数据不足」);画像指标说明文案若写了口径,核一遍。

不做 / 遇到即停:
- **第 1 项若发现画像之外、会直接决定发钱的读者也把占位行算进去 → 停下报**(范围 / 真金题)。
- 已经存下来的画像快照不回算、不补存量 · 不改写入侧 · 不改 `prisma/` · 不碰 `src/lib/cashback.ts` · 不动营销依赖度。

## 3. 交付物

见第 2 节 1–5;`verify/X3/readers.md` · 修前修后两张截图(PIL 压到宽 1400、128 色、单张 <300 KiB)· E2E 两遍末行进回报。

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 业务流程 / 账本副作用 → `docs/flows.md` | ❌ | 只读口径,不动链路;有画像口径说法就核 |
| 新增 / 改后台页面 → 按 operations.md 实机验收 | ✅ | 第 2 节第 4 项(页面不改,口径改,仍要看) |
| 动了活动展示口径 → 打开 `/promotions` 看一眼 | ❌ | 不动玩家面 |
| 玩家可见口径 → `knowledge-base-player.md` | ❌ | 不涉及玩家 |
| 新增 npm 脚本 / 运维动作 → `handover-deployment.md` | ❌ | 只新增一条 E2E |
| `docs/CHANGELOG.md` | ✅ | 一条 |

## 4. 完成判据

**档位 B · T1**(理由:跨 2 层 —— 画像服务层 + 后台展示;不动钱、不动 schema)。
**基线 `# tests` = 9717**,已知红 17 条(15 条 `# TODO PO 2026-09-24` + 规则 `paths:` 两条「反方向」),收尾 `not ok` 清单去编号逐条贴,须与这 17 条相同。**本单不许碰 `.claude/`。**

先证明测量工具是对的:E2E 在修复之前的代码上先跑一次(字节级备份临时还原),断言 ① 或 ② 必须红、文案点名「占位行被算成锁定奖金」;恢复后全绿。两次原文都贴。

证伪(每条字节级备份 → 拆 → 跑 → 恢复 → `cmp` 回读;备份文件名以 `.log` 结尾,恢复命令里不许出现 `git`;报错文案要点名被拆项):
- **F1** 只还原完成率那条查询的排除 → 完成率 / 门槛断言红,复充断言仍绿;
- **F2** 只还原复充那条查询的排除 → 复充断言红,完成率仍绿;
- **F3** 把判别改成 `"sourceType" <> 'cashback'`(漏空值)→ 普通奖金那几笔被一起排除,断言红。

收尾:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,末行 `EXIT=`,写「基线 + 新增 = 终数」;新 E2E 单独跑两遍贴末行。

## 5. 文件触碰面

- 写:`src/lib/profileMetrics.ts` · `test/` 下对应测试文件 · `scripts/e2e-profile-cashback-placeholder.ts`(新)· `scripts/dbScriptScopes.ts`(一行)· `scripts/test-rewards.mjs`(一行)· `docs/CHANGELOG.md` · `docs/campaigns/2026-12-19-new-ui-v2/verify/X3/`
- 只读:全仓;`src/lib/promoGrantSql.ts`(只引用 `LOCKED_GRANT_ROWS`,不改它)· `verify/X2/readers.md`
- **不碰** `src/lib/promoGrantSql.ts` · `src/lib/cashback.ts` · 发放写入侧 · `prisma/` · `.claude/` · `src/app/`
- **敏感目录**:`src/lib/`(先读 `src/lib/CLAUDE.md`;裸 SQL 改动后跑 `node scripts/scan-rawsql-tenant.mjs`,租户条件一个都不许少)
- 端口:实机 **3700–3709**。

## 6. 规矩摘要

- 数据库:E2E 与实机只连 `betting_test`;夹具自建租户 + 独有标记,跑完清(含异常出口),回查为 0。**5432 不通就停下报,不许启动或停止任何 Postgres 簇。**
- 只 `git add` 第 5 节列的文件;add + 校验 + commit 写在同一条命令里。`.tmp-X3/` 不入库。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份(②⁵);判绿只认退出码(①″);一条断言不盖多个落点(②⁷)。
- 金额只用 BigInt。

## 7. 验收方式

指挥官按协议 §8.3 核验(T1):读 diff · 抽查数同类表 2 处 · 复证 F1 或 F2 一份 · 合并树全量重跑 · 看修前修后截图。
