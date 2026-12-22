# X23 · 活动卡写明玩家条件,不符合的人不报「预计返现」(X21 复验 C-1)

> 来源:`docs/reviews/REVIEW-X21-promo-window-dates-2026-12-22.md` §10.4 C-1。裁定 D-750 / D-752(指挥官按 D-742)。
> **档位 B**(lib + 玩家页两层;不改任何发钱判定)· 验证 **T2**。派单模式:自动(协议 §8)。战役收口前最后一张产品单。

## 1. 背景

活动可以限定玩家条件(VIP 等级、注册天数、标签……)。玩家活动卡的「参与条件」只渲染 `event.*`(`src/lib/promoPlayerTerms.ts` `eventTermLines`),`player.*` **一个字不写**。于是只给 VIP 3 以上的周返现,VIP 0 的玩家看到「自动发放 · 预计返现 $100.00」,每期都看到、每期都不发。充值、投注类活动同样不写:玩家充完一分没拿到,卡上找不到原因。

## 2. 范围 + 明确不做

**做:**
1. **字段分两类,做成一张穷举表**(`Record<条件字段, …>` 形状,漏登记编译不过或单测红;放纯层):
   - **可写明**(玩家自己知道、说得清):`vipLevel` · `daysSinceRegister` · `checkinStreak` · `balanceCents` · `hasWithdrawnInWindow` · `hasOpenWagering` · `depositedEver` · `daysSinceLastDeposit` · `daysSinceLastLogin`。
   - **不透露**(平台内部分层或敏感):`valueBand` · `lifecycle` · `churnScore` · `tags` · `country` · `status`。**这些字段的名字、取值、玩家是否符合,一个都不许出现在玩家页或玩家接口返回里**(合规红线:不得按风险画像对玩家作可见区分)。
2. **条件写进「参与条件」**(所有活动类型):可写明的各一句玩家看得懂的话,每种运算符都要通顺(「仅限 VIP 3 级及以上」「仅限注册未满 7 天的玩家」);出现不透露的字段 → 只加一句「本活动只面向部分玩家,是否符合以实际发放为准。」(多个也只一句)。措辞单源放 `promoPlayerTerms.ts`;后台「玩家会看到什么」预览走同一份,自动带上。
3. **已登录玩家:可写明的条件现在不符合时说出来**:`stateNote` 写「你目前不符合参与条件,见上方「参与条件」。」。适用于会让他继续操作的几种状态(`available` / `enrollable` / `applicable` / `running`),**状态与按钮不改**(条件会变:今天 VIP 2、明天 VIP 3;报名要赶在期初,不能拦)。判断**必须复用 `conditionsMet` + `playerContextsFor` / `accountStateFor` 一族**,只喂可写明的那几条,不另写比较。只在真有活动用到时才查(绝大多数活动没配,零开销)。
4. **周期返现的预计金额**(`running`):
   - 可写明的条件不符合 → 累计照常显示,预计报 $0.00,加第 3 条那句;
   - **带不透露的条件 → 对所有人一律不给预计金额**(`progress` 为 null),不分符合与否(分了就等于告诉玩家他在哪一档);卡上已有第 2 条那句通用说明。
   - 与 X21b 已有几句同时命中时的优先顺序:活动时间 → 期中报名 → 条件不符 → 门槛。
5. `CHANGELOG`「已知不覆盖」里「不看活动条件」那句随之改正(按勘误留痕);顺带补一句 C-2:时区东于 UTC+8 的站点,「从 X 起累计」比当地首日早一天,已接受。

**不做 / 遇到即停:**
- **发放一侧一行不改**:`promoSweepExecutor` / `promoSweepSpec` / `promoExecutor` / `promoRuleEval` / `promoApplications` / `promoApplicationExec` / `promoRules` / `cashback` / 账本 / schema。
- 不藏卡、不改状态判定、不改按钮。不改后台积木台与条件的可选范围。
- 发现运营已有文案与新句子重复:只报不修。

## 3. 交付物

代码 · 单测 · E2E · `verify/X23/summary.md`(逐条勾选、证伪、实机读数与截图、每个字段 × 运算符的成句对照表)。

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| `docs/CHANGELOG.md` | ✅ | 一条(含合入清单六条)+ 第 5 条的改正 |
| `docs/flows.md` | ✅ | X21b 写的玩家页口径那节补一句 |
| `docs/knowledge-base-player.md` | ✅ | 「我不符合条件是什么意思」「只面向部分玩家是什么意思」(不许教 AI 说出内部分层) |
| 动了活动展示口径 → 打开 `/promotions` | ✅ | 见 §4 |
| `docs/modules.md` | 视情况 | 新增 lib 文件才跑 `docs:sync` |

## 4. 完成判据

**基线 `# tests` = 9960**,已知红 15 条(全是 `# TODO PO 2026-09-24`),`npm test` 退出码 0;收尾 `not ok` 去编号与已知同一集合。

先证明测量工具是对的,两个方向都要断:新断言改代码前先跑应红;「符合条件的人照常报数、不出那句」的反方向用例必须同时在场。

- **单测**:条件白名单里每个 `player.*` 字段都归了类(与 `promoRules` 的条件字段清单对账,加新字段不归类就红)· 可写明字段 × 允许的每个运算符逐句断言 · 不透露字段的**标签、取值、枚举中文名**不出现在任何输出里。
- **对拍(真库 `betting_test`,接进 `scripts/e2e-promo-player.ts`)**:可写明条件的周期返现,符合 / 不符合 / 恰好等于边界,「预计金额 > 0 ⇔ 那一期结算会发」0 不一致(夹具让条件在期内不变);不透露条件的,符合与不符合的两个玩家拿到的**活动数据逐字节相同**(除本人累计等与条件无关的字段,列明)。X21b 原有两组对拍仍为 0 不一致。
- **证伪**(字节级备份 → 拆 → 跑 → 恢复 → `cmp`,恢复命令里不许出现 `git`,报错要点名):F1 条件判断恒真 → 红;F2 把 `valueBand` 挪进可写明 → 红;F3 不透露条件只对不符合的人藏金额 → 红;F4 条件行不接进卡片 → 红。
- **实机**(`betting_test`,端口 **3930–3939**,`scripts/adminLiveFixture.ts` 自建夹具租户):`/promotions` **375px(含详情弹层)与桌面 1440px 各一份**,一屏里有:VIP 不符合 · VIP 符合 · 不透露条件 · 充值类带 VIP 条件;未登录看一次(只有条件行,没有「你目前不符合」);后台活动预览卡 1440 看一眼新增的条件行(**列宽 / scroll.x / 行高**:没有表格改动,核对长句换行不溢出)。页面报错为空;夹具跑完删(含 `AnalyticsEvent` / `BonusGrant` 等无外键表),回查残留 0。

收尾:`npm run typecheck` · `npm test` · `npm run docs:check` · `e2e-promo-player` · `e2e-promo-operability` 各一次,日志末行 `EXIT=`。

## 5. 文件触碰面

- 写:`src/lib/{promoPlayer.ts,promoPlayerTerms.ts}`(分类表可另起一个纯层文件)· `src/app/(promo)/promotions/{PromotionsClient.tsx,page.tsx}` · `src/app/api/admin/promo-rules/player-preview/route.ts`(必要时)· `test/` 相关用例 · `scripts/e2e-promo-player.ts` · `docs/{CHANGELOG.md,flows.md,knowledge-base-player.md,modules.md}` · `docs/campaigns/2026-12-19-new-ui-v2/verify/X23/`
- 只读:全仓
- **不碰**:§2「不做」所列 · `prisma/` · `.claude/` · `CLAUDE.md` · `.env*`
- 在途并行:无。

## 6. 规矩摘要

- 数据库:只用 `betting_test`;**5432 不通就停下报,不许启动或停止任何 Postgres 簇。** 不读 `.env` 的值;不跑 `prisma db push` / `generate` / `npm run build`。
- 只 `git add` 第 5 节列的文件;add + 校验 + commit 写在同一条命令里。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份(②⁵);判绿只认退出码(①″)。

## 7. 验收方式

指挥官按协议 §8.3 核验(T2)后开合并请求并合(B 档、不碰资金,D-742 口径,不另开独立验收)。
