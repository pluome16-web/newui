# src/lib · 资金与认证敏感区

> 编辑本目录时自动加载。这里是钱、账本、认证、隔离的核心,改动风险高 10 倍,先读再动。

## 红线

- 余额变动只能经 `ledger.ts` 的 `postJournal`;**绝不**直接 update 账户余额。postings 必须和为 0。
- 金额一律 BigInt 最小单位;禁止浮点。详见 `.claude/rules/money-and-ledger.md`。
- 任何业务查询必须租户作用域;来源只信会话 `user.tenantId` 或 `resolveTenant()`,不信前端传参。详见 `.claude/rules/multi-tenant-isolation.md`。
- 认证/会话:`session.ts` 用不可逆 token + httpOnly Cookie;`auth.ts` 管密码(bcrypt)/当前用户/RBAC。改 token 校验逻辑前必须确认,并保证 `npm test` 通过。
- 后台会话与玩家会话**独立**(`adminSession.ts`);别让玩家会话能进后台路径。

## 已知陷阱

- 充值:加密与法币都"确认后到账"(`deposits.ts` 的 `confirmCryptoDeposit` / `creditFiatDeposit`),逻辑一致;不要恢复法币预先入账。
- 提现:`withdrawals.ts` 申请即冻结,通过/拒绝可逆;走 `postJournal` 而非裸扣。
- 第三方游戏 token:`providerGames.ts` 校验时断言 `user.tenantId === token.tenantId`,再放行余额变动(无缝钱包幂等)。
- 汇率 `rates.ts` 是**静态表,不是待换的桩**(ADR-29,2026-07-28 定):玩家可充提的加密币种
  只有 USDT/USDC,稳定币锚 $1 —— 在这个口径下静态表**就是事实**,不需要预言机。
  波动币(ETH/BTC)**没有默认汇率**,`usdRate` 取不到时**直接抛错(fail-closed)**,不静默兜底。
  「接价格预言机」已从上线硬事里移除,改为**开放波动币充提的前置条件**。
  ⚠️ 本行 2026-08-01 勘误 —— 原文写「上线要换价格预言机」,与 ADR-29 相反且已误导过。

## 改完必做

`npm run typecheck && npm test`(覆盖 money / provablyFair / 赔率结算)。
