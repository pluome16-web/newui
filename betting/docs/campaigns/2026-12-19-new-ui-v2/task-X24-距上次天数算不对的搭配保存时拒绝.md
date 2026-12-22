# X24 · 「距上次充值 / 登录天数」算不对的搭配,保存时就拒绝(止血)

> 来源:X23 执行时报的疑点,指挥官 2026-12-22 真库实跑证实。裁定 D-754(指挥官按 D-742)。
> **档位 B**(只收紧保存校验与积木可选范围,**发钱判定与取数一行不改**)· 验证 **T2**。派单模式:自动(协议 §8)。

## 1. 背景

「距上次充值天数」在充值触发下取到的是**刚到账的这一笔**(0 天):

| 充值触发的条件 | 上一笔 | 应该 | 实际 |
|---|---|---|---|
| ≥ 15 天 | 60 天前 | 发 | 不发 |
| ≤ 3 天 | 60 天前 / 从没充过 | 不发 | **发(多发)** |

登录触发 + 「距上次登录」同理;周期结算的批量取数根本不给这两个值,谁都不发;注册触发下两个都永远取不到。全部零报错。

**为什么不在这里修好取数**:PO 2026-09-30 已定旧引擎整体由新引擎替换(`docs/prd/2026-09-30-promo-engine-batch1.md`),登记表 `2026-09-30-promo-block-registry.md` P21 / P22 已记这条缺陷并定了新引擎的口径(取值层排除本次)。这里再修一套就是第二份口径。本单只保证旧引擎**配不出算错钱的活动**。

## 2. 范围 + 明确不做

**做:**
1. **保存校验**(`src/lib/promoRules.ts` 的 superRefine,照同处 `player.depositedEver` 那条的写法):下表「拒绝」的搭配一律拒,文案给运营看得懂的原因和替代做法。判据做成**一张表 / 一个纯函数**,校验与积木共用,不各写一份。

| 触发 | 距上次充值天数 | 距上次登录天数 |
|---|---|---|
| 充值到账 | **拒绝** | 允许 |
| 当天首次登录 | 允许 | **拒绝** |
| 注册 | **拒绝** | **拒绝** |
| 周期结算(含申请制) | **拒绝** | **拒绝** |
| 投注 / 整局 / 绑定地址 / 手动发放 | 允许 | 允许 |

2. **积木面板**(`src/lib/promoBlocks.ts` 条件积木按触发过滤那一段,同 `depositedEver`):拒绝的搭配拖不进去。
3. **说明文字**(`src/lib/specFieldMeta.ts` 两条 hint):去掉「回归存送靠它圈」这类现在做不到的话,写明不能用在哪、为什么。
4. AI 摆积木(`src/lib/promoSpecDraft.ts`)若在提示词里推荐过这类搭配,同批改准;没有就写「查过,没有」。

**不做 / 遇到即停:**
- 取数与发放一行不改:`promoPlayerContext` · `promoRuleEval` · `promoExecutor` · `promoSweepExecutor` · `promoApplications` · `promoInvocationExecutor` · `promoDryRun` · `promoPlayer` · 账本 / schema。
- 不做天数上限(登录记录默认只留 180 天,填得更大永远不发):新引擎 batch1 §3.4 已定,这里只写进 CHANGELOG「已知不覆盖」。
- 发现还有别的算错的搭配:只报不加。

## 3. 交付物

代码 · 单测 · E2E · `verify/X24/summary.md`(逐条勾选、证伪、截图)。

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| `docs/CHANGELOG.md` | ✅ | 一条:运营看到什么变了、哪些搭配配不了、回归存送要等新引擎、180 天那条;X23「已知不覆盖」里相关的话同步 |
| `docs/flows-promo-trigger.md` | ✅ | 「账户当前状态四项」第 4 条「两个字段与触发方式绑死」改准 |
| `docs/prd/2026-09-20-stacking-and-per-user-caps.md` | ✅ | §3.5 标题下加一行指针:旧引擎里回归存送配不出来,见 D-754 与新引擎登记表 P21 |
| `docs/knowledge-base*.md` | 视情况 | 有没有教运营 / 玩家「回归存送」怎么配;有就改 |
| `docs/modules.md` | 视情况 | 新增 lib 文件才跑 `docs:sync` |

## 4. 完成判据

**基线 `# tests` = 9970**,已知红 15 条(全是 `# TODO PO 2026-09-24`),`npm test` 退出码 0;收尾 `not ok` 去编号与已知同一集合。

先证明测量工具是对的,两个方向都要断:「拒绝」的断言改代码前先跑应红,「允许」的搭配必须同时在场且一直绿。

- **单测**:上表每个触发 × 两个字段 × 每个允许的运算符逐格断言;触发清单从代码的触发常量派生(加新触发而没归类就红);积木可放范围与校验结论逐格相同。
- **真库**(`betting_test`):走真实保存函数,拒绝的搭配库里不落行、返回文案点名原因;绕过保存直接写进库的旧活动,执行器跳过并计 `invalidRules`,**一分不发**(「≤ 3 天、从没充过」那一档改前会发 —— 用它当改前应红)。
- `scripts/e2e-promo-player.ts` 里 X23 用到周期结算 + 这两个字段的夹具:改成断言「存不进去」,**不许删掉了事**;其余对拍仍 0 不一致。
- **证伪**(字节级备份 → 拆 → 跑 → 恢复 → `cmp`,恢复命令里不许出现 `git`,报错要点名):F1 去掉校验 → 红;F2 只去掉周期结算那一行 → 红;F3 积木过滤去掉 → 红。
- **实机**(`betting_test`,端口 **3940–3949**,夹具 `scripts/adminLiveFixture.ts`):积木台桌面 1440px(后台不做 375px,玩家页没有变化):充值触发下条件面板里没有「距上次充值」、有「距上次登录」;投注触发下两个都在、说明文字不溢出(**列宽 / scroll.x / 行高**:没有表格改动);再打开一条直写库的坏活动,看到的提示说得清原因、页面不崩。残留 0(含 `AnalyticsEvent` 等无外键表)。

收尾:`npm run typecheck` · `npm test` · `npm run docs:check` · `e2e-promo-player` · `e2e-promo-spec-draft` · `e2e-promo-conditions` 各一次,日志末行 `EXIT=`。

## 5. 文件触碰面

- 写:`src/lib/{promoRules.ts,promoFields.ts,promoBlocks.ts,specFieldMeta.ts,promoSpecDraft.ts}`(判据可另起一个纯层文件)· `test/` 相关用例 · `scripts/{e2e-promo-player.ts,e2e-promo-conditions.ts}` · `docs/{CHANGELOG.md,flows-promo-trigger.md,modules.md}` · `docs/knowledge-base*.md` · `docs/prd/2026-09-20-stacking-and-per-user-caps.md`(只加一行指针)· `docs/campaigns/2026-12-19-new-ui-v2/verify/X24/`
- 只读:全仓
- **不碰**:§2「不做」所列 · `prisma/` · `.claude/` · `CLAUDE.md` · `.env*`
- 在途并行:无。

## 6. 规矩摘要

- 数据库:只用 `betting_test`;**5432 不通就停下报,不许启动或停止任何 Postgres 簇。** 不读 `.env` 的值;不跑 `prisma db push` / `generate` / `npm run build`。
- 只 `git add` 第 5 节列的文件;add + 校验 + commit 写在同一条命令里。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份(②⁵);判绿只认退出码(①″)。

## 7. 验收方式

指挥官按协议 §8.3 核验(T2)后开合并请求并合(B 档:只收紧,不改任何发放计算,D-742 口径)。
