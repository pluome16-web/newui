# F1a · 登录密码错分支不再调 failOperatorAttempt(改成直接调 recordOperatorFailure)

- 拆法:`src/app/api/admin/auth/login/route.ts`。改前 cp 一份**新鲜的**字节级备份(备份与改坏在同一步里),恢复只用这份备份并回读字节一致(驱动逐次输出「字节一致」);恢复动作里没有 git;证伪期间没有起构建;顺序跑。
- 守住的是:① 调用点 1/3(登录密码错)。

## 第 1 轮
- 守卫(operatorSecurityWiring · operatorSecuritySpec · authHardening · tenantLaunch · adminSides)末行 `EXIT=1` —— 原始输出 `t36-F1a-guard-round1.log`(已被忽略,不进提交)
  - 红:① 调用点 1/3:登录密码错 → failOperatorAttempt(via: login_password)
  - 红:① 全仓没有别处直接调 recordOperatorFailure —— 直接调 = 静默丢掉「刚被锁」这个信号
- E2E(scripts/e2e-operator-security-http.ts)末行 `EXIT=1` —— 原始输出 `t36-F1a-e2e-round1.log`
  - ✗ ①-a 恰好一条 admin.login_locked 审计 —— 实际 0
  - ✗ 审计 metadata:via = login_password —— {}
  - ✗ 审计 metadata:until = 库里落下的解锁时刻 —— {}
  - ✗ 审计 metadata:ip = 请求来源 —— {}

## 判定

错误文案点名的就是被拆的那一项(见上面「红」与「✗」的原文)。走到了那一行、且初始状态能显出差异(纪律 ②⁶):夹具里的账号是「2FA 开着 / 超管 / 已有基线 / 连错到阈值」这类能让被拆的那一道闸真起作用的形态,不是恒等初值。

EXIT=1
