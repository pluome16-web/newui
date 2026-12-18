# F8c · 重置闸去掉「不能重置自己」

- 拆法:`src/lib/operatorSecuritySpec.ts`。改前 cp 一份**新鲜的**字节级备份(备份与改坏在同一步里),恢复只用这份备份并回读字节一致(驱动逐次输出「字节一致」);恢复动作里没有 git;证伪期间没有起构建;顺序跑。
- 守住的是:④ 不能重置自己。

## 第 1 轮
- 守卫(operatorSecurityWiring · operatorSecuritySpec · authHardening · tenantLaunch · adminSides)末行 `EXIT=1` —— 原始输出 `t36-F8c-guard-round1.log`(已被忽略,不进提交)
  - 红:④ 闸 3 不能动自己(超管也不行)
  - 红:④ 重置:三道账号闸各自拒绝(带重置专用文案)
- E2E(scripts/e2e-operator-security-http.ts)末行 `EXIT=1` —— 原始输出 `t36-F8c-e2e-round1.log`
  - ✗ ④-f 不能重置自己 → 400 —— status=400 该账号没有开启两步验证,无需重置
  - ✗   超管也不能重置自己(他连自己关都关不了,所以才需要另一个人)
  - ✗ ④-h 超管可以重置另一位超管 → 200 —— status=401 请先登录
  - ✗   审计 wasSuper = true;会话全删;本人收到「重新登录后需要先绑定」的通知

## 要说清的一点

同样共用:E2E 里 PATCH「改自己」回归也一并红。

## 判定

错误文案点名的就是被拆的那一项(见上面「红」与「✗」的原文)。走到了那一行、且初始状态能显出差异(纪律 ②⁶):夹具里的账号是「2FA 开着 / 超管 / 已有基线 / 连错到阈值」这类能让被拆的那一道闸真起作用的形态,不是恒等初值。

EXIT=1
