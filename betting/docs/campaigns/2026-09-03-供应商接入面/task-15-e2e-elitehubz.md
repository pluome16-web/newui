# task-15 · `e2e-elitehubz`:让那家的钱第一次真的跑起来

> **战役收口后派生的单任务**(尾巴 W-9,PO 2026-09-04 选 A)。
> 「游戏供应商接入面」战役已于 `cdfdb22` 收口,本单**不重开战役** —— 它是一张独立执行单,
> 做完直接报 PO,不再走战役循环。

## 1. 背景

EliteHubz 是平台接的第三家游戏供应商,平台目录里有它 **2341 款**游戏,租户 test1 已经对真玩家
**上架了 222 款**。而它的无缝钱包(玩家下注 / 派彩走的那条路)**至今没有任何运行时回归脚本** ——
只有源码守卫和单测,**行为一次没跑过**。

盘点原文(`docs/inventory/audit-2026-09-03-三方游戏.md` #14,🟠 覆盖为零 C-13):
> **EliteHubz 钱包零行为测试**:没有 `e2e-elitehubz`,PRD §8 承诺的 E2E(下注→派彩→余额 / 同笔重投)不存在。
> 2341 款游戏的资金路径只有源码守卫,行为一次没跑过。

取证:`ls scripts/ | grep -ci elitehubz` → **0**。

它是三家里**唯一**没跑过钱的:cryptogame 有 `e2e-cryptogame.ts`(HTTP 层)+ `e2e-cryptogame-settlement.ts`,
PP 有 mock RGS 那条链。**本单把这一课补上。**

## 2. 范围 + 明确不做

**范围**
- 新建 `scripts/e2e-elitehubz.ts`:**HTTP 层**打真实回调路由 `/api/integrations/elitehubz/wallet/[action]`
- 进回归聚合器 `scripts/test-rewards.mjs`(HTTP 层那一组)
- `test/regressionCoverage.test.ts` 加一条:**每个 `*_PROVIDER` 至少一份 E2E 打到它的钱包路由**
  (盘点 3.5 对 #14 的原始处置建议;动态枚举,不许写死三家)

**明确不做**
- **不实现任何被拒的动词**:`REJECTED_ACTIONS = ['refund','refreshtoken','promowin','wallet','reopenround']`
  (`route.ts:32`)仍然拒。补退款能力是盘点 #1,另行排期,**不在本单**
- 不改 `src/**` 的业务逻辑 —— **E2E 红了先报,不许改产品代码来迁就测试**
- 不碰真实 staging 对方接口(本机无 EliteHubz 凭据);本单只验**我方回调面**
- 不做浏览器实机(本单无渲染层产出)

## 3. 交付物与要覆盖的场景

**照抄的样板**:`scripts/e2e-cryptogame.ts`(同形 HTTP 层 E2E)· `scripts/providerIntegrationFixture.ts`
(task-10 建的:供应商行快照 / 原样复原 / 经写入口写配置 / `--fault=` 故障注入)· `scripts/e2eFixture.ts` 的
`fixtureTenant`(整个租户自建、跑完删掉)。**凭据经写入口写库,不许设 env**(task-10 已把这条路封死)。

签名口径在 `src/integrations/elitehubz/spec.ts`:`ehSortedQuery` · `ehSign` · `EH_TS_WINDOW_MS = 120_000`。

**必须覆盖的场景(每条独立断言,不合并)**:

| # | 场景 | 断言 |
|---|---|---|
| 1 | 五动词正常链路 `auth → balance → deduct → win → complete`(`route.ts:111-115`) | 逐个 200 + 业务码 0;余额账实相符;账本借贷相抵 |
| 2 | **同笔重投**(deduct 与 win 各重放一次) | 返回**首次结果**,账本**零新增分录**(`wallet.ts:180/280/365` 的 `findOwnTx` 幂等锚) |
| 3 | **他人 txRef 撞号** | **拒**,不是当成功 —— `(provider, txRef)` 是跨玩家唯一约束,无条件把 P2002 当成功 = 玩家免费下注且账目全对(`wallet.ts:254/344`) |
| 4 | **单笔上限**(`overBetLimit`,`wallet.ts:188`) | 超限被拒;**且校验在幂等短路之后** —— 调低上限后,已受理的注重投仍返回首次结果 |
| 5 | **平台停用该款游戏后,派彩仍到账** | 盘点 #3 的口径:钱是玩家赢的,派彩不因停用被拒 |
| 6 | **供应商开关关闭后**:新会话认证与下注被拒、**派彩/结算完成仍成功入账** | 本战役 T04 的关闭语义,首次由 EH 这条路径验 |
| 7 | 验签失败 / 时戳超窗(±120s)/ 未配置 | 各自被拒,返回对方码表里的业务码,**不是 500** |
| 8 | **未实现动词**(取 `REJECTED_ACTIONS` 里任一) | 906 拒,且**经 `recordUnsupported` 落计数**(T09 装的记录点) |

## 4. 完成判据

- [ ] 8 个场景**逐条独立断言**,每条带自己的标识;不许 `some` 合并
- [ ] 场景 2/3 必须断言 **`JournalEntry` 零新增**,只断言「返回值对」不够
- [ ] 全程只在 `betting_test`(`DATABASE_URL='postgresql://betting@127.0.0.1:5601/betting_test?schema=public'`),
      **一次都不许碰 `betting`**;脚本开头断言连接串含 `betting_test`(照 `e2e-solvency.ts:26`)
- [ ] **夹具收尾挂在「跑完」上,不是「跑绿」上,异常出口也收**;证伪一次:中途插异常 → 残留为 0
- [ ] **前置断言**:先断言夹具真的能产出所需区分度(EH 目录里有可用游戏、租户已上架、凭据写进去了),
      再跑主断言 —— fail-open 的设计会把「数据没有」和「判定通过」变成同一个观察结果
- [ ] 已进聚合器;`test/regressionCoverage.test.ts` 两个方向都绿
- [ ] 新守卫「每个 `*_PROVIDER` 至少一份 E2E 打到它的钱包路由」**动态枚举 + 逐家断言 + 前置断言**;
      **证伪**:把 EH 那条从聚合器摘掉 → 必须红并点名 elitehubz
- [ ] `npm run typecheck && npm test` 退出码 0,且看 **`# tests` 总数只涨不掉**
- [ ] `docs/CHANGELOG.md` 追加一段(**写最上方、独立成段**);提交前跑 `npm run check:changelog`(T12 新装)

## 5. 文件触碰面

`scripts/e2e-elitehubz.ts`(新)· `scripts/test-rewards.mjs` · `test/regressionCoverage.test.ts` ·
`docs/CHANGELOG.md`(共享,独立成段)

## 6. 规矩摘要

**并行会话**:提交只 `git add` 自己动过的路径,**禁 `git add -A` / `git add .`**。
**在途不许碰**:`src/app/globals.css` · `src/components/aurora/TopBar.tsx` · `src/components/games/HallBrowser.tsx` ·
`src/components/ui/icons.tsx` · `test/gameHall.test.ts` · `test/playerNav.test.ts` · `tsconfig.json` ·
`.claude/rules/frontend-aurora.md` · `docs/design-system.md`(玩家端搜索线)· `docs/campaigns/2026-09-04-资金补验/`。
报「推没推」前先 `git fetch`;**合 master / 推远端只等 PO 点头**(PO 2026-09-04 明确:先别推远端)。

**必读 rule**
- `.claude/rules/money-and-ledger.md` —— 幂等表态 · 撞号先查归属 · 派彩不因停用被拒 · 拒绝性检查必须在幂等短路之后
- `.claude/rules/multi-tenant-isolation.md` —— 三方回调必须断言 `user.tenantId === token.tenantId`
- `.claude/rules/change-discipline.md` —— 夹具卫生 · 前置断言 · 证伪纪律

**证伪纪律(本战役栽过四次,照这条走)**
- 备份用 `cp`,**恢复那条命令里不许出现 `git`**;每次证伪各 `cp` 一份新的,用完即弃
- **破坏之后先 `grep -c` 确认它真的落到文件上了,再跑测试** —— 否则「没红」可能是破坏没做成
- 多步脚本里任何一步失败都必须阻断后续(python / git 拆成独立命令)

**绝不**:重置或对 `betting`(生产库)做任何写操作;把密钥写进代码或提交。

## 7. 验收方式

- **自验**:第 4 节逐条,结果与证伪输出贴进回复
- **谁验**:PO(战役已收口,不再走战役循环);需要第三方时按 `docs/review-protocol.md` 另开验收会话
- 本单**无须浏览器实机**
