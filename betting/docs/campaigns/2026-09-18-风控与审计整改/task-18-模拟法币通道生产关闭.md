# T18 · 模拟法币通道生产默认关闭:玩家不能建模拟单、模拟回调一律 404

> 战役「风控与审计整改」批 1(资金入口与内控)。派单模式:自动。档位 **C**(资金入口 + 新增 env 配置项)。受战役附加约束 3 管 —— 指挥官在提交上跑 typecheck,逐条复核证伪留档。
> **规格 = 已批 PRD**:`docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.8(PO 2026-09-18 定保留、2026-09-19 批 PRD)。**本单不重新设计;PRD 与本单冲突时以 PRD 为准,冲突本身停下来报。**
> **与 T17 并行**:T17 改 `src/lib/deposits.ts` 里的入账 / 冲正四个函数,**本单只改 `createDepositOrder`**,两单在同一个文件的不同函数,合并由指挥官处理。

## 1. 背景

开发阶段做的「模拟银行」法币通道(`mock-fiat-bank`)没有生产闸:

- 玩家侧:`POST /api/wallet/deposit` 不带 `gateway` 时走 `createDepositOrder`(`src/lib/deposits.ts:276` 起,`args.channel || 'mock-fiat-bank'`),线上玩家用接口直接就能建出模拟单。(玩家页面 `DepositForm` 现在只发带 `gateway` 的 SGPay 请求,**页面不会触发模拟单**,只有直接打接口才会。)
- 回调侧:`src/app/api/integrations/payments/[channel]/route.ts` 对 `sgpay` 以外的所有 channel 只凭 `PAYMENT_WEBHOOK_SECRET` 验签,验过就按回调里写的任意金额入账(`fiat_received`)或确认加密单(`crypto_confirmed`)。
- 交接文档说它「只服务开发与测试」(`docs/handover-deployment.md` 「法币收单 —— 只剩 mock 通道那一半」那行),代码里没有任何生产闸。
- 线上演示环境 `wcc` 今天没配 `PAYMENT_WEBHOOK_SECRET`(PO 2026-09-18 `fly secrets list` 实看;`AUTH_SECRET` 已摘),模拟回调在线上本来验不过 —— **本单防的是「以后谁配了密钥,口子就悄悄开了」**。

修法(PRD §3.8):新增环境变量开关,**默认关**。关着时:玩家侧建不了模拟单;模拟回调接口一律 404;开发机与 E2E 的 `.env` 打开。**SGPay 完全不受影响。**

## 2. 范围 + 明确不做

### 做

1. **新环境变量 `ENABLE_MOCK_FIAT`**,只认 `'1'` 为开(与 `ALLOW_TESTNET_DEPOSITS` 同形,`src/lib/networks.ts:156` 是先例),其余(含未设置)为关。读它的判定**只写一处**:放进无 `server-only` 的小模块(如 `src/lib/mockFiat.ts` 的 `mockFiatEnabled(env = process.env)`),让单测能直接喂 env 跑(纪律 ②ˣ)。
2. **`createDepositOrder`**(`src/lib/deposits.ts`):关着时抛 `DepositError`,文案说得出原因与下一步(如「该品牌未开放法币充值,请联系在线客服」——**不要提 mock / 环境变量**,这句话玩家会看到)。开着时行为与今天一字不变。「默认通道」那句 `args.channel || 'mock-fiat-bank'` 保留给开着的情形,不许再有「没配就落到 mock」的静默默认。
3. **模拟回调接口**(`src/app/api/integrations/payments/[channel]/route.ts`):`channel !== SGPAY_CHANNEL` 的分支,关着时**在验签之前**直接返回 404(不泄露开关状态、不比较密钥)。SGPay 分支(`handleSgpayCallback`)一字不改。
4. **玩家充值接口** `src/app/api/wallet/deposit/route.ts`:`:143` 那条「不带 gateway 的法币建单」分支,关着时应答与 2 一致(走 `DepositError` → 400);SGPay 的两个分支(`gateway || retryOrderId`)与加密分支不动。
5. **配置登记与文档同批**(新 env 配置项,CLAUDE.md Doc Maintenance 表):
   - `.env.example`:在「法币支付」那一段写 `ENABLE_MOCK_FIAT=`(默认空 = 关),注释写明**只在开发机 / E2E 设 1、生产绝不设**;同段那句「法币充值今天的真实路径是:玩家下单拿到订单号 → 后台手工确认到账,或由支付方按 `PAYMENT_WEBHOOK_SECRET` 打回调入账」**已经不对**(真实路径是 SGPay),按现状改写并带「勘误」二字(纪律 ②ʸ)。
   - `docs/handover-deployment.md`:写明新 env、默认关、哪里要开(开发机 / E2E 聚合器)、线上不要设;`test/handover.test.ts` 钉着其中可机械验证的部分,先跑它看钉什么。
   - `src/lib/deploymentConfig.ts` 的配置项登记(先例 `ALLOW_TESTNET_DEPOSITS` 那一行)及其生成物 `docs/deployment-config.md` / `docs/deployment-config.gen.ts`(**先读 `test/deploymentConfig.test.ts` 与 `test/deployLanding.test.ts`,弄清生成物怎么再生**;别手改生成物)。
   - 已有的 `PAYMENT_WEBHOOK_SECRET` 那两行说明里「只剩开发与测试用的 mock 通道在走」要补一句「且需 `ENABLE_MOCK_FIAT=1`」。
6. **开发机与 E2E 打开它**:所有会走模拟单 / 模拟回调的脚本在开着的前提下照旧绿。先 `grep -rn "createDepositOrder(\|payments/mock\|mock-fiat-bank\|PAYMENT_WEBHOOK_SECRET" scripts test` 列全(至少有 `scripts/e2e-elitehubz.ts:1225` · `scripts/e2e-fiat-sgpay.ts:342`(它自己 `process.env.PAYMENT_WEBHOOK_SECRET = …`)· `scripts/e2e-roundno-player.ts:281` · `scripts/e2e-tenant-suspend.ts:73`),分「进程内直接调函数」与「HTTP 打起来的实例」两类处理:前者在脚本里设 env,后者由聚合器给实例与脚本注入(找 `scripts/test-rewards.mjs` 或聚合器里注入 `PAYMENT_WEBHOOK_SECRET` 的位置,同处加)。
   - ⚠️ **`scripts/e2e-tenant-suspend.ts:73` 是「租户停用后不开新单」的断言(`rejects(...)`)**:开关关着时它会因为别的原因也「被拒」而**假绿**(纪律 ②‴)。改成开着跑,并让它断言拒绝**原因**是停用,不是「通道未开放」。数同类:其他「拒绝了就算过」的 `rejects` 用例是否会被本单的新拒绝掩盖,逐个看。
7. **单测 / 行为用例**:纯函数 `mockFiatEnabled` 的真值表(`'1'` 开 · 空串 / `'0'` / `'true'` / 未设置 全关);`createDepositOrder` 两态(关:抛 `DepositError` 且不落库;开:建出 `mock-fiat-bank` 单);模拟回调路由两态,**走真实路由处理函数**(关:404 且不碰 DB、连带**错误密钥也是 404 而不是 401**;开 + 对密钥:照旧入账;开 + 错密钥:401);SGPay 回调路径在两态下都不受影响(关着时 SGPay 回调仍走 `handleSgpayCallback`,不被 404)。

### 明确不做

- **不改 SGPay 任何一处**(`createSgpayOrder` / `retrySgpayOrder` / `handleSgpayCallback` / 轮询 / 反查);**不改** `creditFiatDeposit` / `confirmCryptoDeposit` 等入账函数(T17 在改);不动结算导入(它对 `FIAT` 待入账订单入账,与订单是不是模拟单无关,`ReconciliationClient.tsx:292` 那个默认 channel 文本框不改)。
- **不动 `fly.toml`,不设任何线上 secret / env** —— 是否让演示环境 `wcc` 保留模拟法币充值是 PO 的部署决定,指挥官另问;本单默认关的结果是 wcc 部署后不能再建模拟单(玩家页面本来就只发 SGPay 请求,所以玩家可见面无变化)。
- 不动玩家端页面(`DepositForm` 已只走 SGPay);不新增页面;不动 schema;不做「入账前链上核实」(roadmap 另立项)。
- 不删模拟通道代码(PO 已定保留)、不动 `src/integrations/payments.ts` 的适配器(全仓零调用点,另有登记)。

## 3. 交付物与取证

- `src/lib/mockFiat.ts`(新)+ 单测 · `src/lib/deposits.ts`(**只动 `createDepositOrder`**)· `src/app/api/wallet/deposit/route.ts` · `src/app/api/integrations/payments/[channel]/route.ts` · 行为用例 / E2E · `.env.example` · `docs/handover-deployment.md` · `src/lib/deploymentConfig.ts` 与生成物 · 证伪留档 `docs/campaigns/2026-09-18-风控与审计整改/verify/t18/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | 不动 |
| 业务流程 → `docs/flows.md` | ✅ | 充值段补一句:法币真实通道是 SGPay;模拟通道需 `ENABLE_MOCK_FIAT=1` |
| 新模块 → `docs/modules.md` | ✅ | 新建 `mockFiat.ts` 后跑 `npm run docs:sync` |
| 新 env 配置项 → `docs/handover-deployment.md` | ✅ | 见上 |
| `src/lib/*` 资金逻辑 → `.claude/rules/money-and-ledger.md` | ❌ | 不补规则文本 |
| 功能状态 / 功能清单 / 玩家口径 | ❌ | 无新功能;玩家页面无变化 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(master `1d06b0e6`,2026-09-19,指挥官核过;行号以函数名为准)

```
$ sed -n 286,312p src/lib/deposits.ts                        ← createDepositOrder:默认通道 mock-fiat-bank,无任何环境闸
$ sed -n 139,160p src/app/api/wallet/deposit/route.ts        ← 不带 gateway 的法币建单分支(SGPay 在 :119 的另一分支)
$ sed -n 20,75p "src/app/api/integrations/payments/[channel]/route.ts"   ← sgpay 分支先走;其余 channel 只凭 PAYMENT_WEBHOOK_SECRET;有 fiat_received / crypto_confirmed 两个事件
$ sed -n 37,42p src/lib/centralAuth.ts                       ← secretEquals:密钥为空返回 false(fail closed)
$ sed -n 150,158p src/lib/networks.ts                        ← ALLOW_TESTNET_DEPOSITS 只认 '1',是本单开关的先例
$ grep -n "createDepositOrder(" scripts test                 ← e2e-elitehubz:1225 · e2e-fiat-sgpay:342 · e2e-roundno-player:281 · e2e-tenant-suspend:73;test/ 下无
$ grep -n "mock" src/components/wallet/DepositForm.tsx       ← 无;页面只发带 gateway 的 SGPay 请求
```

## 4. 完成判据(= PRD §4「(§3.8)生产开关关着:建模拟法币单被拒、模拟回调 404;开着:行为照旧」)

### 先证明测量工具是对的
- 新守卫与新断言**两个方向都要断**:拿掉修复必红 · 构造的正常样例必绿;fixture 用构造的数据。
- 回报给出新旧 `# tests` 总数并解释差值。

### 行为
1. 关(默认、未设置):`createDepositOrder` 抛 `DepositError`、库里不多出订单;`POST /api/wallet/deposit`(不带 gateway 的法币)返回 400 与该文案;模拟回调对任意 channel(非 sgpay)404,**带对密钥与带错密钥都是 404**。
2. 开(`ENABLE_MOCK_FIAT=1`):建单、回调(`fiat_received` / `crypto_confirmed`)、验签失败 401,全部与今天一致。
3. SGPay 两态都不受影响:关着时 SGPay 建单 / 重试 / 回调 / 反查路径照常(现有 SGPay 用例全绿,不改断言)。
4. 既有 E2E(`e2e-fiat-sgpay` · `e2e-elitehubz` · `e2e-roundno-player` · `e2e-tenant-suspend`)在**开着**时全绿;`e2e-tenant-suspend` 那条拒绝断言核到原因是停用。
5. 隔离守卫绿(`test/tenantScopeGuard.test.ts` · `test/rawSqlTenantGuard.test.ts`);本单不产生任何记账、不动 schema。
6. 文档与配置项登记三处一致(`.env.example` · `deploymentConfig.ts` 与生成物 · `handover-deployment.md`),`test/handover.test.ts` · `test/deploymentConfig.test.ts` · `test/deployLanding.test.ts` 绿。

### 证伪(≥ 5 份,各一份留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`,纪律 ②⁵)
- F1 `createDepositOrder` 去掉开关判定(关着也能建)→ 红
- F2 模拟回调路由去掉 404 闸 → 红
- F3 404 闸挪到验签**之后**(错密钥变 401)→ 红(证明「不泄露开关状态」被钉住)
- F4 把 `mockFiatEnabled` 改成认任意非空值(`'0'` 也开)→ 真值表单测红
- F5 把 404 闸误加到 SGPay 分支之前(关着时 SGPay 回调也 404)→ SGPay 两态用例红
- 每份核错误文案点名了被拆的那一项(纪律 ②ᵉ)。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;改动的 E2E 在 `betting_test` 上跑一遍末行 `EXIT=0`。

## 5. 文件触碰面

- 写:`src/lib/mockFiat.ts`(新)· `src/lib/deposits.ts`(**仅 `createDepositOrder`**)· `src/app/api/wallet/deposit/route.ts` · `src/app/api/integrations/payments/[channel]/route.ts` · `test/` 下新测试 · `scripts/e2e-elitehubz.ts` · `scripts/e2e-fiat-sgpay.ts` · `scripts/e2e-roundno-player.ts` · `scripts/e2e-tenant-suspend.ts` · 聚合器注入点(`scripts/test-rewards.mjs` 或实际所在文件)· `.env.example` · `docs/handover-deployment.md` · `src/lib/deploymentConfig.ts` 及其生成物 · `docs/flows.md`(充值段)· `docs/modules.md`(仅 `docs:sync`)· `docs/campaigns/2026-09-18-风控与审计整改/verify/t18/`
- **不碰**:`fly.toml` · `prisma/` · `src/lib/deposits.ts` 里入账 / 冲正四个函数(T17)· `src/lib/audit.ts` · `src/lib/adminAdjust.ts` · `src/lib/manualCredit.ts` · `src/lib/emailVerify.ts` · `src/app/api/admin/` 下任何路由 · `src/app/admin/` 下任何页面 · `src/components/wallet/` · `docs/CHANGELOG.md` · `docs/roadmap.md` · `docs/product-architecture.md` · `.claude/rules/`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- 敏感目录 `src/lib/`(资金):先读 `src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md`「充值/提现要点」。
- 业务拒绝用 `DomainError` 子类(`DepositError` 已是);玩家可见文案不写 markdown、不出现内部名词。
- **共享库**:`betting_test` 是共用的,造的租户 / 玩家 / 订单用完删掉,清理挂在「跑完」上;不许清空任何全局表(`test/e2eSharedDbScope.test.ts`)。
- 起实例(若需要打 HTTP)用自己的端口,别用 3000;起之前探端口,别把别人的实例当成自己的(纪律 ①′)。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止。
- **守卫红了三不许一必须**(纪律 ②ᵈ):不许改判定 / 加豁免 / 改被扫内容措辞让它绿。
- 回报第 ③ 段若有**部署决定**类问题(如「要不要让线上演示环境保留模拟法币」),只写选项与推荐,不自己去改 `fly.toml`。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 8 条逐条对本单第 4 节;附加约束 3:指挥官在合并提交上独立复跑 typecheck 与相关 E2E,逐份 `tail` 证伪留档核点名。
- 批 1 关卡验收(G1)会把本单纳入资金类回看范围。
