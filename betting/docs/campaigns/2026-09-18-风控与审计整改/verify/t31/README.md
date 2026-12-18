# T31(含 T32′)验证目录 · 审计页可读 + 平台改租户基础配置的改前改后

> 原始日志是同目录下的 `.log`(已被忽略、只在本 worktree 里),这里只放摘要。T2 档:三绿 + 一份实机 + 2 份证伪。

## 基线(改动前,`e55a6ea1` 的独立 worktree 上跑 `npm test`)

`00-基线npm-test.log`:`# tests 7582` / `# fail 0` / `EXIT=0`。

## 证伪(各留档,末行 `EXIT=1`;恢复只用改前 `cp` 的字节级备份,恢复后 `cmp` 核对一致)

| 文件 | 拆掉了什么 | 红在哪一条(错误文案点名了被拆的那一项) |
|---|---|---|
| `F1-删掉真实在用的动作键.log` | 登记表里删掉 `operator.2fa_reset` | 「漏登记」——`operator.2fa_reset ← src/app/api/admin/operators/[id]/reset-2fa/route.ts` |
| `F1b-登记一个没人写的死键.log` | 登记表里加一个没人写的键(F1 的另一个方向) | 「死键」——`这些键登记了,但仓库里找不到写它的地方:zz.dead_key` |
| `F2a-平台改租户配置的diff删掉.log` | `buildPlatformConfigAudit` 里不再调 `diffTenantConfig`(改前改后没了) | 「审计带改前改后」——`changes 不是非空数组`;同时「同一个 diff」「脱敏」两条红 |
| `F2b-脱敏失效密钥原样进审计.log` | `isSensitivePath` 恒返回 false | 「脱敏」——`敏感值进了审计:旧值Zo2Z🔑`(那一项是 `custody.rpc.ethereum`,正是 `configAudit.fmtValue` 只看最后一段会漏的那一类) |
| `F2c-路由不再把改前改后写进metadata.log` | 路由的 `writeAudit` 不再带 `metadata: meta` | 「接线」——`writeAudit 没把改前改后放进 metadata` |
| `F3-新增一处间接写审计没登记.log` | 新增一个 `writeAudit({ action: <变量> })` 的文件 | 「间接点」——`src/lib/t31FalsifyTmp.ts:4 writeAudit(action: dynamicAction)` |

## 实机(`next dev`,端口 3141,`betting_test` 的 `test1` 租户 + 平台侧各一个只有 `audit.view` 的临时算子 + 程序化会话)

- 抽查行:有专用渲染器的金额动作(调整余额 +$50.00 / -$12,345.67 · 被拒 · 提现审核通过 $1,500.00 · 审批通过 1 / 2 人 · 重置两步验证)、回落的普通动作(修改 Banner:`id:b1 · on:是 · tags:a、b · fields.sort:3 · fields.title:新标题`)、没有 IP 的系统行(邮件发送失败:操作者「系统」、来源 IP「—」)、库里的老动作(「未登记的动作(retired.thing)」)、`admin.login` 空详情(「—」)、放松管控保存(详情格那一行是 `放松管控:单笔调整余额上限 $1,000.00 → $500,000.00`)。
- **1350 宽**:列宽 操作 240 · 操作者 180 · 对象 360 · 详情 360 · 来源 IP 150 · 时间 170,和 = 1460 = `scroll.x`(比容器 1037 宽 → 横向滚动,不撤列);48 行行高**全部 67**。
- **1920 宽**:表格拉伸到容器宽 1607(与别的列表页同宽),各列 264 / 198 / 396 / 396 / 165 / 187;48 行行高全部 67;无横向滚动。平台侧 50 行行高全部 65(平台页的行内边距不同,同页恒定)。
- 第一轮量出一行 88(对象格里「类型 + 25 位 ID」折成两行)→ 改成一行 + ID 放不下才截断(悬停看全、可复制)、对象列 300 → 360,复量全 67。
- 第一轮浮层右缘超出视口 11px → 加 `shiftX` 平移,复量右缘 1335 ≤ 视口 1350。
- 「动作类型」下拉显示「中文名(英文键)」;「展开原文」点开是缩进 JSON。
- 控制台:干净标签页刷新后 0 条报错(租户侧、平台侧各一次);中途有一次红屏是**我自己引进来的**(详情渲染的纯层引了带 `node:crypto` 的 `approvalSpec`,`next dev` 当场编译失败),已去掉那条引用。
- 平台改租户基础配置(临时租户 `t31-fx`,PUT `/api/admin/tenants/[id]/config` 改名称):审计行 `metadata` = `{ summary: "租户名称 T31旧名 → T31新名", changes: [{ path: "tenant.name", label: "租户名称", from: "T31旧名", to: "T31新名", … }] }`,只含变化的键,来源 IP 落了 `::1`;租户 config 里预置的 `custody.payoutSecret` 没变、也不在审计里。
- **收尾**:两个夹具脚本的 `--clean` 各跑过一次,回查残留 `{"ops":0,"roles":0,"audits":0,"auditsByTarget":0}` 与 `{"tenants":0}`;只按自己的标记(邮箱 / `T31验收` 前缀 / `t31-fixture-` 前缀 / slug `t31-fx`)精确删;按自己的端口杀了 dev 进程,`3141` 无监听;`git diff --stat -- tsconfig.json` 为空。
