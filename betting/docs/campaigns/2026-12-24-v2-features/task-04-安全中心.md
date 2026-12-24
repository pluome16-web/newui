# T04 · /v2 安全中心(C 档 · T3)

> PRD:`docs/prd/2026-12-24-v2-features.md` §3「安全中心」与规则 1–4;裁决 D-761(规则只留一份实现)。

## 1. 背景

/v2 点「安全中心」弹「暂未开放」。旧站 `src/app/(member)/account/security/SecurityClient.tsx`(968 行)功能齐全,接口全在 `src/app/api/account/`。

取证:`grep -n "/api/" "src/app/(member)/account/security/SecurityClient.tsx"` → `profile` · `password` · `payment-password` · `2fa/{setup,enable,disable,recovery-codes}` · `email` · `sessions` · `sessions/revoke` · `login-events`。

## 2. 范围 + 明确不做

**做:** `/v2/security` 一页(需登录),五块加一份记录,与旧站功能对齐:
1. 改登录密码(改完其它设备下线、本机保留)。
2. 设 / 改支付密码(6 位数字,用登录密码授权)。
3. 两步验证:开启(二维码 + 可复制的密钥 + 动态码 + 登录密码)、一次性展示恢复码、重新生成恢复码、关闭(支持恢复码)。
4. 邮箱:绑定、验证、更换等旧站已有的全部动作;没接邮件时与旧站同一句说明。
5. 登录设备:列表、踢掉一台、退出其它全部;登录记录。

流程、校验、提示语从旧组件抽成不含外观的 hook / 纯模块,两套外观共用;旧页外观与行为不变。敏感操作的提交期间按钮锁住,不自动重试,失败显示接口原话。旧站 `?open=password` 这种进页直开不用做。

**承重点:** 密码、动态码、两步验证密钥、恢复码只放内存,不进地址栏、本地存储、日志、埋点;弹层关掉即清空;二维码本地生成,不请求外部服务。踢掉本机后回到 /v2 登录页。

**不做:** 改接口、改安全规则、改锁定与限流、改旧站外观、加新的安全能力。

## 3. 交付物

代码 + 测试 + `verify/T04/`(`summary.md`、截图;截图里的密钥、二维码、恢复码要打码)。

### 文档回写

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新文件落点 → `docs/modules.md` | ✅ | `npm run docs:sync` + 手写说明 |
| 新增功能 / 状态 → `docs/product-architecture.md` | ✅ | /v2 一节 |
| 玩家可见口径 → `docs/knowledge-base-player.md` | ✅ | 安全中心在哪、能做什么 |
| `docs/CHANGELOG.md` | ✅ | 一条 |
| 其余各行 | ❌ | 无 schema / 部署 / 后台 / 资金规则变更 |

## 4. 完成判据

**T3**。基线 `# tests` 见派单,失败 0,todo 15。

1. 实机把每一项走一遍,并在库里核结果:旧登录密码失效、新的能登;支付密码能在旧站提款处通过;两步验证开启后登录要动态码,恢复码用一次就失效;关闭后不再要;邮箱验证走通(邮件用桩);踢掉的会话立刻失效,本机仍在。
2. 每一项的失败路径:密码错、动态码错、新密码太短、两次不一致、429 锁定、断网 —— 显示的话与旧站相同,已填内容的去留与旧站相同。
3. 连点提交只发一次请求。
4. 别的玩家、别的租户的设备与登录记录看不到,拿别人的会话编号来踢无效。
5. 敏感值不出现在地址栏、localStorage / sessionStorage、控制台、服务端日志(逐处搜夹具里的原文,只打印命中数)。
6. 旧站安全中心改前改后 HTML 与行为一致,每项各走一遍。
7. 证伪 4 份,至少:① 去掉提交锁 → 第 3 条红;② 关弹层不清空 → 红;③ 失败话术换成自写的 → 第 2 条红;④ 自选。
8. 实机:375px 与桌面 1440 各一份截图(总览、每个弹层、失败态);页面报错为空、无横向溢出、输入框不小于 16px;开关关 404,未登录 → 登录页再回来。
9. `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`,写「基线 + 新增 = 终数」。

## 5. 文件触碰面

- 写:`src/app/v2/security/` · `src/components/v2/pages/security/` · `src/app/(member)/account/security/`(只抽流程)· 抽出的 `src/lib/` 或 `src/components/` 纯模块 · `src/lib/v2/{entries,comingSoon,api}.ts` · `src/lib/trackPaths.ts` · `test/` · 第 3 节文档 · 本战役 `verify/T04/`
- **不碰**:`src/app/api/**`、`prisma/`、会话与登录代码、后台、`src/components/v2/{common,shell}/`(缺公共件 → 停下报)、`.claude/`、`.env*`

## 6. 规矩摘要

- 只在指派的 worktree 里读写;禁 `git add -A`;add + 校验 + commit 写在同一条命令里;提交前 `git diff --cached --stat`。
- 数据库只用 `betting_test`,自建夹具租户、跑完清掉;5432 不通就停下报;不读 `.env` 的值。
- 会话 cookie、令牌原文不许打印(Playwright 报错会带出请求头 → 先接住错误只打印首行)。
- 实机端口 3930–3939;只停自己起的进程。另一张单同时在跑,`entries.ts` / `comingSoon.ts` / `api.ts` / `trackPaths.ts` / 两份入口测试 / 文档只加自己的行,不重排。
- 动手前读 `.claude/rules/change-discipline.md`、`src/lib/CLAUDE.md`、本战役 `v2-subpage-pattern.md`。
- 提交说明末尾两行:`Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>` 与 `Claude-Session: https://claude.ai/code/session_01CbeWX35pBeTp9K4yhixiuW`;别处不写模型名。

## 7. 验收方式

指挥官按协议 §8.3 核验(T3)。
