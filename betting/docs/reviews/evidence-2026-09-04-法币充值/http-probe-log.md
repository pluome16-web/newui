# HTTP / 浏览器实机原始记录 · G2 法币充值

实例:快照 `e10a9ae` 自建构建(`npx next build`,`EXIT=0`,`.next` 在快照目录内,**主工作树未触碰**),
`npx next start -p 3202`,`DEFAULT_TENANT_SLUG=g2-review-fiat`、`SGPAY_E2E_ALLOW_LOCAL=1`、`PLATFORM_ADMIN_HOST=''`。
身份核对(纪律 ①′):`lsof -nP -iTCP:3202` 得 pid 37094,`ps -o ppid` = 37062 = 本会话 spawn 的那个进程。
库:`betting_test`(5601),自建租户 `g2-review-fiat` + 玩家 `g2alice` + 租户超管 `g2op@review.local`,**跑完整租户删除**。

## FP-01 少付到账(¥720 单打 ¥300 回调)

```
# 建单
{"orderId":"cmtmqrs5h0000153io9ps7gi8","status":"CREATED","amount":"720.00"}
# 浏览器 /wallet/deposit(法币页签,CREATED 态)
订单 #cmtmqrs5 · ¥720.00
锁定牌价 ¥7.20/USD · 预计到账 $100.00
# 真签名回调(经真实例 HTTP)
HTTP 200 ok
# 库
status=CREDITED  creditedUsdCents=4166  reconStatus=MISMATCH
metadata.sgpayCredit = {providerNo:"SGg2b", receivedAmount:"300.00", receivedCurrency:"CNY", snapshot:{...}}
# 5 秒轮询后同一个页面(未刷新)
可用余额 $41.66 → $83.32
订单 #cmtmqrs5 · 实付 ¥300.00
已到账 $41.66
✅ 已到账,余额已更新
你实际支付 ¥300.00,与下单金额 ¥720.00 不一致 —— 已按实际支付金额入账。如有疑问请联系客服并提供订单号。
# 控制台
仅 3 条 401,全部来自**登录前**的 POST /api/track;登录后同一接口 200。充值页自身零报错。
```

## FP-02 入账被 fail-closed 拒(actual_amount=0.05 → 换算 0 分)

```
HTTP 400 {"ok":false,"error":"金额无效"}
# 库
status 仍 CREATED(未入账);metadata.creditBlocked = {"at":"…","via":"webhook","reason":"金额无效"}
AuditLog: sgpay.callback.creditRejected
Notification: audience=OPERATORS senderLabel=法币支付 title=「SGPay 充值卡单:需人工处理」
# 玩家页(5 秒轮询后自动换文案)
我们收到了这笔订单的支付通知,但其中的金额信息无法自动核对,已转人工处理。
请不要重复支付 —— 请联系客服并提供下方订单号,我们会尽快为你入账。
[订单号] [复制单号] [返回充值]
# 「叫人」真的到得了人:租户后台 /admin/notifications → 平台通知 · 1 条未读
标题、正文、时间全部在页面上(截图见报告正文引述)
# 告警去重(同一进程内)
再发 2 次同单 creditRejected → OPERATORS 通知 delta = 0;creditRejected 审计 4 条(审计不去重,对)
```

## FP-03 同单二次到账

```
# 先按 ¥720 足额入账:CREDITED / creditedUsdCents=10000 / reconStatus=NOT_REQUIRED / 余额 8332→18332
# A 同号同额重发(SGPay 正常重试)
HTTP 200 ok → 通知 delta 0 · 审计 delta 0 · 余额不变 · reconStatus 仍 NOT_REQUIRED   ← 正常的不许黄 ✅
# B 不同单号 + 不同金额(SGfp03b / 360.00)
HTTP 200 ok
余额 18332 → 18332(**没有重复入账**)
reconStatus → MISMATCH
AuditLog: sgpay.callback.duplicateArrival
  metadata = {"via":"webhook","diff":"通道单号 SGfp03a → SGfp03b · 实付金额 720.00 → 360.00"}
metadata.sgpayDuplicates = [{at, via:"webhook", diff:"通道单号 SGfp03a → SGfp03b · 实付金额 720.00 → 360.00"}]
Notification(OPERATORS): 「SGPay 同一订单二次到账」+ 人话差异描述 + 该按什么
首次入账证据 sgpayCredit(providerNo=SGfp03a / receivedAmount=720.00)**未被第二次覆盖**
```

## FP-08 限流:已修分支 vs 未覆盖到的同类分支(对照组)

```
# 对照组 A —— mid 不匹配(本批已修):连发 40 次无签名回调
应答码 400×30 → 429×10
midMismatch 审计 delta = 30(封顶生效)                                   ✅

# 对照组 B —— configBroken(本批未覆盖的第 6 个拒绝出口):
#   先把租户 fiatPay.sgpay.signKey 密文改坏(模拟 CUSTODY_ENC_KEY 轮换),再连发 40 次
应答码 400×40(一次 429 都没有)
sgpay.callback.configBroken 审计 delta = 40(**无封顶**)                  ← 验收发现 R-1
```

## 后台充值订单页(运营从告警走过来的落点)

```
待到账法币(已下单未确认) $100.80        ← 一张 ¥720 在途单,按锁定牌价应为 $100.00
                                          静态汇率表换算的痕迹,= 盘点 FP-05(本批明确不修,已进任务池)
单号        方式  链/通道  用户     金额        入账(USD)  牌价  实付(CNY)  状态    对账  操作
cmtmqxhn…  法币  alipay  g2alice  720.00 CNY  100.00     7.20  720.00     已加值  差异  冲正
cmtmqt3f…  法币  alipay  g2alice  720.00 CNY  —          7.20  —          待支付  —     向 SGPay 反查   ← 卡单
cmtmqrs5…  法币  alipay  g2alice  720.00 CNY  41.66      7.20  300.00     已加值  差异  冲正
```
告警正文让运营「到充值订单找到这张单,点『向 SGPay 反查』」—— 该按钮在这一行上真的存在。
