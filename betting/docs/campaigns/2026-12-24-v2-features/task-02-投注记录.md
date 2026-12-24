# T02 · /v2 投注记录(C 档 · T3)

> PRD:`docs/prd/2026-12-24-v2-features.md` §3「投注记录」与规则 6;裁决 D-766。

## 1. 背景

玩家看不到自己的注单,旧站也没有这一页。数据都在:自研 `GameRound`、三方 `ProviderTransaction`(实时)与 `ProviderBetOrder`(隔天回采,cryptogame 带押注内容)、六合彩 `LotteryBet`、小游戏 `MiniGameRound`。`src/lib/supportDataApi.ts` 已有按玩家合并前三种的查询(AI 客服用),但每页最多 10 条、租户停用即拒、没有小游戏、游戏名缺失时会露出内部游戏码。

取证:`sed -n 420,680p src/lib/supportDataApi.ts` → 三源合并、游标、三方每批 200 笔最多 25 批、翻不完交回 `frontier`;`src/lib/detailRetention.ts:14` → 明细留 180 天。

## 2. 范围 + 明确不做

**做:**
1. 把注单合并查询**抽成一个共用读函数**,AI 客服与玩家页都用它。AI 客服接口的返回逐字节不变。小游戏只加给玩家页(客服那边要不要加不在本单)。
2. 只读接口 `GET /api/account/bets`:每页 20 条、游标翻页;筛选 = 类型(全部 / 自研 / 三方 / 六合彩 / 小游戏,命名用玩家看得懂的词)、状态、时间(近 7 天 / 近 30 天 / 近 180 天)。身份只取会话;请求里带 userId / tenantId 一律无效。
3. 页面 `/v2/bets`:游戏名、厂商或分类、注单号(可复制)、投注额、派彩、盈亏、状态、时间;有押注内容的能展开看,没有的显示「—」。页脚写明只保留近 180 天(数字取常量)。
4. 入口「投注记录」接上(写法见 `v2-subpage-pattern.md`「接一个入口:四处」)。

**承重点:**
- 三方扫到上限时可能一页为空而后面还有:玩家必须能继续翻,不许显示成「没有记录」,也不许悄悄少给。
- 金额、状态、派彩口径与 AI 客服同一份;同一局多笔下注 / 部分退款 / 作废 / 冲正照现有折叠规则。
- 游戏名缺失 → 给玩家看得懂的兜底词,不露内部游戏码、供应商内部名、内部 id。
- 押注内容来自外部:只当文本显示,限长。

**不做:** 旧站加页;后台;改回采任务;改 AI 客服接口;schema(缺索引就停下报,附 EXPLAIN)。

## 3. 交付物

代码 + 测试 + `verify/T02/`(`summary.md`、截图)。

### 文档回写

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新文件落点 → `docs/modules.md` | ✅ | `npm run docs:sync` + 手写说明 |
| 新增功能 / 状态 → `docs/product-architecture.md` | ✅ | /v2 一节 |
| 玩家可见口径 → `docs/knowledge-base-player.md` | ✅ | 投注记录在哪、看什么、留多久 |
| `docs/CHANGELOG.md` | ✅ | 一条 |
| 其余各行 | ❌ | 无 schema / 部署 / 后台 / 资金规则变更 |

## 4. 完成判据

**T3**。基线 `# tests` = 10092,失败 0,todo 15。

1. 隔离:同租户另一玩家、别的租户、未登录三种各一条断言,看不到对方任何一条;伪造参数无效。
2. AI 客服接口:夹具上改前改后的完整返回(含各筛选、翻页到底)逐字节相等。
3. 夹具含四类注单、各种状态、超过两页、时间相同的多条;一路翻到底,条数与直接查库相等、无重无漏。
4. 构造三方扫描上限触发的情形:玩家能翻到上限之后的注单。
5. 同一笔注单在玩家页与 AI 客服的金额、派彩、状态一致;与资金明细的注单号对得上。
6. 切筛选 / 快速连切不串;接口失败显示失败态。
7. 证伪 4 份,至少:① 去掉 userId 条件 → 隔离红;② 忽略 `frontier` → 第 4 条红;③ 游标去掉次级序 → 第 3 条红;④ 自选。
8. 重度玩家(夹具 2 万笔三方流水)首页与第 10 页耗时各量 3 次,写进 summary。
9. 实机:375px 与桌面 1440 各一份截图:正常 / 空 / 失败 / 展开;开关关 404;页面报错为空、无横向溢出。
10. `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`,写「基线 + 新增 = 终数」。

## 5. 文件触碰面

- 写:`src/lib/supportDataApi.ts` 与抽出的新模块 · `src/app/api/account/bets/` · `src/app/v2/bets/` · `src/components/v2/pages/bets/` · `src/lib/v2/{entries,comingSoon,api}.ts` · `src/lib/trackPaths.ts` · `test/` · 第 3 节文档 · 本战役 `verify/T02/`
- **不碰**:`prisma/`、后台、账本、回采任务、`src/components/v2/{common,shell}/`(缺公共件 → 停下报)、`.claude/`、`.env*`

## 6. 规矩摘要

- 只在指派的 worktree 里读写;禁 `git add -A`;add + 校验 + commit 写在同一条命令里;提交前 `git diff --cached --stat`。
- 数据库只用 `betting_test`,自建夹具租户、跑完清掉;5432 不通就停下报;不读 `.env` 的值。
- 会话 cookie、令牌原文不许打印(Playwright 报错会带出请求头 → 先接住错误只打印首行)。
- 实机端口 3910–3919;只停自己起的进程。另一张单同时在跑,`entries.ts` / `comingSoon.ts` / `api.ts` / `trackPaths.ts` / 两份入口测试 / 文档只加自己的行,不重排。
- 动手前读 `.claude/rules/change-discipline.md`、`src/lib/CLAUDE.md`、本战役 `v2-subpage-pattern.md`。
- 提交说明末尾两行:`Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>` 与 `Claude-Session: https://claude.ai/code/session_01CbeWX35pBeTp9K4yhixiuW`;别处不写模型名。

## 7. 验收方式

指挥官按协议 §8.3 核验(T3)。
