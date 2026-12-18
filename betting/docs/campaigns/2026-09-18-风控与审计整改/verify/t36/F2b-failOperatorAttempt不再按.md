# F2b · failOperatorAttempt 不再按 lock 门控(每次失败都做后果:审计 + 通知)

- 拆法:`src/lib/operatorLockAlert.ts`。改前 cp 一份**新鲜的**字节级备份(备份与改坏在同一步里),恢复只用这份备份并回读字节一致(驱动逐次输出「字节一致」);恢复动作里没有 git;证伪期间没有起构建;顺序跑。
- 守住的是:① 前 4 次 / 锁定期内不该有后果。

## 第 1 轮
- 守卫(operatorSecurityWiring · operatorSecuritySpec · authHardening · tenantLaunch · adminSides)末行 `EXIT=1` —— 原始输出 `t36-F2b-guard-round1.log`(已被忽略,不进提交)
  - 红:① failOperatorAttempt:只在 lock 为真的那一次做后果;后果函数按 lock 门控
- E2E(scripts/e2e-operator-security-http.ts)末行 `EXIT=1` —— 原始输出 `t36-F2b-e2e-round1.log`
  - ✗ 前 4 次不产生锁号审计
  - ✗ ①-a 恰好一条 admin.login_locked 审计 —— 实际 5
  - ✗ 审计 metadata:until = 库里落下的解锁时刻 —— {"ip":"198.51.100.173","via":"login_password","until":null}
  - ✗ 本人收到恰好一条锁号站内信 —— 实际 5

## 判定

错误文案点名的就是被拆的那一项(见上面「红」与「✗」的原文)。走到了那一行、且初始状态能显出差异(纪律 ②⁶):夹具里的账号是「2FA 开着 / 超管 / 已有基线 / 连错到阈值」这类能让被拆的那一道闸真起作用的形态,不是恒等初值。

EXIT=1
