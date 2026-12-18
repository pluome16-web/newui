# T10b 实机验收记录(只看不改页面)

- 环境:worktree 内 `next dev` 两个实例 —— 改前 `:3291`(08a77843 快照)、改后 `:3292`(本单代码),库 `betting_test`。
- 夹具:`adminLiveFixture up`(租户 slug 前缀 `t10blv-`,一名操作员 + 会话),日志 `live-fixture-up.log` EXIT=0。
- 造数:给夹具租户配 SGPay(本地桩,凭据每次随机生成、不打印),真实建单 720.00 CNY + 真实回调入账,实付 719.50(`live-seed.log`):
  回调 200 · 订单 `CREDITED` · 对账状态 `MISMATCH` · **不跑巡检,库里当场 1 张** `amount_diff / D05 / NORMAL`,键 `D05:amount_diff:order:<订单号>`,差额 −50(CNY 分)。

## 看到了什么(改后 `:3292`)

| 页面 | 看到的 | 结论 |
|---|---|---|
| 差错台 `/admin/reconciliation/exceptions` | 待认领 1 张;列表行「D05 金额不符 · 一般 · 待处理 · -$0.07」 | 入账当场建出的单运营直接看得到,不必等巡检 |
| 差错单详情抽屉 | 标题「差错单 · cmuk5mbg20…」;差额 −50 CNY;我方 / 通道两边快照齐全;关联订单正确;时间线「系统 建单」 | 建单内容与巡检补建同一口径 |
| 充值单列表 | 该单对账列「不一致」,实付 719.50 | 打标仍在,列表口径不变 |

- 控制台:一条 dev 模式水合警告(`QueryFilter` 的 `ant-col-6` 与 `ant-col-24` 不一致),**在改前实例 `:3291` 同样复现**,原有问题、与本单无关。
- 本单没改任何页面布局,列宽 / `scroll.x` / 行高不适用。

## 收尾

- 两个实例已停,worktree 内 `.next` 已删。
- `adminLiveFixture down` → `live-fixture-down.log`:清理后残留全 0,EXIT=0;`check` 回查 → `live-fixture-check.log` 全 0,EXIT=0。
- 会话 token 文件(scratchpad 内)已删。
- 本单全部 E2E / 证伪 / 实机夹具的租户级回查 `residue-final.log`:`{"slugs":[],"rows":{"tenants":0,"reconExceptions":0,"depositOrders":0,"auditLogs":0,"users":0}}`,EXIT=0。
- 共享夹具租户 `e2e-fiat-sgpay` 名下 D05 SGPay 键差错单回查 `fixture-tenant-exceptions.log` 末次 `{"total":0,…}`,EXIT=0。
