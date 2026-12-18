# T16 · VIP 周/月礼金:改名 + 租户开关 + 双门槛(经验 ∨ 充值)+ 日返上限说明

> **战役外**(战役已收口;本单是 PO 2026-09-05 提的后续需求,放本目录只为不丢)。
> **依据 PRD:`docs/prd/2026-09-05-vip-stipend-gate.md` —— 已定稿冻结,D-1~D-4 与一条接受项均已由 PO 裁定。**
> PRD 写的是意图与口径;本单补的是落点、取证与判据。**两份都要读**,PRD 是规则的唯一来源,本单不重复它。

## 1. 背景(零上下文可读)

VIP 每档有周/月「俸禄」(固定金额礼金),现在只有一条发放门槛(上周期有效打码)、没有租户开关、叫法与其余礼金不统一。PO 要:① 后台把「日返上限 0 = 不限」写出来;② 「俸禄」改叫「礼金」,租户可分别开关周/月;③ 门槛改成**经验值 ∨ 充值,满足任一即发**。

PO 已裁的口径(照单执行,**不要重新裁**):叫周礼金/月礼金 · 门槛 **0 = 不启用** · 旧打码门槛作废、新经验门槛默认沿用旧数 · 充值门槛默认 0 · 充值按**到账时间** · 关闭期间**不补发** · VIP 总开关关着时经验恒 0 **维持** · 礼金已发后充值被冲正**不追**。

## 2. 范围(落点全部取证过;规则看 PRD §3)

### 2.1 说明文字(PRD §3.1)
`src/app/admin/vip/VipForm.tsx` 档位表下方加一句;**日返上限列 tooltip「0 = 不限」,门槛列 tooltip「0 = 不启用」**——同一张表两种 0,缺一个必出事。经验门槛列还要与「XP门槛」(终身累计、升级用)区分。
取证:`grep -n "capCents <= 0n" src/lib/rebate.ts` → `32`(已实现);`grep -n "不限\|tooltip" src/app/admin/vip/VipForm.tsx` → 零命中(现在没有任何说明)。

### 2.2 字段替换 + zod + **新守卫**(PRD §3.3)
- `src/lib/vipConfig.ts`:`VipTier` 删 `weeklyActiveCents/monthlyActiveCents`,加 `weeklyXpThresholdCents / monthlyXpThresholdCents / weeklyDepositCents / monthlyDepositCents`;`row()` 默认表:经验门槛沿用旧 wkAct/moAct 的数,充值门槛全 0;新增 `weeklyEnabled()/monthlyEnabled()`(照 `referralEnabled` 的 `typeof v === 'boolean' ? v : true`)。
- `src/app/api/admin/tenant/route.ts:204-220` 档位 zod 换字段;`:226-227` 旁加 `weeklyEnabled/monthlyEnabled: z.boolean().optional()`。**不声明 = 保存时被静默剥掉**(2026-08-06 实撞)。
- **新增守卫**:`VipTier` 的键 ↔ PUT zod 档位对象的键**逐键比对**(照 `test/loginAlert.test.ts` 解析 interface 的写法,含「解析出的键数 ≥ 8」前置断言防空转)。取证:`grep -n "vip\|tiers" test/loginAlert.test.ts` → 零命中,**现有守卫不覆盖档位**。

### 2.3 判定(PRD §3.3 / §3.2)
`src/lib/vipRewards.ts` `settleStipend`(`:170-230`):
- 结算日命中后:**开关关 → 先 `upsert` 水位(`:230` 那一行的写法)再 `return {granted:0}`**。顺序反了 = 开回来一次性补发。非结算日早返(`:176/:179`)**不推进水位,照旧**。
- 门槛:`activeOf`/`rawTurnoverByUser ≥` 那段换成 `xpOk || depOk`;两个阈值任一为 0 视为该条不启用;都 0 → 不发。
- 新增 `periodXpByUser(tenantId, start, end)`:与 `rawTurnoverByUser`(`:131-146`)**同三源、同减回滚**,但按 `(userId, game)` 聚合后逐游戏乘 `xpForBet`;游戏→比例解析照 `settleDailyRebateForDate` 的 per-game 缓存(`rebateAccrual.ts:137-145`)。**判定口径抽进无 IO 纯层**(`vipPeriods.ts` 或新 spec),四象限 + 两个 0 语义要有行为单测。
- 新增 `periodDepositByUser`:`DepositOrder` `status='CREDITED'` ∧ `creditedAt ∈ [start,end)` groupBy userId sum `creditedUsdCents`。取证:`awk '/^model DepositOrder /,/^}/' prisma/schema.prisma` → `creditedUsdCents BigInt @default(0)`、`creditedAt DateTime?`。**REVERSED 排除**(`deposits.ts:910` 只改状态不清金额)。

### 2.4 改名(PRD §3.2)—— **只改可见文案,内部标识符不改**
运行时文案 7 处(其余是注释,顺手改不作验收):`vipRewards.ts:23 LABEL` · `tenantReports.ts:476 VIP_REWARD_LABEL`(**与前者收成一处**)· `cronDegraded.ts:281-282` · `scheduler.ts:259,266` · `(member)/vip/VipCenter.tsx:44,102,125,126,217`(`:217` 改成双门槛说法)· `(member)/vip/page.tsx:15` · `admin/users/Profile360Drawer.tsx:261,385-386`。

### 2.5 展示同源(PRD §0)
玩家 VIP 页与 360 抽屉都经 `vipCenterView`(`(member)/vip/shared.tsx:18` · `adminPlayerRewards.ts:55,142-143`)。字段换了两边一起变;**不许任何一边自己算门槛**。

### 2.6 文档(PRD §5)
`docs/knowledge-base-player.md:639,640,650(12.4 改双门槛),874` · `docs/features.gen.py:117` · `docs/flows.md:240,241,244`(`:241`「原始有效打码(不乘 XP 比例)」是与新规则直接矛盾的那行)· `docs/CHANGELOG.md` · `docs/product-architecture.md`。

### 2.7 明确不做
不改结算日/水位算法/幂等键/逐人计数/补发巡检 · 不改升级礼金与生日礼金 · 不迁移存量门槛值(旧键留在 jsonb 里不读不删)· 不给玩家加「差多少」提示 · 不追已发礼金 · **不动 schema、不跑 db push**。

## 3. 交付物
| | 路径 |
|---|---|
| 配置/默认表/开关 | `src/lib/vipConfig.ts` |
| zod | `src/app/api/admin/tenant/route.ts` |
| 判定 + 两个聚合 + 纯层 | `src/lib/vipRewards.ts` · `vipPeriods.ts` 或新 spec |
| 后台表单 | `src/app/admin/vip/VipForm.tsx` |
| 玩家页 | `src/app/(member)/vip/{VipCenter,page,shared}.tsx` |
| 360 抽屉 | `src/lib/adminPlayerRewards.ts` · `playerRewardsSpec.ts` · `admin/users/Profile360Drawer.tsx` |
| 运营文案 | `cronDegraded.ts` · `scheduler.ts` · `tenantReports.ts` |
| 守卫 | 新「键↔zod」守卫 · 双门槛四象限行为用例 · 现有 `test/vip.test.ts` / `playerRewardsPanel.test.ts` / 3 个含俸禄的测试同步 |
| 文档 | 2.6 列的六份 |

## 4. 完成判据(PRD §4 全部 + 以下证伪)
- [ ] PRD §4 逐条,**其中「0 = 不启用」改成「0 = 不限」→ 用例必须红**。
- [ ] **键↔zod 守卫证伪**:往 `VipTier` 加一键、不加 zod → 红。
- [ ] **D-3 证伪**:把「先写水位再 return」改成「先 return」→ 用例红(构造:关闭一个周期后开回来,不许补发)。
- [ ] **双门槛四象限**:(经验达/充值达/都达/都不达)× 阈值 0 的两种 → 全部行为断言,**不 grep 源码**。
- [ ] **运行时文案**零命中「俸禄」——判据由 `test/vipStipendGate.test.ts`「改名」用例执行(扫全 `src/`、剥注释、豁免带「勘误」的行),不再用手敲 grep。 <!-- 勘误 2026-09-05:原判据是 `grep -rn "俸禄" src docs/knowledge-base-player.md | grep -v "//\|勘误"` → 零命中。两点改了:① 那条 grep 的 `-v "//"` 排不掉 JSDoc 的 `*` 行,而「改名『俸禄→礼金』」这类历史留痕本就该留下(它解释了为什么标签表要收成一份),照原判据永远勾不上;② 更重要的是判据落到了**人手敲的命令**上,而 T16 交付时它确实被跑过、也确实漏了 `src/lib/rewardScopes.ts:52`(那句 hint 被预算配置页渲染成运营看得见的灰字)。现在改由守卫执行,漏了会红。PO 2026-09-05 拍板。 -->
- [ ] 两份 LABEL 表只剩一份。
- [ ] 🖥 实机:后台改门槛 → 玩家页与 360 抽屉**同时**变(逐位相同);两个开关各拨一次;tooltip 三种都看到。文字证据即可。
- [ ] 隔离:新聚合带 `tenantId`;`test/tenantScopeGuard.test.ts` 绿。
- [ ] 收尾:`npm run typecheck && npm test && npm run docs:check` 全绿(**判退出码**)。

## 5. 文件触碰面
见 §3 表。**同时在跑**:功能清单确定化那张单(`docs/features.gen.py` 的 `wb.save` 附近 + `test/docsTooling.test.ts`)—— 本单要改 `features.gen.py:117` 的 ROWS 一行,**开工前 `git status` 看它在不在别人手里**;在途就把那一行退回、在回报里写明。

## 6. 规矩摘要
1. **禁 `git add -A`/`.`**;只 add 自己动过的路径。
2. **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的不碰、退回并写明。
3. **`git commit` 前先 `git diff --cached --stat`**,确认暂存区里没有别人的东西。
4. 验证与证伪一律在独立 worktree;主树里别人的在途文件一个都不许动,含 `git stash`。
5. 证伪:`cp` 备份与修改写在同一条命令里,恢复不许出现 `git`;每次各自备份;**改前缀不改后缀**。
6. **不动 schema、不跑 db push / prisma generate / npm run build**。
7. **只提交,不推远端**(远端发布此刻卡着,PO 已知)。
8. 后台页动手前读 `.claude/rules/admin-design.md`(列宽档位、`scroll.x`=列宽和、tooltip);玩家页读 `frontend-aurora.md`;金额与 zod 读 `money-and-ledger.md`。

## 7. 验收方式
本单自验第 4 节逐条,证伪各贴红在哪一行;指挥官核实「键↔zod 守卫」「D-3 顺序」「两份 LABEL 收一处」三条 —— 不信转述。
