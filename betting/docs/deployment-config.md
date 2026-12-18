# 部署配置清单(平台 / 租户)

> **本文件自动生成**(`docs/deployment-config.gen.ts` ← `src/lib/deploymentConfig.ts`,prebuild 执行),请勿手改。
> 后台内同一份数据渲染在「部署指南」页(平台版含全部,租户版只含租户自己的项,且可点击跳转)。
> 🔒 = 机密,只放环境变量 / 后台加密存储(中心托管走 `fly secrets`,自托管走服务器 `.env`),页面与本文档都不显示值。
> **「配在哪」一列按部署形态给**:两种形态相同就写一个,不同则写成 `Fly:… · 自托管:…`。
> 中心托管那一半**由 `fly.toml` 推导**(prebuild 时读),不是人工登记的 —— 改了 `fly.toml` 这一列会自己跟着变。
> 共 178 项:平台 123 · 租户 55。

## 谁配什么(一句话)

- **平台**:基础设施与安全边界(数据库、密钥、区块链节点、游戏供应商凭据)+ 创建租户 + 常驻进程。
- **租户**:自己的经营参数(品牌、收款、提现、上架、风控、营销)。全部在租户后台,**无需碰服务器**——
  只有开「自动出款签名器」时才需要在自己主机配几个变量(私钥永不上平台)。

## 平台方

### 基础设施

| 配置项 | 配在哪 | 必须 | 不配会怎样 |
|---|---|---|---|
| `DATABASE_URL` 🔒 | Fly:fly secrets · 自托管:服务器 .env | **必须** | 服务起不来 |
| `CUSTODY_ENC_KEY_OLD` 🔒 | Fly:fly secrets · 自托管:服务器 .env | 可选 | 平时不设。轮换 CUSTODY_ENC_KEY 时不设它,v1 旧密文解不开 |
| `CUSTODY_ENC_KEY` 🔒 | Fly:fly secrets · 自托管:服务器 .env | **必须** | 租户填的托管密钥/节点无法保存;换掉它已存的密文全部解不开 |
| `WATCH_TICK_SECRET` 🔒 | Fly:fly secrets · 自托管:服务器 .env | **必须** | 扫链调不动 → 充值不入账、出款不确认 |
| `TZ` | Fly:fly.toml [env] · 自托管:服务器 .env | 可选 | 应为 UTC(ADR-42 批二已钉;pm2 在 ecosystem.config.js 里注入,不走 pm2 的启动方式要自己带)。不设 = 跟着机器的系统时区走 —— 日历口径已全部改由租户时区决定,所以不影响算账,它挡的是「以后新写的按本地时间取日期的代码跟着机器漂」。不是 UTC 时「服务状况」页会挂一条提醒 |
| `BACKUP_S3_BUCKET` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 不配则数据库备份跑不起来 —— 一次误删或磁盘损坏就是终局。上线前必配,且必须演练过一次恢复 |
| `AWS_ACCESS_KEY_ID` 🔒 | Fly:fly secrets · 自托管:服务器 .env | 可选 | 不配则备份上传失败,脚本报错停下;S3 / R2 / 阿里云 OSS 通用同一对密钥 |
| `AWS_SECRET_ACCESS_KEY` 🔒 | Fly:fly secrets · 自托管:服务器 .env | 可选 | 不配则备份上传失败;与访问 ID 成对使用,泄露等于备份数据泄露 |
| `BACKUP_S3_ENDPOINT` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | Cloudflare R2 与阿里云 OSS 必填(S3 官方可不填);填错会上传到不存在的地方,脚本报错停下 |
| `OPS_ALERT_WEBHOOK` 🔒 | Fly:fly secrets · 自托管:服务器 .env | 可选 | 不配 = 出事没有人会被通知,只能靠人主动打开「服务状况」页。填一个 IM 群机器人的 webhook 地址即可(Telegram / 飞书 / 企业微信 / Slack / Discord 都行);未配置时「服务状况」页会常挂一条提醒 |
| `OPS_ALERT_FORMAT` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 不填按 json(自建接收端用)。用 IM 群机器人时必须填对:slack / discord / feishu —— 填错的形态是「配好了、页面显示已配置、而群里一条都收不到」 |
| `BACKUP_MAX_AGE_HOURS` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 不填按 26 小时(每日一次 + 2 小时宽限)。超过这个时长没有成功备份,「备份看门狗」就报警 |
| `DB_POOL_SIZE` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 不填按 15。「不是越大越好」:上游总连接数 = 实例数 × 池大小,超过数据库的 max_connections 就从"应用等连接"变成"数据库拒绝连接",更糟。托管数据库(如 Neon 免费档)有连接上限时按那个上限往回算 |
| `BACKUP_S3_REGION` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | R2 填 auto;不填走 aws CLI 的默认配置 |
| `BACKUP_S3_PREFIX` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 同一个桶放多套环境时用来隔开;不设用 betting |
| `BACKUP_KEEP` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 超出的最旧备份会被删;不设保留 30 份。设太小 = 发现问题时最早的那份已经没了 |
| `BACKUP_STAGE_DIR` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 导出时的落脚点,上传成功即删;不设用系统临时目录 |
| `LLM_DEFAULT_MONTHLY_CALLS` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 租户没自配上限时用它兜底;不设用内置默认 2000 次。这是防程序异常重复调用把租户账单刷爆的闸 |
| `LLM_DEFAULT_MONTHLY_TOKENS` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 同上,不设用内置默认 500 万 token |
| `LLM_USAGE_RETENTION_DAYS` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 超期明细会聚合成月度汇总并删除;不设用内置默认 90 天 |
| `LLM_TRACE_RETENTION_DAYS` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 超期留痕直接删除(不聚合 —— 留痕的价值全在原文里);不设用内置默认 30 天。比用量短,因为它存全文、体积大得多 |
| `LLM_BASE_URL_OPENAI` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 不设则直连官方地址。这是平台方的开关,租户改不了 —— 让租户填地址等于让他指挥服务器去请求任意地址 |
| `LLM_BASE_URL_CLAUDE` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 不设则直连官方地址;同样只有平台方能改,且要过出站地址闸 |
| `LLM_BASE_URL_OPENROUTER` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 不设则直连官方地址;同样只有平台方能改,且要过出站地址闸 |
| `APP_URL` | Fly:fly.toml [env] · 自托管:服务器 .env | **必须** | 生成的链接指向错误地址 |
| `PORT` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 不设用默认 3000;与反向代理配置不一致会 502 |
| `TRUSTED_PROXY` | Fly:fly.toml [env] · 自托管:服务器 .env | **必须** | 前面有 CDN/反代却不开:按 IP 的限流整条跳过(登录/注册/找回密码失去这一层)、风控的多账号 IP 聚簇失效、玩家归属地全空(价值分与分布报表跟着错)。三样都不报错。反过来,前面没有反代时不能开 —— 那时转发头由客户端提供,开了等于让玩家自报 IP |
| `DEFAULT_TENANT_SLUG` | Fly:fly.toml [env] · 自托管:服务器 .env | 可选 | 域名没绑租户时落到它;指向不存在的租户会让站点看起来"什么都没配" |
| `PLATFORM_ADMIN_HOST` | Fly:fly.toml 未声明 · 自托管:服务器 .env | **必须** | 不设 = 平台后台与租户后台同域名、共用一个会话 cookie,域隔离完全不生效 —— 租户运营在自己的域名下就能打开平台后台的地址。本地开发可以不设(那时分离自动关闭) |
| `DEPLOYMENT_MODE` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 设为 instance = 自托管实例模式(禁三方游戏、启用上报) |
| `ANALYTICS_RETENTION_DAYS` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 默认 90 天。超期的行为埋点(登录/浏览/心跳/启动游戏)会被压成每人每天一行后删除原始行;资金类事件永不删。调大占更多空间,调小则细粒度行为回溯窗口变短 |
| `CRYPTOGAME_ORDER_RETENTION_DAYS` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 默认 180 天,比行为埋点(90 天)长一倍 —— 注单明细是客服争议的证据,而争议往往滞后于发生;调短会让证据先于争议消失(人还在、单子没了) |
| `DISPATCH_RETENTION_DAYS` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 默认 30 天,指已投递完成的记录。这张表每笔投注都写,是全库增长最快的一处;调大占空间,调小则「这笔奖金当时发没发」的追溯窗口变短。在途记录(待投递/投递中)永不删除 |
| `DISPATCH_FAILED_RETENTION_DAYS` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 默认 180 天,比成功记录留得久 —— 它是「这笔没发出去」的唯一记录,运营要靠它查为什么某个玩家没收到 |
| `SIMULATION_DATABASE_URL` 🔒 | Fly:fly secrets · 自托管:服务器 .env | 可选 | 活动试算(「这条活动如果上周开着会发多少钱」)读的库。不配则回落主库,界面会如实显示「主库 · 实时数据」—— 不是静默降级。配了它就要同时接一条每日恢复任务(见 handover-deployment「漏了会静默失效」),否则试算数据会停在某一天而运营不知道。连接本身是结构性只读:任何写操作直接抛错,因为开发阶段它按 2026-08-09 的决定直连生产库 |
| `SWEEP_BACKFILL_MAX_BLOCKS` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 调优项;不设时沿用 PAYOUT_PROBE_MAX_BLOCKS(默认 20 万块)。只影响补录首轮能捕回多深的历史归集,之后按游标增量扫 |

### 区块链节点(平台兜底)

| 配置项 | 配在哪 | 必须 | 不配会怎样 |
|---|---|---|---|
| `RPC_URL_ETH` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 留空则每个租户必须在自己后台配节点 |
| `RPC_URL_ARB` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 留空则每个租户必须自带 Arbitrum 节点,否则该链扫不动 |
| `RPC_URL_ARBSEPOLIA` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 仅 staging 验证用;生产不需要 |
| `TRONGRID_URL_TRON` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 留空则每个租户必须自带 Tron 节点,否则 Tron 充值扫不到 |
| `TRONGRID_URL_NILE` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 仅 staging 验证 Tron 出款用;生产不需要 |
| `TRONGRID_API_KEY` 🔒 | Fly:fly secrets · 自托管:服务器 .env | 可选 | 不配走公共额度,高频会被限流 |
| `TRONSCAN_API_KEY` 🔒 | Fly:fly secrets · 自托管:服务器 .env | 可选 | 不配且租户也没填 → 对账取数回落同源(不报错,只是少了一个真正独立的第二数据源) |
| `TRONSCAN_API_BASE` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 默认 https://apilist.tronscanapi.com/api;与 TRONGRID_URL 同一惯例,自建代理才需要改 |
| `TRONSCAN_API_BASE_NILE` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 默认 https://nileapi.tronscan.org/api;仅 staging 验证用,生产不需要 |
| `ETHERSCAN_API_KEY` 🔒 | Fly:fly secrets · 自托管:服务器 .env | 可选 | 不配且租户也没填 → Ethereum / Arbitrum 对账取数回落同源(不报错,只是少了一个真正独立的第二数据源) |
| `ETHERSCAN_API_BASE` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 默认 https://api.etherscan.io/v2/api(V2 多链端点,按 chainid 区分链);自建代理才需要改 |
| `TRON_ROUND_BUDGET_MS` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 默认 20000。Tron 没有"一次问一批地址"的接口(一次只能问一个地址的一个币),而公共额度是 1 rps —— 所以一趟扫描按这个预算切成多轮跑,进度落库、下一轮接着扫。调大 = 单轮扫得更多但更接近巡检的 60 秒超时;调小 = 一趟拖更多轮,充值入账更慢。它不影响正确性:一趟没走完就不推进游标 |
| `CHAIN_EVIDENCE_REQUEST_BUDGET` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 默认 400。填错(非正整数 / 越界 1–100000)按默认 400 跑并发平台告警;对账用的独立取数每小时一轮,按地址×代币枚举全量转账,这个数决定一轮最多打多少次 TronGrid 请求。用尽 = 本轮提前收工,未覆盖的地址记「预算用尽」,下一轮接着补(不是核不了,是没跑完);调小更省额度但覆盖更慢,调大反之 |
| `EVM_CHAIN_EVIDENCE_REQUEST_BUDGET` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 默认 400,填错(非正整数 / 越界 1–100000)按默认 400 跑并发平台告警;独立预算,不与 TRON 的 CHAIN_EVIDENCE_REQUEST_BUDGET 共享。EVM 一次 eth_getLogs 覆盖一段区块 × 一组地址(≤200 个) × 一个方向(收/付),这个数决定一轮最多打多少次请求。用尽 = 本轮提前收工,未覆盖的地址计入覆盖率缺口,下一轮接着补;调小更省节点配额但覆盖更慢 |
| `CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 默认 400,填错(非正整数 / 越界 1–100000)按默认 400 跑并发平台告警;独立预算,不与同源的 CHAIN_EVIDENCE_REQUEST_BUDGET 共享;一轮能扫几个地址取这两份里较小的,升级 TronScan 套餐后两份一起调(换算见 docs/integrations.md)。用尽 = 本轮结论仍是「第三方」,未覆盖的地址计入覆盖率缺口(不回落同源),下一轮接着补 |
| `EVM_CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 默认 400,填错(非正整数 / 越界 1–100000)按默认 400 跑并发平台告警;独立预算,不与同源的 EVM_CHAIN_EVIDENCE_REQUEST_BUDGET 共享;一轮能扫几个地址 = 这两份里较小的 ÷ 2,升级 Etherscan 套餐后两份一起调(换算见 docs/integrations.md)。Etherscan 一次请求 = 一个地址 × 一个方向 × 一段块区间,撞条数上限对半切也各算一次。用尽 = 本轮结论仍是「第三方」,未覆盖的地址计入覆盖率缺口(不回落同源),下一轮接着补 |
| `ETHERSCAN_MIN_GAP_MS` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 默认 400(免费档速度)。升级 Etherscan 套餐后调小:≈ 1000 ÷ 套餐每秒次数再留余量,换算见 docs/integrations.md。不调的话买了高档套餐仍按免费档速度打,调大预算只会让一轮跑得更久。填错(非正整数 / 越界 50–60000)按默认跑并发平台告警 |
| `TRONSCAN_MIN_GAP_MS` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 默认 1200(照抄同源 TronGrid 的保守值,不是官方数字)。全进程所有租户共用一个闸;升级 TronScan 套餐后调小,换算见 docs/integrations.md。填错(非正整数 / 越界 50–60000)按默认跑并发平台告警 |
| `ARBITRUM_SLICE_STRATEGY` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 不设 = 默认 ADDRESS_TOPIC_FILTER(地址 topic 过滤,段自适应);可设 FULL_CONTRACT_SCAN(按合约全量拉取 + 本地按地址过滤,调用次数与地址数无关但单次返回数据量大)。两种切法在主网各实测一次后选定默认,另一种保留供指挥官/运维临时切换对比,不影响 Ethereum(固定用地址 topic 过滤) |
| `TOKEN_CONTRACT_TRON` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 不填用内置的主网 USDT 合约。填错等于把另一个代币的转账当成真钱入账 —— 只有对方链上换了合约地址时才动它 |
| `TOKEN_CONTRACT_ETH` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 不填用内置的以太坊主网 USDT 合约。填错等于把另一个代币的转账当成真钱入账 |
| `TOKEN_CONTRACT_ARB` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 不填用内置的 Arbitrum One USDT 合约。填错等于把另一个代币的转账当成真钱入账 |
| `TOKEN_CONTRACT_ARBSEPOLIA` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 仅 staging 用 |
| `TOKEN_CONTRACT_NILE` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 仅 staging 用。不填用内置的 Nile USDT 合约(2026-09-03 起内置,此前默认空=这条链锁着) |
| `TOKEN_DECIMALS_TRON` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 不填用内置值(USDT=6)。填错会让入账金额差几个数量级 |
| `TOKEN_DECIMALS_ETH` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 不填用内置值(USDT=6)。填错会让入账金额差几个数量级 |
| `TOKEN_DECIMALS_ARB` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 不填用内置值(USDT=6)。填错会让入账金额差几个数量级 |
| `TOKEN_DECIMALS_ARBSEPOLIA` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 仅 staging 用 |
| `TOKEN_DECIMALS_NILE` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 仅 staging 用 |
| `CONFIRMATIONS_TRON` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 调低到账更快但更容易被链重组回滚;调高更安全但玩家等更久 |
| `CONFIRMATIONS_ETH` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 调低到账更快但更容易被链重组回滚;调高更安全但玩家等更久 |
| `CONFIRMATIONS_ARB` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 调低到账更快但更容易被链重组回滚;调高更安全但玩家等更久 |
| `CONFIRMATIONS_ARBSEPOLIA` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 仅 staging 用 |
| `CONFIRMATIONS_NILE` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 仅 staging 用 |
| `ALCHEMY_URL_ETH` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | RPC_URL_ETH 没填时才回落到它;再没有则该链扫不动 |
| `ALCHEMY_URL_ARB` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | RPC_URL_ARB 没填时才回落到它;再没有则该链扫不动 |
| `ALCHEMY_URL_ARBSEPOLIA` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 仅 staging 用;RPC_URL_ARBSEPOLIA 没填时才回落到它 |
| `INFURA_URL_ARBSEPOLIA` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 仅 staging 用;前两者都没填时才回落到它 |
| `INFURA_URL_ETH` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | RPC_URL 与 ALCHEMY_URL 都没填时才回落到它 |
| `INFURA_URL_ARB` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | RPC_URL_ARB 与 ALCHEMY_URL_ARB 都没填时才回落到它 |
| `TRONGRID_URL` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 只对主网生效,测试网(Nile)刻意不认它 —— 否则一个主网覆盖会把 Nile 悄悄指向主网 |
| `ALLOW_TESTNET_DEPOSITS` | Fly:fly.toml [env] · 自托管:服务器 .env | 可选 | 生产环境绝不能开 —— 开了测试币会被当真钱入账 |
| `DEPOSIT_WATCH_TTL_HOURS` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 默认 48 小时;调小省扫链成本,但过期地址的迟到充值会漏 |
| `DEPOSIT_RESCAN_DAYS` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 默认 30 天 —— 玩家点「已转账帮我查」时想往回看多久。它与上面的监听时长成对:窗口越短越依赖它。实际能看多久还要受下面那个块数上限压制,页面会把真实深度说给玩家听 |
| `DEPOSIT_RESCAN_MAX_BLOCKS` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 默认 40 万块,是快链上的刹车:Arbitrum 0.25 秒一块,30 天要翻一千多次 getLogs,而这是玩家点一下就触发的接口。命中上限时实际深度会短于设定的天数(Arbitrum 约 28 小时),玩家看到的提示会如实说出这个深度;要更深就调大它并接受更慢的响应与更多节点配额 |
| `DEPOSIT_MIN_USD` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 仅当租户没配自己的最小充值时生效;默认 $1 |

### 游戏供应商

| 配置项 | 配在哪 | 必须 | 不配会怎样 |
|---|---|---|---|
| `PROVIDER_FORCE_OFF` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 逗号分隔的供应商键(pragmatic / cryptogame / elitehubz,大小写不敏感)。不配 = 不干预。配上的供应商无论后台开关如何一律「不能开新局」(启动 / 钱包认证 / 下注拒;派彩、结算、冲正、退款照常),后台卡片会写明「被服务器总闸强制关闭」—— 否则运营会在后台反复点开关而它一直是关的。用途:数据库配置写错或后台被误操作时,运维不登后台也能从服务器切断 |
| 加密指数游戏方接口地址 <br/><sub>/platform/providers</sub> | 平台后台 | 可选 | 接这家才要配。卡上必填:缺它这家恒为「未配置」,12 款游戏整批不可用。2026-09-04 起在平台后台「游戏供应商接入」页 cryptogame 那张卡上填,不再读服务器 .env |
| 加密指数游戏方账号 <br/><sub>/platform/providers</sub> | 平台后台 | 可选 | 对方以它识别我方。卡上必填:错了游戏启动不了,且对方打来的回调会被判身份不符而拒绝 |
| 加密指数游戏方密钥 🔒 <br/><sub>/platform/providers</sub> | 平台后台 | 可选 | 双向 HMAC,卡上必填:我方调不动对方,对方回调也过不了验签。密文入库、不回显。⚠️ 依赖 CUSTODY_ENC_KEY:它没配时后台存不进去 |
| 加密指数游戏方结算币种 <br/><sub>/platform/providers</sub> | 平台后台 | 可选 | 卡上选填,留空按 USD;与对方约定不一致会导致下注被拒 |
| `CRYPTOGAME_ORPHAN_REFUND` | Fly:fly.toml [env] · 自托管:服务器 .env | 可选 | 联调环境已于 2026-07-29 开启(=1),代码默认仍是关。开启条件 2026-07-25 已满足(游戏方书面确认「被判失败的下注绝不会成局、账本无该笔记录」)。唯一放行位:对方 order/final-state 回 refundable=true;网络/异常一律不退。上生产前复核一次 |
| `CRYPTOGAME_ALLOWED_IPS` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 逗号分隔的来源 IP 清单。不配=不启用;配了则清单外来源拒(1009),回环恒放行。⚠️ 直连拓扑下可被伪造 X-Forwarded-For 绕过(Next 带头即透传,2026-07-28 实测)——研发期定位是减噪层,主闸是 HMAC 签名;上线务必经反向代理并由代理丢弃客户端 XFF、注入真实来源,此闸才是硬闸。对方来源以我方回调日志里那行 ip= 为准 —— 沙箱 2026-09-04 起为 192.168.0.240,旧 192.168.0.114 已下线。⚠️ 2026-09-05 修正:那行 ip= 在 Fly 上曾恒等于站点自己的公网地址(Fly 把 app 自己的地址追加在 X-Forwarded-For 最右,而我方旧口径取最右项),照它配清单会把对方全部回调拒光;现已按平台改取 Fly-Client-IP,日志里那行才真的是对方地址 |
| EliteHubz 聚合商接口地址 <br/><sub>/platform/providers</sub> | 平台后台 | 可选 | 接这家才要配(staging 与生产地址不同)。卡上必填:缺它这家恒为「未配置」,2000+ 款游戏无法同步与启动。2026-09-04 起在平台后台那张卡上填,不再读服务器 .env |
| EliteHubz 站点码 <br/><sub>/platform/providers</sub> | 平台后台 | 可选 | 对方以它识别我方站点。卡上必填:错配的表现是全部请求被拒(907,对方不区分原因) |
| EliteHubz 签名密钥 🔒 <br/><sub>/platform/providers</sub> | 平台后台 | 可选 | 双向 HMAC 的密钥(开户邮件叫 API Key),卡上必填:错了全部请求 907,且对方错误信息恒为空。密文入库、不回显。⚠️ 依赖 CUSTODY_ENC_KEY:它没配时后台存不进去 |
| EliteHubz 结算币种 <br/><sub>/platform/providers</sub> | 平台后台 | 可选 | staging=MYR、生产=USD,同一套代码只换这个值,卡上必填。回调币种与此不符即拒 —— 对方币种体系有 1:100/1:1000 档,错配一档金额差两个数量级 |
| EliteHubz 游戏站域名 <br/><sub>/platform/providers</sub> | 平台后台 | 可选 | 卡上选填。对方 /start 返回的是相对路径(如 /aviator?...),不拼这个前缀会按我方域名解析 → 玩家点了白屏。开户邮件里没有这个值(只给 API URL 与 BO URL),要单独问对方或按环境实测(staging 实测 https://game-lobby-staging.thisiscallbackurl.com)。留空 = 不拼前缀,此时若对方仍返回相对地址,启动会显式报错而不是白屏 |
| `ELITEHUBZ_DEMO` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 必须恰好 =1 才生效。开着时 /start 传 Demo=true:不经无缝钱包、不产生任何账本流水,只用于对方回调未通时演示游戏能否打开。⚠️ 有真实玩家的环境不要开 —— 玩家以为在真玩,而下注不进账本、也不计返水/打码 |
| `ELITEHUBZ_ALLOWED_IPS` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 逗号分隔;不配=不启用,回调只剩签名一层防护。staging 已知 188.166.177.123,生产段在等答复(清单 30)。与 cryptogame 同款减噪层:直连拓扑下可被伪造 XFF 绕过,上线要走反代并由代理注入真实来源。⚠️ 2026-09-05 修正:在 Fly 上此前解析出来的来源恒是站点自己的地址,配上清单 = 对方全部回调被拒、玩家侧所有三方下注失败;现已按平台取 Fly-Client-IP。配之前先看一次回调日志里那行 ip= 是不是对方地址 |
| `APP_EGRESS_IP` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 出站 IP 变更告警的比对基准(2026-09-06 T16)。填「已报给 EliteHubz 加白名单」的那个出口地址:自托管填服务器公网出口;Fly 上分配静态出口(fly machine egress-ip allocate)后填分配到的那个。不配时 Fly 上退到平台注入的 FLY_PUBLIC_IP(机器公网 IPv6,不是对方看到的 IPv4 出口,只能当「机器换了」的信号);自托管不配 = 无法检测,服务状况页 EliteHubz 卡写「未配置,无法检测」,出口变了零信号、对方开始拒我方时只会看到 /start 失败与拨测红灯 |
| `ELITEHUBZ_DUP_RETURNS_502` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | =1 时重复回调返回 502 码 + 首次余额快照,默认返回 0 码 + 快照。对方文档两处口径矛盾(清单 7),两种都实现,联调确认后删掉没用的那支 —— 这是临时开关,不是长期配置 |
| `ELITEHUBZ_ACCEPT_TEST_TX` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 生产环境默认拒绝 IsTest=true 的回调并告警(出现=对方环境串了);=1 才放行。生产上开着它等于拆掉这道闸,只应在与对方联调排障的极短窗口内使用 |

### 合规与三方(当前为桩)

| 配置项 | 配在哪 | 必须 | 不配会怎样 |
|---|---|---|---|
| `PAYMENT_PROVIDER` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 目前没有任何代码在读它,填什么都不改变行为(getPaymentProvider() 全仓零调用点)。法币充值的真实通道是 SGPay 代收,由租户在后台「资金托管 → 法币支付」自己配(域名/商户号/密钥/牌价/通道),与这个平台级环境变量无关;PAYMENT_WEBHOOK_SECRET 那条只剩开发与测试用的 mock 通道在走,且该通道默认关,需 ENABLE_MOCK_FIAT=1 才开 |
| `PAYMENT_WEBHOOK_SECRET` 🔒 | Fly:fly secrets · 自托管:服务器 .env | 可选 | 模拟法币通道(开发与测试用,需 ENABLE_MOCK_FIAT=1 才开;生产不开)的到账回调无法验签,该通道的模拟单不能入账。SGPay 真实通道不读它 |
| `ENABLE_MOCK_FIAT` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 只在开发机与 E2E 设 1,生产绝不设:开着时玩家接口能建出模拟法币单,且持 PAYMENT_WEBHOOK_SECRET 的人可按任意金额给模拟单入账;默认关(空 / 未设置 / 非 1 都是关):关着时玩家建不了模拟单、模拟回调接口一律 404。SGPay 真实通道不受影响 |
| `BLOCKED_COUNTRIES` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 留空 = 整条地理闸不启用(默认就是空的)。填了才生效,两位国家码逗号分隔。当前是全平台一份;各租户持牌辖区不同,按租户配已单独排期(见 backlog)。2026-08-07 起接口面也过这道闸 —— 此前只拦页面,受限辖区的人打不开页面却调得动接口下注提现 |
| `GEO_BLOCK_STRICT` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | =1 时,闸已启用但解不出访客国家就一律拒绝。默认关,而且这是有意的:没有 CDN 的部署(本机、自建实例、任何直连源站的形态)永远拿不到国家头,默认开会把整站打死,而「全站 451」在现场极难与配置错区分。真要卡死请先确认 CDN 的国家头到得了源站 |
| `CAPTCHA_DEBUG` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 生产必须关 —— 开了验证码形同虚设 |

### 自托管中心(仅分布式部署)

| 配置项 | 配在哪 | 必须 | 不配会怎样 |
|---|---|---|---|
| `CENTRAL_LICENSE_PRIVATE_KEY` 🔒 | Fly:fly secrets · 自托管:服务器 .env | 可选 | 不配则无法签发实例许可证 |
| `CENTRAL_LICENSE_PUBLIC_KEY` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 实例侧不配则许可证校验不过 |
| `CENTRAL_ADMIN_SECRET` 🔒 | Fly:fly secrets · 自托管:服务器 .env | 可选 | 不配则中心管理接口不可用 |
| `LICENSE_KEY` 🔒 | Fly:fly secrets · 自托管:服务器 .env | 可选 | 实例侧不配则无法向中心上报 |
| `CENTER_URL` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 实例不知道往哪上报 |
| `INSTANCE_ID` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 中心无法区分这是哪个实例上报的数据 |
| `REPORT_INTERVAL_MS` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 调优项;调大则中心看到的实例数据更滞后 |
| `REPORT_RETENTION_DAYS` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 调太小会让中心补漏时拉不到历史事件,数据出现永久缺口 |

### 扫链服务调优

| 配置项 | 配在哪 | 必须 | 不配会怎样 |
|---|---|---|---|
| `WATCH_INTERVAL_MS` | Fly:fly.toml 未声明 · 自托管:服务器 .env | 可选 | 调大省节点额度,但玩家充值到账变慢 |
| `WATCH_BASE_URL` | Fly:fly.toml [env] · 自托管:服务器 .env | 可选 | 扫链进程与站点不同机时必填 |

### 平台后台

| 配置项 | 配在哪 | 必须 | 不配会怎样 |
|---|---|---|---|
| 创建租户与租户管理员 <br/><sub>/platform/tenants</sub> | 平台后台 | **必须** | 没有租户 = 没有站点 |
| 结算时区(建租户时选定,之后不可改) <br/><sub>/platform/tenants</sub> | 平台后台 | **必须** | 决定这个租户的"一天"从几点开始:日结返水、签到、亏损返现、每日提现额度、全部报表都按它切。建租户时必填;之后任何人(含平台)都不能改 —— 改了会让历史报表整体重新归日,而已结算的钱不会跟着动。选错只能重开租户,所以要先跟客户确认。当前值在租户档案的「概览」里 |
| 绑定租户域名 <br/><sub>/platform/tenants</sub> | 平台后台 | 可选 | 不绑则该租户只能靠兜底租户访问 |
| 游戏全平台默认分类 <br/><sub>/platform/games</sub> | 平台后台 | 可选 | 不只是外观 —— 分类是游戏归到哪一行场馆的依据之一,而场馆决定返水费率与打码贡献;错分类会让它归错场馆,或者归不上(归不上 = 不返水 + 打码 0%,且静默) |
| 游戏卡片图(全平台默认) <br/><sub>/platform/games</sub> | 平台后台 | 可选 | 不配回退渐变+图标卡片 |

### 常驻进程

| 配置项 | 配在哪 | 必须 | 不配会怎样 |
|---|---|---|---|
| 应用进程 | Fly:Fly 进程组(随部署自动起) · 自托管:常驻进程(自己挂守护) | **必须** | 站点不可用 |
| worker 进程(扫链 + 定时任务) | Fly:Fly 进程组(随部署自动起) · 自托管:常驻进程(自己挂守护) | **必须** | 充值不到账、出款不确认,且全部定时任务一起停(返水/优惠/对账/三方/风控)—— 曾崩溃 2 天无人发现,必须守护 + 看服务状况页两个心跳 |
| 上报进程 | Fly:不适用(中心托管无需上报) · 自托管:常驻进程(自己挂守护) | 可选 | 实例数据不上报中心(中心托管形态下不适用) |


## 租户方

### 站点基础

| 配置项 | 配在哪 | 必须 | 不配会怎样 |
|---|---|---|---|
| 品牌名 / Logo <br/><sub>/admin/config</sub> | 租户后台 | **必须** | 玩家看到的是默认品牌名,顶栏没有本站 Logo |
| AI 客服接入 🔒 <br/><sub>/admin/support</sub> | 租户后台 | **必须** | 不配 = 玩家端一个客服入口都没有。充值页未开链、资料页生日已锁、忘记密码三处都会让玩家去找客服,而那时他找不到人。四项(地址 / 接入标识 / 租户编号 / 接入密钥)缺一即视为未开通,玩家端零注入 —— 半开着比没有更糟,所以系统不给半成品 |
| 大奖播报倍率 <br/><sub>/admin/config</sub> | 租户后台 | 可选 | 首页实时投注流里"大奖"的门槛;默认 ×50 |

### 资金

| 配置项 | 配在哪 | 必须 | 不配会怎样 |
|---|---|---|---|
| 法币充值(SGPay) 🔒 <br/><sub>/admin/custody</sub> | 租户后台 | 可选 | 不配 = 玩家端没有法币(人民币)充值入口,只有加密充值;配一半(缺密钥/牌价/通道)= 启用开关打不开,玩家端同样不出现 —— 系统不给半成品 |

### 加密充值

| 配置项 | 配在哪 | 必须 | 不配会怎样 |
|---|---|---|---|
| 收款 xpub + 握手校验 🔒 <br/><sub>/admin/custody</sub> | 租户后台 | **必须** | 收不了加密币;配错且未握手校验会导致充值不可追回 |
| 启用充值网络 <br/><sub>/admin/custody</sub> | 租户后台 | **必须** | 玩家看不到任何充值方式 |
| 自有区块链节点 🔒 <br/><sub>/admin/custody</sub> | 租户后台 | 可选 | 留空回退平台默认;平台也没配则该链扫不动 |
| 最小充值金额 <br/><sub>/admin/custody</sub> | 租户后台 | 可选 | 低于此额的到账不入账;留空则用平台默认 $1,填 0 = 不设下限 |

### AI 客服

| 配置项 | 配在哪 | 必须 | 不配会怎样 |
|---|---|---|---|
| AI 客服数据接口密钥 🔒 <br/><sub>/admin/support</sub> | 租户后台 | 可选 | 不配 = AI 答不了「我那笔提现到哪了」这类账户问题,一律转人工;配了才实时查余额/充值/提现/投注(ADR-39) |

### 提现

| 配置项 | 配在哪 | 必须 | 不配会怎样 |
|---|---|---|---|
| 开放提现网络 <br/><sub>/admin/custody</sub> | 租户后台 | **必须** | 玩家提不了现 |
| 提现限额与手续费 <br/><sub>/admin/withdrawal-rules</sub> | 租户后台 | **必须** | 用默认值 —— 可能与你的资金计划不符 |
| 自动放行上限 <br/><sub>/admin/withdrawal-rules</sub> | 租户后台 | 可选 | 超过此额的提现进人工审核队列 |
| 打款方式(自动签名器 / 人工) <br/><sub>/admin/custody</sub> | 租户后台 | 可选 | 默认「自动」——即认为你会自己跑签名器,不跑则服务状况页报红。改成「人工」后:那张卡不再报红、放行的单子由你在提现审核页打款并回填哈希、平台拒绝给任何仍在轮询的签名器派单(防人工与签名器各打一次) |
| 出款签名器鉴权密钥 🔒 <br/><sub>/admin/custody</sub> | 租户后台 | 可选 | 只有「自动」打款方式需要;人工打款不需要(Tron 也不再需要 —— 那道闸问的是「有没有人能签这笔」,人工的答案是「有,是人」) |

### 游戏

| 配置项 | 配在哪 | 必须 | 不配会怎样 |
|---|---|---|---|
| 游戏上架 <br/><sub>/admin/games</sub> | 租户后台 | **必须** | 不上架玩家没得玩 |
| 场馆(返水与打码费率表的行) <br/><sub>/admin/venues</sub> | 租户后台 | 可选 | 类别 × 厂商的行由目录同步自动建,不管也能跑;但禁用一行 = 那批游戏不返水、打码贡献 0%,而且只在「各游戏当前生效值」里标红,别处没有提示 |
| 单笔最高投注 / 最高派彩 <br/><sub>/admin/limits</sub> | 租户后台 | 可选 | 不配用平台默认;这是防高倍率游戏赔穿的护栏,越线的下注直接被拒(不是报警) |
| 六合彩彩种/赔率/限额 <br/><sub>/admin/lottery-config</sub> | 租户后台 | 可选 | 不配则六合彩不开卖 |
| 有效投注系数(场馆页按行定价 + 逐游戏例外) <br/><sub>/admin/venues</sub> | 租户后台 | 可选 | 不配 = 已归属到场馆的游戏都按 100% 计流水(只存非默认的行价与例外),这是安全的默认;新进目录的游戏落进已定价的行会自动继承那个行价,不用逐款配。要当心的是两头:① 配了 0 的那些 —— 那款游戏不返水、不推奖金打码、也不涨 VIP 经验,玩家在游戏页会看到「本游戏不计成长」;② 归不到任何场馆的游戏系数按 0 算(与返水、打码同向 fail-closed),后果同上。一个数同时决定三样钱,改它等于同时改返水成本、打码难度和升级速度 —— 两种 0 都在「生效值总览」页标红,那一列分得开是「未归属」还是「配成了 0」 |
| 打码贡献(按场馆 + 打码排除名单) <br/><sub>/admin/wager-rules</sub> | 租户后台 | 可选 | 不配 = 每一行都按 100% 计,打码照常推进(与返水那页方向相反,那边不配是一分不发)。要当心的是另一头:游戏归不到任何场馆时打码贡献 0%,玩家拿了奖金却永远打不完、钱锁在里面 —— 未归属在「生效值总览」页里标红 |

### 风控

| 配置项 | 配在哪 | 必须 | 不配会怎样 |
|---|---|---|---|
| 单笔调整余额上限 <br/><sub>/admin/limits</sub> | 租户后台 | 可选 | 不配用平台默认 $1,000;这是后台调额的内控护栏,防手滑多打一个 0 |
| 风控规则开关与阈值 <br/><sub>/admin/risk-rules</sub> | 租户后台 | **必须** | 不配等于没有风控 —— 大额/高频/异常提现都不会告警 |

### 找回密码

| 配置项 | 配在哪 | 必须 | 不配会怎样 |
|---|---|---|---|
| 邮件服务(SMTP) 🔒 <br/><sub>/admin/config</sub> | 租户后台 | 可选 | 不配 = 你的玩家「永久没有邮箱找回能力」,而这件事系统不报任何错 —— 唯一的信号是本页这一行和玩家找上客服。玩家仍可用两步验证 / 支付密码 / 联系客服找回,但那三条的覆盖面取决于他自己设过什么 |
| 密码重置后提现冷静期 <br/><sub>/admin/withdrawal-rules</sub> | 租户后台 | 可选 | 默认 24 小时;0 = 关闭。这是账号被接管后唯一挡住「立刻把钱转走」的东西 —— 关掉之前先想清楚:找回路径都会跟着失去这道保护 |
| 异地 / 新设备登录提醒 <br/><sub>/admin/config</sub> | 租户后台 | 可选 | 默认开启,每人每 24 小时最多 3 条。玩家在陌生设备或陌生国家登录后发站内信;「只有配了上面的邮件服务、且玩家绑定并验证过邮箱,才会同时发邮件」 —— 而邮件是唯一的带外通道:账号真被接管时,接管者看得到站内信,真主人只在邮箱里看得到。所以这一项的实际防护力等于「已验证邮箱绑定率」,不等于发了多少条提醒 |

### 内控(可选)

| 配置项 | 配在哪 | 必须 | 不配会怎样 |
|---|---|---|---|
| 审批闸(敏感操作需要另一个人批准) <br/><sub>/admin/approvals</sub> | 租户后台 | 可选 | 默认关闭 —— 这些操作仍是一个人点一下就生效。打开需本租户至少 2 名持「审批待办」权限的在职操作员;打开后提交与批准必须是两个人。具体有哪几类、各要几人批,在审批页上按类设置 |
| 「审批待办」权限授予 <br/><sub>/admin/roles</sub> | 租户后台 | 可选 | 用自定义角色的操作员不会自动获得这条权限;不勾的表现是闸开着却没人能批(租户超管自动拥有) |

### AI(可选)

| 配置项 | 配在哪 | 必须 | 不配会怎样 |
|---|---|---|---|
| AI 供应商与模型 <br/><sub>/admin/llm</sub> | 租户后台 | 可选 | 不配则所有 AI 功能显示「未配置」并指回配置页 —— 不会静默失灵 |
| AI 供应商 API Key 🔒 <br/><sub>/admin/llm</sub> | 租户后台 | 可选 | AI 功能不可用。费用直接结算给供应商、平台不代付;密钥加密存储,平台方读不到明文 |
| AI 月度用量上限 <br/><sub>/admin/llm</sub> | 租户后台 | 可选 | 不配用平台默认;这道闸防的是程序异常重复调用刷爆账单,不是花费上限 —— 花费上限请在供应商后台设 |

### 营销(可选)

| 配置项 | 配在哪 | 必须 | 不配会怎样 |
|---|---|---|---|
| VIP 等级与礼金 <br/><sub>/admin/vip</sub> | 租户后台 | 可选 | 不配则无 VIP 体系 |
| 返水规则(场馆 × 等级 / 阶梯的费率表 + 日返上限 + 领取门槛 + 排除名单) <br/><sub>/admin/rebate-rules</sub> | 租户后台 | 可选 | 不配 = 一分返水都不发,且后台不会报错:新模型没有「默认层」,场馆行没进价目表就不计提。日返上限也在这一页(2026-09-07 从 VIP 等级表搬来) |
| 生效值总览(只读 · 不用配) <br/><sub>/admin/game-plane</sub> | 租户后台 | 可选 | 这一页不用配 —— 它是两件静默事故的唯一信号面:① 游戏归不到任何场馆 = 不返水 + 打码贡献 0%(玩家奖金永远打不完码);② 有效投注系数为 0 = 不返水 + 不推打码 + 也不涨 VIP 经验。两者在这一页都标红。真要改值:返水去「返水规则」页、打码去「打码贡献」页、有效投注系数去「游戏管理 · 场馆」页(按行定价,单款偏离行价在同一页下方加游戏例外) |
| 营销活动 + 活动预算 <br/><sub>/admin/promo-rules</sub> | 租户后台 | 可选 | 建了活动不配预算 = 一分不发(系统会拦住启用) |
| 机制预算(签到/返佣/VIP 礼金) <br/><sub>/admin/reward-budgets</sub> | 租户后台 | 可选 | 留空 = 不限额,与活动预算相反 |
| 每日签到金额 <br/><sub>/admin/checkin</sub> | 租户后台 | 可选 | 不配用默认 7 天阶梯 |
| 推广返佣级数与比例 <br/><sub>/admin/referral-settings</sub> | 租户后台 | 可选 | 不配 = 一分不发(2026-08-08 起)。要开返佣必须在返佣设置页保存一次比例 —— 页面预填的 5% 只是建议值,不保存不生效。已经配好后想临时停发,用同一页的总开关(总开关不影响已算出的待结算佣金) |
| 首页 Banner <br/><sub>/admin/banners</sub> | 租户后台 | 可选 | 不配则首页顶部整块不显示(2026-08-06 起删掉了内置默认帧 —— 拿平台自己的文案冒充租户活动位,比留空更糟) |

### 出款签名器(租户自有主机)

| 配置项 | 配在哪 | 必须 | 不配会怎样 |
|---|---|---|---|
| `PAYOUT_TENANT` | 租户自有主机 | 可选 | 只有自动出款需要 |
| `PAYOUT_SECRET` 🔒 | 租户自有主机 | 可选 | 与后台设的密钥一致才能领单 |
| `PAYOUT_PRIVATE_KEY` 🔒 | 租户自有主机 | 可选 | 私钥只在租户主机,永不上平台 |
| `PAYOUT_TRON_PRIVATE_KEY` 🔒 | 租户自有主机 | 可选 | Tron 出款签不了名;私钥同样只在租户主机,永不上平台 |
| `PAYOUT_BASE_URL` | 租户自有主机 | 可选 | 签名器不知道往哪领单 |
| `PAYOUT_INTERVAL_MS` | 租户自有主机 | 可选 | 调优项;调大则玩家等待打款的时间变长 |
| `PAYOUT_PROBE_MAX_BLOCKS` | 租户自有主机 | 可选 | 调优项;这是防「边广播边退款」双付的探针窗口,调太小会漏查已广播的交易 |
| `PAYOUT_TRON_FEE_LIMIT_SUN` | 租户自有主机 | 可选 | 设太低会让 Tron 出款交易被链上拒绝,玩家收不到钱 |

### 归集签名器(租户自有主机)

| 配置项 | 配在哪 | 必须 | 不配会怎样 |
|---|---|---|---|
| `SWEEP_TENANT` | 租户自有主机 | 可选 | 不配则归集签名器起不来;归集不做的话钱一直散在充值地址里 |
| `SWEEP_SECRET` 🔒 | 租户自有主机 | 可选 | 与出款签名器共用同一把「signer 密钥」 |
| `SWEEP_MNEMONIC` 🔒 | 租户自有主机 | 可选 | 与 SWEEP_XPRV 二选一。泄漏 = 所有充值地址与国库全部失守 —— 只放在租户自己的机器上 |
| `SWEEP_XPRV` 🔒 | 租户自有主机 | 可选 | 与 SWEEP_MNEMONIC 二选一。必须与后台登记的 xpub 同一层,否则派生出来的地址对不上 |
| `SWEEP_BASE_URL` | 租户自有主机 | 可选 | 不配默认 http://localhost:3000 |
| `SWEEP_MIN_USD` | 租户自有主机 | 可选 | 低于此金额不归集(默认 $20)—— gas 比钱多就是白烧 |
| `SWEEP_GAS_PK` 🔒 | 租户自有主机 | 可选 | 充值地址上没有原生币付 gas,归集前要先垫一点过去;不配则所有 EVM 归集都会失败 |
| `SWEEP_GAS_PK_TRON` 🔒 | 租户自有主机 | 可选 | 充值地址上没有 TRX 付手续费,归集前要先垫;不配则所有 Tron 归集都会失败(波场是 USDT 充值主力链) |
| `SWEEP_TRON_FEE_LIMIT_SUN` | 租户自有主机 | 可选 | 调优项;默认 100 TRX,与出款签名器 PAYOUT_TRON_FEE_LIMIT_SUN 同口径。给派生地址质押委托了能量的话几乎不烧,可调小 |

## 不算部署配置的环境变量(守卫豁免)

| 变量 | 为什么不算 |
|---|---|
| `NODE_ENV` | 框架内置,由构建/运行方式决定 |
| `APP_VERSION` | 构建期注入的版本号,不是人来配的 |
| `BASE_URL` | 测试脚本指向被测实例用,不进生产 |
| `SKIP_HTTP` | 回归聚合器的跳过开关,仅本地 |
| `E2E_PORT` | 回归聚合器起测试实例的端口,默认 3101;被别的项目占住时临时换一个,不进生产 |
| `E2E_DATABASE_URL` | CI 上喂给回归聚合器的测试库地址(必须含 betting_test),生产不读 |
| `KEEP` | 测试脚本用于保留夹具数据以便排查,不进生产 |
| `AI_PROBE` | AI 建活动对抗探针的手动开关,会花租户模型额度,必须显式设置才跑,不进生产 |
| `KEEP_FIXTURES` | 同 KEEP,测试脚本保留夹具数据,不进生产 |
| `SUPERVISOR` | 由进程守护(pm2/systemd)自动注入,用于自报守护态,人不填 |
| `FLY_PUBLIC_IP` | Fly 平台注入到进程环境里的机器公网 IPv6,人不填;出站 IP 核对在没配 APP_EGRESS_IP 时退到它 |
| `LLM_E2E_ALLOW_LOCAL` | E2E 把大模型指向本机假供应商用;只放行回环地址,不进生产 |
| `SGPAY_E2E_ALLOW_LOCAL` | E2E 把 SGPay 指向本机 stub 用;只放行回环地址,不进生产 |
| `SGPAY_DEBUG` | 联调调试:打 SGPay 请求体与原始响应到日志(不含 api-key 头);默认关,仅联调时开 |
| `DEPLOY_SKIP_CHECKS` | 部署前置闸的临时逃生口,一次性命令行用,不写进任何环境文件 |
| `DEPLOY_ALLOW_DIRTY` | 工作树干净闸的临时逃生口,一次性命令行用,不写进任何环境文件 |
| `HEAVY_GATE` | 本机重活排队闸的关闭开关(只认 off),不进生产 |
| `HEAVY_GATE_PORT` | 本机重活排队闸占用的本机端口,默认 47831;被别的程序占住时换一个,不进生产 |
| `HEAVY_GATE_MAX_WAIT_S` | 本机重活排队闸最长排队秒数,默认 420;超时退出码 75 表示没跑,不进生产 |
| `HEAVY_GATE_HELD` | 闸给自己的子进程带上的标记(嵌套调用不再排队),人不填 |
| `PROBE_ADDRESS` | 主网只读探针手动指定要探的地址,不设则自动挑 custody.treasury.tron 第一个(EVM 分支必填),不进生产 |
| `PROBE_WINDOW_DAYS` | 主网只读探针的时间窗天数,默认 30,不进生产 |
| `PROBE_NETWORK` | 主网只读探针走哪条链:不设 = TRON(第①段);ETHEREUM / ARBITRUM = EVM 分支(第②段),不进生产 |
| `PROBE_DAY` | 主网只读探针 EVM 分支要探的 UTC 日(YYYY-MM-DD),不进生产 |
| `PROBE_TENANT` | 主网只读探针 EVM 分支:地址库里没登记时借哪个租户(slug)的节点与 key 配置,不进生产 |
| `PROBE_SAME_BUDGET` | 主网只读探针 EVM 分支同源请求上限,默认 2000,不进生产 |
| `PROBE_THIRDPARTY_BUDGET` | 主网只读探针 EVM 分支第三方请求上限,默认 400,不进生产 |

---

*守卫:`test/deploymentConfig.test.ts` 把本清单与代码实际读取的 env 逐个对账 —— 漏登记、留废项、后台项少跳转链接、文案混入 markdown,四种情况都会让 `npm test` 变红。*
