# F2a · recordOperatorFailure 里 lock 每次都为真(去掉阈值判定)

- 拆法:`src/lib/auth.ts`。改前 cp 一份**新鲜的**字节级备份(备份与改坏在同一步里),恢复只用这份备份并回读字节一致(驱动逐次输出「字节一致」);恢复动作里没有 git;证伪期间没有起构建;顺序跑。
- 守住的是:① lock 只在跨阈值那一次为真。

## 第 1 轮
- 守卫(operatorSecurityWiring · operatorSecuritySpec · authHardening · tenantLaunch · adminSides)末行 `EXIT=0` —— 原始输出 `t36-F2a-guard-round1.log`(已被忽略,不进提交)
  - (没有任何一条红)
- E2E(scripts/e2e-operator-security-http.ts)末行 `EXIT=1` —— 原始输出 `t36-F2a-e2e-round1.log`
  - ✗ 第 2 次密码错 → 401 —— status=429
  - ✗ 第 3 次密码错 → 401 —— status=429
  - ✗ 第 4 次密码错 → 401 —— status=429
  - ✗ 前 4 次不产生锁号审计

## 第 2 轮
- 守卫(operatorSecurityWiring · operatorSecuritySpec · authHardening · tenantLaunch · adminSides)末行 `EXIT=1` —— 原始输出 `t36-F2a-guard-round2.log`(已被忽略,不进提交)
  - 红:① recordOperatorFailure:lock 只在失败次数跨过阈值的那一次为真,且只有那一次才落 lockedUntil
- E2E(scripts/e2e-operator-security-http.ts)末行 `EXIT=1` —— 原始输出 `t36-F2a-e2e-round2.log`
  - ✗ 第 2 次密码错 → 401 —— status=429
  - ✗ 第 3 次密码错 → 401 —— status=429
  - ✗ 第 4 次密码错 → 401 —— status=429
  - ✗ 前 4 次不产生锁号审计

## 要说清的一点

第一轮源码守卫是**绿**的(第一轮守卫末行 EXIT=0)—— 当时没有任何源码守卫钉 auth.ts 里 lock 的语义,只有 E2E 抓得到。**已补一条守卫**(`operatorSecurityWiring`「recordOperatorFailure:lock 只在失败次数跨过阈值的那一次为真」),第二轮守卫与 E2E 都红。

## 判定

错误文案点名的就是被拆的那一项(见上面「红」与「✗」的原文)。走到了那一行、且初始状态能显出差异(纪律 ②⁶):夹具里的账号是「2FA 开着 / 超管 / 已有基线 / 连错到阈值」这类能让被拆的那一道闸真起作用的形态,不是恒等初值。

EXIT=1
