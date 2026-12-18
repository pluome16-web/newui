# F8e · 对未开 2FA 的目标仍写审计(判定层「没开」返回与事务里的条件更新 where twoFactorEnabled 一并去掉)

- 拆法:`src/lib/operatorSecuritySpec.ts + operators/[id]/reset-2fa/route.ts`。改前 cp 一份**新鲜的**字节级备份(备份与改坏在同一步里),恢复只用这份备份并回读字节一致(驱动逐次输出「字节一致」);恢复动作里没有 git;证伪期间没有起构建;顺序跑。
- 守住的是:④ 未开 2FA 的目标不写审计 / 并发只写一条。

## 第 1 轮
- 守卫(operatorSecurityWiring · operatorSecuritySpec · authHardening · tenantLaunch · adminSides)末行 `EXIT=1` —— 原始输出 `t36-F8e-guard-round1.log`(已被忽略,不进提交)
  - 红:④ 重置:目标没开 2FA → 明确提示且标记 noop(路由据此不写审计);且排在账号闸与原因**之后**
  - 红:④ 界面置灰与服务端**同一份判定**:每种组合下「按钮可点 ⇔ 接口放行」
  - 红:④ 重置接口:一个事务内清空三列、删该操作员**全部**会话、写审计 operator.2fa_reset(带原因 / 邮箱 / wasSuper)
- E2E(scripts/e2e-operator-security-http.ts)末行 `EXIT=1` —— 原始输出 `t36-F8e-e2e-round1.log`
  - ✗ ①-e 平台操作员:恰好一条审计,租户为 null —— 实际 0
  - ✗ ④-b 对已经没开 2FA 的目标再重置 → 明确提示,不算成功 —— status=200
  - ✗   不写第二条审计、不发第二条通知
  - ✗ ④-i 并发重置:一个 200、一个 400(后到的发现已经没开了) —— 200/200

## 第 2 轮
- 守卫(operatorSecurityWiring · operatorSecuritySpec · authHardening · tenantLaunch · adminSides)末行 `EXIT=1` —— 原始输出 `t36-F8e-guard-round2.log`(已被忽略,不进提交)
  - 红:④ 重置:目标没开 2FA → 明确提示且标记 noop(路由据此不写审计);且排在账号闸与原因**之后**
  - 红:④ 界面置灰与服务端**同一份判定**:每种组合下「按钮可点 ⇔ 接口放行」
  - 红:④ 重置接口:一个事务内清空三列、删该操作员**全部**会话、写审计 operator.2fa_reset(带原因 / 邮箱 / wasSuper)
- E2E(scripts/e2e-operator-security-http.ts)末行 `EXIT=1` —— 原始输出 `t36-F8e-e2e-round2.log`
  - ✗ ④-b 对已经没开 2FA 的目标再重置 → 明确提示,不算成功 —— status=200
  - ✗   不写第二条审计、不发第二条通知
  - ✗ ④-i 并发重置:一个 200、一个 400(后到的发现已经没开了) —— 200/200
  - ✗   审计与通知各只有一条

## 要说清的一点

第一轮 E2E 里有一条与被拆项无关的红(「①-e 平台操作员:恰好一条审计」)—— 那是 E2E 自己的偶发:登录限流按 IP 分桶且跨运行持续,原先随机 IP 只有 250 个,撞进同一个桶就 429。**已修**(改取 10.x.y.z 私网大空间);第二轮重跑,只剩被拆项相关的红。

## 判定

错误文案点名的就是被拆的那一项(见上面「红」与「✗」的原文)。走到了那一行、且初始状态能显出差异(纪律 ②⁶):夹具里的账号是「2FA 开着 / 超管 / 已有基线 / 连错到阈值」这类能让被拆的那一道闸真起作用的形态,不是恒等初值。

EXIT=1
