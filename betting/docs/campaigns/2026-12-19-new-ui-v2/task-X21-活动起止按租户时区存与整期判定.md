# X21 · 活动起止日按租户时区存 + 周期结算只发整期在活动内的周期(C 档 · T2 · 首次上生产前置)

> PRD 已定稿:`docs/prd/2026-12-22-promo-window-tenant-days.md`(下称 PRD;PO 预先授权代批 D-724 → D-736 / D-739)。**PRD 是本单唯一规格**,改不了就停下来报,不许改 PRD。调研依据 `verify/X18/findings.md`。派单模式:自动(协议 §8)。分支 `claude/x21-promo-window-dates`,完工后由 PO 单独开合并请求验收。

## 1. 背景

- 积木台按**运营浏览器时区**存 `startOf('day')` / `endOf('day')`(`PromoBuilder.tsx:933-934`),三种电脑存出三种值。
- 周期结算两条路(定时结算、申请四入口,X17b 后同一对函数)都拿「那一期终点」比两头 → 最后一期差 1ms 不发;第一期只要终点在开始之后就整期发(含开始前的亏损)。
- PO 代批:题一 A(按租户时区存「开始日 0 点 / 结束日次日 0 点」,判定不动)· 题二 A(开始一侧按**期起点**判,只发整期在活动内的周期)。

## 2. 范围 + 明确不做

**做:**按 PRD §3 / §5 逐条:
1. 新增纯函数 `windowFromDays` / `windowDays`(PRD §3.1;建议 `src/lib/promoWindowDays.ts`,无 IO、无 `server-only`),换算只用 `tenantWallTime.ts` / `cashbackPeriods.tenantDayKey`,不另写偏移算术。
2. 积木台设置弹窗(`PromoBuilder.tsx:915-937`)改走这对函数,时区取 `useAdminTime().tzOffsetMin`;周 / 月结算加 PRD §3.1 那句提示。
3. 开始一侧按期起点:`promoSweepExecutor.ts:118`、`promoApplications.ts` `selfApplyQuote`、`promoApplicationExec.ts` `applicationWindowRefusal` **同批**(PRD §3.3)。
4. 按日显示全部走 `windowDays`(PRD §3.4 表,含申请拒绝运营文案里的日期);`promoBlocks` / `specReadback` 加 tz 参数并改全部调用点;玩家两页只在 `singaporeTime.ts` 加一个截止显示函数共用。
5. 定时结算汇总加 `outsideWindow` 计数(PRD §3.5,不进 `DEGRADED_OF`)。
6. 玩家申请文案分两句(PRD §3.6,O-2)。
7. AI 提示词口径(PRD §3.2)。
8. 测试:纯函数往返单测;X17b 的单测 / 源码守卫 / E2E 里开始一侧期望值随题二 A 更新 —— **每改一处期望,在提交说明里写原期望 → 新期望**;新增真库 E2E 覆盖 PRD §4 第 3–6 条(接进 `scripts/test-rewards.mjs`)。
9. 旧 PRD `docs/prd/2026-12-21-promo-application-window.md` §-1 Q3a、Q3b 两行行尾各加一行指针指向新 PRD(只加指针,不改原文)。

**不做 / 遇到即停:**
- 不改 schema、不加开关、不迁移旧草稿、不改 `windowEnded` / `windowNotStarted` 本体、不改事件类 / 手动发放 / 报名判定(PRD §3.3 只核不改)、玩家页不改成租户时区。
- 发现要动账本写入 / `grantSweepAward` / 取数层(`cashback.ts`)才能落地 → 停下来报。
- 既有定时结算 E2E 里**结束一侧**的期望变红 → 停下来报(结束一侧判定不该变)。

## 3. 交付物

lib / 后台页 / 玩家页改动 · 测试 · E2E · 文档回写 · `verify/X21/`(summary 含 PRD §4 逐条勾选、证伪、实机、截图)。

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 业务流程 / 账本副作用 → `docs/flows.md` | ✅ | 周期结算与申请制两段的时间窗口径(:731、:828-844 一带) |
| 新文件落点 → `docs/modules.md` | ✅ | `promoWindowDays.ts`(AUTO 块由 docs:check 判,别手写计数) |
| 玩家可见口径 → `docs/knowledge-base-player.md` | ✅ | 必改:申请被拒补 O-2 那句与「跨过开始时间的那一期不发」(不写数值) |
| 发放规则展示口径 → 打开玩家活动页看一眼 | ✅ | 见 §4 实机 |
| 新增 / 改后台页面 → 实机验收 | ✅ | 积木台、活动列表 |
| 旧 PRD 指针 | ✅ | 见 §2 第 9 条 |
| `docs/CHANGELOG.md` | ✅ | 一条(含合入清单六条) |
| 充提 / 账本 / 隔离 → `.claude/rules/*` | ❌ | 不改账本 / 隔离规则 |
| schema / 部署 / 命令 | ❌ | 无 |

## 4. 完成判据

**档位 C(资金规则 · 跨 ≥3 层)· T2**。动手前显式读 `.claude/rules/change-discipline.md`、`money-and-ledger.md`、`src/lib/CLAUDE.md`,在 summary 列「这次验证把什么维度恒定住了」并逐条判(尤其「时钟 = 此刻」:三种浏览器时区 × 两种租户偏移)。**基线 `# tests` 见环境块**;收尾 `not ok` 去编号逐条贴,须与已知相同。

先证明测量工具是对的:改代码前,先把 PRD §4 第 3、4 条写成测试跑一次,应**红**(旧存法 / 旧判定下最后一期不发、开始前一期发),留日志;改后转绿。X18 的 `s0` / `s2` 脚本可参考(在 X18 的 findings 里有命令),不必照抄。

证伪(字节级备份 → 拆 → 跑 → 恢复 → `cmp`;备份文件名以 `.log` 结尾,恢复命令里不许出现 `git`;报错文案要点名被拆项):
- **F1** 定时结算开始一侧改回喂 `batch.end` → 开始一侧用例红;
- **F2** `windowFromDays` 结束日改回当天 23:59:59.999 → 结束一侧用例红;
- **F3** 申请执行那处开始一侧改回喂 `bounds.end` → 两条路一致性用例红;
- **F4** 删掉 `singaporeTime` 截止显示里的减 1ms → 玩家截止日用例红。

实机:`betting_test` 实例(端口 **3900–3909**),`scripts/adminLiveFixture.ts` 自建 +480 与 0 两个夹具租户:
- 积木台:Playwright `timezoneId` = Asia/Shanghai / UTC / America/New_York 各选「12/09 – 12/31」保存,读库逐字核对 PRD §4 第 1 条;底栏 / 右栏 / 回读卡 / 重开选择器截图(桌面 1440)。
- 后台活动列表「已到期」那格(1440);后台两页核对**列宽**够、**scroll.x** 生效不竖排、**行高**不被长文案撑乱(admin-design 规范)。
- 玩家 `/promotions` 与 `/v2/offers`:**375px 与桌面 1440px 各一份**截图,截止日 = 运营所选。
- 页面报错为空;夹具跑完删(含 `AnalyticsEvent` / `BonusGrant` 这类无外键的表),回查残留 0。

收尾:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,末行 `EXIT=`;`npm run test:rewards` 跑一次,末行 `EXIT=`。

## 5. 文件触碰面

- 写:`src/lib/{promoWindowDays.ts(新),promoSweepExecutor.ts,promoApplications.ts,promoApplicationExec.ts,promoBlocks.ts,specReadback.ts,promoSpecDraft.ts,singaporeTime.ts}` 及 `promoBlocks` / `specReadback` 的调用方 · `src/app/admin/promo-rules/{PromoBuilder.tsx,PromoRulesClient.tsx}` · `src/app/(promo)/promotions/PromotionsClient.tsx` · `src/components/v2/pages/offers/offersView.ts` · 相关 `test/*` · `scripts/e2e-*`(新或扩)+ `scripts/test-rewards.mjs` 一行 · `docs/{flows.md,modules.md,knowledge-base-player.md,CHANGELOG.md}` · `docs/prd/2026-12-21-promo-application-window.md`(只加两行指针)· `docs/campaigns/2026-12-19-new-ui-v2/verify/X21/`
- 只读:全仓(新 PRD 不许改)
- **不碰**:`src/lib/{promoRules.ts,cashback.ts,ledger.ts,promoGrantCore.ts,approvals.ts,approvalActions.ts,promoExecutor.ts,promoRuleEval.ts}` · `prisma/` · `.claude/` · `CLAUDE.md` · `.env*`
- 在途并行:无。

## 6. 规矩摘要

- 数据库:E2E 与实机只用 `betting_test`(自建夹具租户,收尾挂在「跑完」上);**5432 不通就停下报,不许启动或停止任何 Postgres 簇。** 不读 `.env` 的值、不打印连接串密码;不跑 `prisma db push` / `generate` / `npm run build`。
- 只 `git add` 第 5 节列的文件;add + 校验 + commit 写在同一条命令里。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份(②⁵);判绿只认退出码(①″)。

## 7. 验收方式

指挥官按协议 §8.3 核验(T2):读 diff · 复证一份证伪(与执行方不同)· 合并树全量重跑 · 核 PRD §4 勾选 · 看截图。之后 PO 安排独立验收会话。
