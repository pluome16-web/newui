# X2 · /v2 入口补齐(C 档 · T2)

> 裁决 D-772 · PRD `docs/prd/2026-12-24-v2-features.md` 第 7 行(「实际盈亏」改去 `/v2/report`)。

## 1. 背景

功能接好了,但登录后有几处找不到入口:「联系客服」只有登录页有;宽屏没有「消息」「公告」。「我的」里「实际盈亏」的箭头仍跳旧站 `/account`,新版已有盈亏报表。

取证:
- `grep -rn "info/联系客服\|info/消息\|info/公告" src/components/v2 --include=*.tsx` → 登录页、手机首页之外没有。
- `src/components/v2/shell/PcFrame.tsx:20-26` 宽屏侧栏「个人中心」菜单;`src/components/v2/pages/me/MePage.tsx:186-192` 手机「我的」更多列表。
- `src/components/v2/pages/me/meLegacyLinks.ts:16` 盈亏箭头。

## 2. 范围 + 明确不做

**做:**
- 手机「我的」更多列表加「联系客服」「消息」「公告」三行;宽屏侧栏「个人中心」菜单加同样三行。样式用现有的行,图标用现有素材里意思最近的,不新增图。新增行排在现有各行之后,现有行的顺序、位置、文字不动。
- 宽屏「消息」行带未读数,与手机首页同一份数;0 不画。
- 「实际盈亏」箭头改去 `/v2/report`,站内跳转。另两列(返水返佣、彩金优惠)不动。

**不做:** 其他版式、「暂未开放」的入口、充值 / 提款 / 钱包管理相关文件、手机首页。

## 3. 交付物

代码 + 测试 + `verify/X2/`(`summary.md`、截图)。

### 文档回写

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新增功能 / 状态 → `docs/product-architecture.md` | ✅ | /v2 一节一句 |
| 玩家可见口径 → `docs/knowledge-base-player.md` | ✅ | 新版在哪找客服、消息、公告 |
| `docs/CHANGELOG.md` | ✅ | 一条 |
| 其余各行 | ❌ | 无新文件 / schema / 部署 / 资金规则变更 |

## 4. 完成判据

**T2**。基线 `# tests` 见派单,失败 0,todo 15。

1. 两种宽度、已登录与访客各点一遍三个入口:联系客服就地打开面板(没接客服 → 说明);消息、公告进对应页签;访客点消息 / 公告 → 登录 → 回到那一页。
2. 宽屏未读数 = 手机首页的数;标为已读后变少;访客不画。
3. 盈亏箭头进 `/v2/report`,不再整页跳旧站;另两列地址不变。
4. 旧站文件一个不改(`git diff --stat` 为证);设计稿比对类守卫要登记的差异逐条登记,不放宽判定。
5. 新断言两个方向都要断(现在绿、拆掉必红)。证伪 2 份:① 去掉宽屏「联系客服」→ 红;② 盈亏箭头指回旧站 → 红。
6. 实机:375px 与桌面 1440 各一份截图(「我的」、宽屏侧栏);侧栏在 1440×900 下不溢出、不盖住别的内容;页面报错为空、无横向溢出。
7. `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`,写「基线 + 新增 = 终数」。

## 5. 文件触碰面

- 写:`src/components/v2/shell/PcFrame.tsx` · `src/components/v2/pages/me/{MePage.tsx,meLegacyLinks.ts}` 与对应 css · `src/app/v2/layout.tsx`(只为把未读数给到外壳)· `test/` · 第 3 节文档 · 本战役 `verify/X2/`
- **不碰**:`src/components/wallet/`、`src/lib/v2/{entries,actions,api}.ts`、`src/components/v2/common/`、旧站、`prisma/`、`.claude/`、`.env*`(要动 → 停下报)

## 6. 规矩摘要

- 只在指派的 worktree 里读写;禁 `git add -A`;add + 校验 + commit 写在同一条命令里;提交前 `git diff --cached --stat`。
- 数据库只用 `betting_test`,自建夹具租户、跑完清掉;5432 不通就停下报;不读 `.env` 的值。
- 会话 cookie、令牌原文不许打印(Playwright 报错会带出请求头 → 先接住错误只打印首行)。外部域名请求全部拦掉。
- 实机端口 3990–3999;只停自己起的进程。文档与共用表只加自己的行,不重排。
- 动手前读 `.claude/rules/{change-discipline,money-and-ledger}.md`、`src/lib/CLAUDE.md`、本战役 `v2-subpage-pattern.md`。
- 提交说明末尾两行:`Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>` 与 `Claude-Session: https://claude.ai/code/session_01CbeWX35pBeTp9K4yhixiuW`;别处不写模型名。

## 7. 验收方式

指挥官按协议 §8.3 核验(T2)。
