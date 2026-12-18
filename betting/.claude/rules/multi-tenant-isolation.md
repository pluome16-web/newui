---
paths:
  - "src/lib/**"
  - "src/app/api/**"
  - "src/app/admin/**"
  - "src/app/platform/**"
---
# Rule · 多租户数据隔离

> 适用于任何读写业务数据的代码(API 路由、`src/lib/*`、后台页)。隔离是本平台的铁律,踩过坑、做过专项审计。

## 两种作用域,别混用

| 场景 | 用什么 | 含义 |
|---|---|---|
| 玩家/租户管理员的**认证后**请求 | `user.tenantId` | 当前用户所属租户;以此为准,不信任前端传参 |
| **公开**页面(未登录,如大厅) | `resolveTenant()`(按 `Host`) | 按访问域名解析租户;本地回退 `DEFAULT_TENANT_SLUG` |
| 后台**监管/跨租户**视图 | `adminScope` 派生的 `tenantFilter` | 超管可跨租户;租户管理员被收敛到自己租户 |
| 后台**本组织**数据 | `adminScope` 派生的 `accountScope` | 只看本租户的账户/资金 |

关键文件:`src/lib/tenant.ts`、`src/lib/adminScope.ts`、`src/lib/auth.ts`。

## 可验证的红线

- 任何 Prisma 查询涉及业务表(用户/账户/订单/局/交易/通知…),**必须**带 `tenantId`(或经 `accountScope`/`tenantFilter` 派生的 where)。看到裸查询无租户条件 = bug。
- `tenantId` 来源只有两个合法渠道:认证会话的 `user.tenantId`,或 `resolveTenant()`。**绝不**从请求 body/query 直接取 `tenantId` 作为权威。
- 钱包/资金查询既要 `tenantId` 又要 `userId`(双重作用域):见 `findOwnTx` 模式。
- 第三方游戏 provider token 校验:必须断言 `user.tenantId === token.tenantId`,再放行余额变动。
- 跨租户能力(新建租户、平台报表、通知所有租户)仅 `SUPER_ADMIN`;通过 `permissions.ts` 控制。
- **后台判"平台"一律用 `tenantId === null`(`adminScope.isPlatform`),绝不用 `isSuper`** —— `isSuper` 现在是作用域化的(租户也有租户超管,`isSuper=true` 但 `tenantId` 有值)。跨租户授权(改他租用户/提现/风控)只放行 `isPlatform`,租户超管仍被限本租户。

## 常驻守卫(2026-09-01 起,别绕过)

隔离此前**没有任何常驻守卫** —— 几百处查询靠纪律维持,而 2026-08-26 那个扫描器是一次性的。
现在有两样东西钉着它:

- **`test/tenantScopeGuard.test.ts`** —— 扫 `src/` 下所有集合型查询
  (`findMany`/`findFirst`/`count`/`aggregate`/`groupBy`/`updateMany`/`deleteMany`),
  打在带 `tenantId` 的模型上就必须带租户条件。
- **`src/lib/crossTenantSweeps.ts`** —— 跨租户全局任务的**登记表**。定时任务本来就该扫全平台,
  但出口是登记表而不是注释豁免:**随手可加的白名单等于没有守卫**。加一条要写清为什么,
  守卫同时断言表里每个条目指向的文件与函数**真实存在**(改名后豁免会静默扩大成"整个文件随便查")。
  每条登记用 `anchor`(查询原文里的一段)钉到**具体那一句**:同一函数里再加一句同表查询不会白捡豁免,
  那一句改了登记也会红(2026-09-18,PRD `2026-09-18-tenant-guard-id-in`)。

- **`test/rawSqlTenantGuard.test.ts` + `scripts/rawSqlTenantScopes.mjs`**(2026-09-09,战役 T05)——
  上面两样只管 **Prisma** 那条路。`$queryRaw` / `$executeRaw` 曾经**完全没人管**:
  两条路能读的数据一模一样,一条加查询要写理由、守卫还会验,另一条加一句什么都不会发生。
  现在裸 SQL 只要**碰了 schema 里的业务表**又没有租户条件,就必须在
  `rawSqlTenantScopes.mjs` 里有**恰好一条**登记,写明靠哪一维隔离 + 那道闸的**原文片段**
  (守卫会去闸所在的文件里找它 —— 闸被删/改名时这条登记会红,而不是静默变成过期通行证)。
  ⚠️ **一条没有采纳的捷径**:「表上没有 `tenantId` 列 = 无租户维度 = 自动放行」听着结构化,
  **是错的** —— `CentralEvent` / `OutboxEvent` 都没有那一列,而它们装的正是逐行复制过来的
  租户业务数据;`snapshotTable` 更是把任意业务表整表导出。按列放行恰好把风险最高的几条豁免掉。
  判据因此是「**碰了业务表就要有人签字**」,签的内容才是「靠哪一维隔离」。
  **闸不能只是「那句话在仓库里存在」**(2026-09-10 关卡验收 F-1 实撞:验收会话给一条
  跨租户读全表玩家的新裸 SQL 配了条格式完全正确的登记,闸的原文**从调度器里借了一句真话**,
  守卫全绿放行)。现在闸必须与这条语句有**可验证的关系**,三档任一:
  · **同文件** —— 闸与语句在同一个文件里;
  · **调用链** —— 闸在调用这条语句所在函数的那个函数里(可逐层上溯,含它调用的鉴权 helper);
  · **schema model** —— 闸是 `model X`,X 是这条语句碰的表、确实没有 `tenantId` 列,
    且该条目标为平台级表或全局参照数据。
  只出现在注释里的闸不算;语句不能拿自己的正文当闸。
  **条目数不冻结**(PO 2026-09-10 定):裸 SQL 登记会随功能合理增长(新平台报表、新定时任务),
  冻结会让每次合理新增都改冻结值,改着改着就成橡皮图章 —— 这与编号豁免表不同,那张的存量本就不该长。
  加这一层时在存量 25 条里**当场抓到一条真的**:一条中心侧重建表的语句,闸指向一个从不调用它的接口。

三条接受的口子,**明写在守卫头部**,别当它是全覆盖:
① 扫描面只有 `src/`(`scripts/e2e-*` 天生跨租户,扫它会红在一大片正确代码上);
② 按行收敛的查询不判 —— **只认单个值的等值条件**(`id: x` / `userId: x` 这类);`{ in: [...] }` 一组值
   **不算**,因为那一组可能是调用方传进来的、跨租户的(2026-09-18 起,与裸 SQL 扫描同一口径,
   PRD `2026-09-18-tenant-guard-id-in`)。单个 id 的风险是另一类(IDOR),由「先查归属再决定」的写法管;
③ `where` 是函数参数时判不了,责任在调用点(而调用点同样被扫着)。

**作用域要写在查询点上,别藏进构造函数里** —— 藏起来的话,查询那一行看不出它带没带租户条件,
而人和守卫都在看那一行(`adminAuditList.ts` 是这么改的)。

## 自检清单(改完任何数据访问代码)

1. 这条查询的租户条件从哪来?是会话/Host,还是被前端传参污染了?
2. 超管视图是否正确放开、租户管理员是否被收敛?
3. 资金类查询是否同时限定了 user?
4. 新加的 API 是否复用了既有 scope helper,而不是手写 where?
5. **新加的集合查询会不会被 `tenantScopeGuard` 扫到?** 该带作用域就带;
   真是全局任务就进 `crossTenantSweeps.ts` 并写清理由 —— **别写"同上"那种理由,守卫会拒**。
6. **授予权限时,授予者给得出吗?** 角色/操作员的四个入口都过 `excessPermissions` /
   `roleEditableBy`(`permissions.ts` 纯层)—— 给不出自己没有的。
7. **写了裸 SQL 吗?** `$queryRaw` / `$executeRaw` 不受 `tenantScopeGuard` 管,走
   `rawSqlTenantScopes.mjs` 那张表。跑 `node scripts/scan-rawsql-tenant.mjs` 看自己那条落在哪一档;
   要登记就得写出**那道闸的原文片段**,写不出来说明这条 SQL 现在没人挡。
