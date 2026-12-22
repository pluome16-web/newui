# X21b · 玩家页「预计返现」按真实结算期算,不发的那一期不报数(验收 🔴 返工)

> 来源:X21 独立验收 B-1(`claude/review-x21-promo-window-dates` 分支 `docs/reviews/REVIEW-X21-promo-window-dates-2026-12-22.md`)。裁定 D-746(指挥官按 D-742 选「改掉再合」)。
> **档位 B**(lib + 玩家页两层;不改任何发钱判定)· 验证 **T2** · 做完由原验收会话复验。派单模式:自动(协议 §8)。

## 1. 背景

X21 起,周期结算只发「整期都在活动时间内」的那几期。玩家页算「预计返现」时不看这条:周返现周二开始,页面写「预计返现 $100.00」,下周一实发 **0**。

指挥官核代码时发现同一处还有第二层(改动前就有,但会让第一层修了等于没修):`src/lib/promoPlayer.ts` `estimateWindowStart`(约 :197)取的是**最近 7 天**,不是本结算期。
- 首个会发的那一周的周一,上周(不发的那一期)的亏损仍在 7 天里 → 仍然报「预计返现 $100」。
- 月结活动落进 `'WEEKLY'` 分支,也只看 7 天(`CUR_WINDOW_MS.MONTHLY` 没人读)。
- 卡片标签写的是「**本期**累计净亏」。

## 2. 范围 + 明确不做

**做:**
1. **基数按真实的本结算期算**:本期 = 租户时区的今天 / 本周(周一起)/ 本月(1 日起),起点到此刻。在 `src/lib/cashbackPeriods.ts` 加一个取「本期起止」的纯函数,**由现有 `previousPeriodTz` / 同文件工具推出,不另写一套周期算法**;`tzOffsetMin` 必填。`promoPlayer.ts` 改用它,`estimateWindowStart` 与 `CUR_WINDOW_MS` 删掉(先 grep 消费方)。三种周期、两种人群(净亏 / 净存款)都走它。
2. **这一期不会发就不报数**:判据与定时结算**同一句** `windowNotStarted(spec, 本期起点) || windowEnded(spec, 本期终点)`(`promoSweepExecutor.ts:126`),两个函数从 `promoRules` 引,不另写比较。命中时 `progress` 为 `null`(客服数据接口 `supportDataApi.ts` 随之不带 `progress`,核实即可)。
3. **改说一句人话**,走现有 `stateNote` 字段,登录与未登录都给,**只在 `state === 'running'` 时**:
   - 起点早于活动开始,且下一期会发 →「本期在活动开始前就已起算,不参与结算;从 {下一期首日} 起累计。」
   - 起点早于活动开始,且下一期也不会发 →「活动时间不足一个完整结算周期,本期不参与结算。」
   - 终点晚于活动截止 →「活动会在本期结束前截止,本期不参与结算。」
   两头都占时按第二句。日期用玩家页现有的新加坡日期函数(D-673 ⑤),格式同卡片「截止」那句。
4. **看得到**:`PromotionsClient.tsx` 的 `stateNote` 渲染条件加上 `running`(手机详情弹层与电脑卡片同一个组件);新版 `/v2/offers` 在**活动详情里**显示同一句(卡面不加,样式沿用详情现有文字)。
5. 卡片小字「按最近周期估算…」改成与新口径一致的说法(按本期至今估算,以实际结算为准)。
6. `scripts/e2e-promo-sweep-executor.ts`:每跑一次在 `AnalyticsEvent` 留 2 条孤儿行(验收 O-2),清理补上,成功与抛错两条路都清。

**不做 / 遇到即停:**
- **发放一侧一行不改**:`promoSweepExecutor.ts`、`promoApplications.ts`、`promoApplicationExec.ts`、`promoRules.ts`、账本、schema。
- 不改申请制卡片(它的拒绝文案 X21 已做)。不改限领 / 挑战进度。
- 发现「净存款」活动卡片标签写着「净亏」之类既有问题:只报不修。

## 3. 交付物

代码 · 单测 · E2E · `verify/X21b/summary.md`(逐条勾选、证伪、实机读数与截图、改前改后对照表)。

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| `docs/CHANGELOG.md` | ✅ | 一条(含合入清单六条;写明「预计返现」从最近 7 天改为本结算期至今) |
| `docs/flows.md` | ✅ | grep「预计」「估算」,周期结算那节补一句玩家页口径 |
| `docs/knowledge-base-player.md` | ✅ | 玩家问「预计返现」怎么算 / 为什么本期不算;守顶部写法约定(不写具体数值) |
| `docs/modules.md` / `data-model.md` | ❌ | 无新文件、无 schema |
| 动了活动展示口径 → 打开 `/promotions` | ✅ | 见 §4 |

## 4. 完成判据

**基线 `# tests` = 9942**,已知红 15 条(全是 `# TODO PO 2026-09-24`),`npm test` 退出码 0;收尾 `not ok` 去编号与已知同一集合。

先证明测量工具是对的,两个方向都要断:新断言在改代码前先跑应红,改后转绿;「整期在内 → 照常报数」的反方向用例必须同时在场,不许靠一律不报数过关。

- **单测**:本期起止 —— 日 / 周 / 月 × +480 / 0 / −300,含周一 00:00 整、周日 23:59、月末、跨年;与 `previousPeriodTz` 互证(「本期」到下一期再取「上一期」必须逐字相等)。
- **对拍(承重,真库 `betting_test`)**:同一条活动、同一个玩家,活动期内逐日走完整个生命周期,**页面报不报数 ⇔ 那一期结算发不发**,0 不一致;报数那几期,在期末最后一刻的预计金额 = 实发金额(用下一期第一刻结算;夹具里不放期末之后的流水)。日 / 周 / 月 × +480 与 0;活动开始不在周一 / 1 日,截止不在周日 / 月末。接进 `scripts/e2e-promo-sweep-executor.ts` 或 `scripts/e2e-promo-player.ts`(两者都在回归聚合器里)。
- **验收原例重放**:周二开始的周返现、已亏 $1,000 → 改前「预计 $100」、改后无数字 + 第一句;下周一(首个会发的那周)没有新亏损 → 预计 $0.00,不是 $100。
- **证伪**(字节级备份 → 拆 → 跑 → 恢复 → `cmp`,恢复命令里不许出现 `git`,报错要点名):F1 去掉「起点」半边 → 红;F2 去掉「终点」半边 → 红;F3 基数起点改回最近 7 天 → 红;F4 `running` 不渲染 `stateNote` → 红。
- **实机**(`betting_test`,端口 **3920–3929**,`scripts/adminLiveFixture.ts` 自建夹具租户):`/promotions` 与 `/v2/offers`,**375px 与桌面 1440px 各一份**,一屏里同时有「不参与结算」与「正常报数」两张卡;页面报错为空;夹具跑完删(含 `AnalyticsEvent` / `BonusGrant` 等无外键表),回查残留 0。
- 后台不改页面:**列宽 / scroll.x / 行高 不适用**(没有表格改动)。

收尾:`npm run typecheck` · `npm test` · `npm run docs:check` · `e2e-promo-player` 与 `e2e-promo-sweep-executor` 各一次,日志末行 `EXIT=`。

## 5. 文件触碰面

- 写:`src/lib/{cashbackPeriods.ts,promoPlayer.ts}` · `src/app/(promo)/promotions/{PromotionsClient.tsx,page.tsx}` · `src/components/v2/pages/offers/**` · `src/app/v2/offers/page.tsx` · `test/` 相关用例 · `scripts/{e2e-promo-player.ts,e2e-promo-sweep-executor.ts}` · `docs/{CHANGELOG.md,flows.md,knowledge-base-player.md}` · `docs/campaigns/2026-12-19-new-ui-v2/verify/X21b/`
- 只读:全仓
- **不碰**:§2「不做」所列 · `prisma/` · `.claude/` · `CLAUDE.md` · `.env*`
- 在途并行:X22(已核验,只动 `promoBlocks` / `promoSpecDraft` / 注释,不相交)。

## 6. 规矩摘要

- 数据库:只用 `betting_test`;**5432 不通就停下报,不许启动或停止任何 Postgres 簇。** 不读 `.env` 的值;不跑 `prisma db push` / `generate` / `npm run build`。
- 只 `git add` 第 5 节列的文件;add + 校验 + commit 写在同一条命令里。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份(②⁵);判绿只认退出码(①″)。

## 7. 验收方式

指挥官按协议 §8.3 核验(T2)→ 合入 `claude/x21-promo-window-dates` → 原验收会话复验 → 🟢 指挥官合 main。
