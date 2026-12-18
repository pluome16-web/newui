# EliteHubz 接入 · `/start` 接口 HTTP 500 排查报告

> ⚠️ **本报告的核心结论已被当日晚间排查推翻(2026-08-27 补注)**:「任何合法参数均返回 500」**不成立** ——
> 同一游戏 `Demo=true` 返 200、`Demo=false` 返 500,签名/站点/时间戳整条链全对,
> 指向**对方未登记我方 Callback URL**。最新状态以 `docs/product-architecture.md` §H 为准。

**站点:**GMOPUS(Site Code: `EH479`)· **环境:**Staging · **报告日期:**2026-08-18

---

## 一、问题概述

调用 `POST /api/sm/services/start` 启动游戏时,**任何合法参数均返回 HTTP 500、响应体为空**。
同一密钥、同一签名方式调用其余接口(`/games`、`/providers`、`/allproviders`)均正常返回 200。

该问题自 2026-08-17 首次测试起持续存在;**贵方为我方配置 API IP 之后复测,现象不变**。

## 二、完整请求与响应报文(最近一次复现)

### Request

```
POST https://product-api-staging.thisiscallbackurl.com/api/sm/services/start
X-Sign: Hafv6nZ6dBaC4HTguZq6U179/Gyrl2LYAOLOY9TRQu0=
X-Ts: 1786982589312
Content-Type: application/json
Accept: application/json

{"SiteCode": "EH479", "GameCode": "PRGM_vswayspowzeus", "AuthToken": "probetok00000000abcd", "Platform": 1, "Demo": false, "Lang": 1, "BackUrl": "https://example.com/back", "Orientation": 1}
```

签名用排序查询串(便于贵方核对签名):

```
AuthToken=probetok00000000abcd&BackUrl=https%3a%2f%2fexample.com%2fback&Demo=false&GameCode=PRGM_vswayspowzeus&Lang=1&Orientation=1&Platform=1&SiteCode=EH479|1786982589312
```

### Response

```
HTTP/2 500
Date: Mon, 17 Aug 2026 16:03:10 GMT
Content-Length: 0
CF-RAY: a2c9e843ed0ebd93-LHR
Server: cloudflare

(响应体为空,0 字节)
```

> **`CF-RAY: a2c9e843ed0ebd93-LHR`** 可用于在贵方日志中直接定位这条请求。

## 三、我方已完成的排查(均已排除)

| # | 排查项 | 方法 | 结果 |
|---|---|---|---|
| 1 | 请求参数 | 按贵方文档 §2.1 逐字段核对:8 个字段齐全、类型正确、无多余字段;`AuthToken` 为 20 位字母数字;`Lang` 为 INT | ✅ 符合文档 |
| 2 | `BackUrl` 取值 | 分别用 `example.com`、真实站点地址、贵方自有域名测试 | 结果相同,均 500 |
| 3 | 参数变体 | `Demo` true/false、`Platform` 1/2、`Orientation` 1/2、`Lang` 1/2、`AuthToken` 长短 | 结果相同,均 500 |
| 4 | **是否个别游戏/厂商未启用** | 从贵方 `/games` 清单中**每家厂商取一款真实游戏**,遍历全部 13 家(DG/EVOG/HSW/IBC/IOUT/JDB/JILI/NLC/NTNT/PRGM/REDT/SBOBET/SPRIBE) | **13/13 全部 500,无一例外** —— 非游戏级/厂商级问题 |
| 5 | 签名与密钥 | 同一密钥调 `/games` 等三接口均 200;故意破坏签名会得到规整的 `{"Code":907}` | ✅ 签名链路正常 |
| 6 | API IP 白名单 | 贵方配置完成后复测 | 现象不变 |

## 四、关键证据:异常发生在贵方校验层**之后**

我方实测到贵方服务端存在清晰的三层响应分界:

| 请求状态 | 贵方响应 |
|---|---|
| 签名不正确 | HTTP 400 · `{"Code":907,"Message":"","Value":null}` |
| 签名正确、游戏码无效 | HTTP 400 · `{"Code":905,"Message":"Invalid GameCode."}` |
| 签名正确、参数全部合法 | **HTTP 500 · 空响应体** |

即:我方请求**已通过贵方的验签与参数校验**,异常发生在其后的启动编排环节
(未被捕获的服务端异常,故响应体为空)。

## 五、我方的疑点(按可能性排序)

1. **Seamless Callback URL 从未登记。** 开户流程中未被要求提供回调地址,BO 后台亦无此配置项。
   无缝钱包站点若缺回调配置,启动编排时读到空配置抛出未捕获异常,与观察到的空 500 完全吻合。
   **我方回调地址为:`http://137.66.5.186/api/integrations/elitehubz/wallet`,请协助登记。**
2. 站点的 Seamless 钱包侧初始化不完整(账号已建,但 wallet/launch 相关配置未完成)。
3. 贵方与上游厂商之间的**站点映射或凭据**未生效(贵方调用上游所用的密钥/账号在 staging
   缺失或配错)—— 13 家厂商全部失败,与「共享的上游凭据层异常」同样吻合。

> 补充说明:**我方密钥错误已实验排除** —— 在 `/start` 本接口上,故意破坏签名会得到规整的
> `907`,而合法请求得到 500;若我方密钥不对,所有请求都应是 907。贵方不必往此方向排查。

## 六、请贵方协助

1. 按 `CF-RAY: a2c9e843ed0ebd93-LHR`(2026-08-17 16:03:10 GMT)查看服务端日志中的异常堆栈;
2. 确认第五节疑点 1(Callback URL 登记)并告知登记流程;
3. 若为配置问题,建议该情形返回带 `Code/Message` 的 400 而非空 500 —— 便于双方快速定位。

如需我方实时配合复现,请随时联系,我方可在一分钟内按任意参数重发请求。

---

### 附:我方签名实现(供核对)

```
X-Sign = Base64( HMAC-SHA256( SecretKey, 排序查询串 + "|" + X-Ts毫秒时间戳 ) )
```

- 键按序数升序;URL 编码十六进制小写;布尔转小写;空值剔除 —— 与贵方文档 Signature Signing
  章节的样例完全一致(我方已按该样例复算命中期望值 `EZIQz1iMwCd9zG3twNdKFqqxe/VQt+D1D0jg0mnXm7k=`)
- 密钥使用开户邮件提供的 API Key(32 位)
