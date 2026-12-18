# F6b · AdminRootLayout 把强制 2FA 块挪到强制改密之前(顺序调反)

- 拆法:`src/components/admin/AdminRootLayout.tsx`。改前 cp 一份**新鲜的**字节级备份(备份与改坏在同一步里),恢复只用这份备份并回读字节一致(驱动逐次输出「字节一致」);恢复动作里没有 git;证伪期间没有起构建;顺序跑。
- 守住的是:③ 先改密后绑 2FA 的顺序。

## 第 1 轮
- 守卫(operatorSecurityWiring · operatorSecuritySpec · authHardening · tenantLaunch · adminSides)末行 `EXIT=1` —— 原始输出 `t36-F6b-guard-round1.log`(已被忽略,不进提交)
  - 红:③ 顺序:先强制改密、后强制绑 2FA(改密块的 return 在 2FA 闸之前)
- E2E(scripts/e2e-operator-security-http.ts)末行 `EXIT=1` —— 原始输出 `t36-F6b-e2e-round1.log`
  - ✗ ③-e 既要改密又要绑 2FA:先被弹去改密页(不是账号安全页) —— location=/admin/security
  - ✗ ③-e 强制改密期间账号安全页也进不去(先改密) —— location=null
  - ✗   改密页本身放行

## 判定

错误文案点名的就是被拆的那一项(见上面「红」与「✗」的原文)。走到了那一行、且初始状态能显出差异(纪律 ②⁶):夹具里的账号是「2FA 开着 / 超管 / 已有基线 / 连错到阈值」这类能让被拆的那一道闸真起作用的形态,不是恒等初值。

EXIT=1
