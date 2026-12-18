// **部署配置清单的单一事实源**(2026-07-25)。
//
// 为什么要有它:配置项散在三个地方 —— 服务器 `.env`、平台后台、租户后台 —— 而"哪一项
// 归谁管、在哪配、不配会怎样"此前只存在于人的脑子里。部署指南页(平台版/租户版)与
// `docs/deployment-config.md` 全部从这张表生成,改一处三处同步,杜绝「文档说有、实际没有」。
//
// **本文件不读任何值**,只描述"配置面本身"。机密项的值永远不出后端 —— 页面只显示
// 已配置 / 未配置(`envConfigured` 由 API 现算),清单里连示例值都不放。
//
// 判据(新增一项配置时必须回答):
//   ① 它是平台的还是租户的?—— 平台基础设施/安全边界归平台,业务策略归租户;
//   ② 放 .env 还是后台?—— **机密与启动期依赖放 .env**(数据库泄露 ≠ 密钥泄露),
//      运营要改的放后台;
//   ③ 不配会怎样?—— 这一句必须写,它是"必须/可选"判定的依据,也是运维排障的第一线索。
//
// **反例留档(2026-07-25 自查抓到)**:第一版清单把「庄家优势」写成租户必须项 ——
// 实际它是**每款游戏写死在代码里的常量**(`games/defs/*.ts` 的 `edgeBps`,engine 明确
// 「不再取租户全局配置」)。清单里列一个根本不存在的配置面,比漏列更糟:运维会去找一个
// 打不开的地方,然后怀疑整张清单。**只登记真的存在的配置面。**

import { channelStatus } from './opsAlertSpec';

export type ConfigWhere =
  | 'env'            // 服务器 .env(平台运维改,改完要重启)
  | 'platform-admin' // 平台后台
  | 'tenant-admin'   // 租户后台
  | 'tenant-host'    // 租户自己的主机(出款 signer)
  | 'process';       // 常驻进程(不是"配置",是"要跑起来")

export type ConfigOwner = 'platform' | 'tenant';

export interface ConfigItem {
  /** 稳定标识(守卫按它对账,别随便改)。env 项即变量名。 */
  key: string;
  label: string;
  owner: ConfigOwner;
  where: ConfigWhere;
  required: boolean;
  /** 机密:页面只显示已配置/未配置,绝不回显值。 */
  secret?: boolean;
  /** 分组,页面按它归类。 */
  group: string;
  /** 不配会怎样 —— 排障第一线索,必填。 */
  impact: string;
  /** 后台内跳转路径(仅 platform-admin / tenant-admin 有);页面据此生成链接。 */
  href?: string;
  /** 补充说明。 */
  note?: string;
  /**
   * **只有自托管形态才存在的项**(2026-08-31)。中心托管下它根本不适用,
   * 落点会显示「不适用」而不是让运维去找一个不存在的东西。
   *
   * 加这个字段是因为**缺的那一维本来在从自由文本里渗出来**:`proc.report` 的标签里
   * 硬塞了「(仅自托管实例)」、`TRUSTED_PROXY` 的备注里硬塞了「Fly 上已写进 fly.toml」——
   * 形态是模型的一个维度,不是可以写进名字里的形容词。落点判定见 `deployLandingSpec`。
   */
  instanceOnly?: boolean;
}

// ── 平台:服务器 .env ────────────────────────────────────────────────────────
const PLATFORM_ENV: ConfigItem[] = [
  { key: 'DATABASE_URL', label: '数据库连接', owner: 'platform', where: 'env', required: true, secret: true, group: '基础设施', impact: '服务起不来' },
  // **`AUTH_SECRET` 已于 2026-08-31 从本清单摘除** —— 它没有任何代码消费方了。
  // 原标签写「会话签名密钥」,而会话走的是「随机 token + 库里存 sha256」,
  // **不签名、不需要密钥**(`session.ts` / `adminSession.ts`);`package.json` 里也
  // 没有任何会隐式读它的库(next-auth / jose 一个都没装)。它此前唯一的真实用途是
  // `secretBox` 的静默回退,而那个回退当天被切断了。
  // **留着它比摘掉更糟**:清单是给运维照着配的,列一个配了没有任何作用的密钥,
  // 正是本项目最恨的「假配置面」。`test/deploymentConfig.test.ts` 的
  // 「清单不留废项」当场把它抓了出来 —— 是守卫先于人发现的。
  // 轮换加密密钥期间才需要的旧钥,登记在下面。
  { key: 'CUSTODY_ENC_KEY_OLD', label: '上一代加密密钥(仅轮换期间)', owner: 'platform', where: 'env', required: false, secret: true, group: '基础设施', impact: '平时不设。轮换 CUSTODY_ENC_KEY 时不设它,v1 旧密文解不开', note: '流程:OLD=旧值 → CUSTODY_ENC_KEY=新值 → npm run secrets:reencrypt → 零残留后撤掉 OLD' },
  { key: 'CUSTODY_ENC_KEY', label: '托管信息加密密钥', owner: 'platform', where: 'env', required: true, secret: true, group: '基础设施', impact: '租户填的托管密钥/节点无法保存;换掉它已存的密文全部解不开' },
  { key: 'WATCH_TICK_SECRET', label: '扫链服务鉴权', owner: 'platform', where: 'env', required: true, secret: true, group: '基础设施', impact: '扫链调不动 → 充值不入账、出款不确认' },
  // 数据库备份(2026-08-03 补;盘点查出「一个备份都没有」)。**required: false 但这是个坑**:
  // 不配的话 `npm run db:backup` 会明确报错停下 —— 也就是说它不是"降级运行",是"根本不跑"。
  // 之所以不标 required,是因为它不影响服务启动;之所以在 impact 里写重话,
  // 是因为它影响的是**出事那天有没有退路**,而那天之前完全没有信号。
  // 进程时区(2026-08-12,ADR-42 批六登记)。**现在没设**,Node 继承机器的系统时区。
  // 之所以 `required: false`:批六已把发钱/风控路径上所有「服务器本地日」迁到租户时区,
  // 不设它服务照常跑、账也照常对。之所以仍要登记:
  //   ① 它是**批二**要钉成 `UTC` 的东西(钉住之后「日界随机器漂」这一类缺陷结构上不可能);
  //   ② 不登记的话,换机器部署时没人知道该关心它 —— 而漏做的形态是静默的。
  { key: 'TZ', label: '进程时区', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: '应为 UTC(ADR-42 批二已钉;pm2 在 ecosystem.config.js 里注入,不走 pm2 的启动方式要自己带)。不设 = 跟着机器的系统时区走 —— 日历口径已全部改由租户时区决定,所以不影响算账,它挡的是「以后新写的按本地时间取日期的代码跟着机器漂」。不是 UTC 时「服务状况」页会挂一条提醒' },
  { key: 'BACKUP_S3_BUCKET', label: '备份对象存储桶', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: '不配则数据库备份跑不起来 —— 一次误删或磁盘损坏就是终局。上线前必配,且必须演练过一次恢复' },
  { key: 'AWS_ACCESS_KEY_ID', label: '备份存储访问 ID', owner: 'platform', where: 'env', required: false, secret: true, group: '基础设施', impact: '不配则备份上传失败,脚本报错停下;S3 / R2 / 阿里云 OSS 通用同一对密钥' },
  { key: 'AWS_SECRET_ACCESS_KEY', label: '备份存储密钥', owner: 'platform', where: 'env', required: false, secret: true, group: '基础设施', impact: '不配则备份上传失败;与访问 ID 成对使用,泄露等于备份数据泄露' },
  { key: 'BACKUP_S3_ENDPOINT', label: '备份存储端点', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: 'Cloudflare R2 与阿里云 OSS 必填(S3 官方可不填);填错会上传到不存在的地方,脚本报错停下' },
  // 运维告警(2026-08-24 生产级差距评估第一批)。评估当天查实:告警只到后台页面 ——
  // 备份停了、扫链崩了、出款卡了,都只有人主动打开后台才看得见。而「停机 ≤1 小时」
  // 这条验收标准里**发现时间是算在内的**,没有外呼通道就没有恢复计时的起点。
  { key: 'OPS_ALERT_WEBHOOK', label: '运维告警通道', owner: 'platform', where: 'env', required: false, secret: true, group: '基础设施', impact: '不配 = 出事没有人会被通知,只能靠人主动打开「服务状况」页。填一个 IM 群机器人的 webhook 地址即可(Telegram / 飞书 / 企业微信 / Slack / Discord 都行);未配置时「服务状况」页会常挂一条提醒', note: '地址本身就是凭据,拿到即可往那个群发消息' },
  { key: 'OPS_ALERT_FORMAT', label: '告警消息格式', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: '不填按 json(自建接收端用)。用 IM 群机器人时必须填对:slack / discord / feishu —— 填错的形态是「配好了、页面显示已配置、而群里一条都收不到」' },
  { key: 'BACKUP_MAX_AGE_HOURS', label: '备份陈旧阈值', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: '不填按 26 小时(每日一次 + 2 小时宽限)。超过这个时长没有成功备份,「备份看门狗」就报警' },
  // 连接池(批六,2026-08-25 架构复评):不设时 Prisma 按 CPU 数算,单核共享 = 约 3 条,
  // 而交互事务等锁时全程占连接 —— 3 条一满就是 P2024 裸 500。代码里已默认 15。
  { key: 'DB_POOL_SIZE', label: '数据库连接池大小', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: '不填按 15。「不是越大越好」:上游总连接数 = 实例数 × 池大小,超过数据库的 max_connections 就从"应用等连接"变成"数据库拒绝连接",更糟。托管数据库(如 Neon 免费档)有连接上限时按那个上限往回算' },
  { key: 'BACKUP_S3_REGION', label: '备份存储区域', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: 'R2 填 auto;不填走 aws CLI 的默认配置' },
  { key: 'BACKUP_S3_PREFIX', label: '备份路径前缀', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: '同一个桶放多套环境时用来隔开;不设用 betting' },
  { key: 'BACKUP_KEEP', label: '备份保留份数', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: '超出的最旧备份会被删;不设保留 30 份。设太小 = 发现问题时最早的那份已经没了' },
  { key: 'BACKUP_STAGE_DIR', label: '备份本地暂存目录', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: '导出时的落脚点,上传成功即删;不设用系统临时目录' },
  { key: 'LLM_DEFAULT_MONTHLY_CALLS', label: 'AI 默认月度调用上限', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: '租户没自配上限时用它兜底;不设用内置默认 2000 次。这是防程序异常重复调用把租户账单刷爆的闸' },
  { key: 'LLM_DEFAULT_MONTHLY_TOKENS', label: 'AI 默认月度 token 上限', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: '同上,不设用内置默认 500 万 token' },
  { key: 'LLM_USAGE_RETENTION_DAYS', label: 'AI 用量明细保留天数', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: '超期明细会聚合成月度汇总并删除;不设用内置默认 90 天' },
  { key: 'LLM_TRACE_RETENTION_DAYS', label: 'AI 调用留痕保留天数', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: '超期留痕直接删除(不聚合 —— 留痕的价值全在原文里);不设用内置默认 30 天。比用量短,因为它存全文、体积大得多' },
  // 生产代码里这个变量名是**动态拼出来的**(`LLM_BASE_URL_${供应商}`)。
  // 三家各登记一条(而不是写成 `LLM_BASE_URL_*` 一条)—— 守卫按**具体变量名**双向对账:
  // 写成通配的话「清单有、代码不读」那条会红,而且运维也不知道到底该写哪个名字。
  { key: 'LLM_BASE_URL_OPENAI', label: 'OpenAI 地址覆盖(自建代理)', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: '不设则直连官方地址。这是平台方的开关,租户改不了 —— 让租户填地址等于让他指挥服务器去请求任意地址', note: '填的地址同样要过出站地址闸:必须 https 且是公网地址' },
  { key: 'LLM_BASE_URL_CLAUDE', label: 'Claude 地址覆盖(自建代理)', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: '不设则直连官方地址;同样只有平台方能改,且要过出站地址闸' },
  { key: 'LLM_BASE_URL_OPENROUTER', label: 'OpenRouter 地址覆盖(自建代理)', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: '不设则直连官方地址;同样只有平台方能改,且要过出站地址闸' },
  { key: 'APP_URL', label: '站点地址', owner: 'platform', where: 'env', required: true, group: '基础设施', impact: '生成的链接指向错误地址' },
  { key: 'PORT', label: '监听端口', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: '不设用默认 3000;与反向代理配置不一致会 502' },
  // **2026-08-31 由「可选」改为「必配」**(用户拍板)。理由是实测:生产在 Fly 代理后面、
  // 没设这个开关,于是 `clientIp()` 恒为 null —— 按 IP 的限流**整条跳过**(登录/注册/找回
  // 密码/2FA/出款那一层防护没了)、多账号风控的 IP 聚簇找不出关联账户、玩家归属地全空。
  // 三样都**不报错**,而运营看到的一切正常。**玩家侧零影响**(限流是跳过不是共用额度,
  // 不会误伤),所以它不是"要不要开"的取舍,而是"开了才有那三样能力"。
  // 例外:确实没有反代、应用直接对外时**不许开** —— 那时转发头完全由客户端说了算,
  // 开了等于让玩家自报 IP。判断依据是部署形态,不是默认值。
  { key: 'TRUSTED_PROXY', label: '信任反向代理', owner: 'platform', where: 'env', required: true, group: '基础设施', impact: '前面有 CDN/反代却不开:按 IP 的限流整条跳过(登录/注册/找回密码失去这一层)、风控的多账号 IP 聚簇失效、玩家归属地全空(价值分与分布报表跟着错)。三样都不报错。反过来,前面没有反代时不能开 —— 那时转发头由客户端提供,开了等于让玩家自报 IP', note: 'Fly / CDN / Nginx 等反代后面一律设 1;应用直接对外则留空 —— 判断依据是部署形态。落点见「配在哪」列,不用在这里重复' },
  { key: 'DEFAULT_TENANT_SLUG', label: '兜底租户', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: '域名没绑租户时落到它;指向不存在的租户会让站点看起来"什么都没配"' },
  // **生产必填**(2026-08-12 从 required:false 改)。勘误:原 impact 写「不设则平台/租户后台
  // 混用同一域名(本地开发常态)」—— 那句把它描述成一个无害的开发便利,而实际后果是
  // **平台后台与租户后台同域名、同一个会话 cookie,域隔离整条不存在**:租户运营在自己
  // 那个域名下就能访问平台后台的地址。roadmap 与 CHANGELOG 的遗留风险一直写着「生产必须设」,
  // 而清单这里标着「可选」、`.env.example` 里连这一项都没有 —— 三处口径互相矛盾,
  // 结果是没人会去配它(「开关建好没开 = 没建」)。
  //
  // 机制本身早就实现并接线了(`adminHost.ts`:登录时 + 每次取会话时都校验),
  // 缺的只有这个值。所以这不是新功能,是**把一道已经造好的闸打开**。
  { key: 'PLATFORM_ADMIN_HOST', label: '平台后台专用域名', owner: 'platform', where: 'env', required: true, group: '基础设施', impact: '不设 = 平台后台与租户后台同域名、共用一个会话 cookie,域隔离完全不生效 —— 租户运营在自己的域名下就能打开平台后台的地址。本地开发可以不设(那时分离自动关闭)', note: '设成一个不属于任何租户的域名(如 admin.你的域名);设好后平台操作员只能在该域名登录,租户操作员只能在自己租户的域名登录' },
  { key: 'DEPLOYMENT_MODE', label: '部署形态', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: '设为 instance = 自托管实例模式(禁三方游戏、启用上报)' },

  { key: 'RPC_URL_ETH', label: '以太坊节点', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '留空则每个租户必须在自己后台配节点' },
  { key: 'RPC_URL_ARB', label: 'Arbitrum 节点', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '留空则每个租户必须自带 Arbitrum 节点,否则该链扫不动' },
  { key: 'RPC_URL_ARBSEPOLIA', label: 'Arb Sepolia 节点(测试网)', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '仅 staging 验证用;生产不需要' },
  { key: 'TRONGRID_URL_TRON', label: 'Tron 节点', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '留空则每个租户必须自带 Tron 节点,否则 Tron 充值扫不到' },
  { key: 'TRONGRID_URL_NILE', label: 'Tron Nile 节点(测试网)', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '仅 staging 验证 Tron 出款用;生产不需要' },
  { key: 'TRONGRID_API_KEY', label: 'TronGrid API Key', owner: 'platform', where: 'env', required: false, secret: true, group: '区块链节点(平台兜底)', impact: '不配走公共额度,高频会被限流' },
  // T7b(战役「对账优化」,2026-09-27):第三方独立取数(TronScan)的平台兜底 key——与上面的
  // TRONGRID_API_KEY 是两码事(那是同源节点的 key)。优先级:本租户资金托管页填的 key > 这里 >
  // 都没有则回落同源(不报错),解析函数见 custody.ts#tenantTronScanApiKey。
  { key: 'TRONSCAN_API_KEY', label: 'TronScan API Key(第三方独立取数)', owner: 'platform', where: 'env', required: false, secret: true, group: '区块链节点(平台兜底)', impact: '不配且租户也没填 → 对账取数回落同源(不报错,只是少了一个真正独立的第二数据源)' },
  { key: 'TRONSCAN_API_BASE', label: 'TronScan API 基址', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '默认 https://apilist.tronscanapi.com/api;与 TRONGRID_URL 同一惯例,自建代理才需要改' },
  { key: 'TRONSCAN_API_BASE_NILE', label: 'TronScan API 基址(Nile 测试网)', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '默认 https://nileapi.tronscan.org/api;仅 staging 验证用,生产不需要' },
  // T7b 第②段(战役「对账优化」,2026-09-27):EVM 三条链共用的第三方(Etherscan V2 多链)平台兜底 key。
  // 优先级同上:本租户资金托管页填的 key > 这里 > 都没有则回落同源(不报错),解析见 custody.ts#tenantEtherscanApiKey。
  // ⚠️ Etherscan 的 key 放在请求的查询参数里——落库 / 打印前一律经 chainEvidenceEtherscanSpec.redactEtherscanSecret 去掉。
  { key: 'ETHERSCAN_API_KEY', label: 'Etherscan API Key(第三方独立取数,EVM 三链共用)', owner: 'platform', where: 'env', required: false, secret: true, group: '区块链节点(平台兜底)', impact: '不配且租户也没填 → Ethereum / Arbitrum 对账取数回落同源(不报错,只是少了一个真正独立的第二数据源)' },
  { key: 'ETHERSCAN_API_BASE', label: 'Etherscan API 基址', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '默认 https://api.etherscan.io/v2/api(V2 多链端点,按 chainid 区分链);自建代理才需要改' },
  { key: 'TRON_ROUND_BUDGET_MS', label: 'Tron 单轮扫描时间预算(毫秒)', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '默认 20000。Tron 没有"一次问一批地址"的接口(一次只能问一个地址的一个币),而公共额度是 1 rps —— 所以一趟扫描按这个预算切成多轮跑,进度落库、下一轮接着扫。调大 = 单轮扫得更多但更接近巡检的 60 秒超时;调小 = 一趟拖更多轮,充值入账更慢。它不影响正确性:一趟没走完就不推进游标' },
  // T7a(战役「对账优化」,2026-09-26):链上独立取数(对账用,不是扫链充值那条)的每轮请求数预算,
  // 与上面 TRON_ROUND_BUDGET_MS 同一处境但**互不共用**——独立取数层不读扫链的游标/预算,见 chainEvidence.ts 头注。
  { key: 'CHAIN_EVIDENCE_REQUEST_BUDGET', label: '链上独立取数(TRON 同源)单轮请求数预算', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '默认 400。填错(非正整数 / 越界 1–100000)按默认 400 跑并发平台告警;对账用的独立取数每小时一轮,按地址×代币枚举全量转账,这个数决定一轮最多打多少次 TronGrid 请求。用尽 = 本轮提前收工,未覆盖的地址记「预算用尽」,下一轮接着补(不是核不了,是没跑完);调小更省额度但覆盖更慢,调大反之' },
  // T7e(战役「对账优化」,2026-09-27):EVM 家族(Ethereum / Arbitrum One / Arbitrum Sepolia)
  // 同源取数的独立预算与常量——EVM 没有现成的节流闸,靠这两个 env 兜底(D-494⑥,接受的风险)。
  { key: 'EVM_CHAIN_EVIDENCE_REQUEST_BUDGET', label: '链上独立取数(EVM 同源)单轮请求数预算', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '默认 400,填错(非正整数 / 越界 1–100000)按默认 400 跑并发平台告警;独立预算,不与 TRON 的 CHAIN_EVIDENCE_REQUEST_BUDGET 共享。EVM 一次 eth_getLogs 覆盖一段区块 × 一组地址(≤200 个) × 一个方向(收/付),这个数决定一轮最多打多少次请求。用尽 = 本轮提前收工,未覆盖的地址计入覆盖率缺口,下一轮接着补;调小更省节点配额但覆盖更慢' },
  // T7b(战役「对账优化」,2026-09-27):第三方(TronScan)独立预算——与同源的 CHAIN_EVIDENCE_REQUEST_BUDGET
  // 互不共用(PRD §2.2.1 独立性要求:两个数据源的"够不够扫完"必须各自成立,合用一份预算会让
  // "两边互相印证"这件事本身失去意义)。用尽不算真失败,不回落同源,见 chainEvidence.ts 选源逻辑。
  { key: 'CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET', label: '链上独立取数(TRON 第三方)单轮请求数预算', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '默认 400,填错(非正整数 / 越界 1–100000)按默认 400 跑并发平台告警;独立预算,不与同源的 CHAIN_EVIDENCE_REQUEST_BUDGET 共享;一轮能扫几个地址取这两份里较小的,升级 TronScan 套餐后两份一起调(换算见 docs/integrations.md)。用尽 = 本轮结论仍是「第三方」,未覆盖的地址计入覆盖率缺口(不回落同源),下一轮接着补' },
  { key: 'EVM_CHAIN_EVIDENCE_THIRDPARTY_REQUEST_BUDGET', label: '链上独立取数(EVM 第三方)单轮请求数预算', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '默认 400,填错(非正整数 / 越界 1–100000)按默认 400 跑并发平台告警;独立预算,不与同源的 EVM_CHAIN_EVIDENCE_REQUEST_BUDGET 共享;一轮能扫几个地址 = 这两份里较小的 ÷ 2,升级 Etherscan 套餐后两份一起调(换算见 docs/integrations.md)。Etherscan 一次请求 = 一个地址 × 一个方向 × 一段块区间,撞条数上限对半切也各算一次。用尽 = 本轮结论仍是「第三方」,未覆盖的地址计入覆盖率缺口(不回落同源),下一轮接着补' },
  // T7d(战役「对账优化」,2026-09-28,D-557):两个第三方请求间隔原按免费档写死,改成 env;读取与校验只在
  // chainEvidenceRateConfig.ts(与上面四个预算同一处),每次现读。同源 TronGrid 的间隔与充值扫链共用,不在此列。
  { key: 'ETHERSCAN_MIN_GAP_MS', label: '链上独立取数(Etherscan)每个 key 的请求间隔(毫秒)', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '默认 400(免费档速度)。升级 Etherscan 套餐后调小:≈ 1000 ÷ 套餐每秒次数再留余量,换算见 docs/integrations.md。不调的话买了高档套餐仍按免费档速度打,调大预算只会让一轮跑得更久。填错(非正整数 / 越界 50–60000)按默认跑并发平台告警' },
  { key: 'TRONSCAN_MIN_GAP_MS', label: '链上独立取数(TronScan)全进程请求间隔(毫秒)', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '默认 1200(照抄同源 TronGrid 的保守值,不是官方数字)。全进程所有租户共用一个闸;升级 TronScan 套餐后调小,换算见 docs/integrations.md。填错(非正整数 / 越界 50–60000)按默认跑并发平台告警' },
  { key: 'ARBITRUM_SLICE_STRATEGY', label: 'Arbitrum 取数切法(临时对比用)', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '不设 = 默认 ADDRESS_TOPIC_FILTER(地址 topic 过滤,段自适应);可设 FULL_CONTRACT_SCAN(按合约全量拉取 + 本地按地址过滤,调用次数与地址数无关但单次返回数据量大)。两种切法在主网各实测一次后选定默认,另一种保留供指挥官/运维临时切换对比,不影响 Ethereum(固定用地址 topic 过滤)' },
  // ── 按链拼出来的一族 env(2026-08-03 盘点补登记)────────────────────────────
  // `networks.ts` 用模板字符串(`TOKEN_CONTRACT_` + 链后缀)读它们,而守卫此前只认
  // 字面的点号写法 —— 于是这一整族既不在清单里、也永远不会让守卫红。
  // **`TOKEN_CONTRACT_*` 是资损级开关**:它决定扫链把哪个合约的转账当成真钱入账,
  // 填错等于把一个山寨币认成 USDT 给玩家加钱。这种东西不在配置清单里是不可接受的。
  // 与 `LLM_BASE_URL_*` 同一处理:**逐个具体名字登记,不写通配** —— 写通配的话
  // 「清单有、代码不读」那条对不上,运维也不知道到底该写哪个名字。
  { key: 'TOKEN_CONTRACT_TRON', label: 'Tron USDT 合约地址覆盖', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '不填用内置的主网 USDT 合约。填错等于把另一个代币的转账当成真钱入账 —— 只有对方链上换了合约地址时才动它', note: '同族还有 TOKEN_DECIMALS_ 与 CONFIRMATIONS_ 两组,后缀取值 TRON/ETH/ARB/ARBSEPOLIA/NILE' },
  { key: 'TOKEN_CONTRACT_ETH', label: 'Ethereum USDT 合约地址覆盖', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '不填用内置的以太坊主网 USDT 合约。填错等于把另一个代币的转账当成真钱入账' },
  { key: 'TOKEN_CONTRACT_ARB', label: 'Arbitrum USDT 合约地址覆盖', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '不填用内置的 Arbitrum One USDT 合约。填错等于把另一个代币的转账当成真钱入账' },
  { key: 'TOKEN_CONTRACT_ARBSEPOLIA', label: 'Arb Sepolia 测试代币合约覆盖', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '仅 staging 用' },
  { key: 'TOKEN_CONTRACT_NILE', label: 'Tron Nile 测试代币合约覆盖', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '仅 staging 用。不填用内置的 Nile USDT 合约(2026-09-03 起内置,此前默认空=这条链锁着)' },
  { key: 'TOKEN_DECIMALS_TRON', label: 'Tron 代币精度覆盖', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '不填用内置值(USDT=6)。填错会让入账金额差几个数量级' },
  { key: 'TOKEN_DECIMALS_ETH', label: 'Ethereum 代币精度覆盖', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '不填用内置值(USDT=6)。填错会让入账金额差几个数量级' },
  { key: 'TOKEN_DECIMALS_ARB', label: 'Arbitrum 代币精度覆盖', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '不填用内置值(USDT=6)。填错会让入账金额差几个数量级' },
  { key: 'TOKEN_DECIMALS_ARBSEPOLIA', label: 'Arb Sepolia 代币精度覆盖', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '仅 staging 用' },
  { key: 'TOKEN_DECIMALS_NILE', label: 'Nile 代币精度覆盖', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '仅 staging 用' },
  { key: 'CONFIRMATIONS_TRON', label: 'Tron 到账确认数覆盖', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '调低到账更快但更容易被链重组回滚;调高更安全但玩家等更久' },
  { key: 'CONFIRMATIONS_ETH', label: 'Ethereum 到账确认数覆盖', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '调低到账更快但更容易被链重组回滚;调高更安全但玩家等更久' },
  { key: 'CONFIRMATIONS_ARB', label: 'Arbitrum 到账确认数覆盖', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '调低到账更快但更容易被链重组回滚;调高更安全但玩家等更久' },
  { key: 'CONFIRMATIONS_ARBSEPOLIA', label: 'Arb Sepolia 确认数覆盖', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '仅 staging 用' },
  { key: 'CONFIRMATIONS_NILE', label: 'Nile 确认数覆盖', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '仅 staging 用' },
  { key: 'ALCHEMY_URL_ETH', label: 'Ethereum 节点(Alchemy 兜底)', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: 'RPC_URL_ETH 没填时才回落到它;再没有则该链扫不动' },
  { key: 'ALCHEMY_URL_ARB', label: 'Arbitrum 节点(Alchemy 兜底)', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: 'RPC_URL_ARB 没填时才回落到它;再没有则该链扫不动' },
  { key: 'ALCHEMY_URL_ARBSEPOLIA', label: 'Arb Sepolia 节点(Alchemy 兜底)', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '仅 staging 用;RPC_URL_ARBSEPOLIA 没填时才回落到它' },
  { key: 'INFURA_URL_ARBSEPOLIA', label: 'Arb Sepolia 节点(Infura 兜底)', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '仅 staging 用;前两者都没填时才回落到它' },
  { key: 'INFURA_URL_ETH', label: 'Ethereum 节点(Infura 兜底)', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: 'RPC_URL 与 ALCHEMY_URL 都没填时才回落到它' },
  { key: 'INFURA_URL_ARB', label: 'Arbitrum 节点(Infura 兜底)', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: 'RPC_URL_ARB 与 ALCHEMY_URL_ARB 都没填时才回落到它' },
  { key: 'TRONGRID_URL', label: 'Tron 节点(无后缀旧写法)', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '只对主网生效,测试网(Nile)刻意不认它 —— 否则一个主网覆盖会把 Nile 悄悄指向主网' },

  { key: 'ALLOW_TESTNET_DEPOSITS', label: '开放测试网充值', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '生产环境绝不能开 —— 开了测试币会被当真钱入账' },
  { key: 'DEPOSIT_WATCH_TTL_HOURS', label: '充值地址监听时长', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '默认 48 小时;调小省扫链成本,但过期地址的迟到充值会漏' },
  // 迟到充值的兜底(2026-08-10):地址是永久的而常规扫链只往前走,超过监听时长后转入的钱
  // 靠玩家点「已转账帮我查」从链头往回翻。**回看深度现在是「时间 × 各链出块速度」**
  // (2026-08-31 盘点 #3)—— 原来是一个写死的块数喂所有链,而以太坊 12 秒一块、
  // Arbitrum 0.25 秒一块,同一个数在两条链上差 48 倍。两个旋钮一起看:
  // 天数决定"想回看多久",块数上限是给这个玩家可触发接口的刹车。
  { key: 'DEPOSIT_RESCAN_DAYS', label: '充值自助查询:回溯天数', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '默认 30 天 —— 玩家点「已转账帮我查」时想往回看多久。它与上面的监听时长成对:窗口越短越依赖它。实际能看多久还要受下面那个块数上限压制,页面会把真实深度说给玩家听' },
  { key: 'DEPOSIT_RESCAN_MAX_BLOCKS', label: '充值自助查询:回溯区块数上限', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '默认 40 万块,是快链上的刹车:Arbitrum 0.25 秒一块,30 天要翻一千多次 getLogs,而这是玩家点一下就触发的接口。命中上限时实际深度会短于设定的天数(Arbitrum 约 28 小时),玩家看到的提示会如实说出这个深度;要更深就调大它并接受更慢的响应与更多节点配额' },
  { key: 'ANALYTICS_RETENTION_DAYS', label: '行为埋点保留期(天)', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: '默认 90 天。超期的行为埋点(登录/浏览/心跳/启动游戏)会被压成每人每天一行后删除原始行;资金类事件永不删。调大占更多空间,调小则细粒度行为回溯窗口变短' },
  { key: 'CRYPTOGAME_ORDER_RETENTION_DAYS', label: '三方注单明细保留期(天)', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: '默认 180 天,比行为埋点(90 天)长一倍 —— 注单明细是客服争议的证据,而争议往往滞后于发生;调短会让证据先于争议消失(人还在、单子没了)' },
  { key: 'DISPATCH_RETENTION_DAYS', label: '投递记录保留期(天)', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: '默认 30 天,指已投递完成的记录。这张表每笔投注都写,是全库增长最快的一处;调大占空间,调小则「这笔奖金当时发没发」的追溯窗口变短。在途记录(待投递/投递中)永不删除' },
  { key: 'DISPATCH_FAILED_RETENTION_DAYS', label: '投递失败记录保留期(天)', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: '默认 180 天,比成功记录留得久 —— 它是「这笔没发出去」的唯一记录,运营要靠它查为什么某个玩家没收到' },
  { key: 'DEPOSIT_MIN_USD', label: '最小充值金额(全局兜底)', owner: 'platform', where: 'env', required: false, group: '区块链节点(平台兜底)', impact: '仅当租户没配自己的最小充值时生效;默认 $1' },
  { key: 'SIMULATION_DATABASE_URL', label: '活动试算库(只读)', owner: 'platform', where: 'env', required: false, secret: true, group: '基础设施', impact: '活动试算(「这条活动如果上周开着会发多少钱」)读的库。不配则回落主库,界面会如实显示「主库 · 实时数据」—— 不是静默降级。配了它就要同时接一条每日恢复任务(见 handover-deployment「漏了会静默失效」),否则试算数据会停在某一天而运营不知道。连接本身是结构性只读:任何写操作直接抛错,因为开发阶段它按 2026-08-09 的决定直连生产库' },

  // ── 各家游戏供应商的**凭据**:2026-09-04 起归属档是「平台后台」,不再是服务器 .env(task-12)──
  //
  // 键名仍是原来那串大写(`CRYPTOGAME_SECRET_KEY` …),**这是有意的**:它是本清单的稳定标识,也是
  // `providerIntegrationSpec.PROVIDER_FIELDS[].legacyEnv` 那一侧的对照名 —— 首次读取时的
  // 自愈导入(`configSource: 'env-migrated'`)靠它把服务器上残留的旧值搬进库里。改名会让
  // 「后台那个字段」与「运维手上那个 env」对不上,而对不上的表现是运维照着 .env 配完毫无作用。
  //
  // ⚠️ 它们退出 env 键集合是本次改动的目的之一:代码里已经没有任何按字面读这些键的地方
  //    (取值一律经取值层读库),继续挂在 `where: 'env'` 下,「清单不留废项」那条
  //    守卫就会说它们是废项 —— 而它们不是废项,只是搬了家。
  //
  // ⚠️ **存密钥有一条新的硬依赖:`CUSTODY_ENC_KEY`**。各家的 secret 字段以 secretBox 密文入库,
  //    该密钥未设置时后台「保存」会失败 —— 从此它不只是托管/邮件/客服/大模型的前提,
  //    也是三方游戏能不能接上的前提。
  //
  // ⚠️ 2026-09-04 删除 `PP_API_URL` / `PP_SECURE_LOGIN` / `PP_SECRET_KEY` / `PP_HASH_ALGO` /
  //    `PP_DEMO` 五条登记:我方直连的那家「PP 电子」整家退役,不再有任何东西读它们。
  // ⚠️ 2026-08-01 删除 `GAME_AGGREGATOR` 登记:它的 impact 原写「不配则大厅只有自研游戏」——
  //    **这是假的**。`getGameAggregator()` 全仓零调用点,大厅目录走 DB(`providerGames.ts`),
  //    三方启动按 `game.provider` 经 `providerRegistry` 派发,配不配这个 env 行为完全一样。
  //    (2026-09-04 勘误:上一行原写「在 `launch.ts` 的 switch 里派发」—— task-13 已把那个 switch 收成登记表)
  //    登记一个不存在的配置面,正是本文件头部反例明令禁止的形态 —— 运维照着配等于白配。
  // 供应商接入面(2026-09-04,task-02):凭据搬进平台后台后,服务器上只留这一个总闸。
  // **只能关不能开**,所以不构成第二个来源 —— 后台开着而这里说关,结果一定是关,没有歧义。
  { key: 'PROVIDER_FORCE_OFF', label: '游戏供应商强制关闭总闸', owner: 'platform', where: 'env', required: false, group: '游戏供应商', impact: '逗号分隔的供应商键(pragmatic / cryptogame / elitehubz,大小写不敏感)。不配 = 不干预。配上的供应商无论后台开关如何一律「不能开新局」(启动 / 钱包认证 / 下注拒;派彩、结算、冲正、退款照常),后台卡片会写明「被服务器总闸强制关闭」—— 否则运营会在后台反复点开关而它一直是关的。用途:数据库配置写错或后台被误操作时,运维不登后台也能从服务器切断' },
  { key: 'CRYPTOGAME_API_BASE', label: '加密指数游戏方接口地址', owner: 'platform', where: 'platform-admin', href: '/platform/providers', required: false, group: '游戏供应商', impact: '接这家才要配。卡上必填:缺它这家恒为「未配置」,12 款游戏整批不可用。2026-09-04 起在平台后台「游戏供应商接入」页 cryptogame 那张卡上填,不再读服务器 .env' },
  { key: 'CRYPTOGAME_OPERATOR_ID', label: '加密指数游戏方账号', owner: 'platform', where: 'platform-admin', href: '/platform/providers', required: false, group: '游戏供应商', impact: '对方以它识别我方。卡上必填:错了游戏启动不了,且对方打来的回调会被判身份不符而拒绝' },
  { key: 'CRYPTOGAME_SECRET_KEY', label: '加密指数游戏方密钥', owner: 'platform', where: 'platform-admin', href: '/platform/providers', required: false, secret: true, group: '游戏供应商', impact: '双向 HMAC,卡上必填:我方调不动对方,对方回调也过不了验签。密文入库、不回显。⚠️ 依赖 CUSTODY_ENC_KEY:它没配时后台存不进去' },
  { key: 'CRYPTOGAME_CURRENCY', label: '加密指数游戏方结算币种', owner: 'platform', where: 'platform-admin', href: '/platform/providers', required: false, group: '游戏供应商', impact: '卡上选填,留空按 USD;与对方约定不一致会导致下注被拒' },
  { key: 'CRYPTOGAME_ORPHAN_REFUND', label: '孤儿扣款自愈开关', owner: 'platform', where: 'env', required: false, group: '游戏供应商', impact: '联调环境已于 2026-07-29 开启(=1),代码默认仍是关。开启条件 2026-07-25 已满足(游戏方书面确认「被判失败的下注绝不会成局、账本无该笔记录」)。唯一放行位:对方 order/final-state 回 refundable=true;网络/异常一律不退。上生产前复核一次' },
  { key: 'CRYPTOGAME_ALLOWED_IPS', label: '钱包回调入站 IP 白名单', owner: 'platform', where: 'env', required: false, group: '游戏供应商', impact: '逗号分隔的来源 IP 清单。不配=不启用;配了则清单外来源拒(1009),回环恒放行。⚠️ 直连拓扑下可被伪造 X-Forwarded-For 绕过(Next 带头即透传,2026-07-28 实测)——研发期定位是减噪层,主闸是 HMAC 签名;上线务必经反向代理并由代理丢弃客户端 XFF、注入真实来源,此闸才是硬闸。对方来源以我方回调日志里那行 ip= 为准 —— 沙箱 2026-09-04 起为 192.168.0.240,旧 192.168.0.114 已下线。⚠️ 2026-09-05 修正:那行 ip= 在 Fly 上曾恒等于站点自己的公网地址(Fly 把 app 自己的地址追加在 X-Forwarded-For 最右,而我方旧口径取最右项),照它配清单会把对方全部回调拒光;现已按平台改取 Fly-Client-IP,日志里那行才真的是对方地址' },

  // EliteHubz 聚合商(2026-08-17,演示批)。四项都空 = 未接入:目录同步返回 skipped、
  // 启动报「暂不支持」,不半开。钱包回调面同日落地,白名单等三项随之登记(此前刻意不登记)。
  { key: 'ELITEHUBZ_API_URL', label: 'EliteHubz 聚合商接口地址', owner: 'platform', where: 'platform-admin', href: '/platform/providers', required: false, group: '游戏供应商', impact: '接这家才要配(staging 与生产地址不同)。卡上必填:缺它这家恒为「未配置」,2000+ 款游戏无法同步与启动。2026-09-04 起在平台后台那张卡上填,不再读服务器 .env' },
  { key: 'ELITEHUBZ_SITE_CODE', label: 'EliteHubz 站点码', owner: 'platform', where: 'platform-admin', href: '/platform/providers', required: false, group: '游戏供应商', impact: '对方以它识别我方站点。卡上必填:错配的表现是全部请求被拒(907,对方不区分原因)' },
  { key: 'ELITEHUBZ_API_KEY', label: 'EliteHubz 签名密钥', owner: 'platform', where: 'platform-admin', href: '/platform/providers', required: false, secret: true, group: '游戏供应商', impact: '双向 HMAC 的密钥(开户邮件叫 API Key),卡上必填:错了全部请求 907,且对方错误信息恒为空。密文入库、不回显。⚠️ 依赖 CUSTODY_ENC_KEY:它没配时后台存不进去' },
  { key: 'ELITEHUBZ_CURRENCY', label: 'EliteHubz 结算币种', owner: 'platform', where: 'platform-admin', href: '/platform/providers', required: false, group: '游戏供应商', impact: 'staging=MYR、生产=USD,同一套代码只换这个值,卡上必填。回调币种与此不符即拒 —— 对方币种体系有 1:100/1:1000 档,错配一档金额差两个数量级' },
  { key: 'ELITEHUBZ_GAME_HOST', label: 'EliteHubz 游戏站域名', owner: 'platform', where: 'platform-admin', href: '/platform/providers', required: false, group: '游戏供应商', impact: '卡上选填。对方 /start 返回的是相对路径(如 /aviator?...),不拼这个前缀会按我方域名解析 → 玩家点了白屏。开户邮件里没有这个值(只给 API URL 与 BO URL),要单独问对方或按环境实测(staging 实测 https://game-lobby-staging.thisiscallbackurl.com)。留空 = 不拼前缀,此时若对方仍返回相对地址,启动会显式报错而不是白屏' },
  { key: 'ELITEHUBZ_DEMO', label: 'EliteHubz 试玩模式', owner: 'platform', where: 'env', required: false, group: '游戏供应商', impact: '必须恰好 =1 才生效。开着时 /start 传 Demo=true:不经无缝钱包、不产生任何账本流水,只用于对方回调未通时演示游戏能否打开。⚠️ 有真实玩家的环境不要开 —— 玩家以为在真玩,而下注不进账本、也不计返水/打码' },
  { key: 'ELITEHUBZ_ALLOWED_IPS', label: 'EliteHubz 回调入站 IP 白名单', owner: 'platform', where: 'env', required: false, group: '游戏供应商', impact: '逗号分隔;不配=不启用,回调只剩签名一层防护。staging 已知 188.166.177.123,生产段在等答复(清单 30)。与 cryptogame 同款减噪层:直连拓扑下可被伪造 XFF 绕过,上线要走反代并由代理注入真实来源。⚠️ 2026-09-05 修正:在 Fly 上此前解析出来的来源恒是站点自己的地址,配上清单 = 对方全部回调被拒、玩家侧所有三方下注失败;现已按平台取 Fly-Client-IP。配之前先看一次回调日志里那行 ip= 是不是对方地址' },
  { key: 'APP_EGRESS_IP', label: '本站点出站 IP(报给游戏方加白名单的那个地址)', owner: 'platform', where: 'env', required: false, group: '游戏供应商', impact: '出站 IP 变更告警的比对基准(2026-09-06 T16)。填「已报给 EliteHubz 加白名单」的那个出口地址:自托管填服务器公网出口;Fly 上分配静态出口(fly machine egress-ip allocate)后填分配到的那个。不配时 Fly 上退到平台注入的 FLY_PUBLIC_IP(机器公网 IPv6,不是对方看到的 IPv4 出口,只能当「机器换了」的信号);自托管不配 = 无法检测,服务状况页 EliteHubz 卡写「未配置,无法检测」,出口变了零信号、对方开始拒我方时只会看到 /start 失败与拨测红灯' },
  { key: 'ELITEHUBZ_DUP_RETURNS_502', label: 'EliteHubz 重复回调返回形态', owner: 'platform', where: 'env', required: false, group: '游戏供应商', impact: '=1 时重复回调返回 502 码 + 首次余额快照,默认返回 0 码 + 快照。对方文档两处口径矛盾(清单 7),两种都实现,联调确认后删掉没用的那支 —— 这是临时开关,不是长期配置' },
  { key: 'ELITEHUBZ_ACCEPT_TEST_TX', label: 'EliteHubz 生产收测试交易放行阀', owner: 'platform', where: 'env', required: false, group: '游戏供应商', impact: '生产环境默认拒绝 IsTest=true 的回调并告警(出现=对方环境串了);=1 才放行。生产上开着它等于拆掉这道闸,只应在与对方联调排障的极短窗口内使用' },

  { key: 'PAYMENT_PROVIDER', label: '法币支付通道', owner: 'platform', where: 'env', required: false, group: '合规与三方(当前为桩)', impact: '目前没有任何代码在读它,填什么都不改变行为(getPaymentProvider() 全仓零调用点)。法币充值的真实通道是 SGPay 代收,由租户在后台「资金托管 → 法币支付」自己配(域名/商户号/密钥/牌价/通道),与这个平台级环境变量无关;PAYMENT_WEBHOOK_SECRET 那条只剩开发与测试用的 mock 通道在走,且该通道默认关,需 ENABLE_MOCK_FIAT=1 才开', note: '2026-08-03 勘误:原写「未接真实通道,法币充值不可用」—— 暗示配上就能用,而配上什么也不会发生。与 PP 两条同一缺陷类(登记了一个不存在的配置面)。2026-09-04 再勘误(法币修复批 FP-11):原 impact 后半句写「法币充值今天的真实路径是玩家下单 → 后台手工确认到账,或支付方按 PAYMENT_WEBHOOK_SECRET 打回调」—— 那描述的是 mock 通道,SGPay 合入(2026-09-02)之后已不是真实路径,方向是「说得比实际少」' },
  { key: 'PAYMENT_WEBHOOK_SECRET', label: '支付回调密钥', owner: 'platform', where: 'env', required: false, secret: true, group: '合规与三方(当前为桩)', impact: '模拟法币通道(开发与测试用,需 ENABLE_MOCK_FIAT=1 才开;生产不开)的到账回调无法验签,该通道的模拟单不能入账。SGPay 真实通道不读它' },
  { key: 'ENABLE_MOCK_FIAT', label: '开放模拟法币通道', owner: 'platform', where: 'env', required: false, group: '合规与三方(当前为桩)', impact: '只在开发机与 E2E 设 1,生产绝不设:开着时玩家接口能建出模拟法币单,且持 PAYMENT_WEBHOOK_SECRET 的人可按任意金额给模拟单入账;默认关(空 / 未设置 / 非 1 都是关):关着时玩家建不了模拟单、模拟回调接口一律 404。SGPay 真实通道不受影响', note: '2026-09-19 战役「风控与审计整改」T18(PRD funds-entry-and-internal-control §3.8)新增。判定只认 \'1\',在 src/lib/mockFiat.ts;与 ALLOW_TESTNET_DEPOSITS 同形' },
  { key: 'BLOCKED_COUNTRIES', label: '地理封锁国家名单', owner: 'platform', where: 'env', required: false, group: '合规与三方(当前为桩)',
    impact: '留空 = 整条地理闸不启用(默认就是空的)。填了才生效,两位国家码逗号分隔。当前是全平台一份;各租户持牌辖区不同,按租户配已单独排期(见 backlog)。2026-08-07 起接口面也过这道闸 —— 此前只拦页面,受限辖区的人打不开页面却调得动接口下注提现' },
  { key: 'GEO_BLOCK_STRICT', label: '地理封锁严格模式', owner: 'platform', where: 'env', required: false, group: '合规与三方(当前为桩)',
    impact: '=1 时,闸已启用但解不出访客国家就一律拒绝。默认关,而且这是有意的:没有 CDN 的部署(本机、自建实例、任何直连源站的形态)永远拿不到国家头,默认开会把整站打死,而「全站 451」在现场极难与配置错区分。真要卡死请先确认 CDN 的国家头到得了源站' },
  { key: 'CAPTCHA_DEBUG', label: '验证码调试模式', owner: 'platform', where: 'env', required: false, group: '合规与三方(当前为桩)', impact: '生产必须关 —— 开了验证码形同虚设' },

  { key: 'CENTRAL_LICENSE_PRIVATE_KEY', label: '许可证签发私钥(中心侧)', owner: 'platform', where: 'env', required: false, secret: true, group: '自托管中心(仅分布式部署)', impact: '不配则无法签发实例许可证' },
  { key: 'CENTRAL_LICENSE_PUBLIC_KEY', label: '许可证验签公钥(实例侧)', owner: 'platform', where: 'env', required: false, group: '自托管中心(仅分布式部署)', impact: '实例侧不配则许可证校验不过' },
  { key: 'CENTRAL_ADMIN_SECRET', label: '中心管理接口密钥', owner: 'platform', where: 'env', required: false, secret: true, group: '自托管中心(仅分布式部署)', impact: '不配则中心管理接口不可用' },
  { key: 'LICENSE_KEY', label: '实例许可证', owner: 'platform', where: 'env', required: false, secret: true, group: '自托管中心(仅分布式部署)', impact: '实例侧不配则无法向中心上报' },
  { key: 'CENTER_URL', label: '中心地址(实例侧)', owner: 'platform', where: 'env', required: false, group: '自托管中心(仅分布式部署)', impact: '实例不知道往哪上报' },
  { key: 'INSTANCE_ID', label: '实例标识', owner: 'platform', where: 'env', required: false, group: '自托管中心(仅分布式部署)', impact: '中心无法区分这是哪个实例上报的数据' },
  { key: 'REPORT_INTERVAL_MS', label: '上报间隔', owner: 'platform', where: 'env', required: false, group: '自托管中心(仅分布式部署)', impact: '调优项;调大则中心看到的实例数据更滞后' },
  { key: 'REPORT_RETENTION_DAYS', label: '已上报事件保留天数', owner: 'platform', where: 'env', required: false, group: '自托管中心(仅分布式部署)', impact: '调太小会让中心补漏时拉不到历史事件,数据出现永久缺口' },

  { key: 'WATCH_INTERVAL_MS', label: '扫链轮询间隔', owner: 'platform', where: 'env', required: false, group: '扫链服务调优', impact: '调大省节点额度,但玩家充值到账变慢' },
  { key: 'WATCH_BASE_URL', label: '扫链回调站点地址', owner: 'platform', where: 'env', required: false, group: '扫链服务调优', impact: '扫链进程与站点不同机时必填' },
];

// ── 平台:后台操作 + 常驻进程 ────────────────────────────────────────────────
const PLATFORM_ADMIN: ConfigItem[] = [
  { key: 'tenant.create', label: '创建租户与租户管理员', owner: 'platform', where: 'platform-admin', required: true, group: '平台后台', impact: '没有租户 = 没有站点', href: '/platform/tenants' },
  // 结算时区**跟着「创建租户」走,不是租户自己的配置项**(2026-08-14 用户拍板):
  // 建租户表单上必填,此后任何人都不能改。原来它登记在租户清单里(owner: tenant /
  // where: tenant-admin),那是照着「租户设置页有这个输入框」写的 —— 输入框已改成只读,
  // 留在租户清单里就是让运营去一个改不动的地方找它。
  { key: 'timezone', label: '结算时区(建租户时选定,之后不可改)', owner: 'platform', where: 'platform-admin', required: true, group: '平台后台', impact: '决定这个租户的"一天"从几点开始:日结返水、签到、亏损返现、每日提现额度、全部报表都按它切。建租户时必填;之后任何人(含平台)都不能改 —— 改了会让历史报表整体重新归日,而已结算的钱不会跟着动。选错只能重开租户,所以要先跟客户确认。当前值在租户档案的「概览」里', href: '/platform/tenants' },
  { key: 'tenant.domain', label: '绑定租户域名', owner: 'platform', where: 'platform-admin', required: false, group: '平台后台', impact: '不绑则该租户只能靠兜底租户访问', href: '/platform/tenants' },
  { key: 'catalog.category', label: '游戏全平台默认分类', owner: 'platform', where: 'platform-admin', required: false, group: '平台后台', impact: '不只是外观 —— 分类是游戏归到哪一行场馆的依据之一,而场馆决定返水费率与打码贡献;错分类会让它归错场馆,或者归不上(归不上 = 不返水 + 打码 0%,且静默)', href: '/platform/games' },
  { key: 'catalog.image', label: '游戏卡片图(全平台默认)', owner: 'platform', where: 'platform-admin', required: false, group: '平台后台', impact: '不配回退渐变+图标卡片', href: '/platform/games' },
];

const PLATFORM_PROCESS: ConfigItem[] = [
  { key: 'proc.app', label: '应用进程', owner: 'platform', where: 'process', required: true, group: '常驻进程', impact: '站点不可用', note: '自托管:必须挂进程守护(崩溃自动重启 + 开机自启)。中心托管:fly.toml 的 web 进程组,无需人工' },
  // 标签里**不再写 `npm run worker`**(2026-08-31):那条命令只对自托管成立,
  // 而中心托管下它是 fly.toml 的 `worker` 进程组、随部署自动起 —— 清单教运维去跑一条
  // 他不需要跑的命令,和「说了一个不存在的配置面」是同一类误导。命令进 note,落点由形态决定。
  { key: 'proc.watch', label: 'worker 进程(扫链 + 定时任务)', owner: 'platform', where: 'process', required: true, group: '常驻进程', impact: '充值不到账、出款不确认,且全部定时任务一起停(返水/优惠/对账/三方/风控)—— 曾崩溃 2 天无人发现,必须守护 + 看服务状况页两个心跳', note: '自托管:npm run worker,要挂进程守护。中心托管:fly.toml 的 worker 进程组,无需人工' },
  // 「仅自托管实例」从标签移进 `instanceOnly` —— 它是形态维度,不是名字的一部分。
  { key: 'proc.report', label: '上报进程', owner: 'platform', where: 'process', required: false, instanceOnly: true, group: '常驻进程', impact: '实例数据不上报中心(中心托管形态下不适用)' },
];

// ── 租户:全部在租户后台(出款 signer 除外)────────────────────────────────
const TENANT_ITEMS: ConfigItem[] = [
  { key: 'brand', label: '品牌名 / Logo', owner: 'tenant', where: 'tenant-admin', required: true, group: '站点基础', impact: '玩家看到的是默认品牌名,顶栏没有本站 Logo', href: '/admin/config', note: 'Logo 两个槽按端分:长方形给 Web(建议 240×64)、正方形给移动端(建议 64×64),不传就显示品牌名文字 / 首字母方块。原来的「玩家端配色」已于 2026-09-19 退役,玩家端配色只认前台换肤面板。结算币种固定 USD,不是配置项' },
  { key: 'sgpayFiat', label: '法币充值(SGPay)', owner: 'tenant', where: 'tenant-admin', required: false, secret: true, group: '资金', impact: '不配 = 玩家端没有法币(人民币)充值入口,只有加密充值;配一半(缺密钥/牌价/通道)= 启用开关打不开,玩家端同样不出现 —— 系统不给半成品', href: '/admin/custody', note: '资金托管页「法币支付」Tab:api 域名 + 商户 ID + 两把密钥(API 密钥/签名密钥)+ CNY 牌价 + 通道清单(每条通道要配限额才能开)。SGPay 商户后台还要把回调地址指到本站 /api/integrations/payments/sgpay;域名与密钥变更会站内告警管理员' },
  { key: 'supportIntegration', label: 'AI 客服接入', owner: 'tenant', where: 'tenant-admin', required: true, secret: true, group: '站点基础', impact: '不配 = 玩家端一个客服入口都没有。充值页未开链、资料页生日已锁、忘记密码三处都会让玩家去找客服,而那时他找不到人。四项(地址 / 接入标识 / 租户编号 / 接入密钥)缺一即视为未开通,玩家端零注入 —— 半开着比没有更糟,所以系统不给半成品', href: '/admin/support', note: '在 AI 客服系统后台建好本品牌的租户后,把「接入指引」页的三个参数 + 一次性密钥填进来;还要在那边把本站域名登进白名单,否则悬浮球加载失败且本侧无任何报错' },
  { key: 'bigWinMultiplier', label: '大奖播报倍率', owner: 'tenant', where: 'tenant-admin', required: false, group: '站点基础', impact: '首页实时投注流里"大奖"的门槛;默认 ×50', href: '/admin/config' },

  { key: 'custody.xpub', label: '收款 xpub + 握手校验', owner: 'tenant', where: 'tenant-admin', required: true, secret: true, group: '加密充值', impact: '收不了加密币;配错且未握手校验会导致充值不可追回', href: '/admin/custody', note: '助记词冷保管,只交只读 xpub' },
  { key: 'custody.networks', label: '启用充值网络', owner: 'tenant', where: 'tenant-admin', required: true, group: '加密充值', impact: '玩家看不到任何充值方式', href: '/admin/custody' },
  { key: 'custody.rpc', label: '自有区块链节点', owner: 'tenant', where: 'tenant-admin', required: false, secret: true, group: '加密充值', impact: '留空回退平台默认;平台也没配则该链扫不动', href: '/admin/custody' },
  { key: 'supportIntegration.dataApi', label: 'AI 客服数据接口密钥', owner: 'tenant', where: 'tenant-admin', required: false, secret: true, group: 'AI 客服', impact: '不配 = AI 答不了「我那笔提现到哪了」这类账户问题,一律转人工;配了才实时查余额/充值/提现/投注(ADR-39)', href: '/admin/support', note: '密钥即总开关,删掉就整块关闭。在 ai-support 后台的「数据接口」页生成' },
  { key: 'deposit.minUsd', label: '最小充值金额', owner: 'tenant', where: 'tenant-admin', required: false, group: '加密充值', impact: '低于此额的到账不入账;留空则用平台默认 $1,填 0 = 不设下限', href: '/admin/custody', note: '在「资金托管」页顶部,与启用哪些链在同一页。2026-08-31 勘误:此项曾指向「系统配置 → 风险与额度」Tab —— 那里当时确实有一个输入框,但它和资金托管这一份写的是同一个字段(两个页面两个保存按钮),已删掉重复的那一份' },

  { key: 'withdrawal.networks', label: '开放提现网络', owner: 'tenant', where: 'tenant-admin', required: true, group: '提现', impact: '玩家提不了现', href: '/admin/custody', note: '2026-09-02 从提现规则页搬到资金托管 · 提现,与打款方式、出款签名密钥同处一页。每条链后面写着"提现用哪个币"(平台定的)' },
  { key: 'withdrawal.limits', label: '提现限额与手续费', owner: 'tenant', where: 'tenant-admin', required: true, group: '提现', impact: '用默认值 —— 可能与你的资金计划不符', href: '/admin/withdrawal-rules' },
  { key: 'withdrawal.autoApprove', label: '自动放行上限', owner: 'tenant', where: 'tenant-admin', required: false, group: '提现', impact: '超过此额的提现进人工审核队列', href: '/admin/withdrawal-rules' },
  // 打款方式(2026-08-11 用户定,默认自动)。**登记它的理由和别的配置项不一样**:
  // 它不改变打款能力(两条路本来都有),它改变的是**系统对「签名器不在线」的解释**。
  // 不登记的话,走人工打款的租户会永远顶着一张红色的签名器卡片,而运营无处可改。
  { key: 'withdrawal.payoutMode', label: '打款方式(自动签名器 / 人工)', owner: 'tenant', where: 'tenant-admin', required: false, group: '提现', impact: '默认「自动」——即认为你会自己跑签名器,不跑则服务状况页报红。改成「人工」后:那张卡不再报红、放行的单子由你在提现审核页打款并回填哈希、平台拒绝给任何仍在轮询的签名器派单(防人工与签名器各打一次)', href: '/admin/custody' },
  { key: 'withdrawal.payoutSecret', label: '出款签名器鉴权密钥', owner: 'tenant', where: 'tenant-admin', required: false, secret: true, group: '提现', impact: '只有「自动」打款方式需要;人工打款不需要(Tron 也不再需要 —— 那道闸问的是「有没有人能签这笔」,人工的答案是「有,是人」)', href: '/admin/custody' },

  { key: 'games.shelf', label: '游戏上架', owner: 'tenant', where: 'tenant-admin', required: true, group: '游戏', impact: '不上架玩家没得玩', href: '/admin/games' },
  // 场馆(2026-09-07 战役 T05):返水与打码贡献两张费率表**共用的行**。
  // 类别 × 厂商的行由目录同步自动建,所以「不配」不等于停摆 —— 真正会咬人的是**禁用**:
  // 那批游戏从此不落任何场馆,不返水、打码贡献 0%。impact 写的就是这一条。
  { key: 'rebate.venues', label: '场馆(返水与打码费率表的行)', owner: 'tenant', where: 'tenant-admin', required: false, group: '游戏', impact: '类别 × 厂商的行由目录同步自动建,不管也能跑;但禁用一行 = 那批游戏不返水、打码贡献 0%,而且只在「各游戏当前生效值」里标红,别处没有提示', href: '/admin/venues' },
  { key: 'gameLimits', label: '单笔最高投注 / 最高派彩', owner: 'tenant', where: 'tenant-admin', required: false, group: '游戏', impact: '不配用平台默认;这是防高倍率游戏赔穿的护栏,越线的下注直接被拒(不是报警)', href: '/admin/limits' }, // 风控 →「资金限额」页(2026-08-31 从系统配置的 Tab 提上来)
  { key: 'adjustLimits', label: '单笔调整余额上限', owner: 'tenant', where: 'tenant-admin', required: false, group: '风控', impact: '不配用平台默认 $1,000;这是后台调额的内控护栏,防手滑多打一个 0', href: '/admin/limits' },
  { key: 'lottery', label: '六合彩彩种/赔率/限额', owner: 'tenant', where: 'tenant-admin', required: false, group: '游戏', impact: '不配则六合彩不开卖', href: '/admin/lottery-config' },

  { key: 'risk.rules', label: '风控规则开关与阈值', owner: 'tenant', where: 'tenant-admin', required: true, group: '风控', impact: '不配等于没有风控 —— 大额/高频/异常提现都不会告警', href: '/admin/risk-rules' },

  // 邮件服务(2026-08-05 密码找回)。**只有租户自带,平台不提供默认**(用户拍板 C,
  // 与大模型凭据同口径)。所以这里**没有对应的平台项** —— 别照着 custody.rpc 那行
  // 的「留空回退平台默认」去理解。
  { key: 'mail.smtp', label: '邮件服务(SMTP)', owner: 'tenant', where: 'tenant-admin', required: false, secret: true, group: '找回密码', impact: '不配 = 你的玩家「永久没有邮箱找回能力」,而这件事系统不报任何错 —— 唯一的信号是本页这一行和玩家找上客服。玩家仍可用两步验证 / 支付密码 / 联系客服找回,但那三条的覆盖面取决于他自己设过什么', href: '/admin/config', note: '填服务器地址、端口、账号、密码、发件人五项;账号密码加密存储、页面不回显。发件域名建议做 SPF/DKIM,否则大量进垃圾箱 —— 那是域名侧的动作,不在本系统里' },
  { key: 'withdrawal.resetCooldownHours', label: '密码重置后提现冷静期', owner: 'tenant', where: 'tenant-admin', required: false, group: '找回密码', impact: '默认 24 小时;0 = 关闭。这是账号被接管后唯一挡住「立刻把钱转走」的东西 —— 关掉之前先想清楚:找回路径都会跟着失去这道保护', href: '/admin/withdrawal-rules' },

  // 异地 / 新设备登录提醒(2026-08-06)。**默认开** —— 保护性通知默认关就是假配置面。
  // 登记在这里的理由与 mail.smtp 同源:这个功能的**真实覆盖率取决于邮箱有没有配**,
  // 而「站内信发进了一个已被接管的账号」这件事不会报任何错。
  { key: 'loginAlert', label: '异地 / 新设备登录提醒', owner: 'tenant', where: 'tenant-admin', required: false, group: '找回密码', impact: '默认开启,每人每 24 小时最多 3 条。玩家在陌生设备或陌生国家登录后发站内信;「只有配了上面的邮件服务、且玩家绑定并验证过邮箱,才会同时发邮件」 —— 而邮件是唯一的带外通道:账号真被接管时,接管者看得到站内信,真主人只在邮箱里看得到。所以这一项的实际防护力等于「已验证邮箱绑定率」,不等于发了多少条提醒', href: '/admin/config' },
  // 统一审批闸(2026-08-02)。**默认关** —— 功能上线即「未启用」,必须登记在这里,
  // 否则它会成为一个谁也没打开的假配置面(与营销预算 2026-07-25 那次同一形态)。
  // ⚠️ **标题与说明里不写动作类数、也不逐个列动作名**(T14,2026-09-20):这一行原来写的是
  // 「提现放行 / 调余额 / 活动启用 / 群发需两人」+「这四类操作」,而动作清单从那以后长到了
  // 人工入账 / 协助重置密码 / 放松管控 / 公告修改 —— 手抄的清单必然漂,而漂了之后这一行会
  // 告诉运维「只有这四类要审批」。真实清单在审批页上,由 `APPROVAL_ACTIONS` 渲染。
  { key: 'approvals.enabled', label: '审批闸(敏感操作需要另一个人批准)', owner: 'tenant', where: 'tenant-admin', required: false, group: '内控(可选)', impact: '默认关闭 —— 这些操作仍是一个人点一下就生效。打开需本租户至少 2 名持「审批待办」权限的在职操作员;打开后提交与批准必须是两个人。具体有哪几类、各要几人批,在审批页上按类设置', href: '/admin/approvals' },
  { key: 'approvals.reviewers', label: '「审批待办」权限授予', owner: 'tenant', where: 'tenant-admin', required: false, group: '内控(可选)', impact: '用自定义角色的操作员不会自动获得这条权限;不勾的表现是闸开着却没人能批(租户超管自动拥有)', href: '/admin/roles' },
  { key: 'llm.provider', label: 'AI 供应商与模型', owner: 'tenant', where: 'tenant-admin', required: false, group: 'AI(可选)', impact: '不配则所有 AI 功能显示「未配置」并指回配置页 —— 不会静默失灵', href: '/admin/llm' },
  { key: 'llm.apiKey', label: 'AI 供应商 API Key', owner: 'tenant', where: 'tenant-admin', required: false, secret: true, group: 'AI(可选)', impact: 'AI 功能不可用。费用直接结算给供应商、平台不代付;密钥加密存储,平台方读不到明文', href: '/admin/llm', note: '在 OpenAI / Anthropic / OpenRouter 后台自行申请' },
  { key: 'llm.caps', label: 'AI 月度用量上限', owner: 'tenant', where: 'tenant-admin', required: false, group: 'AI(可选)', impact: '不配用平台默认;这道闸防的是程序异常重复调用刷爆账单,不是花费上限 —— 花费上限请在供应商后台设', href: '/admin/llm' },

  { key: 'vip', label: 'VIP 等级与礼金', owner: 'tenant', where: 'tenant-admin', required: false, group: '营销(可选)', impact: '不配则无 VIP 体系', href: '/admin/vip' },
  // 返水规则(2026-09-07 战役 T04):费率表本身从 `gamePlane` 那条里拆出来单列。
  // ⚠️ **impact 不能再写「不配则无返水」那么轻**:新模型没有默认层,一行场馆没定价
  // 就是那一批游戏一分返水都没有,而后台看着一切正常 —— 这正是要写进部署指南的那种。
  { key: 'rebate.rules', label: '返水规则(场馆 × 等级 / 阶梯的费率表 + 日返上限 + 领取门槛 + 排除名单)', owner: 'tenant', where: 'tenant-admin', required: false, group: '营销(可选)', impact: '不配 = 一分返水都不发,且后台不会报错:新模型没有「默认层」,场馆行没进价目表就不计提。日返上限也在这一页(2026-09-07 从 VIP 等级表搬来)', href: '/admin/rebate-rules' },
  // 打码贡献(2026-09-07 战役 T09,PRD §3.4):这一页的真后果是**反的** ——
  // 不配不会停发,而归不到场馆的游戏会让玩家的奖金永远打不完码、钱锁在里面。
  // 有效投注系数(2026-09-08 战役 T13 补进清单,收口清单第 6 条)。
  // ⚠️ **一个旋钮决定三样钱**:返水计提的底数 / 奖金打码进度的底数 / VIP 成长值的底数
  //(PRD D-3 起三者共用同一个 `turnoverCoef`)。它此前不在这份清单里,而新租户上线时
  // 运维照着清单配完全部页面,这一列一个字都不会碰 —— 于是三样钱同时按 100% 跑,
  // 而后台每一页都正常。列进来的理由不是「又多了一个可选项」,是**漏配完全静默**。
  // ⚠️ **配置面 2026-09-09 搬走了**(战役「系数按场馆定价」):从「游戏上架」页那一列
  // 改成「游戏管理 · 场馆」页 —— 按**场馆行**定一个价,单款要偏离行价就在同一页下方加一条
  // **游戏例外**。游戏上架页那一列**改成只读**(仍能在游戏上下文里查生效值,但点不动),
  // 所以 href 必须跟着改到 `/admin/venues`:指着只读页的清单会让运维打开、找不到能改的地方。
  { key: 'games.turnoverCoef', label: '有效投注系数(场馆页按行定价 + 逐游戏例外)', owner: 'tenant', where: 'tenant-admin', required: false, group: '游戏', impact: '不配 = 已归属到场馆的游戏都按 100% 计流水(只存非默认的行价与例外),这是安全的默认;新进目录的游戏落进已定价的行会自动继承那个行价,不用逐款配。要当心的是两头:① 配了 0 的那些 —— 那款游戏不返水、不推奖金打码、也不涨 VIP 经验,玩家在游戏页会看到「本游戏不计成长」;② 归不到任何场馆的游戏系数按 0 算(与返水、打码同向 fail-closed),后果同上。一个数同时决定三样钱,改它等于同时改返水成本、打码难度和升级速度 —— 两种 0 都在「生效值总览」页标红,那一列分得开是「未归属」还是「配成了 0」', href: '/admin/venues' },
  { key: 'wager.rules', label: '打码贡献(按场馆 + 打码排除名单)', owner: 'tenant', where: 'tenant-admin', required: false, group: '游戏', impact: '不配 = 每一行都按 100% 计,打码照常推进(与返水那页方向相反,那边不配是一分不发)。要当心的是另一头:游戏归不到任何场馆时打码贡献 0%,玩家拿了奖金却永远打不完、钱锁在里面 —— 未归属在「生效值总览」页里标红', href: '/admin/wager-rules' },
  // 这一行**不再是一个配置项**(2026-09-08 战役 T12)。页名历经三次改名:
  // 「游戏返水规则」→「打码与经验」→「经验比例」(三个旧名都已退役)→ 现名「生效值总览」。
  // 返水 2026-09-07 搬去「返水规则」页、打码同日搬去「打码贡献」页,而最后一个旋钮
  // 「经验比例」被 PRD D-3 整个取消 —— 成长值改按有效投注系数算。所以这一页只剩只读总览。
  // ⚠️ **留着这一行是因为它现在承的是「信号面」的重**,不是因为还要配什么:
  // 清单里删掉它,运维就再也不知道去哪看「哪些游戏归不到场馆 / 系数是 0」。
  { key: 'gamePlane', label: '生效值总览(只读 · 不用配)', owner: 'tenant', where: 'tenant-admin', required: false, group: '营销(可选)', impact: '这一页不用配 —— 它是两件静默事故的唯一信号面:① 游戏归不到任何场馆 = 不返水 + 打码贡献 0%(玩家奖金永远打不完码);② 有效投注系数为 0 = 不返水 + 不推打码 + 也不涨 VIP 经验。两者在这一页都标红。真要改值:返水去「返水规则」页、打码去「打码贡献」页、有效投注系数去「游戏管理 · 场馆」页(按行定价,单款偏离行价在同一页下方加游戏例外)', href: '/admin/game-plane' },
  { key: 'promo', label: '营销活动 + 活动预算', owner: 'tenant', where: 'tenant-admin', required: false, group: '营销(可选)', impact: '建了活动不配预算 = 一分不发(系统会拦住启用)', href: '/admin/promo-rules' },
  { key: 'rewardBudget', label: '机制预算(签到/返佣/VIP 礼金)', owner: 'tenant', where: 'tenant-admin', required: false, group: '营销(可选)', impact: '留空 = 不限额,与活动预算相反', href: '/admin/reward-budgets' },
  { key: 'checkin', label: '每日签到金额', owner: 'tenant', where: 'tenant-admin', required: false, group: '营销(可选)', impact: '不配用默认 7 天阶梯', href: '/admin/checkin' },
  { key: 'referral', label: '推广返佣级数与比例', owner: 'tenant', where: 'tenant-admin', required: false, group: '营销(可选)',
    // 2026-08-08 勘误(第二次,方向相反):此前这条写「不配则按平台默认 5% 计佣」是对当时代码的如实描述;
    // 同日用户拍板把代码改成 fail-closed,所以这句又过时了。现在文档与代码都是「不配 = 不发」。
    impact: '不配 = 一分不发(2026-08-08 起)。要开返佣必须在返佣设置页保存一次比例 —— 页面预填的 5% 只是建议值,不保存不生效。已经配好后想临时停发,用同一页的总开关(总开关不影响已算出的待结算佣金)',
    href: '/admin/referral-settings' },
  { key: 'banners', label: '首页 Banner', owner: 'tenant', where: 'tenant-admin', required: false, group: '营销(可选)', impact: '不配则首页顶部整块不显示(2026-08-06 起删掉了内置默认帧 —— 拿平台自己的文案冒充租户活动位,比留空更糟)', href: '/admin/banners' },

  { key: 'PAYOUT_TENANT', label: '签名器:租户标识', owner: 'tenant', where: 'tenant-host', required: false, group: '出款签名器(租户自有主机)', impact: '只有自动出款需要' },
  { key: 'PAYOUT_SECRET', label: '签名器:鉴权密钥', owner: 'tenant', where: 'tenant-host', required: false, secret: true, group: '出款签名器(租户自有主机)', impact: '与后台设的密钥一致才能领单' },
  { key: 'PAYOUT_PRIVATE_KEY', label: '签名器:金库私钥(EVM)', owner: 'tenant', where: 'tenant-host', required: false, secret: true, group: '出款签名器(租户自有主机)', impact: '私钥只在租户主机,永不上平台' },
  { key: 'PAYOUT_TRON_PRIVATE_KEY', label: '签名器:金库私钥(Tron)', owner: 'tenant', where: 'tenant-host', required: false, secret: true, group: '出款签名器(租户自有主机)', impact: 'Tron 出款签不了名;私钥同样只在租户主机,永不上平台' },
  { key: 'PAYOUT_BASE_URL', label: '签名器:平台地址', owner: 'tenant', where: 'tenant-host', required: false, group: '出款签名器(租户自有主机)', impact: '签名器不知道往哪领单' },
  { key: 'PAYOUT_INTERVAL_MS', label: '签名器:轮询间隔', owner: 'tenant', where: 'tenant-host', required: false, group: '出款签名器(租户自有主机)', impact: '调优项;调大则玩家等待打款的时间变长' },
  { key: 'PAYOUT_PROBE_MAX_BLOCKS', label: '签名器:链上探针回溯区块数', owner: 'tenant', where: 'tenant-host', required: false, group: '出款签名器(租户自有主机)', impact: '调优项;这是防「边广播边退款」双付的探针窗口,调太小会漏查已广播的交易' },
  { key: 'SWEEP_BACKFILL_MAX_BLOCKS', label: '归集补录:首轮回溯区块数上限', owner: 'platform', where: 'env', required: false, group: '基础设施', impact: '调优项;不设时沿用 PAYOUT_PROBE_MAX_BLOCKS(默认 20 万块)。只影响补录首轮能捕回多深的历史归集,之后按游标增量扫', note: '2026-09-02 归集链上验真(PRD sweep-chain-verify)引入' },
  { key: 'PAYOUT_TRON_FEE_LIMIT_SUN', label: '签名器:Tron 手续费上限', owner: 'tenant', where: 'tenant-host', required: false, group: '出款签名器(租户自有主机)', impact: '设太低会让 Tron 出款交易被链上拒绝,玩家收不到钱' },

  // ── 归集签名器(2026-09-01 盘点 F6 下半)────────────────────────────────────
  // 与出款签名器同为「跑在租户自己机器上」的东西,但它持有的是**整棵钱包树的根**
  // (种子 / 账户级 xprv),因为每个充值地址的私钥都要按派生序号算出来。
  // **比出款那把单私钥更敏感** —— 部署指南上要单独说清楚。
  { key: 'SWEEP_TENANT', label: '归集签名器:租户标识', owner: 'tenant', where: 'tenant-host', required: false, group: '归集签名器(租户自有主机)', impact: '不配则归集签名器起不来;归集不做的话钱一直散在充值地址里' },
  { key: 'SWEEP_SECRET', label: '归集签名器:鉴权密钥', owner: 'tenant', where: 'tenant-host', required: false, secret: true, group: '归集签名器(租户自有主机)', impact: '与出款签名器共用同一把「signer 密钥」' },
  { key: 'SWEEP_MNEMONIC', label: '归集签名器:助记词(整棵钱包树的根)', owner: 'tenant', where: 'tenant-host', required: false, secret: true, group: '归集签名器(租户自有主机)', impact: '与 SWEEP_XPRV 二选一。泄漏 = 所有充值地址与国库全部失守 —— 只放在租户自己的机器上' },
  { key: 'SWEEP_XPRV', label: '归集签名器:账户级 xprv', owner: 'tenant', where: 'tenant-host', required: false, secret: true, group: '归集签名器(租户自有主机)', impact: '与 SWEEP_MNEMONIC 二选一。必须与后台登记的 xpub 同一层,否则派生出来的地址对不上' },
  { key: 'SWEEP_BASE_URL', label: '归集签名器:平台地址', owner: 'tenant', where: 'tenant-host', required: false, group: '归集签名器(租户自有主机)', impact: '不配默认 http://localhost:3000' },
  { key: 'SWEEP_MIN_USD', label: '归集签名器:最低归集金额', owner: 'tenant', where: 'tenant-host', required: false, group: '归集签名器(租户自有主机)', impact: '低于此金额不归集(默认 $20)—— gas 比钱多就是白烧' },
  { key: 'SWEEP_GAS_PK', label: '归集签名器:垫 gas 的钱包私钥(EVM)', owner: 'tenant', where: 'tenant-host', required: false, secret: true, group: '归集签名器(租户自有主机)', impact: '充值地址上没有原生币付 gas,归集前要先垫一点过去;不配则所有 EVM 归集都会失败' },
  { key: 'SWEEP_GAS_PK_TRON', label: '归集签名器:垫 TRX 的钱包私钥(Tron)', owner: 'tenant', where: 'tenant-host', required: false, secret: true, group: '归集签名器(租户自有主机)', impact: '充值地址上没有 TRX 付手续费,归集前要先垫;不配则所有 Tron 归集都会失败(波场是 USDT 充值主力链)', note: '2026-09-03 Tron 归集实现时引入' },
  { key: 'SWEEP_TRON_FEE_LIMIT_SUN', label: '归集签名器:Tron 单笔烧币上限(sun)', owner: 'tenant', where: 'tenant-host', required: false, group: '归集签名器(租户自有主机)', impact: '调优项;默认 100 TRX,与出款签名器 PAYOUT_TRON_FEE_LIMIT_SUN 同口径。给派生地址质押委托了能量的话几乎不烧,可调小' },
];

export const CONFIG_ITEMS: ConfigItem[] = [
  ...PLATFORM_ENV, ...PLATFORM_ADMIN, ...PLATFORM_PROCESS, ...TENANT_ITEMS,
];

/** 按归属过滤:租户后台只看租户自己的;平台后台看全部(平台项 + 租户项总览)。 */
/**
 * **正开着的高危运行时开关** —— 这些不是「没配」,是「配了、而且正在生效」。
 *
 * 为什么要单列一类:清单页回答的是「该配的配了吗」,天然只会为**缺失**亮红;
 * 而「高危开关正开着」这种项恰好相反 —— 空着才是对的,`=1` 才是事故。它在清单里长得像一个
 * 无害的可选项(未配 = 灰),**开着反而更"完整"**,于是最该喊的那一刻一声不吭。
 *
 * 判据抽成纯函数是为了能真跑一遍喂数据(而不是 grep 源码):守卫要同时钉两个方向 ——
 * **该喊的要喊 · 正常状态不许喊**。一页里只要有一条永远亮着的告警,整页就没人看了。
 */
export interface RuntimeNotice { key: string; level: 'danger' | 'warn'; title: string; detail: string }

/**
 * 运行期提醒。**判据抽成纯函数**是为了能真跑一遍喂数据(而不是 grep 源码)。
 *
 * 曾经这里还有一条「内置 PP 演示厅正在开着」的红色告警(它走真实账本、赔率是玩家每转
 * 期望 +87.5%)。那家直连供应商已于 2026-09-04 整家退役,连同演示厅一起删除,
 * 所以这条告警也没有了 —— 不是被关掉,是它守的那个东西已经不存在。
 */
export function runtimeNotices(
  env: Record<string, string | undefined>,
): RuntimeNotice[] {
  const out: RuntimeNotice[] = [];
  // 运维告警通道没配 —— **这一条必须长在页面上,不能只由告警通道自己报**:
  // 通道没配的时候,它连"自己没配"都发不出来。
  // 这是本项目最怕的那种形态:界面看起来正常,而真出事时一条都发不出去,
  // 与"通道好着、只是最近没有故障"在页面上完全同形。
  //
  // 配好之后这条自动消失,不会变成一条永远挂着的黄。
  const alertCh = channelStatus(env);
  if (!alertCh.configured) {
    out.push({
      key: 'OPS_ALERT_WEBHOOK',
      level: 'warn',
      title: alertCh.reason === 'missing' ? '运维告警通道没配' : '运维告警通道配置无效',
      detail: alertCh.detail,
    });
  }
  return out;
}

/**
 * **进程时钟 / 数据库会话时区的自检**(ADR-42 批二,2026-08-12)。
 *
 * ── 为什么这也要有告警 ────────────────────────────────────────────────────
 * 批一~批六已经把发钱、风控、报表的日历口径**全部**改由租户时区决定,所以
 * 进程钟或数据库会话时区不是 UTC **今天不会算错账**。但它们是「日界随机器漂」
 * 这一整类缺陷的**土壤**:
 *   · 任何一个新写的 `new Date().getHours()` 都会立刻按机器钟跑,而它不报错;
 *   · `$queryRaw` 里裸绑 JS `Date` 时,Postgres 会按**会话时区**渲染再比较 ——
 *     2026-08-11 实测过一次:同一个边界,类型化查询数出 2 行,裸绑的数出 0 行。
 * 钉成 UTC 之后,这两类都从「静默算错」变成「不可能发生」。
 *
 * 所以级别是 `warn` 不是 `danger`:**现在不影响钱**,但它是上线前该清掉的债 ——
 * 而「该清的债」如果没有任何东西在喊,就等于没有登记(纪律 ②)。
 *
 * 判定做成纯函数、喂真实数据形状进去跑(纪律 ②ˣ):
 * `processOffsetMin` 传 `new Date().getTimezoneOffset()`(注意它的符号与 UTC 偏移**相反**:
 * UTC+8 的机器上它是 `-480`);`dbTimeZone` 传 `SHOW timezone` 的原样返回。
 */
export function clockNotices(input: {
  processOffsetMin: number;
  dbTimeZone: string | null;
}): RuntimeNotice[] {
  const out: RuntimeNotice[] = [];
  if (input.processOffsetMin !== 0) {
    // `getTimezoneOffset()` 是「本地比 UTC 慢多少分钟」,取反才是习惯写法里的 UTC 偏移。
    const utcOffset = -input.processOffsetMin;
    const sign = utcOffset < 0 ? '-' : '+';
    const abs = Math.abs(utcOffset);
    const label = `UTC${sign}${Math.floor(abs / 60)}${abs % 60 ? `:${String(abs % 60).padStart(2, '0')}` : ''}`;
    out.push({
      key: 'TZ',
      level: 'warn',
      title: `进程时区不是 UTC(当前 ${label})`,
      detail: '日历口径已全部改由租户时区决定,所以现在不影响算账。但只要有人新写一处按本地时间取日期的代码,'
        + '它就会跟着这台机器的时区跑,换台机器部署就静默漂了。修法:在 ecosystem.config.js / .env 里设 TZ=UTC 后重启进程。',
    });
  }
  // `SHOW timezone` 在已设为 UTC 时返回 `UTC`;未设时返回机器时区名(如 `Asia/Kuala_Lumpur`)。
  // 取不到(null)不报 —— 那是查询本身失败,不是配置问题,别把两件事混成同一个红点。
  const tz = (input.dbTimeZone ?? '').trim();
  if (tz && tz.toUpperCase() !== 'UTC') {
    out.push({
      key: 'DB_TIMEZONE',
      level: 'warn',
      title: `数据库会话时区不是 UTC(当前 ${tz})`,
      detail: '把 JS 的 Date 直接绑进 $queryRaw 时,Postgres 会先按会话时区把它渲染成本地时间再比较 —— '
        + '2026-08-11 实测同一个边界差出 8 小时且零报错。修法(需要重连才生效):'
        + `ALTER DATABASE <库名> SET timezone TO 'UTC'; 之后重启应用与常驻进程。`,
    });
  }
  return out;
}

export function configItemsFor(mode: 'platform' | 'tenant'): ConfigItem[] {
  return mode === 'platform' ? CONFIG_ITEMS : CONFIG_ITEMS.filter((c) => c.owner === 'tenant');
}

/** 清单里声明的 env 变量名 —— 守卫用它与代码里实际读的 env 对账(防漏项)。 */
export function declaredEnvKeys(): string[] {
  return CONFIG_ITEMS.filter((c) => c.where === 'env' || c.where === 'tenant-host').map((c) => c.key);
}

/**
 * **不算部署配置**的 env 变量(守卫豁免)。每一条都要写清为什么 ——
 * 豁免清单是这道守卫唯一的软肋:往里加一行就少守一个变量,所以加之前必须说得出理由。
 */
export const ENV_NOT_CONFIG: Record<string, string> = {
  NODE_ENV: '框架内置,由构建/运行方式决定',
  APP_VERSION: '构建期注入的版本号,不是人来配的',
  BASE_URL: '测试脚本指向被测实例用,不进生产',
  SKIP_HTTP: '回归聚合器的跳过开关,仅本地',
  E2E_PORT: '回归聚合器起测试实例的端口,默认 3101;被别的项目占住时临时换一个,不进生产',
  // CI 上没有 .env,测试库地址由这个变量喂进聚合器(见 .gitea/workflows/deploy.yml 的 e2e job)。
  // **不是部署配置**:生产实例永远不读它;而且它必须指向含 `betting_test` 的库,
  // 否则聚合器直接拒绝启动 —— 那道判据对本地与 CI 是同一条,不因为豁免而放宽。
  E2E_DATABASE_URL: 'CI 上喂给回归聚合器的测试库地址(必须含 betting_test),生产不读',
  KEEP: '测试脚本用于保留夹具数据以便排查,不进生产',
  // 手动对抗探针的显式开关(2026-08-09)。**必须显式设**才跑 —— 它会真的调用租户
  // 配置的大模型、花它的额度,不能让人手滑跑起来。不进生产,也没有生产含义。
  AI_PROBE: 'AI 建活动对抗探针的手动开关,会花租户模型额度,必须显式设置才跑,不进生产',
  KEEP_FIXTURES: '同 KEEP,测试脚本保留夹具数据,不进生产',
  SUPERVISOR: '由进程守护(pm2/systemd)自动注入,用于自报守护态,人不填',
  // 出站 IP 变更告警在 Fly 上的退路(T16)。人不填、也填不了:Fly 每台机器注入自己的公网 IPv6。
  FLY_PUBLIC_IP: 'Fly 平台注入到进程环境里的机器公网 IPv6,人不填;出站 IP 核对在没配 APP_EGRESS_IP 时退到它',
  // **这条豁免有实质安全含义,别当成普通测试开关**:E2E 要把大模型请求指向本机的假供应商,
  // 而出站地址闸禁止内网地址。它只放行**回环**(127.0.0.1 / ::1 / localhost),
  // 私网段与云元数据地址即使设了它也照样被拦(`test/llmPipeline.test.ts` 钉住)。
  // 生产不设、也不需要设 —— 设了最多让服务器打到自己身上,打不到内网别的主机。
  LLM_E2E_ALLOW_LOCAL: 'E2E 把大模型指向本机假供应商用;只放行回环地址,不进生产',
  SGPAY_E2E_ALLOW_LOCAL: 'E2E 把 SGPay 指向本机 stub 用;只放行回环地址,不进生产',
  SGPAY_DEBUG: '联调调试:打 SGPay 请求体与原始响应到日志(不含 api-key 头);默认关,仅联调时开',
  // 部署前置闸的逃生口(2026-08-05)。**不是部署配置** —— 它不描述这套系统怎么跑,
  // 只在「线上正躺着、而 typecheck/单测因无关原因红了」时临时跳过检查。
  // 常态部署不设;设了会在成功输出里留一行痕(见 `scripts/deploy.mjs`)。
  DEPLOY_SKIP_CHECKS: '部署前置闸的临时逃生口,一次性命令行用,不写进任何环境文件',
  // 工作树干净闸的逃生口(2026-09-05,T12)。与上一条同类、同理由:**不是部署配置** ——
  // 它不描述这套系统怎么跑,只在「线上躺着、而要发的修复还没来得及提交」时临时放行。
  // 常态部署不设;真的绕过时会在成功输出里留一行痕,`/api/health` 也会带 `-dirty`。
  DEPLOY_ALLOW_DIRTY: '工作树干净闸的临时逃生口,一次性命令行用,不写进任何环境文件',
  // 本机重活排队闸(2026-09-14,`scripts/heavy-gate.mjs`)。**不是部署配置** —— 只管本机几件重活
  // 要不要排队,生产实例不读;CI 与构建镜像里不设也照常(没人抢端口,拿到就跑)。
  HEAVY_GATE: '本机重活排队闸的关闭开关(只认 off),不进生产',
  HEAVY_GATE_PORT: '本机重活排队闸占用的本机端口,默认 47831;被别的程序占住时换一个,不进生产',
  HEAVY_GATE_MAX_WAIT_S: '本机重活排队闸最长排队秒数,默认 420;超时退出码 75 表示没跑,不进生产',
  HEAVY_GATE_HELD: '闸给自己的子进程带上的标记(嵌套调用不再排队),人不填',
  // 主网只读探针(`scripts/probe-thirdparty-evidence.ts`,T7b)的调试覆盖项——只影响探哪个地址、
  // 探多久的窗口,不是部署配置,生产不读。
  PROBE_ADDRESS: '主网只读探针手动指定要探的地址,不设则自动挑 custody.treasury.tron 第一个(EVM 分支必填),不进生产',
  PROBE_WINDOW_DAYS: '主网只读探针的时间窗天数,默认 30,不进生产',
  PROBE_NETWORK: '主网只读探针走哪条链:不设 = TRON(第①段);ETHEREUM / ARBITRUM = EVM 分支(第②段),不进生产',
  PROBE_DAY: '主网只读探针 EVM 分支要探的 UTC 日(YYYY-MM-DD),不进生产',
  PROBE_TENANT: '主网只读探针 EVM 分支:地址库里没登记时借哪个租户(slug)的节点与 key 配置,不进生产',
  PROBE_SAME_BUDGET: '主网只读探针 EVM 分支同源请求上限,默认 2000,不进生产',
  PROBE_THIRDPARTY_BUDGET: '主网只读探针 EVM 分支第三方请求上限,默认 400,不进生产',
};
