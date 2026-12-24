# T07 · /v2 充值(C 档 · T3)

> PRD:`docs/prd/2026-12-24-v2-features.md` §3「充值」与规则 1、2、4、5,§3 幂等 ②;裁决 D-761 · D-763 · D-767 · D-773 · D-776 · D-782。

## 1. 背景

/v2 点「充值」(底栏、首页、顶栏、钱包)现在只有提示,没有页面。旧站是 `src/components/wallet/DepositForm.tsx`(892 行,手机 / 电脑两份版面共用一组 state),接口 `/api/wallet/deposit`(GET 通道 · POST 取地址 / 法币建单 / 重试)、`/api/wallet/deposit/rescan`、`/api/wallet/deposits`。

取证:
- `sed -n 60,330p src/components/wallet/DepositForm.tsx` → 取通道、取地址、建单、重试、恢复在途单、5 秒轮询全写在组件里。
- 取地址没有作废旧请求:连着点两条链,先点的后回来会盖掉后点的 → 选中的是 A、显示的是 B 的地址。
- `src/lib/deposits.ts:361` 付完跳回地址写死 `/wallet/deposit`。
- 设计稿:`git show 7e8edf1:betting/docs/campaigns/2026-12-19-new-ui-v2/design-source/pc-h5.html`,画面 `#/deposit`、`#/wallet-deposit`(电脑是弹窗)。

## 2. 范围 + 明确不做

**做:** `/v2/deposit`(需登录),版式照设计稿:充值方式(图标 + 名字,选中为绿底)→「扫码或使用以下地址完成存款」二维码 + 最低额 → 地址条带复制 → 注意事项;右上角「充值记录」进 `/v2/funds` 的充值分类。手机、桌面都做成页面(桌面用二级页框架,卡片内版式照设计稿弹窗)。
- 充值方式 = 接口真实下发的链 + 法币通道,合在一排,一个都不自造;图标按链 / 通道对应,认不出用通用图标。通道都没有 → 说明 + 联系客服。
- 链上:旧页给玩家的信息一条不少 —— 最低额、确认数、只认哪几个币(按 `creditedTokens`)、转错网络 / 币种的警告、选币与合约核对、「已转账但没到账?」查询。
- 法币:选通道 → 填金额 → 下单 → 订单视图。旧页的**每一种状态**都要有(到账 / 实付不符 / 被拒转人工 / 失败 / 超时 / 跳转付款 / 卡号二维码 / 可重试 / 占位),话术同一份;二维码三级降级同一份。刷新或付完跳回能接着看在途单。
- 流程抽成不含外观的 hook,放 `src/components/wallet/`,新旧共用;旧页外观不变。做法照 T06:`addressBookFlow.ts`(流程)+ `account/useSecurityFlow.ts`(React 壳)。提交锁复用 T06 的 `createForm`(搬成共用件、两边引,行为不变),不写第三份(D-782)。
- 付完跳回:请求只带来源标记,服务端在两个固定地址之间选,做法照 `src/lib/passwordReset.ts` 的 `resetPagePath`(标记恰为 `v2` 且本租户开着新版才回 `/v2/deposit`)。重试沿用建单时的来源。
- 入口:`deposit`、`wallet-deposit` 两个动作进 `entries.ts`;访客登录后到充值页。首页、游戏、「我的」、停用横幅等处的充值按钮都要核一遍走的是这张表。

**承重点:**
- **地址与选中的链必须对得上**:取地址带轮次,旧请求回来一律丢弃;取地址期间不显示上一条链的地址与二维码。
- 下单、重试提交期间锁住,同一刻连点只发一次;不自动重试。
- 旧页的行为只许变两处:连点只发一次、晚到的旧地址不再盖掉新的。其余不变,变了就停下报。

**不做:** 设计稿的「所有充值金额需完成1倍流水」(D-763);写死的牌价(旧页电脑端 `DepositForm.tsx:542` 那行 7.24 是假数,/v2 不许出现,旧页那行不动,D-776);旧页的「支付宝 / USDT 代购 · 接入中」占位;快捷金额按钮(PO 已删);改限额 / 汇率 / 入账 / 回调 / 模拟通道;提款。

## 3. 交付物

代码 + 测试 + `verify/T07/`(`summary.md`、截图)。

### 文档回写

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新文件落点 → `docs/modules.md` | ✅ | `npm run docs:sync` + 手写说明 |
| 新增功能 / 状态 → `docs/product-architecture.md` | ✅ | /v2 一节 |
| 玩家可见口径 → `docs/knowledge-base-player.md` | ✅ | 新版充值在哪、付完回哪 |
| `docs/CHANGELOG.md` | ✅ | 一条 |
| 其余各行 | ❌ | 无 schema / 部署 / 后台 / 资金规则变更 |

## 4. 完成判据

**T3**。基线 `# tests` 见派单,失败 0,todo 15。

1. 同一玩家:新旧两页每条链的地址、最低额、确认数、可收币种、合约逐项相等。二维码解码后等于那串地址。
2. 连点两条链、先点的后回来:显示的始终是后点那条链的地址(新旧两页都验)。
3. 法币:库里建出来的单与旧页同形(通道、金额、币种、锁定牌价);接口拒绝的每种原因原样显示(未开、超限、在途过多、当日上限、无牌价、限流、演示账号)。
4. 连点「下一步」「重试」各只发一次请求、库里只多一张单。
5. 订单视图每一种状态各过一遍,话术与旧页逐字相同;实付与下单不符时显示实付额。
6. 到账后余额自动更新;支付平台一律用本机桩,不碰外网。
7. 跳回地址:来源 `v2` 且开关开 → `/v2/deposit`;没带、乱填、填外部地址、开关关 → `/wallet/deposit`;重试同一档。
8. 别人的单看不到、别人的单号重试无效;访客点充值 → 登录 → 充值页。在 `/v2/reset-password?token=…` 上点充值,登录地址里不带令牌;任何 /v2 登录回跳都不带 `token`(D-773 · D-779)。
9. 旧页改前改后 HTML 一致(两种宽度);游戏内余额不足弹窗用的是同一份表单,也要过一遍。
10. 证伪 4 份,至少:① 去掉取地址的轮次 → 红;② 去掉提交锁 → 红;③ 来源不校验直接拼进跳回地址 → 红;④ 可收币种改用推荐清单 → 红。
11. 实机:375px 与桌面 1440 各一份截图(链上 / 法币选通道 / 各订单状态 / 没有通道 / 失败),与设计稿画面并排对一次;页面报错为空、无横向溢出、输入框不小于 16px;开关关 404,未登录 → 登录页再回来。
12. `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`,写「基线 + 新增 = 终数」。

## 5. 文件触碰面

- 写:`src/app/v2/deposit/` · `src/components/v2/pages/deposit/` · `src/components/wallet/DepositForm.tsx` 与抽出的 hook / 纯层 · `src/components/wallet/addressBookFlow.ts`(只为搬出提交锁) · `src/lib/deposits.ts`(只动跳回地址)· `src/app/api/wallet/deposit/route.ts`(只加来源标记)· `src/lib/v2/{entries,actions,api}.ts` · `src/components/v2/common/{shellActions.ts,V2Surfaces.tsx}`(只为充值入口)· `src/lib/trackPaths.ts` · `scripts/v2-assets.mjs`(素材用上了就删登记)· `test/` · 第 3 节文档 · 本战役 `verify/T07/`
- **不碰**:`prisma/`、账本、回调、扫链、`WithdrawForm.tsx`、后台、其余接口、`.claude/`、`.env*`

## 6. 规矩摘要

- 只在指派的 worktree 里读写;禁 `git add -A`;add + 校验 + commit 写在同一条命令里;提交前 `git diff --cached --stat`。
- 数据库只用 `betting_test`,自建夹具租户、跑完清掉;5432 不通就停下报;不读 `.env` 的值。
- 会话 cookie、令牌原文不许打印(Playwright 报错会带出请求头 → 先接住错误只打印首行)。外部域名请求全部拦掉。
- 实机端口 3960–3969;只停自己起的进程。文档与共用表只加自己的行,不重排。
- 动手前读 `.claude/rules/{change-discipline,money-and-ledger}.md`、`src/lib/CLAUDE.md`、本战役 `v2-subpage-pattern.md`。
- 提交说明末尾两行:`Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>` 与 `Claude-Session: https://claude.ai/code/session_01CbeWX35pBeTp9K4yhixiuW`;别处不写模型名。

## 7. 验收方式

指挥官按协议 §8.3 核验(T3)。
