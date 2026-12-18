# 部署模式与租户部署全貌(面向开发 / 部署人员)

> 本平台支持**两种部署模式**,同一套代码用 `DEPLOYMENT_MODE` 区分。本文讲清:每种模式跑什么进程、配什么 env、租户在哪配置、数据怎么流、**哪些已做/哪些没做**。
> 租户运营方视角的配置手册见 `tenant-crypto-deployment-guide.md` 与后台「部署指南」页;本文是**平台开发/部署视角**。

---

## 0. 一图看懂两种模式

```
模式一:中心化托管(默认,生产可用,已主网实测)
┌─────────────── 平台服务器 ───────────────┐      ┌─ 各租户主机 ─┐
│ Next.js 单部署 · 一个 Postgres           │      │ payout:signer│
│ 多租户按 Host 路由(tenantId 隔离)        │ ←──── │ (持私钥出款) │
│ worker(扫链入账/出款确认 + 定时任务)     │      └──────────────┘
│ 平台后台 + 各租户后台 + 玩家端            │
└──────────────────────────────────────────┘

模式二:分布式自托管(P1–P3 已交付,未产品化)
┌── 租户 A 服务器 ──┐  ┌── 租户 B 服务器 ──┐        ┌──── 平台中心 ────┐
│ 完整应用+自己的DB  │  │ 完整应用+自己的DB  │        │ /api/central/*   │
│ DEPLOYMENT_MODE=  │  │ (同左)            │  上报   │ ingest(验链入库) │
│  instance         │  │                   │ ─────→ │ recon(链上对账)  │
│ 触发器捕获→哈希链  │  │                   │  心跳   │ license/heartbeat│
│ report:worker     │  │                   │ ─────→ │ overview(总览)   │
│ worker(只扫本租户,│  │                   │        │ CentralEvent 等  │
│  天然单租)        │  │                   │        │ (append-only)    │
│ payout:signer     │  │                   │        └──────────────────┘
└───────────────────┘  └───────────────────┘   平台不跑玩家业务、不碰租户资金
```

> 演示环境 `wcc` 例外:图中右侧「租户主机上的 payout:signer」在 wcc 上跑在平台 Fly 的 worker 机器里(由 `scripts/fly-worker.mjs` 与 worker 一起拉起),见 `decisions.md` ADR-55。

**关键差异**:模式一平台扛服务器/DB/运维;模式二每个租户自扛,平台只运行轻量中心收数据 + 发 license。两模式**同码共存**,默认(不设 `DEPLOYMENT_MODE`)即模式一,**对现有生产零影响**。

---

## 1. 模式一:中心化托管(✅ 生产可用)

### 进程清单(平台侧)
| 进程 | 命令 | 作用 | 必须? |
|---|---|---|---|
| 应用 | `npm run build && npm run start` | 玩家端 + 双后台 + 全部 API | ✅ |
| worker 进程 | `npm run worker` | 两条循环:① 充值到账监听 + 出款链上确认(跨租户共享,写心跳);② 全部定时任务(返水/优惠/对账/三方/风控) | ✅(不跑则充值不入账、出款不确认,且全部定时任务停摆) |

### 进程清单(租户侧,可选)
| 进程 | 命令 | 作用 |
|---|---|---|
| 出款 signer | `npm run payout:signer` | M2 自动出款:持金库私钥,领取待打款→签发→回报 txHash。**单实例/单钱包**。不跑则走 M1 后台手动回填。**跑不跑要在租户后台「资金托管 → 提现 → 打款方式」声明**(默认自动)—— 不声明就跑不起来的话,服务状况页会一直报红;声明为人工后,平台会拒绝给任何仍在轮询的 signer 派单 |

### 平台 env(必须/可选)
| 变量 | 必/选 | 说明 |
|---|---|---|
| `DATABASE_URL` `AUTH_SECRET` `WATCH_TICK_SECRET` | 必 | 库 / 会话 / 扫链鉴权 |
| `CUSTODY_ENC_KEY` `APP_URL` | 必 | 托管密文加密密钥(未单独配则回退 `AUTH_SECRET`,换 `AUTH_SECRET` 前必须先配好它,见 `operations.md`「密钥」)/ 对外基址 |
| `RPC_URL_ETH/ARB/ARBSEPOLIA`、`TRONGRID_URL` | 选 | 平台默认 RPC 兜底(租户可各自后台配) |
| `ALLOW_TESTNET_DEPOSITS=1` | 选 | 仅 staging 放行 Arb Sepolia |
| `TOKEN_CONTRACT_*` 等 | 选 | 覆盖链默认(一般不动) |

### 租户在哪配置(全部网页自助,无需租户服务器)
后台「系统配置」:品牌/VIP/签到/提现规则/风控/返佣 + **加密托管**(xpub+握手校验/启用链/每租户 RPC/最小充值/signer 密钥)。后台「部署指南」页有**实时就绪自检**(必须/可选标注)。

### 状态:✅ 完整可用
充值(Tron/ETH/Arb USDT + Arb Sepolia USDC)、M1/M2 出款、资金对账+健康告警、风控、营销全链路——**Arb Sepolia 与 Arbitrum 主网均已实测**。缺口仅:法币真实通道(KYC 首期不做、后期做,ADR-31 改判;见 `integrations.md`;价格预言机已按 ADR-29 降级)。

---

## 2. 模式二:分布式自托管(🚧 P1–P3 已交付,未产品化)

> PRD:`prd/2026-07-05-distributed-self-host.md`。已定决策:**管控一律偏软**(检测+告警+人工+合同,不自动限制)、**平台不碰租户资金**、**三方游戏走 A2**(自托管档只上自研游戏)、两模式并存。

### 2.1 实例侧(每个租户自己的服务器)

**部署形态(当前)**:clone 仓库 + 配 env + `npm run build && npm run start`(Docker 一键包属 P4,未做)。一实例 = 一租户(沿用 `DEFAULT_TENANT_SLUG`;DB 里只有本租户,worker 天然只扫自己)。

**进程**:应用 + `worker` + `report:worker`(上报)+ `payout:signer`(可选 M2)。

**租户在自己后台「服务状况」页看得到什么**(实例里没有平台管理员,`scripts/instance-setup.mjs` 只建租户超管):
应用服务器、扫链、定时任务调度循环、数据库压力这些常驻服务;运行期提醒(env 缺配 / 时钟 / 取不到客户端 IP 等);
以及**全部后台定时任务**那张表(2026-09-18 起,D-307,PRD `2026-09-18-cron-visibility-by-deploy-mode`)——
与中心托管下平台页那张是同一份行,页头不提「平台」,降级原因前的处置标签说【运维处理】(要上服务器)或
【后台处理:「某页」】(在后台点)。租户概览的「定时任务」那一格读同一份行。
对照:**中心托管**下租户只看到「与本租户相关的定时任务」一行(六合彩封盘与开奖,数字只算本租户),其余定时任务由平台看。

**实例 env**:
| 变量 | 必/选 | 说明 |
|---|---|---|
| `DEPLOYMENT_MODE=instance` | 必 | 总开关:开启捕获/上报/license;不设=中心化模式,一切分布式逻辑关闭 |
| `WATCH_TICK_SECRET` | 必 | 内部 tick 鉴权(report/watch 共用) |
| `CENTER_URL` `INSTANCE_ID` | 必(要上报) | 中心地址 / 实例标识。缺任一 → 仅本地捕获不上报 |
| `LICENSE_KEY` | 必(要上报) | 本实例 license token —— **既是身份凭证也是上报鉴权**:实例用它向中心的 ingest/snapshot/heartbeat 鉴权(中心验签 + instanceId 匹配 → 无法冒充别的实例)。缺失 → 仅本地捕获。~~`REPORT_INGEST_SECRET` 已不再需要~~ |
| `CENTRAL_LICENSE_PUBLIC_KEY` | 必 | 中心公钥(离线验签 license;缺失只记状态,**不限制**) |
| `APP_VERSION` | 选 | 心跳上报版本 |

**运行时行为(每次 report tick,`scripts/report-worker.mjs` 每 10s 触发 `/api/internal/report`)**:
1. **装捕获触发器**(幂等,memoized):Postgres AFTER 触发器捕获**所有业务表**的 create/update/delete → `OutboxEvent`。同事务写入 → **回滚不留幽灵**;ORM 无关(原生 SQL 也捕获);排除基础设施/临时认证表;**凭据列(密码/2FA/支付密码)直接删 key 不上报**。每条事件的 `pk` 取该行**真实主键**(读库里的主键索引,装触发器时作为参数传入):单列主键取原值(`id` 表就是 id 本身),复合主键为按主键顺序的 jsonb 数组文本(如 `["t1", "EVM"]`);首次快照用同一份 SQL 编码,两边对得上。捕获的表没有主键时装触发器当场报错拒装。⚠️ 勘误(2026-09-10):此前一律读 `id` 列,主键不叫 id 的 4 张被捕获表(`RoundNo` / `GameCatalogImage` / `GameCatalogCategory` / `RateWindow`)事件主键全是空串、中心折叠成一行、快照整张跳过;已修,`scripts/e2e-capture-pk.ts`(临时库)钉住。其中 `RateWindow`(限流计数,运行时痕迹)2026-09-14 PO 定移进排除名单、**不再上报**。
2. **本地验签 license**(离线,中心宕机不影响)→ 状态记 `InstanceState`,**纯告警不限制**。
3. **心跳**中心(best-effort,不阻塞上报)。
4. **计哈希链**:按 seq 序给未链事件赋 `prevHash/hash`(**advisory lock 防并发分叉**;完整性只看 prevHash 链接,不看 seq 连续——回滚烧号有空洞)。
5. **推送批次**到中心 `/api/central/ingest`,ack 后 `markSent`(**保留不删**,供回补)。金额全程**文本通道**(`payload::text` → HTTP 字符串 → 中心 `::jsonb`),**永不经 JS Number**(2^53 精度红线)。

### 2.2 中心侧(平台运行的轻量服务;计算轻、存储重 = 全量副本)

**当前形态**:复用同一套代码的 `/api/central/*` 路由(独立仓库拆分未做)。

**中心 env**:
| 变量 | 必/选 | 说明 |
|---|---|---|
| `CENTRAL_LICENSE_PUBLIC_KEY` + `CENTRAL_LICENSE_PRIVATE_KEY` | 必 | Ed25519 密钥对(`npm run gen:license-key`)。**实例推送(ingest/snapshot/heartbeat)= 用实例自己的 license token 鉴权**(中心用公钥验签 + 校验 token 内 instanceId==声明的 → 一实例只能报自己,无法冒名) |
| `CENTRAL_ADMIN_SECRET` | 必(管理) | **中心专属**密钥,gates license 签发/吊销 + fleet 总览 + recon 触发。**绝不下发给实例**——否则实例可自签发 license/枚举全 fleet |
| `CENTRAL_LICENSE_PUBLIC_KEY` | 必(验心跳) | 对应公钥 |
| `RPC_URL_*` | 必(链上对账) | 中心自己的 RPC |

**中心 API**:
| 路由 | 作用 |
|---|---|
| `POST /api/central/ingest` | 收事件批:去重(幂等)→ **验哈希链**(断链/篡改 → `chain_break` 告警 + 409 拒收)→ append-only 入库(删除=墓碑,历史 ⊇ 实例) |
| `POST /api/central/recon` | **链上对账**:充值按 (txHash,logIndex) 核 token/地址/金额精确相等;出款核 token/toAddress/金额≥net;verdict 入 `CentralRecon`,不符 → `recon_mismatch` 告警。附 `probe`(**漏报探针**:区块窗口链上流入 vs 上报和,链上>上报 → `flow_gap`) |
| `POST /api/central/license` | 签发(Ed25519,离线可验)/ 吊销(仅中心侧记录,经心跳可见) |
| `POST /api/central/heartbeat` | 验 token+查吊销 → `CentralInstance` 活状态;**告警仅状态迁移一次** |
| `GET /api/central/overview` | 总览:每实例 心跳/license/事件数/对账不符/告警聚合(平台功能迁移的种子) |

### 2.3 信任模型(诚实边界,来自 PRD)
```
触发器捕获(事务安全)→ 哈希链(单条流防改/防漏)→ 中心验链(append-only)
 → 回放可重建 → 链上核真伪 → 漏报探针 → 告警 → 平台人工处置(偏软)
```
- **能保证**:①**已上报**流的完整与真伪可验(哈希链 + 中心验链 + 链上核真伪);②**跨实例冒名已堵**——上报用实例自己的 license token 鉴权(2026-07 审计后加固),A 无法伪造/投毒 B;③资金事件以链上为准。
- **不能保证 / 当前检测盲区(2026-07 对抗审计,勿过度承诺)**:
  - 证不了租户"**报全了**"——掌握源码的租户可"漏报 + patch 掉检查",**无法密码学强制完整性**(固有极限)。
  - 现有"漏报探针"是**手动、EVM-only、单一代币、只查入金、且窗口比较有偏差**——实操上抓不全:租户走 **Tron**、换代币、用**未申报地址/影子实例**收款、或干脆不建单,均**静默逃逸**;停报/心跳变哑**不产生告警**(仅仪表盘红标)。
  - license 校验在实例内**可被剥离**——它是"授权+检测+吊销+合同",不是硬 kill-switch;**当前不自动限制实例**(软管控决策)。
  - **真实抓手** = 独立链上净流监测(对平台**自己发现/指派**的地址,而非信任租户上报的地址)+ license 硬闸门(已缓)+ 合同/法律。
- **待建(计费/监测阶段,需先定"软→硬管控")**:定时 recon + 平台维护地址注册表 + 独立净流枚举;Tron/多币/出款探针 + 分页 + 修 flow_gap 窗口;心跳变哑→CentralAlert + 预期量基线告警;快照签名/一次性。

### 2.4 分布式模式完成度(逐项,含没做的)

| 项 | 状态 | 说明 |
|---|---|---|
| 全表捕获(Postgres 触发器,事务安全) | ✅ P1 | 回滚无幽灵、脱敏、排除表,E2E 实证 |
| 回放可重建(中心副本==实例) | ✅ P1 | jsonb 等值逐字段验证 |
| 上报通道(文本精度)+ 幂等 ingestion | ✅ P1 | 2^53 大额精确端到端 |
| 哈希链防篡改/防漏(+并发防分叉锁) | ✅ P2 | 篡改/缺失拒收+告警,E2E 实证 |
| 链上对账(真伪)+ 漏报探针 | ✅ P2 | **真实 Arb Sepolia 数据实测**(真单 ok、伪造识破) |
| license 签发/吊销/心跳/告警(纯软) | ✅ P3 | Ed25519 离线验签;告警仅状态迁移 |
| 中心总览 **API**(UI 已删) | ✅ P3.x | `/api/central/overview` + `/api/central/license`(`CENTRAL_ADMIN_SECRET` 鉴权,非 operator 会话):实例总览/告警/对账不符 + 签发/吊销 license。**平台后台「自托管中心」页 `/platform/central` 已于 2026-09-15 删除**,不再有浏览器可视化界面,操作改走这两个接口(curl/脚本) |
| **instance 模式禁三方游戏路由**(A2 落地) | ✅ | cryptogame / EliteHubz 的钱包回调在 instance 模式均 404(联调实测)。~~pp wallet + mock-pp 启动~~ 两处随「PP 电子」2026-09-04 整家退役一并删除,不再需要这道闸;**新接供应商必须同步加这道闸** |
| **初始快照推送链路** | ✅ | 实例 `/api/internal/snapshot`(全业务表分批,新表自动)→ 中心 `CentralSnapshotRow`;已运营实例回补可用 |
| **outbox 保留清理** | ✅ | `purgeSentOutbox`(保链头)挂 report tick,`REPORT_RETENTION_DAYS` 默认 7 天 |
| **Provisioning 脚本** | ✅ | `npm run instance:setup -- <slug> <名称> <邮箱> <密码>`:建单租户+超管,打印接入清单(license/env/快照/worker) |
| **实例+中心 双进程真实联调** | ✅ | 真实双进程(3001 中心/3002 实例 + 专用库 `betting_test_instance`)HTTP 全链路 16 断言:license→provision→捕获(含原生 SQL)→计链上报→验链/心跳/总览→快照(脱敏)→purge 后链续接→**吊销后照常上报(纯软实证)** |
| ~~中心总览 UI(平台后台「自托管中心」)~~ | ⚠️ 2026-09-15 删除 | `/platform/central` 页(及读侧 `adminCentral.ts`)已删除;实例(license/心跳/事件/对账/告警)总览、告警明细、对账不符明细、签发/吊销 license 改走 `/api/central/{overview,license}`(`CENTRAL_ADMIN_SECRET` 直连,非浏览器会话) |
| **Docker 镜像/私有 registry/update agent** | ❌ P4 | 实例部署仍是 clone+npm(instance:setup 已把初始化降为一条命令) |
| 平台跨租户报表/通知迁移到中心 | ◐ 部分 | 监管类(实例/告警/对账/license)API 仍在 `/api/central/*`(UI 已删,见上);跨租户业务报表/通知聚合仍待做 |
| 手动下发降级信号 | ❌ | PRD 可选项,未做(现只有告警) |
| 计费(锚链上净流)、三方游戏 A1/B | ❌ backlog | PRD 已定后置 |

### 2.5 数据表速查(分布式新增,均在捕获排除表内)
实例侧:`OutboxEvent`(捕获+链)、`InstanceState`(license 状态等 KV)。
中心侧:`CentralEvent`(事件副本,append-only)、`CentralAlert`(chain_break/recon_mismatch/flow_gap/license_invalid)、`CentralRecon`(逐单链上 verdict)、`CentralLicense`、`CentralInstance`。

---

## 3. 部署红线(两模式通用)

1. **私钥永不上平台/中心**:出款私钥只在租户 signer 主机;license 私钥只在中心;凭据列不上报。**例外**:演示环境 `wcc`(平台方即租户)的出款签名器跑在 Fly worker 机器上、私钥在 Fly 密钥里,见 `decisions.md` ADR-55。
2. **单实例约束 ×2**:一个金库钱包一个 `payout:signer`(nonce);一个实例一个 `report:worker`(链头——虽有 advisory lock 兜底,勿故意多开)。
3. **金额永不经 JS Number**:上报/对账路径全文本+BigInt;写新代码勿用 `JSON.parse(payload)` 取金额,用 SQL `->>`。
4. **schema 变更**:`prisma generate` + **betting 与 betting_test 双库 push**;生产只做附加式。
5. **默认部署零污染**:不设 `DEPLOYMENT_MODE` 时不装触发器、不上报;验证过 prod OutboxEvent=0、无残留触发器。
6. 机器鉴权分层(2026-07 加固):实例上报=**自己的 license token**(中心验签+instanceId 绑定,防冒名);中心管理端点(签发/吊销/总览/recon)=**中心专属 `CENTRAL_ADMIN_SECRET`**(绝不下发实例);内部 tick=`WATCH_TICK_SECRET`(常量时间比对)。各密钥不配置=对应接口锁死(安全默认)。

## 4. 相关文档
- PRD(架构决策唯一来源):`prd/2026-07-05-distributed-self-host.md`
- 租户运营配置手册:`tenant-crypto-deployment-guide.md` + 后台「部署指南」页(双端自检)
- 模块代码定位:`modules.md` §5/§6/§16 · 数据模型:`data-model.md` · 迭代历史:`CHANGELOG.md`
