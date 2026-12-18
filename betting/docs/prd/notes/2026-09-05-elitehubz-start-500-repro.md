# EliteHubz `/start` 500 · 可复现报文(2026-09-05)

> 给对方技术的复现材料。**接续 `2026-08-18-elitehubz-start-500-report.md`**,
> 并**推翻其 2026-08-27 补注**(「`Demo=true` 返 200、`Demo=false` 返 500」今日完全不复现)。
> 站点码 `EH479` · 接口 `https://product-api-staging.thisiscallbackurl.com` · 我方出站 IP `175.139.204.135`(贵方此前已配置白名单)

## 1. 一句话

**同一套凭据下,贵方所有只读接口正常返回 `Code=0`,而 `/api/sm/services/start` 对任何合法请求返回
HTTP 500 且响应体为空(`content-length: 0`)。** 500 来自贵方源站(经 Cloudflare 透传,
`cf-cache-status: DYNAMIC`),不是 Cloudflare 拦截。

## 2. 关键证据:贵方的校验器读得懂我们的请求,崩在校验之后

同一次会话、同一套凭据、只改一个变量:

| 变量 | HTTP | 响应体 |
|---|---|---|
| 错误的 SiteCode | 400 | `{"Code":907,"Message":"","Value":null}` |
| **错误的 GameCode** | 400 | **`{"Code":905,"Message":"Invalid GameCode."}`** |
| 错误的签名密钥 | 400 | `{"Code":907,"Message":"","Value":null}` |
| **全部正确** | **500** | **`<空>`** |

→ 请求通过了**签名 → 站点码 → 游戏码**三道校验;**只有在一切都正确时**才 500。

## 3. 失败请求的完整报文

    【失败:启动游戏 HSW_201325】  2026-09-05T09:04:53.709Z
    ==============================================================================
    --- REQUEST ---
    POST https://product-api-staging.thisiscallbackurl.com/api/sm/services/start
    X-Sign: lcHBRxlowyQaiMozLfIzA0RLDqzl687ldkEg/WX779A=
    X-Ts: 1788599093709
    Content-Type: application/json
    Accept: application/json
    User-Agent: Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36

    签名基串 (sorted query, 签名 = HMAC(base + X-Ts, ApiKey)):
    AuthToken=45dd6f3876971a25e440&BackUrl=http%3a%2f%2flocalhost%3a3000%2fgames&Demo=false&GameCode=HSW_201325&Lang=1&Orientation=1&Platform=1&SiteCode=EH479

    Body:
    {
      "SiteCode": "EH479",
      "GameCode": "HSW_201325",
      "AuthToken": "45dd6f3876971a25e440",
      "Platform": 1,
      "Demo": false,
      "Lang": 1,
      "BackUrl": "http://localhost:3000/games",
      "Orientation": 1
    }

    --- RESPONSE ---  (236 ms)
    HTTP 500 Internal Server Error
    cf-cache-status: DYNAMIC
    cf-ray: a36411b07930fde2-SIN
    connection: keep-alive
    content-length: 0
    date: Sat, 05 Sep 2026 09:04:53 GMT
    nel: {"report_to":"cf-nel","success_fraction":0.0,"max_age":604800}
    report-to: {"group":"cf-nel","max_age":604800,"endpoints":[{"url":"https://a.nel.cloudflare.com/report/v4?s=CQGFq%2Fh%2Fxu8FUkaDJvWZlS%2BekujFRlvfOBLh1O6H8I5fZHm5Wa%2BE%2B1e8PdymehM271gZrAymVwLvzZCBXkHRp7WPL%2BSccYSr7wsB4bUbGmaUkoiMMPM1RTGuAMCbw%2FYfnrrjFj8fQGdIFwowfnFfOfIrUNJl%2FhGH9ldt"}]}
    server: cloudflare

    Body (0 bytes):
    <空>

**请用 `cf-ray: a36411b07930fde2-SIN` 在贵方日志里定位这次请求。**

## 4. 对照:同一凭据、同一签名算法,只读接口成功

    GET /api/sm/services/providers?SiteCode=EH479
    → HTTP 200 · cf-ray a36411b40927fcef-SIN · {"Code":0,"Message":"","Value":[{"Code":"HSW",...}]}

目录接口 `POST /api/sm/services/games` 亦正常,今日拉到 3366 条。

## 5. 已由我方排除的因素(逐项实测)

| 排除项 | 做法 | 结果 |
|---|---|---|
| 个别游戏 / 厂商 | HSW · JDB · JILI · PRGM 各取一款 | 八次全 500 |
| `Demo` 通道 | true / false 各一遍 | 都 500 |
| `BackUrl` | 公网地址 · localhost · example.com · 空串 | 都 500 |
| 签名 / 密钥 / 站点码 | 只读接口同凭据全通 | 非此原因 |
| 我方客户端版本 | 两个环境的请求载荷逐字节相同 | 非此原因 |

## 6. 我方观察到的一个差异,恳请贵方核实

**同一时刻(2026-09-05 17:00–17:01 GMT+8)**:
- 我方**演示环境**(出站 IP `137.66.5.186`)启动 `eh:HSW_201325` **成功**;
- 我方**开发机**(出站 IP `175.139.204.135`,贵方此前已配置白名单)启动同一款游戏 **500**。

两者使用**同一站点码 `EH479`、同一接口地址、同一签名密钥、逐字节相同的请求载荷**。
→ `/start` 疑似对不同来源 IP 行为不同。请协助确认 `175.139.204.135` 是否确实在
`/start` 这条路径的白名单内(只读接口显然已放行)。

## 7. 两点请求

1. **定位并修复** `cf-ray: a36411b07930fde2-SIN` 这次请求的服务端异常;
2. **500 空响应体请改成业务错误码。** 贵方码表里已有 905 / 907 等,而 `/start` 在被拒时
   返回 500 + 零字节,调用方无法自诊断 —— 我方为此累计排查两天以上。
