# task-12 · 连带项与文档收口

## 1. 背景

见 task-01 §1。前面十一张单已把功能与守卫做完。**你这一单把「人必须记得去做的那一步」写清楚,
并让文档不再误导下一个人。**

判据(CLAUDE.md「Doc Maintenance」):**如果一个新人读了旧文档会被误导,就必须更新。**

本战役同时**减少**了一步(配 env)和**新增**了一步(后台配),还新增了一条硬依赖
(`CUSTODY_ENC_KEY` 从「托管/邮件/客服/大模型需要」变成「**三方游戏也需要**」)——
漏做的形态一律是**静默失效**。

## 2. 范围 + 明确不做

**范围**:第 3 节列的全部连带项与文档。

**明确不做**
- 不改 `src/**` 的业务逻辑(功能改动都在前面的单里)
- 不手改 `docs/features.xlsx`(它是 `docs/features.gen.py` 的 `ROWS` 生成的)
- 不手写 `docs/data-model.md` / `docs/modules.md` 里的 AUTO 计数块(跑 `npm run docs:sync`)
- **不推远端**(要 PO 点头)

## 3. 交付物

| 文件 | 改什么 |
|---|---|
| `src/lib/deploymentConfig.ts` | 🟠 三家凭据键的**归属档从 `env` 改成 `platform-admin`** —— 改档后它们自动退出 env 键集合,「清单不留废项」那条守卫才会绿。~~**新增总闸 env `PROVIDER_FORCE_OFF` 一项**~~(**已由 task-02 登记**,2026-09-04 指挥官核实 `deploymentConfig.ts:198`;本单不要重复加)。⚠️ **`PP_API_URL` 那一条的 `impact` 文案要重写** —— 它现在写着「不配会回落到内建模拟 RGS」,而 task-03 已经把那个回落杀了,照旧文案读会以为不配是安全的(那一条 2026-08-03 已经因为同样的理由勘误过一次) |
| `.env.example` | 凭据项改成**注释说明「已移到平台后台」**,保留总闸。⚠️ 一行 `KEY: value` 会被人 `cp` 走照着配,**必须自己带退役说明,且严格同行** |
| `docs/handover-deployment.md` | **必须更新**:**(a,来自 task-06)**「漏了会静默失效」那节加一行 —— 平台**自定义角色**要显式授予 `providers.manage`(平台超管自动有;不授予的表现是菜单里没有那一项,零报错);**(b,来自 task-05)** 本单**不**因调度器分流多任何人工步骤(没有新 env / 脚本 / 进程),别硬加;减一步(配 env)、增一步(后台配三家);写明 `CUSTODY_ENC_KEY` 现在是**三方游戏的硬依赖**(未设置时后台存不了密钥)。判据不是「改了部署才更新」,是**任何加了「人必须记得去做的一步」的功能都要更新它** |
| `docs/product-architecture.md` | 状态唯一来源:三方游戏接入面的状态更新 |
| `docs/data-model.md` | 跑 `npm run docs:sync` 重生成 AUTO 块 |
| `docs/flows.md` | **关闭语义**那一段(关闭 = 拒新局 / 放行结清 / 财务对账照跑) |
| `docs/integrations.md` | 上线动作变了(不再配 env,改后台配);接入缝与实撞坑 |
| `docs/operations.md` **第 481 行附近**(来自 task-03) | 现在还在教人配 `PP_SECRET_KEY` 与那个开发兜底值 —— 兜底已删,改成「到平台后台填」 |
| `.env.example` **第 131–138 行**(来自 task-03) | 写着「留空 = 回落模拟 RGS」—— 回落已删,照本表上一行的口径改 |
| `src/lib/deploymentConfig.ts` **PP 三项的 `impact`**(来自 task-03) | 仍写「回落」;改完把 `test/preLaunchFixes2.test.ts` 里 task-03 留的注释处那条「不再提回落」**钉回去**(它现在是放宽状态,等你) |
| 服务状况页说明文案(来自 task-05) | 加一句「灰色『未启用』= 该供应商已被关闭 / 未配置 / 被总闸切断」,与页面上的中性档对应 |
| `docs/features.gen.py` 的 `ROWS` | 新增「游戏供应商接入」这一功能行 |
| `docs/knowledge-base-player.md` | **只在玩家可见口径真的变了时才动**:关闭时玩家看到遮罩卡/整卡消失属于玩家可见状态词,按其顶部写法约定补(不写具体数值) |
| `docs/roadmap.md` | 本战役覆盖到的条目移出;**未覆盖的移交项进任务池**(指挥官收口时会给清单) |
| `docs/CHANGELOG.md` | 追加一条本次迭代 |
| **新守卫(教训 L-04,PO 2026-09-04 拍板并进本单)** | **共享文档的提交完整性检查**:`docs/CHANGELOG.md` / `docs/data-model.md` / `docs/modules.md` 这类多会话共写的文件,**同一文件里别人的 hunk 会被整文件 `git add` 卷走**(2026-09-04 归集线 `cdf7fbf` 卷走了 T01/T02 的两条 CHANGELOG 条目;2026-09-01 `-A` 卷走验收协议是同形第一次)。「只 add 自己的路径」这条纪律管不住同文件内的别人 hunk,所以升级成机器判据:写一条 **pre-commit 检查**(落点参考仓库现有 hook 机制;没有就放 `scripts/` 并在 `handover-deployment.md` 登记怎么装),判据 —— **本次提交里 CHANGELOG 新增段落提到的仓库路径(反引号里形如 `src/…` / `test/…` / `scripts/…` 的),必须全部出现在同一提交的变更文件集合里**;有一条不在就拒,并列出是哪几条、提示「这一段可能是别人的,用 `git add -p` 挑块」。⚠️ 三条实现口径:① **只认 CHANGELOG 里的路径,不扫 data-model/modules 的 AUTO 块**(那两块是生成物,路径按定义全仓都有);② 提到的路径**在仓库里不存在**(比如写的是已删文件)不算违规,只算「不在本次提交」的才算 —— 否则写「删除了 X」的条目永远过不了;③ 逃生口 `SKIP_CHANGELOG_CHECK=1` 要显式写、且在提交说明里留痕(照 `deploy.mjs` 的 `DEPLOY_SKIP_CHECKS` 那个形状)。**写完当场证伪两次**:(a) 暂存一段提到 `src/x.ts` 的 CHANGELOG 但不暂存该文件 → 拒;(b) 同时暂存 → 过 |
| `.claude/rules/change-discipline.md` | **教训 L-01**:恒定量表加一行 ——「把凭据搬走会让以它为判据的闸静默失效」(裁决 D-01 的形状:A 的存在性被 B 当作信号用,搬 A 的人不知道 B 在看它) |

**发布说明**:推远端之前跑
```
npm run release:notes -- --from <目标机器现在跑的提交>
```
生成 `docs/releases/<日期>-<提交>.md`,再把 §2「这次改了什么」用**业务语言**补上。
⚠️ 「要不要动数据库 / 装依赖 / 改环境变量 / 重启常驻进程」四条**由脚本从 git 差异算出来,人不许手写**。
本次**动了 `prisma/schema.prisma`**,所以生成器会吐出「展开 `db` job 日志核对」那一段 ——
核对的判据是那一步输出的**最后一行**:
- `🚀  Your database is now in sync with your Prisma schema. Done in NNNms` = 真干了活
- `The database is already in sync with the Prisma schema.` = 空转
(`prisma db push` **默认一行 SQL 都不打印**,别去找 `CREATE TABLE`,找不到的。)

## 4. 完成判据(= 验收考纲)

- [ ] `npm run docs:check` 绿(AUTO 块与代码一致)
- [ ] `test/handover.test.ts` 绿(每个 npm 脚本被分类 · 常驻进程都在 · 一次性动作进「漏了会静默失效」那节 · 「还没有的运维基建」那节没被删)
- [ ] `test/deployPipeline.test.ts` 四条绿
- [ ] `deploymentConfig.ts` 的「清单不留废项」守卫绿;`PP_API_URL` 的 `impact` 文案已重写
- [ ] `.env.example` 里三家凭据项**带同行的退役说明**,`cp` 走照着配不会配出一个不存在的东西
- [ ] `docs/features.xlsx` 由 `npm run build`(prebuild 钩子)自动重生成,**没有手改**
- [ ] 教训 L-01 已写进 `.claude/rules/change-discipline.md` 的恒定量表
- [ ] **(L-04)** 共享文档提交完整性检查已装;两个方向各证伪一次(拒 / 过),命令与输出贴进回复;
      怎么装写进 `handover-deployment.md`「漏了会静默失效」那节(装不上的表现就是回到靠纪律)
- [ ] 发布说明已生成,§2 已用业务语言补上;**文件路径贴进回复**
- [ ] `npm run typecheck && npm test` 绿;`npm run build` 绿
- [ ] **没有推远端**(等 PO 点头)

⚠️ **写勘误必须在同一行带「勘误」二字**(`PP_API_URL` 那条 impact 的改法):
扫描声明的守卫会先滤掉带这两个字的行,否则「我自己写的勘误里原样引用了那句旧说法」会让断言恒红。
**勘误说明与状态标记要分行** —— 挤在一行的话整行被滤掉,守卫连目标都扫不到。

## 5. 文件触碰面

`src/lib/deploymentConfig.ts` · `.env.example` · `docs/**` · `.claude/rules/change-discipline.md` ·
`docs/releases/`(新)

**本单单独派**,不与任何单并行(它是收口)。

## 6. 规矩摘要

**并行会话**:提交只 `git add` 自己动过的路径,**禁 `git add -A`**;
**在途那条线的七个文件一律不碰**(`src/app/globals.css` · `TopBar.tsx` · `HallBrowser.tsx` ·
`src/components/ui/icons.tsx` · `test/gameHall.test.ts` · `test/playerNav.test.ts` · `tsconfig.json`)。
⚠️ **`.claude/rules/frontend-aurora.md` 也在途**(那条线在改它),**本单不碰它**;
只碰 `change-discipline.md`。
报「推没推」前先 `git fetch`;**合 master / 推远端只等 PO 点头**。

**验收窗口内不提交任何改动**(见 `docs/review-protocol.md`)—— 如果指挥官已开关卡验收会话,
待办排队,窗口关闭统一处理。

**收尾判据红了先查是不是自己造成的**:Stop hook 的文档漂移常来自**别人在途的未提交文件** ——
那种不修也不 `docs:sync`(会把别人在途的文件名写进文档),等对方提交时 prebuild 自愈。

**必读**:CLAUDE.md 的「Doc Maintenance」整表 · `.claude/rules/change-discipline.md`。

## 7. 验收方式

- **自验**:第 4 节逐条
- **第三方验收**:战役收口的关卡验收会话,考纲就是第 4 节
- 本单**无须浏览器实机**
