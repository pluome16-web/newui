# T08 · /v2 提款(C 档 · T3)

> PRD:`docs/prd/2026-12-24-v2-features.md` §3「提款」与规则 1–4,§3 幂等 ①;裁决 D-761 · D-768。

## 1. 背景

/v2 点「提款」弹「暂未开放」。旧站是 `src/components/wallet/WithdrawForm.tsx`(418 行)+ 地址数据层(T06 已抽)+ 服务端提示 `src/app/(member)/wallet/WithdrawCooldownNotice.tsx`,接口 `/api/wallet/withdraw`。

取证:
- `src/app/api/wallet/withdraw/route.ts:87` 幂等钥匙是可选的,`src/lib/withdrawals.ts:379` 只有带了才防重 → **漏传 = 连点两次就是两笔提现**。
- `sed -n 150,215p src/components/wallet/WithdrawForm.tsx` → 钥匙在表单备好时定下,**成功之后才换新的**;428 = 要支付密码。
- 冷静期有两种:改过密码的、新收款地址的。前一种只在旧页的服务端组件里提示,最容易漏。

**前两张单已做好、必须复用的(D-782 · D-783,不许写第二份):**
- 提交锁 `src/components/wallet/submitForm.ts` 的 `createForm().once`。
- 流程的分层照 `src/components/wallet/{depositFlow.ts,useDeposit.ts,depositView.tsx}`:纯流程 + 注入请求函数 / React 壳 / 共用的话;新版请求函数照 `src/components/v2/pages/deposit/depositSend.ts`。
- 就地添加地址:`addressBook.ts` · `addressBookFlow.ts` 的 `createAddressForm`、`addressSaveState`、`addressIssueView`,新版外观与请求照 `src/components/v2/pages/addresses/`。旧页那一处目前只有自动测试覆盖,**本单要实际点一遍**(加成功后自动填进收款地址;连点只发一次)。

## 2. 范围 + 明确不做

**做:** `/v2/withdraw`(需登录,没有设计稿,用二级页的卡片拼):可提余额、金额(25% / 50% / 最大)、手续费与到账预估、规则一行、网络、收款地址(地址簿选 / 手填 / 就地添加)、支付密码、提交、成功说明;右上角「提款记录」进 `/v2/funds` 的提款分类(照 `?type=deposit` 的写法加 `withdraw` 一档,只认这两个固定值)。
- 流程抽成不含外观的 hook,放 `src/components/wallet/`,新旧共用;旧页外观与行为不变。
- 密码重置冷静期的判定抽成一处取数,新旧两页各画各的外观。
- 没开出款网络 → 说明「暂未开放」,不出表单。要求支付密码而没设 → 引到 `/v2/security`。白名单开 → 只能选已绑定地址。

**承重点:**
- **幂等钥匙由共用 hook 生成且必带**:钥匙没备好不许提交;失败、超时、断网后重点仍是同一把;只有成功才换。有测试钉住。
- 提交期间锁住,同一刻连点只发一次;不自动重试。断网时不说「失败」,说「没收到结果,先看提款记录」——钱可能已经冻结。旧页断网时没有提示,只有新版加这句。
- 金额全走分的整数运算;手续费只用 `computeWithdrawalFee`。客户端不自算冷静期与限额。
- 支付密码只在内存,提交成功或离开页面即清。

**不做:** 改手续费 / 限额 / 冷静期 / 风控 / 审批 / 账本 / 接口;旧站外观;停用站点(X1)。

## 3. 交付物

代码 + 测试 + `verify/T08/`(`summary.md`、截图)。

### 文档回写

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新文件落点 → `docs/modules.md` | ✅ | `npm run docs:sync` + 手写说明 |
| 新增功能 / 状态 → `docs/product-architecture.md` | ✅ | /v2 一节 |
| 玩家可见口径 → `docs/knowledge-base-player.md` | ✅ | 新版提款在哪 |
| `docs/CHANGELOG.md` | ✅ | 一条 |
| 其余各行 | ❌ | 无 schema / 部署 / 后台 / 资金规则变更 |

## 4. 完成判据

**T3**。基线 `# tests` 见派单,失败 0,todo 15。

1. 同一玩家同样输入,新旧两页提交出的提款单逐字段相等(金额、手续费、实付、网络、地址、状态、风险标记),账本冻结分录相同,后台列表是同一种单。
2. 手续费与到账预估 = 库里那张单的数;费率组合至少:免费、只有百分比、只有固定、两者都有。
3. **真库并发**:同一把钥匙同时发 5 次 → 一张单、冻结一次;「服务端办成了但响应丢了」再点 → 仍是一张单,页面给出那张单的结果。
4. 每种拒绝原样显示接口的话:余额不足、低于最低、超单笔 / 单日额 / 单日笔数、白名单外、新地址冷静期、重置密码冷静期、支付密码没填 / 错 / 锁定、绑本站充值地址、地址格式错、演示账号、限流。
5. 冷静期、白名单、强制支付密码、没有出款网络:提交前就看得到,与旧页同一句。
6. 提交后余额自动更新;别人的地址、别人的单看不到。
7. 旧页改前改后 HTML 一致(两种宽度),游戏内弹窗那一份也过一遍。
8. 证伪 4 份,至少:① 请求不带钥匙 → 红;② 失败后换新钥匙 → 红;③ 去掉提交锁 → 红;④ 手续费改成前端自算 → 红。
9. 实机:375px 与桌面 1440 各一份截图(正常 / 预估 / 成功 / 各类拒绝 / 未开放 / 未设支付密码 / 冷静期);页面报错为空、无横向溢出、输入框不小于 16px;开关关 404,未登录 → 登录页再回来。
10. `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`,写「基线 + 新增 = 终数」。

## 5. 文件触碰面

- 写:`src/app/v2/withdraw/` · `src/app/v2/funds/page.tsx` 与 `FundsPage.tsx`(只加提款分类直达)· `src/lib/v2/actions.ts`(只在底栏归属需要时) · `src/components/v2/pages/withdraw/` · `src/components/wallet/WithdrawForm.tsx` 与抽出的 hook / 纯层 · `src/app/(member)/wallet/WithdrawCooldownNotice.tsx`(只抽取数)· `src/lib/v2/{entries,comingSoon,api}.ts` · `src/lib/trackPaths.ts` · `test/` · 第 3 节文档 · 本战役 `verify/T08/`
- **不碰**:`src/app/api/**`、`src/lib/{withdrawals,withdrawalAddresses,fundsMath}.ts`、`prisma/`、账本、`DepositForm.tsx`、后台、`src/components/v2/{common,shell}/`(缺公共件 → 停下报)、`.claude/`、`.env*`

## 6. 规矩摘要

- 只在指派的 worktree 里读写;禁 `git add -A`;add + 校验 + commit 写在同一条命令里;提交前 `git diff --cached --stat`。
- 数据库只用 `betting_test`,自建夹具租户、跑完清掉;5432 不通就停下报;不读 `.env` 的值。
- 会话 cookie、令牌原文不许打印(Playwright 报错会带出请求头 → 先接住错误只打印首行)。外部域名请求全部拦掉。
- 实机端口 3970–3979;只停自己起的进程。文档与共用表只加自己的行,不重排。
- 动手前读 `.claude/rules/{change-discipline,money-and-ledger}.md`、`src/lib/CLAUDE.md`、本战役 `v2-subpage-pattern.md`。
- 提交说明末尾两行:`Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>` 与 `Claude-Session: https://claude.ai/code/session_01CbeWX35pBeTp9K4yhixiuW`;别处不写模型名。

## 7. 验收方式

指挥官按协议 §8.3 核验(T3)。
