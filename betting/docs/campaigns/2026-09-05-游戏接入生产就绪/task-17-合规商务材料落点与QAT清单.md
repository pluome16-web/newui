# task-17 · EliteHubz 的合规与商务材料在仓库里有落点;QAT 自建清单;顺手改掉一句过期的根因

> 战役 `docs/campaigns/2026-09-05-游戏接入生产就绪/plan.md` 的 T17(块 C3 + C4)。PO 2026-09-05 批 plan 后派出。纯文档单,不动代码。

## 1. 背景

上线前要交给持牌方 / 商务的材料(RNG/RTP 证书清单、地域限制、分成率、结算周期、汇率口径)现在**没有任何文件承载**:
`grep -n "EliteHubz\|elitehubz" docs/integrations.md` → 只有第 18 行一条路由表行与第 71 行「EliteHubz 没有退款动词」一句;
`grep -rn -i "RTP\|证书" docs/integrations.md docs/compliance.md | grep -i elite` → 空。对方的书面答复一条都没有
(`ls docs/prd/correspondence/ | grep -i elitehubz` 只有去函),所以这份材料**大半会是「缺」**,但缺要写成缺,不能没有落点。

另外两件顺手的:
- **QAT 清单**:对方说过 QAT 通过才给生产账号,我方至今没有一份自建清单(`ls docs/prd/notes | grep -i qat` → 空);
- **一句过期的根因**:`docs/product-architecture.md:423` 仍写「真钱 `/start` 返 500(根因指向对方未登记我方 Callback URL,已催)」,
  而 2026-09-05 的诊断(`docs/campaigns/2026-09-03-供应商接入面/诊断-2026-09-05-start500-根因.md`)已把根因改为
  「对方在 `/start` 里回调**已登记**的钱包地址验票,本地签的票在那边不存在 → 203 → 对方返 500 空体」。上一战役 L-13 的教训就是这句话让整条线停了九天。

## 2. 范围 + 明确不做

**范围**
1. `docs/integrations.md` 加「EliteHubz · 上线材料」一节(放在现有 EH 行之后、「坑」节之前),固定五张小表,每张的每一行三列「项 / 现状 / 来源」:
   - RNG / RTP 证书:按厂牌列(JILI / Pragmatic Play / Evolution / …,厂牌清单从 `betting_test` 的 `ProviderGame.vendorName` distinct 取,或对方文档 §1.2 的清单),现状一律「**缺,待对方提供**」除非仓库里有;
   - 地域限制:对方文档无此字段 → 「未提供;去函问题待补」;
   - 分成率 / 结算周期 / 负 GGR 处理 / 签核:去函问题 29 四小问,全部「未答」;
   - 汇率口径:P-1(测试 MYR 按 1:1、生产 USD 1:1,待对方书面确认,问题 28b);
   - 币种覆盖:去函 §1.2 那张 `SupportedCurrencies` 实测表原样搬过来,注明「staging 账号视角,生产待问题 1.2 答复」。
   **不写状态**(integrations.md 顶部约定「不写状态」),状态仍只在 `product-architecture.md`。
2. `docs/prd/notes/2026-09-05-elitehubz-qat-checklist.md`:按对方文档 §2.1–2.12 逐动词一行:动词 / 我方期望(引 PRD `docs/prd/2026-09-05-elitehubz-production-readiness.md` 对应小节)/ 实测值(空)/ 差异(空);未实现的动词写「906 + 计数」;对方给了清单再对齐(C4)。
3. `docs/product-architecture.md` §H 那一条勘误:**同一行带「勘误」二字**(纪律 ②ʸ:扫描声明的守卫按行滤「勘误」),旧说法保留在勘误句里,不删。
4. `docs/integrations.md:71` 那句「EliteHubz 没有退款动词」加一句勘误指向 PRD(块 A 会做),**不改原句**。
5. `docs/CHANGELOG.md` 一条。

**明确不做**
- 不发函、不替对方填任何数字;
- 不改 `compliance.md` 的结构(只在它里面加一条指向 integrations.md 新节的链接,如果它有「三方游戏」条目);
- 不动代码、不动 `features.gen.py`。

## 3. 交付物

- `docs/integrations.md`(新节 + 一句勘误)
- `docs/prd/notes/2026-09-05-elitehubz-qat-checklist.md`(新)
- `docs/product-architecture.md`(§H 一句勘误)
- `docs/compliance.md`(可能一行链接)
- `docs/CHANGELOG.md`

## 4. 完成判据

- [ ] `grep -c "缺,待对方提供\|未答\|未提供" docs/integrations.md` ≥ 5(缺要写成缺);
- [ ] `grep -n "未登记 Callback URL\|未登记我方 Callback" docs/product-architecture.md` 命中的每一行都含「勘误」;
- [ ] QAT 清单覆盖对方 §2.1–2.12 全部动词(12 行,含 `/start` 与 `/lobby`);
- [ ] `npm run docs:check` 绿;`npx tsx --test test/docFacts.test.ts test/retiredMechanisms.test.ts test/preLaunchFixes2.test.ts` 绿(新写的文字会被这三道守卫扫,红了按它说的改,**不许删守卫**);
- [ ] CHANGELOG 一条。

## 5. 文件触碰面

`docs/integrations.md` · `docs/prd/notes/2026-09-05-elitehubz-qat-checklist.md`(新)· `docs/product-architecture.md` · `docs/compliance.md` · `docs/CHANGELOG.md`。不碰 `src/` `test/` `prisma/`。

## 6. 规矩摘要

并行会话四条(CLAUDE.md「并行会话」节):只 `git add` 自己的路径,禁 `-A`/`.`;不动别人在途文件、不 `stash`;收尾红了先查是不是自己造成的。
必含两条(协议 §3):① 上面五份 `docs/*.md` **开工前逐份 `git status` 查**(开工时已知 `docs/deployment-config.md` / `docs/features.xlsx` 是别人的在途生成物,不碰),在途的一份都不碰、退回收口单;② **`git commit` 前 `git diff --cached --stat`**。
文档纪律:`integrations.md` 不写状态;数字不手抄可从代码数出来的量(`docFacts`);勘误同行带「勘误」。

## 7. 验收方式

指挥官核实(对着提交,读文件);条款 = 本单第 4 节。不需要浏览器。
