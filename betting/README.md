# Betting SaaS Platform · 多租户加密货币博彩平台

一套可部署的**多租户(SaaS)博彩平台**:用户/认证/2FA、多币种钱包、**双分录账本**、自研可证明公平游戏、第三方游戏(无缝钱包)、充值/提现(含审核)、VIP/返水/推广/签到等运营增长功能、平台 + 租户双后台、站内信/公告,以及支付 / 游戏聚合商 / AI 客服的三方接入接口。简体中文界面;玩家端 **Aurora Glass** 设计系统(液态玻璃 · 昼夜双模式),后台 Ant Design。

当前为**功能完整的可演示 MVP**:资金流端到端可跑通,**加密充值 + 自动出款已主网实测**;法币支付等若干外部依赖仍为 mock 桩,距真实收钱只差把它们换成真实外部服务。

> ⚠️ **合规提示**:真实运营博彩需相应**牌照**、**持牌支付通道**、**KYC/AML**、**地理封锁**、**RNG 认证**与**责任博彩**机制。本仓库提供完整技术骨架并预留接口,牌照与商务对接需运营方自行完成。
> 其中 **责任博彩产品已决定永久不做**(ADR-26);**身份核验(KYC)首期不做、后期做**(ADR-31,2026-09-10 改判)——
> 也就是说首期只能落在不强制这两项的辖区;KYC 做完后才能扩到强制它的辖区,责任博彩那一项永久不做。

---

## 文档导航

| 想了解 | 看这里 |
|---|---|
| **接手部署 / 第一天上手(从这里开始)** | [`docs/handover/dev-onboarding.md`](./docs/handover/dev-onboarding.md) — 跑起来 · 读什么 · 七条红线;部署与运维总入口见 [`docs/handover-deployment.md`](./docs/handover-deployment.md) |
| **部署完怎么验收 / 能不能开门收钱** | [`docs/handover/smoke-acceptance.md`](./docs/handover/smoke-acceptance.md)(冒烟验收单)· [`docs/handover/golive-gate.md`](./docs/handover/golive-gate.md)(上线门禁)· [`docs/handover/external-resources.md`](./docs/handover/external-resources.md)(外部资源与密钥) |
| 给 Claude / 新人的工作上下文(栈、命令、红线、去哪找) | [`CLAUDE.md`](./CLAUDE.md) |
| **产品全貌 + 功能状态(唯一来源)** | [`docs/product-architecture.md`](./docs/product-architecture.md) |
| **核心业务流程(运行时链路 + 账本效果)** | [`docs/flows.md`](./docs/flows.md) |
| **模块地图(代码在哪)** | [`docs/modules.md`](./docs/modules.md) |
| **改动地图(加需求动哪几层、防漏)** | [`docs/change-map.md`](./docs/change-map.md) |
| **数据模型清单(schema/枚举/约束)** | [`docs/data-model.md`](./docs/data-model.md) |
| **写需求(PRD 模板)** | [`docs/prd/_template.md`](./docs/prd/_template.md) |
| 路线图(Now/Next/Later) | [`docs/roadmap.md`](./docs/roadmap.md) |
| 迭代历史 | [`docs/CHANGELOG.md`](./docs/CHANGELOG.md) |
| 关键决策(为什么这么设计) | [`docs/decisions.md`](./docs/decisions.md) |
| 合规与安全清单 | [`docs/compliance.md`](./docs/compliance.md) |
| 架构(租户隔离 / 双分录账本 / 充值状态机 / 可证明公平 / 通知) | [`docs/architecture.md`](./docs/architecture.md) |
| 运维(dev↔prod 的 `.next` 流程 / 数据库 / 部署) | [`docs/operations.md`](./docs/operations.md) |
| 三方接入手册(接入缝 / 上线动作 / 坑;状态一律看 product-architecture) | [`docs/integrations.md`](./docs/integrations.md) |
| 营销板块(现行体系一页纸 + 亚洲定位重估) | [`docs/marketing.md`](./docs/marketing.md) |
| **生产就绪基线(15 维 · 三档生效轴,上线评估权威源)** | [`docs/production-readiness.md`](./docs/production-readiness.md) |
| 出事时按顺序做什么(故障处置手册) | [`docs/incident-runbook.md`](./docs/incident-runbook.md) |
| 玩家端设计系统(Aurora Glass 规范) | [`docs/design-system.md`](./docs/design-system.md) |
| 历史过程稿(通信函 / 盘点快照,只读归档) | [`docs/archive/`](./docs/archive/) |
| 模块化规则(隔离 / 金额账本 / 玩家端设计) | [`.claude/rules/`](./.claude/rules/) |

敏感目录(`src/lib`、`src/games`、`prisma`)各有本地 `CLAUDE.md` 红线护栏。

---

## 技术栈

- **Next.js 14**(App Router, TypeScript)— 前后端一体
- **PostgreSQL + Prisma** — 数据库与 ORM
- 玩家端 **Tailwind CSS + Aurora Glass 设计系统**(液态玻璃 · 昼夜双模式,`--au-*` 令牌);后台 **Ant Design 5**
- **bcryptjs** + 不可逆 token + httpOnly Cookie(会话)
- **node:crypto** — HMAC-SHA256 可证明公平引擎
- **Docker / docker-compose** — 一键部署

核心设计原则(详见 [`docs/architecture.md`](./docs/architecture.md)):金额一律 **BigInt 最小单位**(禁浮点);余额变动只经**双分录** `postJournal`(借贷相抵);数据按 `tenantId` **行级隔离**;游戏结果**可证明公平**(承诺 → 揭示 → 公开复算)。

---

## 🚀 一键部署

需要 Docker。

```bash
cd betting-saas
docker compose up --build
```

启动后自动:拉起 Postgres → 建表 → 写入演示数据 → 启动 Web。

- **玩家端**:http://localhost:3000
- **管理后台(独立入口)**:http://localhost:3000/admin/login

> 前后台**完全分离**:后台有独立登录与会话 Cookie,玩家账号无法登录后台。
> ⚠️ 生产部署前务必修改 `AUTH_SECRET`、数据库密码,并通过 `SEED_PASSWORD` 设置管理员初始密码。

### 演示账户(密码均为 `Passw0rd!`)

| 角色 | 邮箱 | 登录入口 |
|---|---|---|
| 超级管理员 | `super@demo.com` | `/admin/login` |
| 租户管理员 | `admin@demo.com` | `/admin/login` |
| 玩家 | `player@demo.com` | `/login` |

---

## 本地开发

```bash
npm install
cp .env.example .env        # 按需修改 DATABASE_URL / AUTH_SECRET
npx prisma db push          # 建表
npx prisma generate         # 生成客户端
npm run seed                # 种子数据
npm run dev                 # http://localhost:3000
```

```bash
npm run typecheck           # tsc --noEmit
npm test                    # 纯逻辑单测(金额换算 / 可证明公平 / 赔率与结算)
```

> ⚠️ `next dev` 与 `next start` 共用 `.next`,**不要并存**。预览后恢复生产首推
> `npm run deploy`(停→建→起,有 next 实例存活时拒绝构建)。详见 [`docs/operations.md`](./docs/operations.md)。

---

## 目录结构

```
betting-saas/
├─ CLAUDE.md                # 给 Claude/新人的工作上下文(路由器)
├─ docs/                    # 架构 / 运维 / 三方接入深度文档
├─ .claude/rules/           # 模块化规则(隔离 / 金额账本 / 前端设计)
├─ prisma/                  # schema(多租户 + 双分录 + 游戏) + seed(本地护栏 CLAUDE.md)
├─ src/
│  ├─ lib/                  # 业务逻辑(账本/充值/提现/认证/隔离/通知…,本地护栏 CLAUDE.md)
│  ├─ games/                # 可证明公平引擎 + 结算(本地护栏 CLAUDE.md)
│  ├─ integrations/         # 三方接口 + mock/stub 适配器(支付/聚合商)
│  ├─ app/                  # 玩家页 + 后台(/admin) + API 路由
│  ├─ components/           # UI(含玩家端 Aurora 组件原语 ui/* 与 aurora/*)
│  └─ middleware.ts         # 地理封锁网关(名单未配置即不拦)
├─ Dockerfile
└─ docker-compose.yml
```

---

## 上线前清单

**唯一权威版本是 [`docs/handover/golive-gate.md`](./docs/handover/golive-gate.md)(五道闸 + 放行签字表),
配合 [`docs/production-readiness.md`](./docs/production-readiness.md)(现状档位)使用。**
此前这里维护过一份摘要,与那两份漂移出多处矛盾(把已主网实测的加密出款写成桩、把已定永久不做的
KYC 列成待办),2026-08-27 起不再重复维护 —— 同一份清单写在四处,漂的永远是没人看的那三处。
