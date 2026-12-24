# T05 · /v2 VIP特权 + 代理(C 档 · T3)

> PRD:`docs/prd/2026-12-24-v2-features.md` §3「VIP特权」「代理」与规则 1–4;裁决 D-760(代理 = 推广返佣)· D-761 · D-769。

## 1. 背景

两个入口点了弹「暂未开放」。旧站:`src/app/(promo)/vip/VipCenter.tsx`、`src/app/(promo)/rebate/RebateCenter.tsx`(返水领取)、`src/app/(member)/referral/`(手机与电脑两份外观,共用 `referralView.ts`)。

取证:写接口只有两个 —— `POST /api/vip/rebate/claim`(锁内复检门槛)与 `POST /api/account/referrals/claim`。**礼金自动到账,没有领取按钮**。返水关掉后只停新计提,已挣到的照领(`accrualStopped`)。

## 2. 范围 + 明确不做

**做:**
1. `/v2/vip`(需登录):等级、经验进度、各等级权益、礼金记录;返水一块:累计 / 昨日 / 可领取 / 已领取、领取按钮、领取记录。VIP 没开而返水有存量时,返水仍看得到、领得了。
2. `/v2/agency`(需登录):推广链接(可复制)与二维码(本地生成)、返佣比例、下级名单、每日佣金、可领佣金与领取、翻页;未开放 / 已暂停两种状态的说明与旧站同一句。推广链接指向哪里照旧站,不改。
3. 领取成功后发一次 `wallet:changed`,顶栏余额跟着变;「我的」页余额卡也跟着外壳余额变(D-769,`src/components/v2/pages/me/MePage.tsx`),手动刷新照旧。
4. 数字、门槛、说明文字与旧站同一份口径:写在旧组件里的抽成纯模块两边引,旧页外观与行为不变。
5. 所有「VIP特权」「代理」入口接上(写法见 `v2-subpage-pattern.md`)。「分享好友」若不在本批 13 项里,行为照旧。

**承重点:** 领取是发钱动作:提交期间锁按钮、不自动重试、超时或断网时不说「失败」,而是重取数据让玩家看到真实结果。下级名单的脱敏与旧站一致,不多露一个字段。

**不做:** 改返水 / 返佣 / VIP 的规则与接口;返水明细页(要看明细时跳旧站原页);邀请码规则;旧站外观。

## 3. 交付物

代码 + 测试 + `verify/T05/`(`summary.md`、截图)。

### 文档回写

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新文件落点 → `docs/modules.md` | ✅ | `npm run docs:sync` + 手写说明 |
| 新增功能 / 状态 → `docs/product-architecture.md` | ✅ | /v2 一节 |
| 玩家可见口径 → `docs/knowledge-base-player.md` | ✅ | VIP、返水领取、代理在哪 |
| `docs/CHANGELOG.md` | ✅ | 一条 |
| 其余各行 | ❌ | 无 schema / 部署 / 后台 / 资金规则变更 |

## 4. 完成判据

**T3**。基线 `# tests` 见派单,失败 0,todo 15。

1. 同一玩家,新旧两站的每个数、每条记录相等(夹具要有:多等级、礼金记录、可领返水、两级以上下级、多日佣金、多于一页)。
2. 领取返水、领取佣金:余额增加的数 = 页面显示的可领数 = 账本新增分录;借贷平衡;领完可领数归 0。
3. 连点与两台设备同时领:只到账一次(各连跑两遍)。
4. 低于门槛、可领为 0、返水关、VIP 关、返佣未配 / 暂停:各一种状态,按钮与说明与旧站一致。
5. 领取请求已在服务端成功但响应丢了:页面不说失败,重取后显示已到账;再点不会再发一笔。
6. 别的玩家、别的租户看不到;下级资料的字段集合与旧站接口一致。
7. 旧站三页改前改后 HTML 与行为一致。
8. 证伪 4 份,至少:① 去掉提交锁 → 红;② 响应丢失时报「失败」→ 第 5 条红;③ 余额卡不跟外壳 → 红;④ 自选。
9. 实机:375px 与桌面 1440 各一份截图(两页 × 正常 / 空 / 关闭状态 / 失败);页面报错为空、无横向溢出;开关关 404,未登录 → 登录页再回来。
10. `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`,写「基线 + 新增 = 终数」。

## 5. 文件触碰面

- 写:`src/app/v2/{vip,agency}/` · `src/components/v2/pages/{vip,agency}/` · `src/components/v2/pages/me/MePage.tsx`(只改余额一处)· `src/app/(promo)/{vip,rebate}/` 与 `src/app/(member)/referral/`(只抽口径与流程)· 抽出的纯模块 · `src/lib/v2/{entries,comingSoon,api}.ts` · `src/lib/trackPaths.ts` · `test/` · 第 3 节文档 · 本战役 `verify/T05/`
- **不碰**:`src/app/api/**`、`prisma/`、账本与发放代码、后台、`src/components/v2/{common,shell}/`(缺公共件 → 停下报)、`.claude/`、`.env*`

## 6. 规矩摘要

- 只在指派的 worktree 里读写;禁 `git add -A`;add + 校验 + commit 写在同一条命令里;提交前 `git diff --cached --stat`。
- 数据库只用 `betting_test`,自建夹具租户、跑完清掉;5432 不通就停下报;不读 `.env` 的值。
- 会话 cookie、令牌原文不许打印(Playwright 报错会带出请求头 → 先接住错误只打印首行)。
- 实机端口 3940–3949;只停自己起的进程。另一张单同时在跑,`entries.ts` / `comingSoon.ts` / `api.ts` / `trackPaths.ts` / 两份入口测试 / 文档只加自己的行,不重排。
- 动手前读 `.claude/rules/change-discipline.md`、`src/lib/CLAUDE.md`、本战役 `v2-subpage-pattern.md`。
- 提交说明末尾两行:`Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>` 与 `Claude-Session: https://claude.ai/code/session_01CbeWX35pBeTp9K4yhixiuW`;别处不写模型名。

## 7. 验收方式

指挥官按协议 §8.3 核验(T3)。
