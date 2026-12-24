# T03 · /v2 消息 · 公告 · 联系客服 · 忘记密码(C 档 · T3)

> PRD:`docs/prd/2026-12-24-v2-features.md` §3 对应四行与规则 1–4;裁决 D-767。

## 1. 背景

四个入口点了弹「暂未开放」。旧站都有:站内信 `src/app/(member)/notifications`、公告 `/api/announcements`(要登录)、客服挂件 `src/components/aurora/SupportWidget.tsx`(/v2 裸布局没挂)、找回密码 `src/app/forgot-password` 与 `src/app/reset-password`。重设密码的邮件链接写死旧站地址(`src/lib/passwordReset.ts:112`)。

## 2. 范围 + 明确不做

**做:**
1. `/v2/messages`:消息、公告两个页签(需登录);消息可「标为已读」(单条与全部),未读数随之变,口径同旧站。公告没有已读。入口「消息」「公告」各落到自己的页签。正文按旧站同样的方式渲染,不引入新的 HTML 渲染口。
2. 联系客服:/v2 挂上同一个客服挂件,点入口就地打开。参数取法与旧布局同一份。挂件自带的悬浮球不许盖住底栏「我的」与宽屏现有按钮。租户没接客服 → 弹「本站暂未接入在线客服」。访客可用;登录、退出、换账号后身份跟着变,口径同旧站。
3. `/v2/forgot-password` 与 `/v2/reset-password`:旧站同一流程、同一接口、同一句话(含冷静期提示、没接邮件时的表现)。把旧组件里的流程抽成不含外观的 hook 两边共用;旧页行为不变。重设成功 → `/v2/login`。
4. 邮件链接:从 /v2 发起的指向 `/v2/reset-password`。请求里只带一个来源标记,服务端只认固定两档,认不出 = 旧站;且本租户开着新版才生效。**不接受任何外部传入的地址**。
5. 四个入口接上(写法见 `v2-subpage-pattern.md`「接一个入口:四处」)。

**承重点:** 找回密码的回答与耗时仍不泄露账号是否存在;令牌不进日志、不进第三方请求(重设页的 Referer 口径与旧页一致);演示账号、限流、撤会话全沿用现有服务端。

**不做:** 改重置规则、令牌、限流;改旧站外观;首页公告条;AI 客服功能本身。

## 3. 交付物

代码 + 测试 + `verify/T03/`(`summary.md`、截图)。

### 文档回写

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新文件落点 → `docs/modules.md` | ✅ | `npm run docs:sync` + 手写说明 |
| 新增功能 / 状态 → `docs/product-architecture.md` | ✅ | /v2 一节 |
| 玩家可见口径 → `docs/knowledge-base-player.md` | ✅ | 消息、公告、客服、找回密码的入口 |
| `docs/CHANGELOG.md` | ✅ | 一条 |
| 其余各行 | ❌ | 无 schema / 部署 / 后台 / 资金规则变更 |

## 4. 完成判据

**T3**。基线 `# tests` = 10092,失败 0,todo 15。

1. 消息、公告与旧页逐条相等;标为已读后未读数与库里一致;别的玩家、别的租户的消息看不到。
2. 联系客服:接了客服的租户点了真的打开(拦下外部脚本用桩代替,断言收到的参数与旧站相同);没接的弹说明;375 与 1440 悬浮球不遮挡。
3. 找回密码:邮箱路径从申请到用新密码登录走通(邮件用桩接住);旧密码失效、旧会话失效;其余找回方式照旧站各走一遍。
4. 链接:/v2 发起 → `/v2/…`;旧站发起 → 旧地址;来源传外部地址、乱值、开关关 → 都是旧地址。令牌原文不出现在日志与留档。
5. 不存在的邮箱与存在的邮箱回答逐字节相同。
6. 旧站两页改前改后 HTML 与行为一致。
7. 证伪 4 份,至少:① 来源直接拼进链接 → 第 4 条红;② 去掉开关判断 → 红;③ 不存在的邮箱换一句话 → 第 5 条红;④ 自选。
8. 实机:375px 与桌面 1440 各一份截图:各页正常 / 空 / 失败;开关关 404;页面报错为空、无横向溢出、输入框不小于 16px。
9. `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`,写「基线 + 新增 = 终数」。

## 5. 文件触碰面

- 写:`src/app/v2/{messages,forgot-password,reset-password}/` · `src/app/v2/layout.tsx` · `src/components/v2/pages/` 对应目录 · `src/components/v2/{common,shell}/`(只为客服)· `src/app/{forgot-password,reset-password}/` 与旧消息页(只抽流程)· `src/app/api/auth/` 找回密码那条 · `src/lib/passwordReset.ts` · `src/lib/v2/{entries,comingSoon,api}.ts` · `src/lib/trackPaths.ts` · `test/` · 第 3 节文档 · 本战役 `verify/T03/`
- **不碰**:`prisma/`、后台、账本、会话与登录规则、`src/lib/supportDataApi.ts`(T02 在改)、`.claude/`、`.env*`

## 6. 规矩摘要

- 只在指派的 worktree 里读写;禁 `git add -A`;add + 校验 + commit 写在同一条命令里;提交前 `git diff --cached --stat`。
- 数据库只用 `betting_test`,自建夹具租户、跑完清掉;5432 不通就停下报;不读 `.env` 的值。
- 会话 cookie、令牌原文不许打印(Playwright 报错会带出请求头 → 先接住错误只打印首行)。
- 实机端口 3920–3929;只停自己起的进程。另一张单同时在跑,`entries.ts` / `comingSoon.ts` / `api.ts` / `trackPaths.ts` / 两份入口测试 / 文档只加自己的行,不重排。
- 动手前读 `.claude/rules/change-discipline.md`、`src/lib/CLAUDE.md`、本战役 `v2-subpage-pattern.md`。
- 提交说明末尾两行:`Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>` 与 `Claude-Session: https://claude.ai/code/session_01CbeWX35pBeTp9K4yhixiuW`;别处不写模型名。

## 7. 验收方式

指挥官按协议 §8.3 核验(T3)。
