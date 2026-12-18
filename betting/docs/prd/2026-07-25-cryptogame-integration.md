# PRD · 加密指数游戏方接入(平台签约 + 聚合分发)

> ⚠️ **本文已被 `2026-07-28-cryptogame-v1-integration-settlement.md` 取代**(对接口径以该文对齐的对方 v1.1 为准),保留作历史;§6 TBD 槽已在 r2–r4 四轮问答中全部关闭。

> 状态:定稿即冻结;进度见 `product-architecture.md` / `CHANGELOG.md`。
> 输入:游戏方两份文档(operator-integration-guide v1.0 / reconciliation-and-transactions-api v0.4,存于 ~/Downloads)
> + 我方问题清单 `docs/prd/correspondence/2026-07-25-cryptogame-provider-questions.md`(已发出,**部分答复未回,TBD 槽见 §6**)。

## 1. 背景与已定决策(用户拍板,不再讨论)

- 游戏方(provider key = **`cryptogame`**)提供 12 款回合制加密指数游戏,无缝钱包模式,**不托管资金**;
  与现有 PP 同模式 —— 本次是**第二家供应商**,复用 `ProviderGame` / `ProviderGameToken` / `ProviderTransaction` 骨架。
- **平台统一签约**(一个 operatorId + secretKey,平台级配置),租户经现有三层上架分发;租户不直签。
- **架构 = 聚合网关(方案 A)**:回调打到平台级固定端点,按玩家反查租户。方案 B(转账钱包)、
  C(一约多牌)已否,不再保留。
- **分批**:中心化租户先行;自托管实例的转发(网关另一半)后置 —— 现有 A2 约束
  (instance 模式禁三方游戏路由)**本期保持原样**,实例转发批次落地时再改。
- 币种:我方账本 USD 本位;`CRYPTOGAME_CURRENCY` 可配(默认 `USD`),等 Q7 答复定版。

## 2. 范围(本期五批)

| 批 | 内容 |
|---|---|
| CG-1 | schema(`ProviderTransaction.referenceTxRef`)+ 双向 HMAC 签名模块 + 12 款游戏入目录 |
| CG-2 | 钱包核心四回调 + 平台级路由 `/api/integrations/cryptogame/wallet/[action]` |
| CG-3 | 启动链路(我方调对方 launch;未配凭据优雅降级) |
| CG-4 | E2E:脚本扮演游戏方按其签名规范驱动全链路(进回归聚合器 HTTP 阶段) |
| CG-5 | 对账服务(拉取勾对 / 日账单核对 / **分租户 GGR 拆账**)+ 孤儿扣款自愈(开关默认关) |

**不在本期**:实例转发网关与通用聚合协议(等中心化链路验收后)· 对账后台页(等沙箱凭据,先服务层)·
租户计费规则(并入「计费与分成」批)· 真沙箱联调(等凭据)。

## 3. 关键设计(与 PP 的差异点)

1. **回调携带 playerId 而非 token**(PP 每次带 token):authenticate 用 token 换 playerId(= 我方 userId,
   全局唯一 cuid),后续 bet/win/rollback 按 playerId 直达。租户从 user 行反查 —— 这就是"网关按玩家路由"
   在中心化形态下的实现;隔离断言:token.tenantId === user.tenantId,资金查询恒带 (tenantId, userId)。
2. **1 笔合计 BET : N 笔 WIN**:每笔 WIN 独立 txRef、`referenceTransactionId` 回指 BET。
   新列 `referenceTxRef` 存该回指(WIN 与 ROLLBACK 都用)。
3. **回滚超集**(Q2 未答,按超集实现,答复只会收紧):支持**部分金额**、支持**同一 BET 多笔**;
   事务内锁 BET 行复检 Σ(rollback) ≤ bet.amount。PP 的"每 BET 至多一笔 REFUND"唯一约束
   `(provider,tenantId,userId,refundsTxRef)` 靠 **cryptogame 行的 refundsTxRef 恒为 NULL** 绕开
   (Postgres NULL 互不相同),PP 行为不变。
4. **重复请求返回首次结果(code 0)**,不回 1005(Q3 我方立场;联调若被推翻只改一处常量)。
5. **事件锚带 provider 前缀**:`bet.placed`/`round.settled` payload 增可选 `provider` 字段;
   订阅者锚 `pp:{txRef}` → 缺省仍 pp(存量幂等不破),cryptogame 用 `cg:{txRef}`。
   **round 锚防跨游戏撞号**:对方 roundId 仅场次号(跨游戏可能同号),事件里的 roundRef 用
   复合 `{gameCode}:{roundId}`,返佣锚 = `cg:{gameCode}:{roundId}`;DB 行存原始 roundId + gameCode 列。
6. **金额**:字符串传输,USD 收 2 位小数,超 2 位回 1008(参数非法)—— 等 Q7 小数位答复,宁拒不截断。
7. **游戏码**:平台码 `cg:<externalCode>`(如 `cg:sanguo`),沿用 `pp:` 模式;分类映射
   指数对决类→快开(crash)、牌桌类→桌游(table)。

## 4. 营销/风控接线(合入清单第 5 条:每个字段有人读)

与 PP 完全同构:bet 事务内 `assertUserActive` + `recordWagering`(打码)+ `addVipXpInTx` + `bet.placed`;
win 事务内 `round.settled`(整局聚合含 gameCode 过滤);事务外 best-effort `evaluateBetRisk` / `evaluateBigWin` /
`materializeVipLevel`。返水由 `rebate-accrual` 订阅者接 `bet.placed`(锚 `cg:{txRef}`),
返佣由 `referral-commission` 接 `round.settled`(锚 `cg:{game}:{roundId}`)。

## 5. 接受的风险(显式,沿袭 PP 既有口径)

- ~~ROLLBACK 不反冲打码/XP/返水~~ **此登记已失效(2026-07-29,BON-M1 交付)**:打码与 XP 现已
  按注反转(PP 与 cryptogame 一起做,含多笔部分回滚累计口径);仅返水/返佣维持「告警+人工核减」。
  见 `2026-07-29-refund-wagering-reversal.md`。(原登记:PP 的 REFUND 同样不反冲、两家口径一致、
  营销侧多计视为让利、将来若做两家一起做 —— 即"将来"已到。)
- **对方判失败的下注若在我方已扣款**:自愈机制(CG-5)建好但**默认关**,开关归属:用户在收到
  Q1a 书面确认("判失败的注绝不成局")后打开 —— 有明确的谁来开/何时开,不属空转设施。
- 单实例内存 nonce 防重放(120s 窗口):当前生产单实例成立;多实例部署时需换共享存储(记入 backlog)。
- **派彩金额完全信任对方**(自审补记):无缝钱包模式的固有形态 —— 对方说赢多少就入多少,
  我方只有大额告警(软信号)与 T+1 对账,没有硬顶。行业惯例如此,商业上由分成合同与对账兜底。
- ~~返佣按首笔派彩快照计提~~ **自审 F1 已修**(2026-07-25):cryptogame 的 1:N 派彩是常态,
  首快照会高估净亏、甚至给净赢局发返佣 —— 改为消费时刻重查账本取整局全量(PP 保持原快照口径)。

## 6. TBD 槽(问题清单答复后回填)

| 槽 | 依赖 | 现状 |
|---|---|---|
| 币种与小数位 | Q7 | `CRYPTOGAME_CURRENCY` 默认 USD、2 位小数 |
| 重复请求响应码 | Q3 | 按"首次结果 code 0" |
| 部分/多笔回滚 | Q2 | 按超集 |
| 孤儿自愈启用 | Q1a 书面确认 | 开关 `orphanRefund` 默认关 |
| 沙箱联调 | Q19 凭据 | E2E 以自建对手盘覆盖契约 |

## 7. 验收

- `npm run test:rewards` 全绿,新增 `e2e-cryptogame.ts`(HTTP 层,扮演游戏方):签名四误例(错签/过期/重放/错身份)、
  bet/win/rollback 幂等重放、1:N 派彩、部分回滚 ×2 + 超额拒绝、余额不足 1001、冻结用户拒注、
  未上架 1007、跨租户隔离、**账本借贷相抵**、分租户 GGR 拆账与逐笔累加一致。
- 每道守卫证伪(拆掉必须红);浏览器实机:12 款游戏经三层上架出现在玩家大厅,launch 未配凭据时优雅提示。
- **自审后验收状态**(2026-07-25):跨租户隔离用例已补(F2)· 玩家大厅 + 启动降级已实测
  (F3,租户域 1.localhost,验后下架)· 返佣整局口径断言已钉(F1)。全量回归 18 步绿。
