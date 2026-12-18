# PRD · 提现地址白名单(address book + 强制白名单)

> 状态见 `product-architecture.md` / `CHANGELOG.md`,定稿即冻结。

## 元信息
- 编号/日期:2026-07-11 · 负责人:app 层后端 + 玩家/后台 UI · 状态:已交付(2026-07-11,`withdrawalAddresses.ts`,见 CHANGELOG;定稿即冻结)
- 关联模块:`withdrawals.ts`(配置 + 校验)、`api/wallet/withdraw`、`api/wallet/addresses`(新)、`WalletClient`、`WithdrawalRulesForm`、`tronRead`/`ethers`(地址校验)

## 0. 关联与复用
| 已有 | 关系 | 说明 |
|---|---|---|
| 提现路由地址校验(EVM checksum / Tron base58check) | **复用** | 加地址时同一套 family 分派校验 + 规范化 |
| `withdrawalConfig`(tenant.config.withdrawal) | **扩展** | 加 `whitelistOnly` + `addressCooldownHours` |
| 支付密码校验(`verifyPassword` + PIN 锁) | **复用** | 加地址需支付密码(防账户接管) |
| 提现主链路 | **复用** | 仅在放行前多一道白名单断言,不改账本/状态机 |

## 1. 背景与问题
玩家提现时自由填任意地址,账户被接管后可直接把钱提到攻击者地址。白名单:玩家预先绑定收款地址;开启强制后只能提到已绑定且过冷静期的地址。

## 2. 目标与非目标
- 目标:①玩家地址簿(增/删/列,按 family)②租户可开启「仅白名单」+ 新地址「冷静期」③提现放行前断言 toAddress ∈ 白名单且过冷静期。
- 非目标:按来源地址归属充值(已否决,见上文讨论);地址所有权链上签名证明(未来可加);跨设备审批。

## 3. 功能与规则
- **地址簿**:`WithdrawalAddress(tenantId,userId,family,address,label,createdAt)`,唯一 `(tenantId,userId,family,address)`。family∈EVM|TRON(EVM 地址跨 EVM 链通用)。
- **加地址**:按 family 校验 + 规范化(EVM `getAddress`/Tron `normalizeTronAddress`);**有支付密码则必须校验**(防接管);去重。
- **强制白名单**(`whitelistOnly`,默认关):开启后提现 toAddress 必须 = 本人该 family 的已绑定地址;未绑定/不匹配 → 拒。
- **冷静期**(`addressCooldownHours`,默认 0=关):新绑定地址在 `createdAt + N 小时` 前不可提现 —— 接管者临时加地址也提不走。
- 关闭 `whitelistOnly` 时:保持现自由填地址(地址簿仍可存作便利)。

## 4. 验收标准
- [ ] 加地址:非法/跨 family 地址拒;有支付密码时错密码拒;重复去重(唯一约束)。
- [ ] 列/删:仅本人本租户;删他人/他租拒。
- [ ] whitelistOnly 开:提到未绑定地址被拒;提到已绑定且过冷静期成功。
- [ ] 冷静期:刚加的地址(未过 N 小时)提现被拒。
- [ ] whitelistOnly 关:自由填地址仍可提(不回归)。
- [ ] 隔离:地址簿严格 `tenantId`+`userId`;账本/提现状态机不变。

## 5. 影响模块 / 改动点
- [ ] `prisma/schema.prisma`:`WithdrawalAddress` 模型 + `User.withdrawalAddresses` 反向关系 → generate + **双库 db push**。
- [ ] `src/lib/withdrawalAddresses.ts`(新):`listAddresses`/`addAddress`/`removeAddress`/`assertWithdrawableTo`(白名单+冷静期断言)。
- [ ] `src/lib/withdrawals.ts`:`WithdrawalConfig` 加 `whitelistOnly`/`addressCooldownHours` + 默认 + 解析。
- [ ] `src/app/api/wallet/addresses/route.ts`(新):GET 列 / POST 加(支付密码)/ DELETE 删。
- [ ] `src/app/api/wallet/withdraw/route.ts`:地址校验后、下单前调 `assertWithdrawableTo`(仅当 whitelistOnly)。
- [ ] 后台 `WithdrawalRulesForm.tsx`:whitelistOnly 开关 + 冷静期小时。
- [ ] 玩家 `WalletClient.tsx`:提现表单地址簿(已绑定下拉 + 加地址;whitelistOnly 时禁用自由填)。
- [ ] 文档:data-model、flows(提现段)、product-architecture、backlog、CHANGELOG。

## 6. 数据/隐私/合规
地址是玩家自填的公开链上地址,非敏感;仍严格租户+用户作用域。加地址走支付密码闸门。

## 7. 风险与回滚
- 风险:whitelistOnly 默认**关**,不影响存量提现;开启是租户显式选择。冷静期防"接管即加地址即提走"。
- 回滚:纯新增模型 + 一道可选断言;关掉 whitelistOnly 即回到原行为,无破坏性迁移。

## 8. 测试要点(betting_test E2E)
加合法/非法/跨 family/重复地址;whitelistOnly 开 → 未绑定拒 / 已绑定过冷静期过;冷静期内拒;关 → 自由提不回归;跨用户删拒。typecheck + docs:check + build 绿;双库 push。

## 9. 自查(4 面)
- [x] 正确性:提现放行前断言,账本/状态机不动;加地址支付密码闸门。
- [x] 复用:地址校验/支付密码/配置全复用,不造第二套。
- [x] 连带:新 family 字段无枚举(存字符串);config 新字段解析 + UI + 默认齐。
- [x] 边界/隔离:空/非法/跨 family/重复;严格 tenantId+userId;whitelistOnly 关不回归。

> 勘误(2026-09-20,PRD `2026-09-20-withdrawal-address-controls` · 台账 D-360):本文「冷静期(默认 0=关、嵌在白名单模式里、判定在 `assertWithdrawableTo`)」**已被推翻** —— 冷静期已与白名单脱钩、默认改为 24 小时、判定移入 `assertWithdrawalLimits`;`assertWithdrawableTo` 只剩白名单成员资格。以新 PRD 为准。
