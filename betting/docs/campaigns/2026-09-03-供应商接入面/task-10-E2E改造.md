# task-10 · E2E:三个脚本换源 + 新增关闭语义与自愈导入用例

## 1. 背景

见 task-01 §1。凭据搬进后台之后,三个既有 E2E 脚本会失效 —— 它们**靠设环境变量把请求
指向本地模拟服务器**,而配置层已经不读 env 了。

**PO 已拍板(决定 #13):禁止为了修红给配置层加 env 回退** —— 那正好把双源带回来,
而且没人会发现。三个脚本**改成写 `ProviderIntegration` 行**。

同一批还要把 task-03 杀掉的开发兜底密钥补上:`DEV_FALLBACK_SECRET = 'mock-pp-secret-key'`
已被删除(裁决 D-05,PO 拍板),本地与 E2E 现在必须显式写一个密钥进库那一行。

## 2. 范围 + 明确不做

**范围**
- 改 `scripts/e2e-cryptogame.ts` · `scripts/e2e-cryptogame-settlement.ts` · `scripts/e2e-nonce-replay.ts`
- 新增关闭语义 E2E + 自愈导入 E2E + 未配置不回落模拟器 E2E
- `test/regressionCoverage.test.ts` 登记新脚本
- **(2026-09-04 追加,来自 task-03 的数同类清单)** 这批脚本**现在跑就会报「凭据未配置」**,因为它们在
  `cgConfigured()` 之前没有 `await ensureProviderIntegration('cryptogame')`(裁决 D-07):
  `scripts/cg-verify-rounds.ts` · `cryptogame-contract-probe.ts` · `cg-repush-probe.ts` · `cg-security-probe.ts` ·
  `cg-inbound-probe.ts` · `cg-raw-probe.ts` · `cg-mint-tokens.ts` · `cg-launch-probe.ts` · `scripts/test-rewards.mjs:204`。
  各加一行 `await ensure…`;报错文案里「见 .env 的 CRYPTOGAME_*」改成指向平台后台。**逐个跑一遍确认不再报未配置**

**明确不做**
- **绝不**给配置层加 env 回退 · **绝不**恢复 `DEV_FALLBACK_SECRET`
- 不改三家的签名算法 · 不改钱包业务逻辑

## 3. 交付物

**改造三个脚本**:把「设 env」那几行改成「写 `ProviderIntegration` 那一行」
(经 task-02 的写入口,不要裸 `prisma.providerIntegration.create`)。

**新增的 E2E 场景**(PRD §8;可以合并成一个脚本,也可以拆,但每条断言要独立可判):

| 场景 | 断言 |
|---|---|
| 关闭 · 新注被拒 | 同一时刻的下注回调被拒,返回**对方码表里的业务码**,不是 500 |
| 关闭 · **在飞的钱** | 已开局的**派彩 / 结算完成 / 冲正**回调**仍然成功入账**,账本借贷相抵 |
| 关闭 · **结清侧仍跑** | 日对账单、月度应付、逐笔对账、**孤儿扣款自愈**在关闭状态下**照常跑** |
| 🔴 **未配置不回落模拟器** | 清空 PP 配置 → 启动**报错**,而**不是**打到 `/api/mock-pp`;**`JournalEntry` 零新增** |
| 自愈导入 | 空库 + 有 env → 首次读取后行被创建、`configSource='env-migrated'`、行为与迁移前一致;**第二次读取不再碰 env** |
| 配置改动生效 | 改配置后 **5 秒内**新值生效 |

**夹具纪律**(本项目实撞过,别复发):
- **在共享夹具里造数据的脚本,清理要写在结束时,不是只写在开头** ——
  「跑得起来」与「不给别人挖坑」是两件事。收尾要挂在**「跑完」**上而不是「跑绿」上,
  **异常出口也要收**(挂在绿上的话,一次失败就把夹具永久留下,下一轮的红出现在别人身上)
- 优先用 `scripts/e2eFixture.ts` 的 `fixtureTenant`(整个租户自建、跑完删掉)
- **凡是断言「恰好 N 行」的用例,人群必须由本用例自己圈定**,不能是「整个租户里符合条件的」
- **前置断言**:先断言夹具真的能产出所需的区分度,再跑主断言
  (fail-open 的设计尤其危险:它把「数据没有」和「判定通过」变成同一个观察结果)

## 4. 完成判据(= 验收考纲)

- [ ] 三个脚本里**不再设任何凭据类 env**;`grep` 确认
- [ ] 配置层里**零 env 回退**、`DEV_FALLBACK_SECRET` 没有回来(守卫由 task-11 钉,本单不许自己放宽)
- [ ] 六个场景**逐条独立断言**,不合并
- [ ] 「未配置不回落模拟器」那条必须断言 **`JournalEntry` 零新增** ——
      只断言「报错了」是不够的,模拟器也可能报错
- [ ] 新脚本已进 `test/regressionCoverage.test.ts`(**写了不跑等于没写**);
      两个方向都绿(每个 `scripts/e2e-*.ts` 被聚合器引用 · 聚合器引用的路径都真实存在)
- [ ] 收尾挂在「跑完」上,**异常出口也收**;证伪一次:中途插异常,确认残留为 0
- [ ] **(追加)** 上列 9 个脚本逐个加了 `ensure`、报错文案不再指 `.env`;`grep -rn "\.env 的 CRYPTOGAME\|见 \.env" scripts/` 零命中
- [ ] 全部 E2E 只在 `betting_test` 跑,**一次都没碰 `betting`**
- [ ] `npm run typecheck && npm test` 绿;看 **`# tests` 总数**不只看 `# fail`
      (总数掉了 = 有测试文件在 import 阶段就中止,覆盖为零而汇总看不出来)

## 5. 文件触碰面

`scripts/e2e-cryptogame.ts` · `scripts/e2e-cryptogame-settlement.ts` · `scripts/e2e-nonce-replay.ts` ·
`scripts/e2e-*`(新)· `test/regressionCoverage.test.ts`

**可与本单并行**:task-11(`test/**`,与 `scripts/**` 不相交;但两单都会碰
`test/regressionCoverage.test.ts` —— **本单负责那个文件,task-11 不碰它**)。

## 6. 规矩摘要

**并行会话**:提交只 `git add` 自己动过的路径,**禁 `git add -A`**;
**在途那条线的七个文件一律不碰**(`src/app/globals.css` · `TopBar.tsx` · `HallBrowser.tsx` ·
`src/components/ui/icons.tsx` · `test/gameHall.test.ts` · `test/playerNav.test.ts` · `tsconfig.json`)。
报「推没推」前先 `git fetch`;**合 master / 推远端要 PO 点头**。

**本单涉及的敏感目录 rule(动手前读)**
- `.claude/rules/money-and-ledger.md` · `.claude/rules/change-discipline.md`
- **绝不**重置或对 `betting`(生产库)跑破坏性迁移;E2E/测试只能在 `betting_test`

**证伪纪律**:备份用 `cp`,恢复那条命令里**不许出现 `git`**;每次证伪各备份一份新的;
**构建与证伪串行**。

## 7. 验收方式

- **自验**:第 4 节逐条;跑一次全量聚合器并贴出 `# tests` / `# fail` 两个数
- **第三方验收**:战役收口的关卡验收会话,考纲就是第 4 节
- 本单**无须浏览器实机**
