# F5 · 陌生设备判定在操作员侧另写一份(不调 loginVerdict,自己拿集合判新设备 / 新国家)

- 拆法:`src/lib/operatorLoginAlert.ts`。改前 cp 一份**新鲜的**字节级备份(备份与改坏在同一步里),恢复只用这份备份并回读字节一致(驱动逐次输出「字节一致」);恢复动作里没有 git;证伪期间没有起构建;顺序跑。
- 守住的是:② 判定只有一份(接线守卫)。

## 第 1 轮
- 守卫(operatorSecurityWiring · operatorSecuritySpec · authHardening · tenantLaunch · adminSides)末行 `EXIT=1` —— 原始输出 `t36-F5-guard-round1.log`(已被忽略,不进提交)
  - 红:② 判定只有一份:recordOperatorLogin 调 loginDeviceSpec 的四个判定函数,操作员侧没有自己的判定
- E2E(scripts/e2e-operator-security-http.ts)末行 `EXIT=0` —— 原始输出 `t36-F5-e2e-round1.log`
  - (全部通过)

## 要说清的一点

**E2E 是绿的**(E2E 末行 EXIT=0)—— 这是设计内的:另写一份「行为等价」的判定,世界上看不出任何差别,**只有接线守卫拦得住**(这正是任务单要求 F5 红在接线守卫的原因)。守卫红并点名。

## 判定

错误文案点名的就是被拆的那一项(见上面「红」与「✗」的原文)。走到了那一行、且初始状态能显出差异(纪律 ②⁶):夹具里的账号是「2FA 开着 / 超管 / 已有基线 / 连错到阈值」这类能让被拆的那一道闸真起作用的形态,不是恒等初值。

EXIT=1
