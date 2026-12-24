# T01 · /v2 二级页框架 + 资金明细 + 盈亏报表(C 档 · T2)

> PRD:`docs/prd/2026-12-24-v2-features.md`。写法说明:`docs/campaigns/2026-12-19-new-ui-v2/v2-page-pattern.md`(必读;其中「缺 → 停下报」的公共件条款,本单获准改公共件)。

## 1. 背景

/v2 首批的个人中心里,「资金明细」「盈亏报表」等入口点了弹「暂未开放」。本批要把 13 项接成真页面,后面 7 张单都按本单立的样子做。所以本单做两件事:立一个二级页框架与入口映射机制;用两张只读页证明它好用。

取证:
- `grep -n "COMING_SOON_NAMES" -r src test` → 映射表唯一一处 `src/lib/v2/comingSoon.ts`;`test/v2Engine.test.ts:33-37` 断言 18 种并与上一战役 `design-diff.md` §4.1 对账。
- `src/app/(member)/wallet/WalletClient.tsx`(旧交易记录,`/api/wallet/history`,分类 `src/lib/ledgerCategorySpec.ts`)· `src/app/(member)/account/StatsCard.tsx`(旧我的数据,`/api/account/stats`,7d / 30d / all)。

## 2. 范围 + 明确不做

**做:**
1. **入口映射**:`src/lib/v2/` 里一张唯一的表,`info/<名称>` → `/v2` 地址 + 是否需登录。公共分派 `actions.ts` 先查它,再查 `comingSoon`。同一名称不许同时在两张表里(守卫)。访客点需登录的入口 → `/v2/login?next=<目标页>`。后续单只加一行、删一个名字。
2. **二级页框架**(`src/components/v2/common/`):手机 = 返回「‹」+ 标题 + 可选右侧链接 + 内容卡,底栏照旧;宽屏 = `V2PcTitle` + 内容卡,放进 `<V2Wide>`。带统一的:加载中 / 空 / 失败(含重试按钮)/ 加载更多 / 筛选条 / 输入框 / 主按钮 / 提示。后续单要靠它写表单,输入框渲染后不小于 16px,文字不小于 12px。外观取自设计稿已有元素(白卡、圆角、青绿主色),写进一份新的 `.w2` 作用域样式。
3. **资金明细** `/v2/funds`:分类筛选、列表、加载更多、编号可复制、提现状态,口径与旧页同一份(格式化与状态文案若写在旧组件里,抽成纯模块两边共用,不抄)。
4. **盈亏报表** `/v2/report`:三段时间、投注 / 盈亏 / 充值三数、走势。口径用接口原值。
5. `comingSoon.ts` 删「资金明细」「盈亏报表」;`test/v2Engine.test.ts` 的对账改成「18 种 = 仍弹的 + 已接入的」,写勘误。
6. 更新写法说明:在本战役目录写 `v2-subpage-pattern.md`(一页),讲框架怎么用、入口怎么加,给后续单看。

**不做:** 其它 11 个入口;「我的 · 数据概览」三列箭头(T09);改接口、改旧页外观或行为;页脚;新依赖。

## 3. 交付物

上述代码 + `test/` 新守卫 + `v2-subpage-pattern.md` + `verify/T01/`(`summary.md`、截图)。

### 文档回写

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新文件落点 → `docs/modules.md` | ✅ | `npm run docs:sync` + 手写说明 |
| 新增功能 / 状态 → `docs/product-architecture.md` | ✅ | /v2 一节补两页 |
| 玩家可见口径 → `docs/knowledge-base-player.md` | ✅ | 两个入口在哪、看什么 |
| `docs/CHANGELOG.md` | ✅ | 一条 |
| 其余各行 | ❌ | 无 schema / 部署 / 后台 / 资金规则变更 |

## 4. 完成判据

**T2**:改运行时逻辑与取数,不碰钱、权限、隔离。基线 `# tests` = 10060,失败 0,todo 15。

1. 两个入口在 375 与 1440 都跳到新页;其余 11 个待接 + 7 个挂起的入口仍弹「暂未开放」。
2. 开关关时两页 404;未登录访问 → 登录页,登录后回到该页。
3. 同一玩家,新旧两页的记录条数、金额、分类、状态逐条相等;报表三段的三个数相等(夹具里要有充值、提现、下注、派彩、返水、奖励各至少一笔,且数据多于一页)。
4. 切分类、加载更多、快速连切不会混进上一个筛选的结果。
5. 接口失败显示失败态并可重试,不显示 0 或空态。
6. 先证明测量工具是对的:新守卫在改之前必红;构造「同名同时在两张表」必红。
7. 证伪 2 份:① 删掉入口表里的一行 → 点名该入口红;② 去掉「旧请求作废」→ 第 4 条红。
8. 实机:375px 与桌面 1440 各一份截图(两页 × 正常 / 空 / 失败),页面报错为空,无横向溢出。
9. `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`,写「基线 + 新增 = 终数」。

## 5. 文件触碰面

- 写:`src/lib/v2/` · `src/components/v2/common/` · `src/components/v2/pages/funds/` · `src/components/v2/pages/report/` · `src/app/v2/funds/` · `src/app/v2/report/` · 从 `src/app/(member)/wallet/WalletClient.tsx` 与 `src/app/(member)/account/StatsCard.tsx` 抽出的纯模块及其引用 · `test/` · 第 3 节的文档 · 本战役目录
- **不碰**:`src/app/api/**`、`prisma/`、后台、账本与发放代码、`.claude/`、`.env*`

## 6. 规矩摘要

- 只在指派的 worktree 里读写;禁 `git add -A`;add + 校验 + commit 写在同一条命令里;提交前 `git diff --cached --stat`。
- 要写的 `docs/*.md` 开工前逐份 `git status` 查,在途的不碰。
- 数据库只用 `betting_test`,自建夹具租户、跑完清掉;5432 不通就停下报;不读 `.env` 的值。
- 实机端口 3900–3909;只停自己起的进程。
- 动手前读 `.claude/rules/change-discipline.md`、`src/lib/CLAUDE.md`。
- 提交说明末尾两行:`Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>` 与 `Claude-Session: https://claude.ai/code/session_01CbeWX35pBeTp9K4yhixiuW`;别处不写模型名。

## 7. 验收方式

指挥官按协议 §8.3 核验(T2)。
