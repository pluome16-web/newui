# X17b · 申请制活动按活动时间窗拒绝:第二段实现(战役外 · C 档 · T2)

> PO 2026-12-21 预先授权「问我的批复都按推荐批准」(经转述会话,带用户引文标记;战役台账 D-724),§7 Q14 全部按推荐 → 修复方案 PRD 已批定稿:`docs/prd/2026-12-21-promo-application-window.md`(下称 PRD)。**PRD 是本单唯一规格**,§-1 表最后一列是 PO 答复。第一段(复现 + 守卫草稿)已合(D-721)。派单模式:自动(协议 §8)。

## 1. 背景

- 申请制活动(周期结算 + 玩家申请 + 运营审批)过了结束时间,只要没人手动点「结束」就一直「生效中";报价 / 申请 / 提交审批 / 审批执行都不看时间窗,批了照发。同一活动的定时结算按「那一期的终点」判、不发(`promoSweepExecutor.ts:116-119`)。复现见 `verify/X17/summary.md`。
- PO 答复(D-724):四个入口都判(报价 · 申请 · **运营提交审批** · 审批执行),**开始前那一侧也判**;「过期」按**玩家申请的那一期**判,与定时结算逐字同一句;fail-closed、不设开关;已发的不追回、在途单不做一次性处理;积木台最后一期问题本单不动(另开单)。

## 2. 范围 + 明确不做

**做:**按 PRD §5 逐条:
1. `src/lib/promoRules.ts`:`windowEnded` 不改;同处加 `windowNotStarted(spec, at)`(`startsAt > at`)。
2. `src/lib/cashbackPeriods.ts`:加「`periodKey` + 租户时区 → `{ start, end }`」反解函数,与 `previousPeriodTz` 互逆;DAILY / WEEKLY / MONTHLY 各一条往返单测(含跨月、跨年、三种租户偏移)。反解不出 → 调用方按「不在窗口内」拒(fail-closed)并写明原因。
3. `src/lib/promoApplications.ts`:`selfApplyQuote` 在算钱前判;`submitApplicationApproval` 在 `requireApproval` 之前判;`applySelf` 经报价拒,不另写。
4. `src/lib/promoApplicationExec.ts`:`executeApprovedApplication` 在发放前判;**不许 import `approvals` / `approvalActions`**(文件头 import 环规矩)。拒绝走既有 `PromoApplicationError` → `failApplication` 写回原因。
5. `src/lib/promoSweepExecutor.ts:116-119`:两侧改调 `windowNotStarted(spec, asOf)` / `windowEnded(spec, asOf)`,**行为不变**。
6. 文案(PO 3d = A / A):玩家「活动已结束,不能再申请」;运营「活动已于 {结束日,租户时区} 结束,这一期({周期})不在活动时间内,不发放」。开始前那一侧按同一句式写「活动尚未开始 …」,用词由你定,写「我选了 X,因为 Y」。
7. 测试:`test/promoApplicationWindow.test.ts` 删 `PENDING_STAGE2`(窗口外四条转普通测试),三条 `test.todo` 按 PO 答复改成真测试;补源码守卫「四个入口与定时结算里不出现 `endsAt` / `startsAt` 字面比较、都调同一对函数」(按函数定位、滤注释,②′ / ②ᵃ);E2E 扩 `scripts/e2e-promo-sweep-executor.ts` 或新增一条申请制 E2E(接进 `scripts/test-rewards.mjs`),走真实 `applySelf` → `submitApplicationApproval` → `approveRequest`,窗口外 / 窗口内 / 开始前各一组,在 `betting_test` 跑。

**不做 / 遇到即停:**
- 不改 schema、不加开关、不加定时任务、不改积木台存结束日的方式(PRD 3b = B)、不追回已发的钱、不批量处理在途单。
- 不改玩家页、后台页的代码(拒绝原因走既有报错与 `failReason` 展示)。
- 发现要动账本写入 / `grantSweepAward` / 审批闸通用代码才能落地 → 停下来报。
- 定时结算那半句改调函数后,任何既有定时结算测试 / E2E 变红 → 停下来报(说明行为变了)。

## 3. 交付物

lib 五个文件改动 · 测试 · E2E · 文档回写 · `verify/X17b/`(summary 含 PRD §4 逐条勾选、证伪、实机、截图)。

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 业务流程 / 账本副作用 → `docs/flows.md` | ✅ | 申请制一段补「四个入口按那一期判时间窗、与定时结算同一句」 |
| 充提 / 账本 / 隔离逻辑 → 对应 `.claude/rules/*` | 不适用 | 不改账本 / 隔离规则 |
| 玩家可见口径 → `docs/knowledge-base-player.md` | ✅ | 若写过申请制条款,补「活动结束后不能再申请」(不写具体数值) |
| 发放规则展示口径 → 打开玩家活动页 `/promotions` 看一眼 | ✅ | 见 §4 实机 |
| `docs/CHANGELOG.md` | ✅ | 一条(含合入清单六条) |
| 其余各行 | 不适用 | 无 schema / 部署 / 新页面 |

## 4. 完成判据

**档位 C(资金规则)· T2**。动手前显式读 `.claude/rules/change-discipline.md`、`money-and-ledger.md`、`src/lib/CLAUDE.md`,在 summary 列「这次验证把什么维度恒定住了」并逐条判(C 档要求;本单尤其是「时钟 = 此刻」那一行)。**基线 `# tests` 见环境块**,已知红按环境块;收尾 `not ok` 去编号逐条贴,须与已知相同。

先证明测量工具是对的,两个方向都要断:改代码前先删 `PENDING_STAGE2` 跑一次,窗口外四条红且各点名一处(第一段已证一次,本单在新基线上复跑一次留日志);改后转绿;窗口内照常放行的反方向用例改前改后都绿。生产核查 SQL(`verify/X17/prod-check.sql`)不改。

证伪(字节级备份 → 拆 → 跑 → 恢复 → `cmp`;备份文件名以 `.log` 结尾,恢复命令里不许出现 `git`;报错文案要点名被拆项):
- **F1** 审批执行那处判定删掉 → ④ 红;
- **F2** 报价判定改成按「此刻」判(`windowEnded(spec, now)`)→ 「截止前已提交、那一期在窗口内」那条红(证明口径是 3a = B);
- **F3** 反解函数 WEEKLY 偏一天 → 往返单测红;
- **F4** 定时结算改回字面比较 → 源码守卫红。

实机(玩家页 + 后台页):`betting_test` 实例(端口 3860–3869),自建夹具租户造一条已过截止、状态仍生效中的申请制活动:
- 玩家页:打开 `/promotions`,**375px 与桌面 1440px 各一份**截图(卡片已下线、无报错);直接打申请接口,拿到「活动已结束,不能再申请」。
- 后台页:运营在「活动审核」点「批准发放」被拒,原因栏显示运营文案;「审批待办」里执行失败那条显示原因。两页各一张截图,核对原因列**列宽**够、**scroll.x** 生效不竖排、**行高**不被长原因撑乱(admin-design 规范)。
- 页面报错为空;夹具跑完删,回查残留 0。

收尾:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,末行 `EXIT=`;`npm run test:rewards` 跑一次(改了准入 / 发放前置判定,change-discipline「准入闸」那一行),末行 `EXIT=`。

## 5. 文件触碰面

- 写:`src/lib/{promoRules.ts,cashbackPeriods.ts,promoApplications.ts,promoApplicationExec.ts,promoSweepExecutor.ts}`(后者只改 116-119)· `test/promoApplicationWindow.test.ts` · 反解函数单测(可并入 `test/cashbackPeriods.test.ts`)· `scripts/e2e-promo-sweep-executor.ts` 或新 E2E + `scripts/test-rewards.mjs` 一行 · `docs/{flows.md,knowledge-base-player.md,CHANGELOG.md}` · `docs/campaigns/2026-12-19-new-ui-v2/verify/X17b/`
- 只读:全仓(PRD 不许改)
- **不碰**:`src/lib/{approvals.ts,approvalActions.ts,promoGrantCore.ts,ledger.ts}` · `src/app/**` · `src/components/**` · `prisma/` · `.claude/` · `CLAUDE.md` · `.env*`
- 在途并行:X16(「我的」两列,3840–3849)· T10(收口,3850–3859)—— 文件不重叠。

## 6. 规矩摘要

- 数据库:E2E 与实机只用 `betting_test`(自建夹具租户,收尾挂在「跑完」上);**5432 不通就停下报,不许启动或停止任何 Postgres 簇。** 不读 `.env` 的值、不打印连接串密码;不跑 `prisma db push` / `generate` / `npm run build`。
- 只 `git add` 第 5 节列的文件;add + 校验 + commit 写在同一条命令里。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份(②⁵);判绿只认退出码(①″)。

## 7. 验收方式

指挥官按协议 §8.3 核验(T2):读 diff · 复证一份证伪(与执行方不同)· 合并树全量重跑 · 核 PRD §4 勾选 · 看截图。
