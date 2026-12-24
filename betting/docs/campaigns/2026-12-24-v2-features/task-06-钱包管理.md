# T06 · /v2 钱包管理(收款地址)(C 档 · T3)

> PRD:`docs/prd/2026-12-24-v2-features.md` §3「钱包管理」与规则 1–4;裁决 D-760(钱包管理 = 收款地址管理)· D-761。

## 1. 背景

/v2 点「钱包管理」弹「暂未开放」。旧站是 `/wallet/addresses`:`src/components/wallet/AddressBookManager.tsx`(433 行,手机与电脑两份版面共用一组 state)+ 数据层 `addressBook.ts` + 出错分类 `addressBookPresentation.ts`,接口 `/api/wallet/addresses`。提款页(T08)要用同一份数据层。

取证:`sed -n 28,140p src/components/wallet/AddressBookManager.tsx` → 加 / 删 / 选错链检测 / 重复定位 / 支付密码清空时机全写在组件里。

## 2. 范围 + 明确不做

**做:** `/v2/addresses`(需登录):列表(链、名字或「自动记入」、地址、冷静期整句或「可提现」、复制、删除)、添加(选链、地址、备注、支付密码)、删除确认(支付密码)、白名单提示、未设支付密码的提示(链到 `/v2/security`)。
- 把组件里的流程抽成不含外观的 hook(放 `src/components/wallet/`),新旧三份版面共用;旧页外观与行为不变。
- 白名单、冷静期、是否强制支付密码由服务端页面取,取法与旧页 `src/app/(member)/wallet/addresses/page.tsx` 同一份。

**承重点:** 冷静期只显示服务端给的整句,不在客户端算。加、删都是动玩家的提现能力:提交期间锁按钮,不自动重试。支付密码只放内存,关弹层即清。

**不做:** 改接口、改地址规则、改白名单 / 冷静期 / 锁定;旧站外观;提款页。

## 3. 交付物

代码 + 测试 + `verify/T06/`(`summary.md`、截图)。

### 文档回写

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新文件落点 → `docs/modules.md` | ✅ | `npm run docs:sync` + 手写说明 |
| 新增功能 / 状态 → `docs/product-architecture.md` | ✅ | /v2 一节 |
| 玩家可见口径 → `docs/knowledge-base-player.md` | ✅ | 钱包管理在哪、能做什么 |
| `docs/CHANGELOG.md` | ✅ | 一条 |
| 其余各行 | ❌ | 无 schema / 部署 / 后台 / 资金规则变更 |

## 4. 完成判据

**T3**。基线 `# tests` 见派单,失败 0,todo 15。

1. 同一玩家,新旧两页的地址、名字、冷静期那句逐条相等;白名单开 / 关、冷静期 0 / 非 0、强制支付密码开 / 关、已设 / 未设支付密码的组合各走一遍。
2. 加、删在库里核结果;/v2 加的地址旧站提款处选得到。
3. 失败路径与旧站同一句、同样的清空时机:地址格式错、选错链、重复(定位到那一条)、绑本站充值地址、支付密码错 / 没填 / 没设、429、断网。
4. 连点添加 / 删除只发一次请求。
5. 别的玩家、别的租户的地址看不到;拿别人的地址编号删除无效。
6. 旧页改前改后 HTML 与行为一致(两种宽度)。
7. 证伪 4 份,至少:① 去掉提交锁 → 红;② 关弹层不清支付密码 → 红;③ 客户端自算冷静期 → 红;④ 自选。
8. 实机:375px 与桌面 1440 各一份截图(正常 / 空 / 失败 / 冷静期中 / 删除确认);页面报错为空、无横向溢出、输入框不小于 16px;开关关 404,未登录 → 登录页再回来。
9. `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`,写「基线 + 新增 = 终数」。

## 5. 文件触碰面

- 写:`src/app/v2/addresses/` · `src/components/v2/pages/addresses/` · `src/components/wallet/{AddressBookManager.tsx,addressBook.ts,addressBookPresentation.ts}` 与抽出的 hook · `src/app/(member)/wallet/addresses/`(只抽取数)· `src/lib/v2/{entries,comingSoon,api}.ts` · `src/lib/trackPaths.ts` · `test/` · 第 3 节文档 · 本战役 `verify/T06/`
- **不碰**:`src/app/api/**`、`prisma/`、`DepositForm.tsx`、`WithdrawForm.tsx`(T07 / T08)、账本、后台、`src/components/v2/{common,shell}/`(缺公共件 → 停下报)、`.claude/`、`.env*`

## 6. 规矩摘要

- 只在指派的 worktree 里读写;禁 `git add -A`;add + 校验 + commit 写在同一条命令里;提交前 `git diff --cached --stat`。
- 数据库只用 `betting_test`,自建夹具租户、跑完清掉;5432 不通就停下报;不读 `.env` 的值。
- 会话 cookie、令牌原文不许打印(Playwright 报错会带出请求头 → 先接住错误只打印首行)。
- 实机端口 3950–3959;只停自己起的进程。另一张单同时在跑,`entries.ts` / `comingSoon.ts` / `api.ts` / `trackPaths.ts` / 两份入口测试 / 文档只加自己的行,不重排。
- 动手前读 `.claude/rules/change-discipline.md`、`src/lib/CLAUDE.md`、本战役 `v2-subpage-pattern.md`。
- 提交说明末尾两行:`Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>` 与 `Claude-Session: https://claude.ai/code/session_01CbeWX35pBeTp9K4yhixiuW`;别处不写模型名。

## 7. 验收方式

指挥官按协议 §8.3 核验(T3)。
