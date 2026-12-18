# F7 · disable 去掉对超管的拒绝

- 拆法:`src/app/api/admin/2fa/disable/route.ts`。改前 cp 一份**新鲜的**字节级备份(备份与改坏在同一步里),恢复只用这份备份并回读字节一致(驱动逐次输出「字节一致」);恢复动作里没有 git;证伪期间没有起构建;顺序跑。
- 守住的是:③ 超管不许自己关 2FA。

## 第 1 轮
- 守卫(operatorSecurityWiring · operatorSecuritySpec · authHardening · tenantLaunch · adminSides)末行 `EXIT=1` —— 原始输出 `t36-F7-guard-round1.log`(已被忽略,不进提交)
  - 红:③ disable:超管直接拒绝(DomainError 子类、排在动态码校验之前);非超管行为不变
- E2E(scripts/e2e-operator-security-http.ts)末行 `EXIT=1` —— 原始输出 `t36-F7-e2e-round1.log`
  - ✗ ③-d 超管关两步验证被拒 → 403,话术说清出口(带着有效动态码也一样) —— status=200
  - ✗   被拒之后 2FA 仍然开着、密钥没动

## 判定

错误文案点名的就是被拆的那一项(见上面「红」与「✗」的原文)。走到了那一行、且初始状态能显出差异(纪律 ②⁶):夹具里的账号是「2FA 开着 / 超管 / 已有基线 / 连错到阈值」这类能让被拆的那一道闸真起作用的形态,不是恒等初值。

EXIT=1
