# T10 · 新版玩家前端 /v2 收口:规则文本五处 + 收口文档 + 任务池 + 一处孤儿样式(B 档 · T1)

> PO 2026-12-21 答 §7 Q11「全部按推荐」并经转述确认(D-712),规则文本五处**原文**即 `closing-decisions.md` 第一节第 1 题的写法(含 9A 补句),PO 已过目批准 —— 本单**逐字照搬**,不改措辞。修单 X9–X13 全部合入(D-708–D-720)。派单模式:自动(协议 §8)。开合并请求到 main 是指挥官的事(HS5),本单不开、不推、不合。

## 1. 背景

- /v2 是设计稿转出的手写样式(根类 `.w2`),不走 Aurora。`frontend-aurora.md` 的 `paths:` 没登记 /v2 两个目录 → `test/contextBudget.test.ts:132,139` 两条「反方向」一直红(已知 17 条红里的 2 条)。
- 收口要把「已拍板的事」落进文档,把「首批不做的事」落进任务池,不许留在会话里。

## 2. 范围 + 明确不做

**做:**
1. **规则文本五处**,逐字照 `closing-decisions.md` §一第 1 题「改动 ①–⑤」:
   - ① `.claude/rules/frontend-aurora.md` 头部 `paths:` 在 `"src/components/minigames/**"` 之后加两行(`src/app/v2/**`、`src/components/v2/**`);
   - ② 同文件第 30 行加那一句例外;
   - ③ 同文件「营销小游戏」节之后、「首页」节之前新增「新玩家前端 /v2」一节,**并按 9A 在该节加「根布局继承来的 Google 字体除外」**(原文在第 9 题 A 项);
   - ④⑤ `CLAUDE.md` 第 113、129 行各加 /v2 例外分句,**不加行**(改后 `wc -l CLAUDE.md` 仍 ≤ 200,现 198)。
   - 落笔前先核这五处锚点的行号与原文仍是 `closing-decisions.md` 写的样子;不符就停下来报,不要自己改写。
2. **孤儿样式**(D-717 指挥官定):删 `src/components/v2/pages/home/home.css` 里 `.w2 .awards>.f48{…}` 那一条(X13 删空态句后不命中任何元素),同批把 `test/v2Home.test.ts`「字号下限」逐条清单里对应那一行删掉,并写「勘误(T10 · D-717)」说明为什么删(守卫退休判据 ①:它断的那条规则已不存在)。`.w2 .awards .f46>.f48` 那条**还在用,不动**。
3. **收口文档** `docs/campaigns/2026-12-19-new-ui-v2/closing-summary.md`(新):
   - 2A:D1–D7 按现状确认(以 PC/H5 为准)+ 叫法「链游」统一、优惠筛选仍用租户分类名(依据 D-712);
   - 9A:PRD §6「外部资源一律不引用」指设计稿原件,根布局继承的 Google 字体不在其中;
   - X16 PRD 2A:后台「VIP 礼金」按发放算、玩家「彩金优惠」按进钱包算,两边数可能不同,已知情接受;
   - 2-10 / 2-11:`closing-diff-P1.md` 第 9、17 条以 X9 / X12 合入后现状为准的更正(若 X12 已更正过就只核对);
   - 列出本战役所有已合修单与对应台账号(读 `plan.md` §3 / §5,不手抄数字以外的结论)。
4. **任务池**(`docs/roadmap.md` 任务池那一节,每条一行、带台账号):页脚(3A,等租户真实牌照 / 合作方 / 版权文案)· 近期获奖游戏图(6③A)· 2-2 所列首批未做功能 · 2-9 `.pc-wallet` 撞名护栏挪进 `shell.css` 并补扫描盲区 · 提交检查钩子(10A)· 注册条款正文(5③A)· /v2 登录切页签后关闭可能退到站外(D-719,外壳计步口径)。
5. **交接文档** `docs/handover-deployment.md`(10A):写明提交检查钩子**目前没装**、装上后在 worktree 里会失效、修法(读 `closing-decisions.md` 第 10 题与 T00d 记录)。
6. **其余文档**:`docs/product-architecture.md` /v2 状态改为「首批收口」(功能状态唯一来源);`docs/modules.md` 补 `src/lib/v2/` 子目录(2-11;AUTO 块用 `npm run docs:sync`,不手写计数);`docs/data-model.md` 租户配置里 /v2 开关那一项核对与代码一致;`docs/CHANGELOG.md` 一条。

**不做 / 遇到即停:**
- 规则原文与 `closing-decisions.md` 不一致、或改完 `CLAUDE.md` 超 200 行 → 停下来报。
- 不改任何其它产品代码;不开 PR、不 push、不合并。
- 两条「反方向」改完没转绿 → 停下来报,不许改守卫(②ᵈ)。

## 3. 交付物

规则两文件改动 · `home.css` 一行 + `v2Home` 一行 · `closing-summary.md` · roadmap / handover / product-architecture / modules / data-model / CHANGELOG 回写 · `verify/T10/`(summary + 截图 + 日志)。

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新功能 / 状态 → `docs/product-architecture.md` | ✅ | /v2 首批收口 |
| 新文件落点 → `docs/modules.md` | ✅ | `src/lib/v2/`(2-11) |
| schema / 租户配置 → `docs/data-model.md` | 核对 | 只核 /v2 开关描述与代码一致 |
| 玩家端设计规则 → `.claude/rules/frontend-aurora.md` | ✅ | 本单主体 |
| 运维动作 → `docs/handover-deployment.md` | ✅ | 钩子未装与修法(10A) |
| 计划 → `docs/roadmap.md` | ✅ | 任务池七项 |
| `docs/CHANGELOG.md` | ✅ | 一条 |
| 其余各行 | 不适用 | 无 schema / 流程 / 部署变更 |

## 4. 完成判据

**档位 B · T1**(规则文本至少 B 档,原文已由 PO 过目 D-712;产品代码只删一条无用样式)。**基线 `# tests` 见环境块**,已知红 17 条;**改完应为 15 条**(两条「反方向」转绿),收尾 `not ok` 去编号逐条贴,须与已知 15 条 `# TODO PO 2026-09-24` 相同。

先证明测量工具是对的,两个方向都要断:改规则前先跑一次 `test/contextBudget.test.ts`,两条「反方向」红且点名 /v2 两目录;改后转绿;再证伪 **F1**:删掉 `paths:` 里 `src/components/v2/**` 那一行 → 只红 `:139` 那条并点名 `src/components/v2`(字节级备份 → 拆 → 跑 → 恢复 → `cmp`;备份文件名以 `.log` 结尾,恢复命令里不许出现 `git`)。

实机:删样式后起 `betting_test` 实例(端口 3850–3859),打开 `/v2` 首页(有获奖数据与无获奖数据各一次),**375px 与桌面 1440px 各一份**截图,获奖卡游戏名单行省略照旧、无获奖时无空洞;页面报错为空。夹具跑完清掉。

收尾:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,末行 `EXIT=`;`wc -l CLAUDE.md` 贴数。

## 5. 文件触碰面

- 写:`.claude/rules/frontend-aurora.md` · `CLAUDE.md`(只改第 113、129 两行)· `src/components/v2/pages/home/home.css`(只删一条)· `test/v2Home.test.ts`(只删字号下限清单里一行 + 勘误)· `docs/{product-architecture.md,modules.md,data-model.md,roadmap.md,handover-deployment.md,CHANGELOG.md}` · `docs/campaigns/2026-12-19-new-ui-v2/{closing-summary.md,closing-diff-P1.md}` · `docs/campaigns/2026-12-19-new-ui-v2/verify/T10/`
- 只读:全仓(`closing-decisions.md` 与 `plan.md` 只读)
- **不碰**:其它 `src/**` · `prisma/` · `.claude/` 下其它文件 · `.env*` · 其它 PRD
- 在途并行:X16(「我的」两列,端口 3840–3849)· X17 第二段未派 —— 文件不重叠(X16 不碰 `home.css` / `v2Home`)。

## 6. 规矩摘要

- 数据库:实机只用 `betting_test`,夹具带本单前缀、跑完清;**5432 不通就停下报,不许启动或停止任何 Postgres 簇。** 不读 `.env` 的值。
- 只 `git add` 第 5 节列的文件;add + 校验 + commit 写在同一条命令里。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份(②⁵);判绿只认退出码(①″)。

## 7. 验收方式

指挥官按协议 §8.3 核验(T1):逐字比对规则五处与 `closing-decisions.md` · 读 diff · 复证一份证伪 · 合并树全量重跑(已知红应降为 15)· 看截图。之后指挥官开合并请求到 main(不合,HS5),PO 新开干净会话验收。
