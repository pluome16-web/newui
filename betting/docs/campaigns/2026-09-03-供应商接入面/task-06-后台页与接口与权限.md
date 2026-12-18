# task-06 · 平台后台页 + 四个接口 + 权限菜单图标

## 1. 背景

见 task-01 §1。task-02 已造好 `src/lib/providerIntegration.ts`(唯一读写模块 + 视图函数)。
**你这一单造运营真正会用的那个面**:平台超管在这里配三家的参数、点测试连接、开关连接。

**这一单有两个只有肉眼/结构才看得见的坑,都已核实,必须一起修:**

- 🔴 **裁决 D-02:新权限键会被租户超管自动拿到。**
  `src/lib/permissions.ts:227` 写的是
  `export const TENANT_SCOPE_PERMISSIONS = ALL_PERMISSION_KEYS.filter((k) => k !== 'tenants.manage');`
  —— **硬编码只排除一个键**,而租户超管自动拥有全部租户作用域权限。
  新增 `providers.manage` 而不改这一行,后果是**每个租户超管自动获得配置三家供应商密钥的权限**,
  不报错,还会在他们的菜单里多出一项。
  取证:`sed -n '225,250p' src/lib/permissions.ts`
- 🟠 **新页面进菜单必须同批登记图标。** `src/app/admin/AdminShell.tsx:27` 的 `ICONS` 表
  按**去掉侧前缀的页名**做键(`/providers`,不是 `/platform/providers`)。
  缺了不报错、不影响功能,只是那一项在侧栏比别人矮半格 —— 本项目已经踩过两次,都是 PO 截图才发现的。

## 2. 范围 + 明确不做

**范围**
- 新页面 `src/app/platform/providers/`「游戏供应商接入」,一家一张卡
- 四个接口 `src/app/api/platform/providers/`:GET(视图,不含密钥)· PUT · POST `toggle` · POST `test`
- `src/lib/permissions.ts`:新增权限键 + **改 `TENANT_SCOPE_PERMISSIONS` 为集合排除** + `PLATFORM_MENUS` 登记
- `src/app/admin/AdminShell.tsx` 的 `ICONS` 登记图标
- 游戏库页面(平台 `src/app/platform/games/` + 租户 `src/app/admin/games/`):
  该供应商的游戏**仍然看得见**,整批标「供应商未启用」,且**不允许新上架**

**明确不做**
- 不做密钥轮换界面(战役非目标)· 不做供应商级费率分成
- 不做租户级供应商开关(供应商是平台级商务关系)
- 不动 `src/integrations/`(task-03)· 不动 `games.ts`/`providerGames.ts`(task-04)· 不动 `scheduler.ts`(task-05)
- **不自己写 `prisma.providerIntegration.*`** —— 只调 task-02 导出的函数

## 3. 交付物

**权限键**(裁决 D-03,已定,不要重新发明):
`providers.manage`,标签「管理游戏供应商接入(平台)」,group「平台」。
理由:全表都是 `<名词>.<动词>`;`games.manage` 已被**租户上架**占用,不能复用。

**`TENANT_SCOPE_PERMISSIONS` 改法**:抽一个 `PLATFORM_ONLY_PERMISSIONS`
(含 `tenants.manage` + `providers.manage`),`TENANT_SCOPE_PERMISSIONS` 从它派生。
**不许再写第二个 `filter(k => k !== ...)`。**

**页面**(照 `.claude/rules/admin-design.md`,antd,不要自由发挥):一家一张卡,含
- **连接状态**:已启用 / 已关闭(带原因)/ **未配置**(缺必填项)/ **被服务器总闸强制关闭**
  —— 四态判定调 task-01 的 `integrationState`,页面里**不许再写一份判定**
- **参数表单**:非密钥项明文可见可改;密钥项显示「已配置(最后更新时间)」+ 掩码,
  **永远不回显明文**,留空 = 不改
- **测试连接**按钮:把 HTTP 状态、对方错误码、耗时**原样显示**,结果落 `lastCheck*` 三列
  - **限流每家每分钟 6 次**(PO 拍板),走现成的 `src/lib/rateLimit.ts`,**不自己写计数**。
    超了给提示 —— 否则运营连点会被对方 IP 限流,反而更难查
  - **响应里不回显请求头**,免得把密钥打进日志
  - **按 provider 分支**(裁决 D-04,PO 拍板):
    · EliteHubz → 真只读接口,拉一页目录(`/api/sm/services/games`)
    · cryptogame → 状态页拨测
    · **Pragmatic Play → 只验「通不通 + 必填齐不齐」,不验签**,按钮/结果上**写明这一档不验签**。
      理由:PP 的适配器只调过 `/game/start`,没有只读探针,且它当前接的是我方内置模拟器、
      **没有真对手方** —— 做一个假装验了签的按钮比没有按钮更糟
- **开关**:关闭**必填原因**(四档,取值来自 `src/lib/gameStateSpec.ts` 的 `DISABLE_REASONS`);
  **关闭时发一条运维告警**(`src/lib/opsAlert.ts` 的 `fireAlert`,全站唯一告警出口)——
  这是会停掉收入的动作,审计是事后查,告警是当场知道
- 一行提示:该供应商在库多少款、多少款被租户上架了
- **被服务器总闸强制关闭时必须显示原因**(照 `ppDemoSpec` 里 `PP_DEMO_BLOCKED_TEXT` 的写法)
  —— 否则运营会在后台反复点开关而它一直是关的,零提示

**游戏库标记**:该供应商的游戏**仍然看得见**,整批标「供应商未启用」,不允许新上架。
> **为什么与玩家端故意不同**:运营需要在开启**之前**先把上架清单配好;隐藏会让人以为数据丢了。
> **这条要写进注释**,免得下一个人「统一」掉。

**改动都写审计**(`src/lib/audit.ts`),**审计内容不含密钥**。

## 4. 完成判据(= 验收考纲)

- [ ] `PLATFORM_ONLY_PERMISSIONS` 已抽出且含 2 个键;`TENANT_SCOPE_PERMISSIONS` 从它派生
- [ ] 守卫**两条**:平台专属集合 ≥2 且新键在内 · **租户可授予集合里查不到 `providers.manage`**
- [ ] **证伪**:把新键从平台专属集合里拿掉,守卫必须红(命令与结果贴进回复)
- [ ] `AdminShell` 的 `ICONS` 已登记 `/providers`;`test/adminMenu.test.ts` 两个方向都绿
      (每个菜单项都有图标 · 图标表里不许留死键)
- [ ] 接口响应类型里 **grep 不到密钥字段**;页面 HTML 里 grep 不到密钥明文
- [ ] 限流:测试连接一分钟内**第 7 次被拒并给提示**(实测一遍,贴结果)
- [ ] 四态判定调 task-01 的 `integrationState`;页面与接口里**没有第二份四档字面量**
- [ ] 关闭必填原因;关闭时 `fireAlert` 被调用(一条断言)
- [ ] 权限:只有持 `providers.manage` 的平台超管能进;**租户管理员访问被拒**(实测一遍)
- [ ] **🖥 浏览器实机(必须开浏览器)**:
      · 三张卡的**四种状态各看一遍**(已启用 / 已关闭带原因 / 未配置 / 被总闸强制关闭)
      · 租户游戏库里「供应商未启用」的标记看得见、且上架按钮点不动
      · 零 console 报错;列宽/留白照 `admin-design.md`(列宽走 `src/lib/adminColumnWidths.ts` 档位)
      · 做法见 `docs/operations.md`「后台页面的实机验收」(另起 betting_test 实例 + 程序化会话,不用密码)
- [ ] `npm run typecheck && npm test` 绿

## 5. 文件触碰面

`src/app/platform/providers/**`(新)· `src/app/api/platform/providers/**`(新)·
`src/lib/permissions.ts` · `src/app/admin/AdminShell.tsx` ·
`src/app/platform/games/page.tsx` · `src/app/admin/games/`(标记那一处)· 对应 `test/` 文件

**可与本单并行**:task-03 · task-04 · task-05(触碰面两两不相交)。

## 6. 规矩摘要

**并行会话**:提交只 `git add` 自己动过的路径,**禁 `git add -A`**;
**在途那条线的七个文件一律不碰**:`src/app/globals.css` · `src/components/aurora/TopBar.tsx` ·
`src/components/games/HallBrowser.tsx` · `src/components/ui/icons.tsx` ·
`test/gameHall.test.ts` · `test/playerNav.test.ts` · `tsconfig.json`。
报「推没推」前先 `git fetch`;**合 master / 推远端要 PO 点头**。

**本单涉及的敏感目录 rule(动手前必读)**
- **`.claude/rules/admin-design.md` —— 后台页动手前必读**(列表页标准形态、列宽档位、
  弹层选型、`scroll.x` 写列宽之和不写 `max-content`、同屏各页宽度必须一致)
- `.claude/rules/multi-tenant-isolation.md` —— 后台判「平台」一律用 `adminScope.isPlatform`
  (`tenantId === null`),**绝不用 `isSuper`**:租户也有租户超管,`isSuper=true` 但 `tenantId` 有值
- `.claude/rules/money-and-ledger.md` —— 三把密钥都能动钱
- `.claude/rules/change-discipline.md` —— 「②⁷ 至少有一处 ≠ 每一处」

**两条本项目实撞过的构建面红线**
- antd 组件经 barrel import 进 RSC 会**运行时**炸,且 typecheck/build 都不报,只有打开页面才 500
  —— `src/components/admin/index.tsx` 里的通用基元**全部是 client 组件**,照着用
- 服务端组件不许引 antd;`'use client'` 的引用闭包里不许出现 `node:` 或 `server-only`
  (`test/clientBundleSafety.test.ts` 钉着,那是一次生产停机换来的)

**证伪纪律**:备份用 `cp`,恢复那条命令里**不许出现 `git`**;每次证伪各备份一份新的。

## 7. 验收方式

- **自验**:第 4 节逐条;**实机那几条必须开浏览器**,截图或逐条描述看到了什么
- **第三方验收**:战役收口的关卡验收会话,考纲就是第 4 节。
  实机条款会被单独重跑 —— 渲染层缺陷 typecheck / 单测 / E2E 全绿也抓不到
