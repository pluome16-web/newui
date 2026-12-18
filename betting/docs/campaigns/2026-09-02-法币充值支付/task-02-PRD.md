# task-02 · 法币充值(SGPay 代收)PRD

> 战役:法币充值支付(`docs/campaigns/2026-09-02-法币充值支付/plan.md`)。
> 本单自包含,可直接粘进新执行会话。

## 1. 背景

平台(多租户加密博彩 SaaS,USD 本位账本)要接真实法币充值通道 SGPay。接口材料已入库:
**`docs/法币充值/README.md` 是首要参考**(签名/下单/查询/回调/错误码全在,已验算;
54 页原文在同目录可回查)。现有地基:法币充值的建单(`createDepositOrder`)、确认入账
(`creditFiatDeposit`,幂等+锁行)、审核链已存在,缺「真实通道:下单 → 支付 → 回调入账」这一段。

PO 已拍板四项(PRD 不得推翻,只细化):
- **D1 只做代收**,代付不做;
- **D2 商户凭据租户级**(存 `tenant.config`,写入只走 `updateTenantConfig`);
- **D3 CNY/USD 牌价租户后台配,建单时锁定**(改牌价不影响在途单);
- **D4 两种支付形态都接**(`url` 跳转型 + 卡号/二维码指引型,按返回字段非空判形态,不按通道硬编码)。

指挥官已定:回调验签必选、来源 IP 白名单做成可配项;接入缝按 `docs/integrations.md`
(`/api/integrations/payments/[channel]` 回调 + `createDepositOrder`),**不从
`getPaymentProvider()` / `PAYMENT_PROVIDER` env 接**。

## 2. 范围 + 明确不做

**做**:按 `docs/prd/_template.md` 写 PRD,交 PO 审。动手前先读 `docs/change-map.md`
指到的层(状态 → product-architecture · 链路与账本副作用 → **flows.md 必读**(资金类)·
代码落点 → modules · schema → data-model),以及 `src/lib/CLAUDE.md`、
`.claude/rules/money-and-ledger.md`、`.claude/rules/multi-tenant-isolation.md`。

**明确不做**:不写实现代码;不动 `src/`;不做代付/平台级收单/实时汇率(已拍板排除);
不把凭据写进 PRD。

## 3. 交付物

`docs/prd/2026-09-02-fiat-deposit-sgpay.md`(按模板,含「改动点」)。PRD 必须覆盖:

1. **租户配置面**:api 域名、mid、**两把密钥**(API 密钥 + 签名密钥,README §2)、
   CNY/USD 牌价、通道清单(每通道:编码/展示名/开关/限额);密钥存储与脱敏展示口径。
2. **建单**:玩家选通道 + 输金额(CNY)→ 锁牌价算 USD → `order_no` 生成规则
   (它是 SGPay 侧幂等锚,错误码 10105;重试必须复用)→ 传玩家真实 IP(文档要求)→
   两种返回形态的处理与存储。
3. **回调入账**:验签(只签 `data` 内字段,README §6)、应答 `ok`、幂等
   (与现有 `creditFiatDeposit` 的锁行复检怎么衔接)、**金额口径:`amount` vs
   `actual_amount` 不一致时以哪个入账、差额怎么告警** —— 这是真金问题,PRD 里写成
   带推荐项的选择题让 PO 拍板。
4. **兜底轮询**:SGPay 只重发 5 次(每 5 秒),之后漏单只能靠查询接口;轮询频率、
   多久放弃、放弃后的订单终态与运营可见性。
5. **玩家端**:通道选择 → 支付(跳转 / 指引页:卡号可复制、二维码、金额醒目)→
   状态反馈(轮询到账);超时/失败/取消各是什么样;`return_url` 用不用。
6. **后台运营面**:法币订单在现有充值列表怎么呈现(通道、CNY 金额、牌价、实付)、
   异常单(金额不符/超时/验签失败)运营在哪看到 —— 失败要有信号,不许静默。
7. **对账**:与 SGPay 商户后台核对的口径;余额查询接口用不用、用在哪。
8. **改动点**(模板要求):动哪几层(schema/lib/api/玩家端/后台)、每层动什么、连带项
   (change-map:充值入账连带奖金触发 `dispatchDepositCreditedNow`,别破坏 depositIndex)。
9. **风险与默认值清单**:所有 fail-open/fail-closed、默认开关、限额默认值逐条列表,
   每条标推荐值 —— 真金默认值必须让 PO 过目(CLAUDE.md 第 0 步「真金必问」)。
10. **README §9 那 12 条待确认**:逐条写明「PRD 按什么假设先行、假设错了改哪」——
    不许让任何一条变成隐式假设。

## 4. 完成判据

- [ ] PRD 文件存在且按 `_template.md` 骨架,顶部注明「状态见 product-architecture/CHANGELOG」(定稿即冻结);
- [ ] 第 3 节 10 项逐项有着落(哪一项判定为「不适用」要写理由);
- [ ] 真金决策(入账金额口径、各 fail-open/closed、限额默认)全部以**选择题 + 推荐项**形式集中一节,PO 能只回选项就定完;
- [ ] 改动点与 `docs/change-map.md` 对过(充值入账的连带项列了);
- [ ] 全文零凭据;
- [ ] 不含任何实现代码(伪代码/接口签名可以)。

## 5. 文件触碰面

只有 `docs/prd/`。不碰 `src/` `test/` `prisma/` 与其他文档。

## 6. 规矩摘要

- 并行会话:提交只 `git add` 自己动过的路径,**禁 `git add -A` / `git add .`**;不认识的路径不碰;报「推没推」前先 `git fetch`。
- 资金类需求:动笔前必读 `docs/flows.md` 充值链路与 `.claude/rules/money-and-ledger.md`(金额一律 BigInt 分,PRD 里的金额字段设计要守这条)。
- 多租户:每条新查询/新表都要能回答「租户条件从哪来」(`.claude/rules/multi-tenant-isolation.md`)。
- **PRD 审完才许写实现**(CLAUDE.md 复杂需求流程)——本单交付 PRD 即止,PO 批准后由 task-03 开工。

## 7. 验收方式

- 谁验:**PO 审 PRD**(这是 CLAUDE.md 规定的审批,不是走过场);指挥官先按第 4 节预检一遍再呈报;
- 条款:本单第 4 节;
- 不需要开浏览器。
