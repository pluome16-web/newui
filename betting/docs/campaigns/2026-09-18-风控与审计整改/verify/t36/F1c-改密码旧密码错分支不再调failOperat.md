# F1c · 改密码旧密码错分支不再调 failOperatorAttempt

- 拆法:`src/app/api/admin/auth/change-password/route.ts`。改前 cp 一份**新鲜的**字节级备份(备份与改坏在同一步里),恢复只用这份备份并回读字节一致(驱动逐次输出「字节一致」);恢复动作里没有 git;证伪期间没有起构建;顺序跑。
- 守住的是:① 调用点 3/3(改密码旧密码错)。

## 第 1 轮
- 守卫(operatorSecurityWiring · operatorSecuritySpec · authHardening · tenantLaunch · adminSides)末行 `EXIT=1` —— 原始输出 `t36-F1c-guard-round1.log`(已被忽略,不进提交)
  - 红:每个「验密码」的接口都接了账号级失败锁定
  - 红:① 调用点 3/3:改密码时旧密码错 → failOperatorAttempt(via: change_password)
  - 红:① 全仓没有别处直接调 recordOperatorFailure —— 直接调 = 静默丢掉「刚被锁」这个信号
- E2E(scripts/e2e-operator-security-http.ts)末行 `EXIT=1` —— 原始输出 `t36-F1c-e2e-round1.log`
  - ✗ ①-d 恰好一条审计,via = change_password —— 实际 0
  - ✗ 本人收到一条,原因写「改密码」 —— 实际 0
  - ✗ 管理员收到一条,原因写「改密码」 —— 实际 0
  - ✗ 租户超管收到一条,原因写「改密码」 —— 实际 0

## 判定

错误文案点名的就是被拆的那一项(见上面「红」与「✗」的原文)。走到了那一行、且初始状态能显出差异(纪律 ②⁶):夹具里的账号是「2FA 开着 / 超管 / 已有基线 / 连错到阈值」这类能让被拆的那一道闸真起作用的形态,不是恒等初值。

EXIT=1
