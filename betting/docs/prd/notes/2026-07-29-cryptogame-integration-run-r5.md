# 联调进展与问题清单 · 第五轮(2026-07-29 首次真实联调)

> 📁 **对外往来稿 · 存档冻结(2026-08-27 统一补注)。** 定版口径以代码与 `docs/product-architecture.md` 为准;往返全史按本目录文件名日期顺读。

> 致 crypto-game-backend 团队。
>
> 今天进行了首次真实联调。**贵方修正 `wallet_base_url` 后,启动链路已全线打通** —— 感谢快速响应。
> 本文汇报已验证通过的部分,并提出 **3 个待贵方处理的问题**(前 2 项阻塞后续验收)+ 1 个运营口径问题。
>
> 每项格式:**【现象】→【复现步骤与原始报文】→【请贵方处理/确认】**,方便逐条回复。

联调环境:我方 `http://192.168.0.18:3000` · 贵方沙箱 `http://192.168.0.114:8080` · 商户 `op_demo` · 币种 USD

---

## 一、已验证通过(供贵方核对)

| 项目 | 结果 |
|---|---|
| `POST /provider/game/launch`(我方发起) | ✅ 成功,135ms 返回 `gameUrl` + `session` |
| 贵方回调我方 `/authenticate` | ✅ 到达并通过双向 HMAC 验签,我方正确返回玩家身份、币种 USD、余额 |
| 我方入站 IP 白名单 | ✅ 已放行贵方 `192.168.0.114`;贵方今日的自测 curl 我方日志亦有记录 |
| `POST /provider/recon/transactions`(逐笔流水) | ✅ 通(`from`/`to` 毫秒时间戳 + `cursor` + `limit` + `status:CONFIRMED`) |
| `POST /provider/recon/settlement`(月度结算单) | ✅ 通,返回 `2026-07` 完整数据(14 笔、13 款游戏、`payable: 0.15`) |

### 关于回调地址的问题根因(已解决,存档备查)

首次 launch 贵方返回 `{"code":5000,"message":"平台鉴权暂不可用"}`,而我方**未收到任何回调请求**。
经贵方确认为 `op_demo.wallet_base_url` 配置缺少路径后缀,修正后即通:

- 旧值:`http://192.168.0.18:3000`
- 新值:`http://192.168.0.18:3000/api/integrations/cryptogame/wallet`

---

## 二、待处理问题

### Q1 【阻塞·最高优先】`launch` 返回的 `gameUrl` 是占位域名,无法进入游戏

**现象**:launch 调用成功,但返回的地址域名不存在,浏览器打不开,因此**无法进行真实游戏**,
`bet` / `win` / `rollback` 三条钱包回调至今一次都没有被触发过。

**原始报文**:

```
请求:POST /provider/game/launch
{"token":"<我方铸发>","gameCode":"cryptobaccarat","currency":"USD","lang":"zh","platform":"web"}

响应:{"code":0,"data":{"gameUrl":"https://games.example.com/launch?session=e2a5d2ee...","session":"..."}}
                                        ^^^^^^^^^^^^^^^^^ 该域名无法解析
```

**影响**:贵方验收清单 §12 的 12 条用例中,基础链路 1–4、幂等异常 5–8、对账 9–11 全部依赖真实下注,
目前**一条都无法执行**。这是当前联调的唯一总阻塞点。

**请贵方处理**:提供以下任一方式即可:
1. 沙箱可访问的真实游戏前端地址(最理想,可完整走通玩家链路);或
2. 沙箱模拟下单的触发方式(后台按钮 / 接口 / 脚本 / 指定的测试游戏码),由贵方或我方触发,
   使贵方系统真实向我方发起 `bet` / `win` / `rollback` 回调。

若采用方式 2,烦请一并说明**如何构造以下场景**,它们是我方必须验证的:
一注多次派彩(1 BET : N WIN)、部分回滚、多笔回滚、重复推送(幂等)、贵方判失败的注。

---

### Q2 【阻塞】`/provider/recon/daily-statement` 对任何合法日期均返回 5000

**现象**:传合法日期一律返回「系统繁忙」;而传错误格式时能正确返回 1008,说明**参数已被接受,
是后续处理逻辑出错**。

**复现步骤与原始报文**(已试 4 个日期,结果一致):

```
POST /provider/recon/daily-statement   {"settleDate":"2026-07-28"}  → {"code":5000,"message":"系统繁忙"}
POST /provider/recon/daily-statement   {"settleDate":"2026-07-27"}  → {"code":5000,"message":"系统繁忙"}
POST /provider/recon/daily-statement   {"settleDate":"2026-07-25"}  → {"code":5000,"message":"系统繁忙"}
POST /provider/recon/daily-statement   {"settleDate":"2026-07-01"}  → {"code":5000,"message":"系统繁忙"}

对照(格式错误时正常报错,证明参数被接受):
POST /provider/recon/daily-statement   {"settleDate":"20260728"}    → {"code":1008,"message":"settleDate 非法,应为 yyyy-MM-dd"}
POST /provider/recon/daily-statement   {"date":"2026-07-28"}        → {"code":1008,"message":"settleDate 非法,应为 yyyy-MM-dd"}
```

**补充线索**:同一时间 `/provider/recon/settlement` 的 `2026-07` 月单**正常返回**,其中
`dailyStatements` 字段列出了 31 个日单编号(`stmt_op_demo_20260701` … `stmt_op_demo_20260731`),
说明日单数据在贵方侧是存在的。

**影响**:日对账单是双方逐日核对的基准,也是月度应付额的组成部分。我方对账调度任务当前无法取到贵方日单。

**请贵方处理**:查询该接口服务端日志并修复;修复后告知我方,我方重跑验证。

---

### Q3 【需确认】月度结算单中出现游戏 `threedragons`,不在我方已知的 12 款清单内

**现象**:`/provider/recon/settlement` 返回的 `byGame` 明细共 13 款,其中 `threedragons`
不在贵方此前提供、我方已上架的 12 款游戏清单中。

其余 12 款与我方目录逐一对应:`allstarclash` `angelwar` `cryptobaccarat` `cryptod10sicbo`
`cryptopaigow` `digitcombo` `dragontiger` `dualchainclash` `indexroulette` `oneminparlay`
`pachinko` `sanguo`。

**请贵方确认**:
1. `threedragons` 是新增游戏,还是贵方内部测试数据?
2. 若为新增游戏,请提供游戏码、中文名、玩法类别,我方加入目录并上架;
3. 后续新增/下架游戏时,是否有通知机制,或我方应定期调用某个接口同步目录?
   (此前我方目录为人工维护,贵方上新需我方改配置,长期建议提供游戏列表接口。)

---

### Q4 【运营口径】`rollback`(回滚)的实际发生频率

**背景**:我方需据此设定对账告警阈值与人工介入策略 —— 频率过低则每笔回滚都应告警人工核查,
频率较高则应改为按比例/按金额阈值告警,否则运营会被噪声淹没。

**请贵方告知**(有大致量级即可,不需精确):
1. 回滚在总注单中的占比大致是多少?(例如万分之几 / 千分之几)
2. 主要触发原因是什么?(玩家断线 / 游戏异常 / 人工纠错 / 其他)
3. 回滚通常发生在下注后多久?是否存在跨日回滚(即回滚昨天甚至更早的注)?
   —— 这一条影响我方已冻结日对账单的处理方式。

---

## 三、备注(无需贵方处理,仅同步)

1. 贵方沙箱 `op_demo` 账号已有 **14 笔历史交易**(2026-07 月单所示),非我方产生。
   我方逐笔对账时会显示为差异,属预期,不作为缺陷上报。
2. 我方已就本次联调修正了自身一处解析问题:贵方月单中 `adjustments` / `payable` 字段
   与 `total` **平级**(而非嵌套在 `total` 内),我方此前读取位置有误。已修复并加回归测试。
   **顺带确认一个口径**:该字段位置是否为贵方定版结构、后续不会调整?若将来会改为嵌套在
   `total` 内,请提前告知(我方已同时兼容两种位置,但仍希望以贵方定版为准)。
