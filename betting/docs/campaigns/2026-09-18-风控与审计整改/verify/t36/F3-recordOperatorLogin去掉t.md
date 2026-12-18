# F3 · recordOperatorLogin 去掉 tenantId === null 的直接返回

- 拆法:`src/lib/operatorLoginAlert.ts`。改前 cp 一份**新鲜的**字节级备份(备份与改坏在同一步里),恢复只用这份备份并回读字节一致(驱动逐次输出「字节一致」);恢复动作里没有 git;证伪期间没有起构建;顺序跑。
- 守住的是:② 平台操作员不落行不通知。

## 第 1 轮
- 守卫(operatorSecurityWiring · operatorSecuritySpec · authHardening · tenantLaunch · adminSides)末行 `EXIT=1` —— 原始输出 `t36-F3-guard-round1.log`(已被忽略,不进提交)
  - 红:② 平台操作员(tenantId === null)在任何数据库读写之前直接返回:不落行、不通知
- E2E(scripts/e2e-operator-security-http.ts)末行 `EXIT=1` —— 原始输出 `t36-F3-e2e-round1.log`
  - 实例短暂拒连,这一轮没跑起来(环境原因,与判定无关):❌ 操作员账号安全 HTTP E2E 失败: Error: 连不上 http://localhost:3171 —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空、TRUSTED_PROXY=1)

## 第 2 轮
- 守卫(operatorSecurityWiring · operatorSecuritySpec · authHardening · tenantLaunch · adminSides)末行 `EXIT=1` —— 原始输出 `t36-F3-guard-round2.log`(已被忽略,不进提交)
  - 红:② 平台操作员(tenantId === null)在任何数据库读写之前直接返回:不落行、不通知
- E2E(scripts/e2e-operator-security-http.ts)末行 `EXIT=0` —— 原始输出 `t36-F3-e2e-round2.log`
  - (全部通过)

## 第 3 轮
- 守卫(operatorSecurityWiring · operatorSecuritySpec · authHardening · tenantLaunch · adminSides)末行 `EXIT=1` —— 原始输出 `t36-F3-guard-round3.log`(已被忽略,不进提交)
  - 红:② 平台操作员(tenantId === null)在任何数据库读写之前直接返回:不落行、不通知
- E2E(scripts/e2e-operator-security-http.ts)末行 `EXIT=1` —— 原始输出 `t36-F3-e2e-round3.log`
  - ✗ ②-i 平台操作员:服务函数直接返回 skipped(不是抛异常被路由吞掉) —— {"kind":"抛了异常:\nInvalid `prisma.tenant.findUnique()` invocation in\n/Users/luckin/Documents/AI/b"}

## 要说清的一点

第二轮 **E2E 仍全绿**(第一轮那次是实例短暂拒连没跑成):去掉早退后,函数在 tenantId = null 上抛 Prisma 异常,而登录路由把提醒里的异常吞掉(best-effort、不挡登录)—— HTTP 层看到的「没落行、没通知」与早退**一模一样**。这是「拆了看不出」的形态,所以在 E2E 里**加了进程内直调、断言返回值是 skipped 且没抛**,第三轮 E2E 红并点名这一条。

## 判定

错误文案点名的就是被拆的那一项(见上面「红」与「✗」的原文)。走到了那一行、且初始状态能显出差异(纪律 ②⁶):夹具里的账号是「2FA 开着 / 超管 / 已有基线 / 连错到阈值」这类能让被拆的那一道闸真起作用的形态,不是恒等初值。

EXIT=1
