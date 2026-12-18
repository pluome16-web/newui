# task-15 · 只让币种对得上的厂牌上架;顺手改两处过期说明

> 战役 plan 的 T15,依据已批 PRD `docs/prd/2026-09-05-elitehubz-production-readiness.md` **§3.8 C1**。
> 本单是**块 C 最后一件**,与块 A / 块 B 全部不相交(它开 `prisma/schema.prisma`,而那个文件此刻无人占)。

## 1. 背景

EliteHubz 的厂牌**不是每家都支持我方的结算币种**。对方 staging 实测(去函 §1.2,数据在 `docs/prd/correspondence/2026-08-17-elitehubz-questions-zh.md`):
14 家里 `SupportedCurrencies` 含 **USD 的只有 JILI 一家**(259 款),而目录里有 2341 款。

现在**上架页对此一无所知**:运营可以把不支持我方币种的厂牌整批上架,玩家点进去启动会失败(或者更糟 —— 对方按别的币种记账,金额差两到三个数量级,因为对方币种体系有 1:100 与 1:1000 的档位)。

**币种数据在对方的厂商清单接口里**,我方**没有调过它** —— 取证:
`grep -n "allproviders" src/integrations/elitehubz/*.ts` → 空;对方文档 §1.3 `GET {Provider API URL}/api/sm/services/allproviders?SiteCode={siteCode}` 返回每家的 `SupportedCurrencies`。

## 2. 范围 + 明确不做

**范围**

1. **拉一次厂牌清单**:目录同步时(`src/integrations/elitehubz/catalog.ts`)多调一次 `allproviders`,把每家的 `SupportedCurrencies` 存下来。
   **存新表 `ProviderVendor`**(裁决:币种是**厂牌**属性,存到 2341 行游戏上是重复数据):`provider` · `vendorCode` · `vendorName` · `supportedCurrencies Json` · `seenAt`;`@@unique([provider, vendorCode])`。
   `npx prisma generate` + **两库都 `db push`**;push 前 `git diff HEAD -- prisma/schema.prisma` 确认为空。
2. **上架闸**:上架接口与上架页,厂牌的 `SupportedCurrencies` **不含**本站 `currency`(经 `effectiveProviderLimits` 所在那套取值层读 EliteHubz 的 `currency` 字段)时 → **拒绝上架并透出原因**;列表里那些厂牌**灰显 + 一句话说明**(「该厂牌不支持本站结算币种 USD」)。
   **存量已上架但不支持的** → **标黄不动,不自动下架**(裁决:下架是产品动作,不由同步顺手做;test1 是本地测试租户,研发阶段不动)。
3. **拉不到清单时的行为要明写**:对方接口挂了 / 从未拉到过 → **不许把所有厂牌都判成"不支持"**(那会让上架页整个瘫掉),也**不许全部放行**。取「**从未拉到过 = 放行 + 页面提示『币种信息尚未同步』**」,并在服务状况页可见。**这条你要在回报里说明选了哪一档、为什么** —— 它是 fail-open 还是 fail-closed 的取舍。
4. **最小注对照记录模板**:`docs/prd/notes/2026-09-05-elitehubz-min-bet-check-template.md`(时刻 · 游戏 · 我方分录 · 对方 Bet Data 行 · 差异),生产开通那天由 PO 填。
5. **顺手改两处过期说明(裁决 D-36 / D-35 / D-37,都在你要开的文件里)**:
   - `prisma/schema.prisma:926` 的列注释仍写 `BET | WIN | REFUND`,而 T06 已新增 `WINBACK` / `ADJUST`、T07 会加 `CREDIT` —— 改成完整枚举 + 一句「新增值必须数消费方(见 `docs/change-map.md`)」。**取证**:`grep -n "BET | WIN | REFUND" prisma/schema.prisma` → 926,**全仓仅此一处**;
   - QAT 清单 `docs/prd/notes/2026-09-05-elitehubz-qat-checklist.md` 补两行:**2.12 那行**加「首次真收到 `/reopenround` 时回来复议:取消时撤掉的打码/经验/返水现在不恢复(裁决 D-35 明写接受)」;**新增一行「联调要量的数」**:对方多久把在途局结清 —— 勾对回看窗口现定 3 天,是猜的下限(裁决 D-37)。

**明确不做**
- 不自动下架任何存量游戏;
- 不碰任何 `wallet.ts` / `route.ts`(T07 在动)· 不碰 `cashback.ts` / `promoSubscribers.ts`(T20 在动);
- 不做「按租户配币种」(那是 roadmap 的商用化配置化项,不在本战役);
- 不改 `PROVIDER_FIELDS.elitehubz` 的 `currency` 字段语义。

## 3. 交付物

- `prisma/schema.prisma`(新表 + 一行注释)+ 两库 `db push` + `docs/data-model.md`
- `src/integrations/elitehubz/catalog.ts`(拉 `allproviders`)+ 存储层
- 上架接口 + 上架页(拒绝 / 灰显 / 存量标黄)
- `docs/prd/notes/2026-09-05-elitehubz-min-bet-check-template.md`(新)· QAT 清单两行
- `docs/CHANGELOG.md` · `docs/product-architecture.md` · `docs/features.gen.py`

## 4. 完成判据

- [ ] 两库 `db push` 成功且末行是 `🚀 … now in sync`(**不是** `already in sync` —— 后者说明什么都没干)
- [ ] **mock `allproviders`** 只给 JILI 含 USD → 上架 PRGM **被拒且透出原因**;上架 JILI **成功**。两条分开
- [ ] 从未拉到清单时的行为**按你选的那一档**,并各有一条断言(放行 + 提示)
- [ ] 存量已上架但不支持的 → **标黄,数据没动**(断言 `TenantGame` 行数与 `allowed` 值不变)
- [ ] 🖥 **浏览器实机(必须)**:`betting_test` 实例后台上架页 —— 不支持的厂牌灰显且说明可读;点它给出拒绝原因;存量标黄那一档看得见。截图 ≥2 张,昼夜各看一眼(后台是 antd,按 `.claude/rules/admin-design.md`:列宽走档位常量、`scroll.x` = 列宽之和)
- [ ] `prisma/schema.prisma:926` 注释已改;QAT 清单两行已加
- [ ] `npm run typecheck && npm test` 绿、`npm run docs:check` 绿,**贴退出码**

## 5. 文件触碰面

`prisma/schema.prisma` · `docs/data-model.md` · `src/integrations/elitehubz/catalog.ts` + 存储层 · `src/app/api/admin/games/**` · `src/app/admin/games/**`(上架页)· `docs/prd/notes/*`(两份)· `docs/CHANGELOG.md` · `docs/product-architecture.md` · `docs/features.gen.py` · `test/`。
**不碰** 任何 `wallet.ts` / `route.ts` · `cashback.ts` / `promoSubscribers.ts` · `providerReconcile.ts`。
⚠️ **`prisma/schema.prisma` 本单独占** —— 若发现它有别人在途改动,**立刻报回来**(L-21)。

## 6. 规矩摘要

并行会话四条:只 `git add` 自己的路径,**禁 `-A` / `.`**;证伪在独立 worktree,不动别人在途文件、含 `git stash`;**`db push` 前先 `git diff HEAD -- prisma/schema.prisma` 确认为空**;收尾红了先查是不是自己造成的。
必含两条(协议 §3):① 要写的多份 `docs/*.md` **开工前逐份 `git status` 查**,在途的不碰、退回收口单;② `git commit` 前 `git diff --cached --stat`。见 `MERGE_HEAD` / `UU` 先报回来(L-18)。
敏感目录必读:`prisma/CLAUDE.md` · `.claude/rules/admin-design.md`(**后台页动手前必看**:列表页标准形态、列宽档位常量、空态不许裸「暂无数据」、业务拒绝抛 `DomainError` 不抛裸 `Error`)· `.claude/rules/multi-tenant-isolation.md`(上架是租户作用域)。
**配置入口与执行代码同批交付**:新表若没有任何代码读它就是假配置面。
证伪恢复只用**字节级备份**,恢复命令里**不许出现 `git`**。

## 7. 验收方式

指挥官核实,**对着提交做**。条款 = 本单第 4 节;**第 4 节那条浏览器实机单独标出**,回报必须附截图。
