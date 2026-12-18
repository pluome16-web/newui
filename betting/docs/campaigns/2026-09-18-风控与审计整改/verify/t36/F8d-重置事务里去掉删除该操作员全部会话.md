# F8d · 重置事务里去掉「删除该操作员全部会话」

- 拆法:`src/app/api/admin/operators/[id]/reset-2fa/route.ts`。改前 cp 一份**新鲜的**字节级备份(备份与改坏在同一步里),恢复只用这份备份并回读字节一致(驱动逐次输出「字节一致」);恢复动作里没有 git;证伪期间没有起构建;顺序跑。
- 守住的是:④ 会话全删。

## 第 1 轮
- 守卫(operatorSecurityWiring · operatorSecuritySpec · authHardening · tenantLaunch · adminSides)末行 `EXIT=1` —— 原始输出 `t36-F8d-guard-round1.log`(已被忽略,不进提交)
  - 红:④ 重置接口:一个事务内清空三列、删该操作员**全部**会话、写审计 operator.2fa_reset(带原因 / 邮箱 / wasSuper)
- E2E(scripts/e2e-operator-security-http.ts)末行 `EXIT=1` —— 原始输出 `t36-F8d-e2e-round1.log`
  - ✗   该操作员的会话全部删除
  - ✗   审计 wasSuper = true;会话全删;本人收到「重新登录后需要先绑定」的通知

## 判定

错误文案点名的就是被拆的那一项(见上面「红」与「✗」的原文)。走到了那一行、且初始状态能显出差异(纪律 ②⁶):夹具里的账号是「2FA 开着 / 超管 / 已有基线 / 连错到阈值」这类能让被拆的那一道闸真起作用的形态,不是恒等初值。

EXIT=1
