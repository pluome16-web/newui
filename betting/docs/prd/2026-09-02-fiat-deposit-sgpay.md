# PRD · 法币充值(SGPay 代收)

> **状态见 `product-architecture.md` / `CHANGELOG.md`(定稿即冻结,本文不回改)。**
> 接口事实的首要参考:`docs/法币充值/README.md`(签名已验算;54 页原文同目录)。
> ⚠️ **开工前置(硬依赖)**:上述材料目前只在主工作树本地 master,未上远端 ——
> task-03 若开新工作树会拿不到(签名单测钉的示例值也在里面)。开工前先推/合上 master。
> 战役:`docs/campaigns/2026-09-02-法币充值支付/plan.md`,本单为 task-02。
> **v3(2026-09-02)**:两轮审查。v2 修四视角(资金/接口事实/复用/运营玩家)19 处;
> v3 修三视角(安全对抗/规模与故障/可测试性与自洽)22 处。真金 9 问拍板未动。

## 元信息
- 编号/日期:2026-09-02 · fiat-deposit-sgpay
- 提出人 / 负责人:PO / 执行会话(task-03 实现)
- 定稿日期:待 PO 审(真金 9 问已全部拍板)
- 关联模块(见 `modules.md`):充值(`deposits.ts`)· 账本(`ledger.ts`)· 租户配置(`tenant.ts`/`custody.ts`)· 出站地址闸(`outboundUrl.ts`)· 调度(`scheduler.ts`)· 玩家钱包页 · 后台充值列表/资金托管页

**已拍板前提(只细化,不推翻)**:D1 只做代收;D2 商户凭据租户级(写入只走 `updateTenantConfig`);D3 CNY/USD 牌价租户后台配、建单时锁定;D4 两种支付形态按返回字段非空判。接入缝:`/api/integrations/payments/[channel]` + `createDepositOrder`(不从 `getPaymentProvider()`/env 接)。

## 0. 关联与复用

| 已有模块 / 规则 | 关系 | 说明 |
|---|---|---|
| `deposits.ts` `createDepositOrder` | 扩展 | 通道校验、锁牌价、调 SGPay 下单、存支付表单;sgpay 单 `expiresAt=+2h`。不另起第二条建单路 |
| `deposits.ts` `creditFiatDeposit` | 扩展 | 锁行/幂等锚/奖金触发/depositIndex 全复用。**三处扩展全部限定 `channel==='sgpay'` 分支**:① 换算改用锁定牌价(535 行);② 入账不覆写建单锁定的 `fxRate`(580 行);③ 两个回退 fail-closed。**mock 与结算单导入路径一行不改**(`receivedAmount ?? requestedAmount` 的回退是那两条路的设计内行为,保留)——照 v2 措辞直改会把结算导入整条静默变砖,v3 勘误 |
| `scheduler.ts` `deposit-expire` cron | 复用 | 唯一的 EXPIRED 写入方(sgpay 单按行上 `expiresAt=+2h` 判);10 分钟粒度造成的 ≤10 分钟延标窗口内轮询多扫无害(各转换均条件更新) |
| **`outboundUrl.ts` `assertSafeOutboundUrl`** | **复用(v3 补,漏认的既有安全闸)** | 「租户在后台填地址、我方服务器拿它发请求」= SSRF 面,这个闸就是为此造的(RPC 节点/LLM 端点/告警 webhook 已接)。api 域名保存时必须走它(https + 禁内网/回环 IP 字面量 + 禁内嵌凭据);DNS rebinding 是该闸已登记的接受残余 |
| `/api/integrations/payments/[channel]` | 扩展 | sgpay 分支验签;**mock↔sgpay 双向 channel 断言**(现路由不读 channel,mock 秘钥今天能给任意单入账);回调路由加 `ipRateLimit`(防验签时序探测与告警刷屏) |
| `centralAuth.ts` `secretEquals` | 复用(v3 补) | sign 比对必须常数时间 —— 回调端点无认证,逐字节测时序可探出合法签名(MAC 验证时序攻击,不是密钥恢复那种「难利用」) |
| `updateTenantConfig` + `secretBox` | 复用 | 密文存储、锁内读改写、掩码展示,与 `setPayoutSecret` 同形;**mid 全平台唯一校验也要在锁内做**(应用层扫描有并发写竞态) |
| `rates.ts` 静态汇率(ADR-29) | 冲突,显式取舍 | sgpay 路径任何一步不回退到 `CNY: 0.14`;它留给 mock 链路 |
| `scheduler.ts` + `cronDegraded` + `crossTenantSweeps` | 扩展 | 兜底轮询 cron,容量护栏见 §3.5(**60 分钟租约会在单轮超时后放出并发轮次** —— 护栏必须让单轮远短于租约) |
| `DepositOrder` 模型 | 复用,**新增一条索引**(v3 改口,原「零 DDL」不成立) | `@@index([channel, status])` —— 轮询扫描现只有 `(channel, externalId)` 唯一索引沾边,回表过滤全部历史 sgpay 行,越用越慢。纯新增索引是 CI db job 已验过的最安全档。`externalId="<mid>:<no>"`;差额标记落既有 `reconStatus='MISMATCH'`(枚举语义就是它,索引/列表参数现成),差额明细才进 metadata |
| `clientIp.ts` / `mailer.ts absoluteUrl` | 复用 | IP 唯一取法;notify_url 域名来源(§3.2) |
| `src/components/wallet/DepositForm.tsx` + `/api/wallet/deposits` | 扩展 | 支付表单可取回(§3.7);按单查询 findOwnTx 模式 |
| 后台充值列表(`deposits.view`)/ 资金托管页(`settings.manage`) | 扩展 | 列/筛选/详情;配置区块 |
| `deploymentConfig.ts` 配置登记表 | 扩展 | SGPay 租户配置项登记(owner:'tenant') |
| change-map「改充值入账」/ 站内信 / 风控 | 遵守/复用 | 奖金触发与副作用不动 |

## 1. 背景与问题

平台只有加密充值真实可用;法币只有建单+结算单导入的桩。SGPay 材料已入库、签名已验算,接上「下单 → 支付 → 回调入账」,法币充值从桩变真。

## 2. 目标与非目标

**目标**:租户配好凭据与牌价后,玩家用 CNY 经任一已开通道充值,确认后自动入账 USD;全程幂等、可对账、失败有信号。

**非目标**:代付/法币提现(D1)· 平台级收单 · 实时汇率 · **多法币币种**(本期只 CNY;牌价 config 按币种 map 形状 `{CNY:"7.20"}` 存,真留扩展缝,加币种时不迁存量)· **单 SGPay 商户号**(一租户一商户,多商户分流/备份本期不做 —— `externalId` 已按 mid 命名空间化,将来加不贵)· UTR 收银台接口 · 玩家端 i18n(整体未实现)· 结算单导入旧路不动不删 · 回调突发不建队列(账本并发基线 ~650 笔/秒,高于 SGPay 可能的补发峰值一个量级)。

**容量假设(规模判断的依据,量级变了回头改这里)**:10 万日活 × 10% 日充值 ≈ 1 万实付/日;50% 弃单率 → 2 万建单/日;峰值 3× → 2,500 建单/小时;2h 在途窗口 → **峰值在途 CREATED ≈ 1,000–5,000 单**。

## 3. 功能与规则

### 3.1 租户配置面(资金托管页「法币支付 · SGPay」区块)

| 配置项 | 形态 | 规则 |
|---|---|---|
| 启用开关 | 布尔,默认关 | 打开时校验:凭据+牌价齐全且至少一条通道开启,失败逐项点名。**启用后每次保存都重跑同一套校验**(v3 补:否则启用后关掉唯一通道/清掉牌价,玩家端拿到已启用+零通道的破不变量)——违规保存被拒并提示 |
| api 域名 | URL | 必填;**保存走 `assertSafeOutboundUrl`**(不是自写「只允许 https」) |
| 商户 ID `mid` | 文本,限 `[A-Za-z0-9_-]`(要进 externalId,含 `:` 会解析歧义) | 必填;**全平台唯一,校验在 `updateTenantConfig` 锁内**(两租户同商户号 = 资金混账、对账对不上任何一家) |
| API 密钥 / 签名密钥 | 密文两把分开 | `encryptSecret`;尾 4 位掩码;可替换不可回显 |
| CNY/USD 牌价 | 按币种 map,`{CNY:"7.20"}` | 未配/≤0 拒建单(Q7) |
| 通道清单 | 数组:编码/展示名/开关(默认关,Q2)/限额(未配不许启用,Q3) | |
| 回调 IP 白名单 | 可空 | 空=不校验(Q4) |

**api 域名与两把密钥的变更 = 与出款密钥同级的敏感动作**(v3 补):除审计外,站内告警租户超管 —— 偷到 `settings.manage` 改域名指向自建服务器,是从「配置权」到「印钞」的越权升级(见 §3.5 信任锚与 §7)。

### 3.2 建单

1. 校验:启用+通道开+限额内+牌价已配;金额用 `toMinorUnits(amount,'CNY')`(拒 >2 位小数);发 SGPay 的串由分值经 `fromMinorUnits` 生成,全程无 `Number`。
2. **滥用闸(v3 补)**:每用户在途 CREATED sgpay 单 ≤3(超出提示先支付或等过期)+ 每用户日建单上限(可配)。理由:建单=免费让平台打 SGPay 下单接口,刷单会把我方商户号刷进对方风控黑名单(10114/10116),伤全租户;现有 `ipRateLimit` 按 IP 圈、换 IP 即绕。
3. 玩家 IP = `clientIp()`;null 拒绝建单;`TRUSTED_PROXY` 进联调 checklist。
4. 锁牌价:`metadata.lockedRate`/`lockedUsdCents` + `fxRate` 快照(方向:fxRate = 牌价倒数)。
5. 建单(`CREATED`,`expiresAt=+2h`)。**建单行先提交,再调 SGPay,externalId 事后单独 update —— SGPay HTTP 调用不得发生在任何数据库事务内**(v3 红线:否则每笔充值持连接 1–10 秒,高峰吃干连接池)。
6. 调下单:`order_no=DepositOrder.id`(重试复用);**HTTP 超时:下单 10s、查询/余额 5s(`AbortSignal.timeout`;Node fetch 默认无超时,SGPay 半挂时请求无限悬)**;`notify_url`/`return_url` = 请求 Host 经 `absoluteUrl` 拼出,**且该 Host 经 `resolveTenant` 解析出的租户必须等于会话租户**,不等拒绝建单(v3 补:防伪造 Host 把签名回调引到攻击者服务器)。
7. 返回:成功 → `externalId="<mid>:<no>"` + payForm 存 metadata;**10105 且 payForm 真丢** → 订单进「占位」子态(§3.7,**不给重试按钮** —— 同号重提按 #13 假设只会再撞 10105,给按钮=死循环);其他错误码 → FAILED + 可读提示。
8. HTTP 超时/网络错 → 留 CREATED,玩家端「支付信息获取失败(可重试)」子态。

### 3.3 金额换算(全程 BigInt)

```
rateScaled = 牌价字符串按 10^4 定点化的整数   ("7.20" → 72000)
usdCents   = (cnyCents × 10^4) / rateScaled   (BigInt 整除 = 向下取整)
```
- 例值单测:¥720.00@7.20 → 10000 分;¥100.00@7.20 → 1388 分。floor 宁少不多;两腿同值,账本必平;CNY 腿不进账本,汇差在账外(设计内)。
- 入账金额 = 回调确认金额 × 锁定牌价(Q1)。**sgpay 分支**两个回退 fail-closed:缺 `actual_amount` 拒入账留痕;缺 `lockedRate` 拒入账告警。**mock/结算导入路径的 requested 回退与静态汇率保留原样**。
- sgpay 单入账不覆写锁定 `fxRate`(580 行)。

### 3.4 回调入账(`POST /api/integrations/payments/sgpay`)

1. `data.order_no` → 订单行 → 租户与配置;mid 比对前双方 `String()` 归一。解析不到订单:仅日志,明写接受;**该来源计入回调路由的 `ipRateLimit`**。
2. IP 白名单(若配)不符 → 拒 + 审计。
3. **验签用租户签名密钥,sign 比对走 `secretEquals`(常数时间)**;失败 → 审计 + 400(Q8)。告警:同租户 10 分钟 ≥3 次验签失败/IP 拒 → 站内告警租户管理员;不挂 RiskFlag(玩家无辜)。
4. **判定只读 `data` 内(签名覆盖)字段;顶层 `code`/`message`/`utr` 仅存快照,不参与任何分支**(v3 补:顶层字段不在签名集合里,可被持样本者任意改写)。
5. 分支:`succeeded` → `creditFiatDeposit`(锁定牌价;对 FAILED/EXPIRED 照入 —— 钱已实付不拒收;SGPay 侧 failed 翻 succeeded 与否见 #19,方向不依赖答案);`failed` → 条件更新标 FAILED(`updateMany where status in ['CREATED']`);`inprogress` → 忽略(终态靠轮询兜)。
6. 应答:字符串 `ok`(纯文本);HTTP 码文档未说,按 200 实现联调复核;错误路径包成 JSON = 非 ok = 重发,正是 Q8 方向。
7. 入账调用包 `withTxRetry`(回调重试预算只有 5 次,死锁 500 白烧一次)。
8. **metadata 快照存回调 payload 时剔除 `sign`**(验完即无用)。

### 3.5 兜底轮询(新 cron)

- **反查按 `order_no`(=DepositOrder.id),不依赖 externalId** —— externalId 为空的单(下单响应丢失)正是要收敛的对象。
- 扫描:`channel='sgpay' AND status='CREATED'`(走新增 `@@index([channel, status])`);EXPIRED 由 `deposit-expire` 统一标,轮询不写过期状态。
- **容量护栏(v3 补,规模推演:串行 × 对方 ≥2s 限频 × 千级在途单 = 单轮几十分钟到几小时,还会在 60 分钟调度租约过期后叠出并发轮)**:
  - 每轮上限 200 单,`createdAt` 升序;
  - **逐单退避**:建单 5 分钟内不查(回调窗口,查也白查);此后按上次结果翻倍拉长该单下次查询间隔(10117/inprogress 各自退避,上限 15 分钟)—— 同时解决「僵尸单恒占前排饿死真单」;
  - 积压(符合条件未排上)数进 summary,超 3×每轮上限 → `DEGRADED_OF` 黄灯;单轮扫描量异常放大也黄(提示刷单)。
- **逐单 try/catch:单笔失败计数、不中止整轮**(异常抛穿=后面几百单全没查);入账同样包 `withTxRetry`。
- 结果:`succeeded` → 同一入账函数;`failed` → 条件更新;**10117 = 正常态**(不计降级、不标 FAILED,退避后继续);10118/10119 → 站内告警运营。
- **信任锚声明(v3 补)**:查询响应**无签名字段**(README §4),轮询入账的真实性依据 = TLS + 租户配置的域名 —— 所以 §3.1 的域名变更告警与出站闸是这条路的前置防线;联调确认响应到底有无 sign(#20),有则必验。
- 降级:连续整轮网络/凭据失败 → 黄灯;登记 `crossTenantSweeps.ts`。

### 3.6 后台运营面

- 充值列表:通道/CNY 金额/锁定牌价/实付/SGPay 单号;**差额单 = `reconStatus='MISMATCH'`**(复用枚举+索引+现成筛选参数,不发明新标记),差额明细进 metadata 详情;EXPIRED 筛选现页已有。
- **EXPIRED 的 sgpay 单详情加「向 SGPay 反查」按钮**(v3 补):SGPay 宕机窗口里「玩家已付款 + 5 次通知烧完 + 单已过期」是零自动路径的残余窗口 —— 反查到 succeeded 就走同一入账函数,复用查询客户端,改动很小;这颗按钮让玩家侧「已付款会自动入账」的承诺完全为真。
- 异常信号:差额筛选;验签失败/IP 拒 → 审计+阈值告警;解析不到订单 → 日志级接受;10118/10119 → 告警。
- 配置面:§3.1;「测试连接」按钮(调余额接口)。

### 3.7 玩家端(`/wallet/deposit` 法币段重做)

1. 通道选择(服务端下发含限额);未启用不出现;零通道态由 §3.1 的持续校验保证不可达。
2. 输金额 → 显示锁定牌价与预计 USD → 建单(在途 ≤3 闸的提示要可读)。
3. 支付视图六态(v3 拆分):`url` 跳转型 / 指引型(逐项复制、二维码、`pay_amount` 大字、缺项渲「—」)/ **「支付信息获取失败」(下单超时:给重试按钮,同 order_no)** / **「订单占位中」(10105 表单丢失:不给重试,提示等待或联系客服)** / FAILED(原因+重开)/ 超时(「若已付款到账后会自动入账」)。
4. **`url` 与 `qrCodeUrl` 渲染/跳转前断言 `https:` 协议**(纯函数,单测钉 `javascript:`/`data:` 被拒);qrCodeUrl 类型判断只看 URL 后缀,**不做服务端探测**(探测=对 SGPay 返回值的二次 SSRF)。指引型文本字段走 React 文本渲染(禁 `dangerouslySetInnerHTML`)。
5. 不做取消(Q9 已拍板 A)。
6. **订单视图可重建**:玩家侧按单取回 payForm/通道/`expiresAt`/锁定牌价;**白名单字段下发**(metadata 含回调快照不整包透出);**按单查询 where 必须同时含 `tenantId`+`userId`(findOwnTx 模式)**。
7. CNY 单口径格式化纯函数 + `usdDisplayGuard` 扩 CNY 守卫。
8. 金额 `font-mono`;新图标进 `icons.tsx`;不写裸色值。

### 3.8 对账

- 日汇总(通道/笔数/CNY 合计/USD 合计/**手续费合计**)对 SGPay 商户后台;`deposit_time` 秒级 ×1000,failed 空串容忍;**归日显式 UTC+8**(#17);**商户余额净增 = Σactual_amount − Σfee**。
- 「测试连接」+ 对账视图显示商户余额(截至时间;`poll_interval ≥ 2s`)。
- 不做自动逐笔对账。

## 4. 验收标准

- [ ] 正常路径:配置→建单→回调 succeeded→按锁定牌价入账、账本平、奖金触发、站内信
- [ ] 幂等:回调重放 ×5 只入账一次;轮询/回调并发只入账一次
- [ ] 锁牌价:改牌价不影响在途单;断言连 `fxRate` 一起钉(580 行覆写点)
- [ ] **旧路径回归(v3 补)**:`mock-fiat-bank` 建单→回调→入账、结算单导入匹配入账,行为与改前一致(静态汇率、requested 回退照旧),既有法币用例全绿 —— sgpay 三处扩展照 v2 措辞直改会把结算导入静默变砖
- [ ] 两种形态渲染;字段判形态不依赖通道编码;`url`/`qrCodeUrl` 拒非 https(单测钉 `javascript:`)
- [ ] 验签:错签拒+有痕+常数时间比较;纯函数单测钉文档示例值
- [ ] fail-closed 全集:未启用/缺凭据/缺牌价/通道关/超限/无 IP/缺 actual_amount/缺 lockedRate/Host 不归属本租户/在途超 3 单 → 全拒且提示明确
- [ ] **启用后的持续校验**:启用状态下关掉唯一通道/清牌价的保存被拒
- [ ] mock 分支动不了 sgpay 单(双向 channel 断言,HTTP 级 E2E —— 聚合器需给实例与脚本注入 `PAYMENT_WEBHOOK_SECRET`,现状 scripts/ 零引用 = mock 法币回调本就零 E2E,顺带补上)
- [ ] FAILED/EXPIRED 后迟到回调照入;**条件更新验收用顺序化等价形式**:先入账成 CREDITED → 再投 failed 回调 → 断言仍 CREDITED(真并发交错不可确定性构造;updateMany 原子性使该顺序恰覆盖竞态败者路径)
- [ ] 10117:判据落 `cronDegraded` 纯模块单测(不黄),E2E 钉接线
- [ ] 隔离:回调按订单行定租户;A 租户密钥验不过 B 租户单;mid 归一化;**玩家 A 查玩家 B 的单号 → 404**
- [ ] 权限:配置面 `settings.manage`;密钥不回显;敏感变更(域名/密钥)有审计+告警
- [ ] 实机三条:custody 配置区块 / deposits 列与筛选 / 玩家六态

## 5. 影响模块 / 改动点

- [ ] **schema:一条纯新增索引 `@@index([channel, status])`**(v3 改口,原「零 DDL」在轮询扫描面上不成立;纯加索引是 db push 放行档)+ `fxRate` 注释 → 同步 `data-model.md`
- [ ] `src/lib/sgpaySign.ts`(纯):签名/验签/换算/URL 协议断言 + 单测
- [ ] `src/lib/sgpay.ts`(server-only):HTTP 客户端(**超时 10s/5s;错误日志只记 URL 路径+HTTP 状态+错误码,禁止 dump 请求头与请求体 —— api-key 在头里,dump 即泄漏**)、配置读取、配置校验
- [ ] `src/lib/deposits.ts`:建单 sgpay 分支(§3.2,含在途闸);`creditFiatDeposit` 三处扩展**全带 `channel==='sgpay'` 限定**
- [ ] 配置写入:`patchFiatPay`(锁内含 mid 唯一校验)+ 掩码视图 + `assertSafeOutboundUrl` + 敏感变更告警
- [ ] 回调路由:sgpay 分支(secretEquals 验签/`ok` 应答/`withTxRetry`/ipRateLimit)+ 双向 channel 断言
- [ ] `scheduler.ts`:轮询 cron(容量护栏/逐单隔离/退避)+ `DEGRADED_OF` + `crossTenantSweeps` 登记
- [ ] 后台:custody 配置区块;deposits 列/详情/MISMATCH 筛选/**EXPIRED 反查按钮**
- [ ] 玩家:`src/components/wallet/DepositForm.tsx` 六态;`/api/wallet/deposit` GET 通道清单;`/api/wallet/deposits` 白名单扩展(findOwnTx)
- [ ] CNY 格式化纯函数 + `usdDisplayGuard` 扩展
- [ ] `deploymentConfig.ts` 登记 SGPay 配置项
- [ ] 权限/导航:无新增
- [ ] 文档:`flows.md`、`integrations.md`、`product-architecture.md`、`data-model.md`、`handover-deployment.md`(新 cron + `TRUSTED_PROXY` + `PAYMENT_WEBHOOK_SECRET` 聚合器注入 + 租户一次性配置)、`knowledge-base-player.md`、`features.gen.py` ROWS、`modules.md`、`CHANGELOG.md`;`docFacts` 任务计数同步
- [ ] 测试:单测 + E2E(§4 全集)+ 聚合器登记

## 6. 数据 / 隐私 / 合规

密钥密文入 config,不回显;**出站请求头含明文 api-key,错误日志纪律见 §5**;回调快照剔除 `sign` 后存 metadata(payer_name 保留供对账),不经玩家接口下发;玩家 IP 传 SGPay 是文档要求。

## 7. 风险与回滚

- 回调伪造:验签(常数时间)+ 可配 IP 白名单 + 金额绑定确认值 + 幂等锚 + channel 互斥 + 只读签名覆盖字段。
- **轮询信任锚(v3 明写的接受项)**:查询响应无签名,轮询入账依据 = TLS + 租户配置域名。防线 = 出站闸(内网打不了)+ 域名/密钥变更告警 + mid 比对;残余:拿到 `settings.manage` 且改域名不被察觉的窗口 —— 告警就是为压缩这个窗口。
- SSRF:api 域名走 `assertSafeOutboundUrl`;qrCodeUrl 不做服务端探测。
- 滥用:在途 ≤3 + 日上限 + 轮询量黄灯。
- 汇率:牌价运营自担(D3);锁定隔离在途单。
- 回滚:一条索引可留,关启用开关 + revert 代码即回滚,无库上残骸。

## 8. 测试要点

**E2E 打桩方案(v3 补,task-03 不许另行发明)**:照 `e2e-llm.ts` 先例 —— 脚本内 `http.createServer` 起本地 SGPay stub,**经 `updateTenantConfig` 把该测试租户的 api 域名指向 stub**(顺带验证「域名可配→客户端读配置→出站」整条真路);`assertSafeOutboundUrl` 会拦 `http://127.0.0.1`,照 `LLM_E2E_ALLOW_LOCAL` 的形状开显式逃生开关(如 `SGPAY_E2E_ALLOW_LOCAL`),**并单独一条断言验证闸本身还在生效**。禁止绕过 `sgpay.ts` 客户端直调 `creditFiatDeposit` 冒充全链路。
单测:签名(文档示例)、换算例值、URL 协议断言、限额、mid 归一化、配置校验、退避口径(纯模块)。
E2E:§4 全集;重点:fxRate 不覆写 · mock 秘钥打 sgpay 单被拒(HTTP 级,聚合器注秘钥)· 旧路径回归 · 顺序化条件更新 · 10117 不黄 · stub 下全链路建单→表单→回调→入账。

## 9. 真金决策(9 问全部已拍板,2026-09-02)

| # | 问题 | 拍板 |
|---|---|---|
| Q1 | 实付≠下单额 | 按 `actual_amount` 自动入账 + 差额标记(落 `reconStatus='MISMATCH'`) |
| Q2 | 通道默认开关 | 默认关 |
| Q3 | 未配限额 | 不许启用 |
| Q4 | IP 白名单未配 | 不校验,只靠验签 |
| Q5 | 轮询 | 2 分钟一轮、2 小时放弃(落地为 `expiresAt=+2h` 与过期 cron 合一;v3 加容量护栏不改拍板语义) |
| Q6 | return_url | 传,跳回订单视图 |
| Q7 | 牌价未配 | 拒绝建单 |
| Q8 | 错签应答 | 400,让它重发 |
| Q9 | 取消订单 | 不做(超时收敛) |

## 10. 待确认(SGPay/商务)→ 假设与改点

#1–#12 见 README §9(api 域名、沙箱、限额、通道语义、补发、notify_time、形态条件、差额场景、pay_amount、回调 IP、限频、mid 类型);v2 增 #13–#19;v3 增 #20:

| # | 待确认项 | 假设先行 | 假设错了改哪 |
|---|---|---|---|
| 13 | 同 order_no 重复提交返回什么 | 只报 10105、表单救不回 → 占位态不给重试 | 返回原表单 → 10105 分支取表单,占位态取消 |
| 14 | order_no 长度/字符集 | cuid 可用 | 改生成一处 |
| 15 | CNY 通道认不认 return_url(两页矛盾) | 认;首笔联调验 | 不认 → CNY 不传 |
| 16 | 下单要不要 name(逐通道) | CNY 不需要 | 通道配置加开关 + 玩家端一格 |
| 17 | SGPay 后台切日时区 | UTC+8 | 改归日参数 |
| 18 | qrCodeUrl 语义 | 双兼容(仅看后缀) | 无需改 |
| 19 | failed 会不会翻 succeeded | 来了就入,方向不依赖答案 | 无需改 |
| **20** | **查询接口响应有没有 sign**(README §4 未见;轮询入账信任锚系于此) | 无 → 信任锚 = TLS+配置域名(§7 接受项) | 有 → 轮询入账前必验,改 `sgpay.ts` 一处 |

## 11. 联调 checklist(v3 补 —— 真金联调当天照此打勾,不用重扫全文)

- [ ] `TRUSTED_PROXY` 已开且 `clientIp()` 返回真实 IP(§3.2·3)
- [ ] 首笔用最小金额真金(#2 无沙箱假设)
- [ ] 回调应答 200+`ok` 被 SGPay 认可、错签 400 触发重发(§3.4·6,#B5)
- [ ] `notify_time` 用报文实际值验签通过(#6)
- [ ] CNY 通道带 `return_url` 不报 10103,跳回生效(#15)
- [ ] 每个开通通道:形态(url vs 卡号/二维码)、qrCodeUrl 语义、pay_amount 是否带尾数(#4/#9/#18)
- [ ] 实付≠下单额构造一笔,MISMATCH 标记与入账金额正确(Q1)
- [ ] 查询接口响应有无 sign(#20);限频实测(#11)
- [ ] name 不传的通道掉单观察(#16)
- [ ] SGPay 商户后台切日时区核对(#17)

## 定稿前自查

- [x] 正确性/资损:两轮审查后,资金主线(幂等/锁行/迟到入账/条件更新/旧路径回归)全部有验收条款;轮询信任锚不对称已声明为接受项并配防线
- [x] 与既有模块重叠:v2 补 4 处、v3 再补 3 处漏认的既有机制(出站闸/常数时间比较/MISMATCH 枚举)—— §0 表两轮后覆盖完整
- [x] 改动点连带:文档/登记/聚合器注入/索引 DDL 全列;E2E 打桩方案指定先例,不留给实现发明
- [x] 边界/失败/权限/隔离:失败路径逐条有信号或明写接受;滥用闸/SSRF 闸/协议白名单/IDOR 断言齐备
