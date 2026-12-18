# T03 实机验收记录(2026-09-04)

> 单号:`task-03-玩家端三小改.md` · 本文件是**证据留痕**,不是任务单。
> 之所以要落成文件:实机验收这一维**没有机械载体**,只活在会话里的话,会话一关就取不到了。

## 验收环境

| 项 | 值 |
|---|---|
| 库 | `betting_test`(**生产库 `betting` 全程零写操作**) |
| 实例 | 独立 worktree 构建 + `next start` on :3001,`DEFAULT_TENANT_SLUG=t03verify` |
| 为什么用 worktree | 主工作树里甲路 T02 的在途文件当时**编译不过**(`roundReversal.ts` 引了 `rebateAccrual.ts` 还没有的导出),而他们的文件一个都不许动 |
| 为什么不跑 `npm run build` | 它的第一步 `prisma generate` 会重写**共享的** `node_modules/.prisma/client`,可能弄死 :3000 上跑着的实例。改用 `npx next build`,验完确认 :3000 进程(PID 76845)原样还在 |
| 夹具 | **自建租户 `t03verify` + 两个玩家,跑完删掉**(不碰共享租户);玩家会话按 `session.ts` 口径程序化签发,全程不涉及密码 |

## 逐条结果

### #4 · 关了 VIP,已经挣到的返水还能领

| 场景 | 观察到的 | 判定 |
|---|---|---|
| VIP 关 + 可领取 $12.34 · 页面 | 「返水已停止计提,你还有 **$12.34** 可领取。」+ 三数字卡片 + **「领取到余额」按钮可点** | ✅(改之前整页只有「返水暂未开放」) |
| VIP 关 · `GET /api/vip/rebate/claim` | `{"enabled":true,"accrualStopped":true,"totalCents":"1234","claimedCents":"0","claimableCents":"1234","minClaimCents":"0","canClaim":true}` | ✅ |
| 对照 · `GET /api/vip` | `{"enabled":false}` —— 证明 VIP 确实是关着的 | ✅ |
| VIP 关 · `POST` 领取 | `{"ok":true,"data":{"amountCents":"1234"}}` | ✅ |
| 领取后账本 | 凭证 1 条:`EXTERNAL(无主) USD −1234` / `USER(有主) USD +1234`,**借贷合计 = 0**;`metadata.reason = rebate_claim`;跨币种凭证 0 条 | ✅ |
| VIP 关 + 可领取 0 · 页面 | 「返水暂未开放。」(维持原样) | ✅ |

计提侧**一个字没改**,两道闸(`accrueRealtimeRebate` / `settleDailyRebate` 的 `!vipEnabled(tenant)`)
各钉一条守卫,均已证伪。

### #11 · 门槛配成 0 时按钮不许亮着

VIP **开**、门槛 0、可领取 0(这正是原缺陷形态,`0 >= 0` 为真):

- 接口:`"minClaimCents":"0","claimableCents":"0","canClaim":false` ✅
- 页面 DOM:`{"text":"领取到余额","disabled":true,"hint":"领取到余额\n暂无可领取返水"}` ✅
  (提示语也改了 —— 原来会写成「满 **$0.00** 可领取」,那句话解释不了按钮为什么灰着)

判定在**服务端**(`rebateClaimSpec.canClaimRebate`),前端 `disabled` 只是镜像。

### #9 · 签到页移动端回得去

375px 宽进 `/checkin`:

- 返回箭头(←)**看得见**,与大标题「每日签到」同一行 ✅
- 点它 → `location.pathname` 变成 `/account`,标题变成「账户总览」 ✅
- `document.querySelectorAll('h1')` → **恰好一个**:`["每日签到"]` ✅
- 桌面(默认宽度)维持原样:有页头、无返回箭头(左菜单在) ✅

### 干净加载

`/rebate` 一次干净加载的网络清单全部 200(含 `/api/vip`、`/api/vip/rewards`、
`/api/vip/rebate/claim`)。控制台里那条 401 来自**设 cookie 之前**访问 `/login` 的那一次,
不属于本页(控制台缓冲不随导航清空,按网络清单核对过)。

## 已知未修(超出本单范围,已上报)

1. **同形态还有三页**:`/wallet/addresses`、`/account/profile`、`/account` 的页头同样包着
   `hidden lg:block`。前两页与签到页一样移动端回不去个人中心;`/account` 是落地页、
   本来就不该有返回箭头,丢的只是移动端的 h1。已逐条登记进 `test/memberCenter.test.ts`
   守卫的 `KNOWN` 表,**并断言「每一条现在仍然中招」** —— 谁修好其中一页,守卫会红并逼他删表项。
2. **重复领取的报错文案**:`claimRebate` 抛的是裸 `Error('当前无可领取返水')`,不是 DomainError,
   于是 `handleError` 归成 500 + 「服务器错误,请稍后重试」。本单明写不动 `rebateClaim.ts`,
   故未改。#11 修好之后按钮会灰着,玩家正常路径撞不到它,但**双标签页/重放**仍会看到这句错话。
