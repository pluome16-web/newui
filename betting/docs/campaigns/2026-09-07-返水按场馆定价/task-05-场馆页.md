# T05 · 场馆页 + 旧页摘掉返水那半(块 A)

> 战役 plan:`docs/campaigns/2026-09-07-返水按场馆定价/plan.md` · PRD(冻结,别改):`docs/prd/2026-09-07-rebate-venue-split.md` §3.2 / §3.7
> **原型(照它的骨架落地,收尾要比稿)**:`docs/prototypes/2026-09-07-rebate-three-knobs-split.html`
> **前置 T01 已完成**(提交 `de2dce3`)。本单与 T02 / T03 **可并行**。

## 1. 背景

T01 建好了场馆表与接口,**但运营现在没有任何地方看得见、改得动它** —— 只有接口没有页面,就是「运营点不到」。
本单给它一张页面,并把旧的「游戏返水规则」页里**返水那一半**摘掉。

⚠️ **旧页不能整个改成只读**(这是 PO 拍的 Q2:A 阶段独立部署)。原因:打码贡献与 VIP 经验比例
**仍然走五层继承链**,要到 B / C 阶段才迁走。旧页此刻是运营改这两样的**唯一入口** ——
整页改只读 = 运营有一段时间改不了打码贡献,那是反向的「假配置面」。
所以本单:**旧页只摘返水那一段,打码与经验两列的编辑原样留着**,到 C 阶段(T13)才退役成只读总览。

## 2. 范围 + 明确不做

### 做
1. 新页 `src/app/admin/venues/`(游戏管理组,权限 `games.manage`,PRD D-13):场馆表三种行、自动行标「自动」可禁不可删、每行显示成员数与归属原因。
2. 「生效值总览」:每款游戏 → 归属场馆 · 归属原因 · 三条生效值;**未归属标红**。
3. 旧页 `admin/game-plane/` **只摘返水那一段**(打码 / 经验保留可编辑)。
4. 菜单 + 图标 + 部署指南 + 审计中文名**同批交付**。

### 明确不做
- **不做返水规则页**(T04)、**不做打码贡献页**(T09,B 阶段)。
- **不碰计费**:`rebateAccrual.ts` / `gamePlane.ts` / `gameCategories.ts` 一行不动。
- **不碰 `api/admin/tenant/route.ts` 的 zod**(`gamePlane` 的 zod 原样留着,打码/经验还要用)。
- **不做玩家端**(T07)。

## 3. 交付物

### 3.1 新页 + 权限 + 菜单 + 图标(必须同批)

权限键**已存在,不新增**:
```
grep -n "games.manage\|settings.manage" src/lib/permissions.ts | head -3
grep -n "/admin/game-plane" src/lib/permissions.ts
```
→ `35: games.manage` · `62: settings.manage`;`174: { path: '/admin/game-plane', label: '游戏返水规则', perm: 'settings.manage', group: 'game' }`

**新页面进菜单必须同时登记图标**(`.claude/rules/admin-design.md`,本项目已踩过两次、都是 PO 截图才发现):
图标表在 `AdminShell` 的 `ICONS`,**按去掉侧前缀的页名做键**(`/venues`,不是 `/admin/venues`)。
守卫 `test/adminMenu.test.ts` 两个方向都钉:每个菜单项都有图标 · 图标表里不许留死键。

**跨页引用要一起改**(拆页纪律第 4 条):`src/lib/deploymentConfig.ts` 的 `href` · `TENANT_ONLY_PATHS` · `src/lib/configAudit.ts` 的审计中文名。

### 3.2 页面形态照原型,收尾要比稿

原型已入库:
```
ls -la docs/prototypes/2026-09-07-rebate-three-knobs-split.html
```
→ 36,775 字节(第六版,随 `266ad34` 提交)

`.claude/rules/admin-design.md`「有原型的界面」四条:① 原型进仓库(已进);② antd 拼不出来的形态别硬拼,自己写类并写「原型类名 → 实现类名」映射;③ 守卫钉骨架类的**定义**不钉子串;④ **收尾加一步比稿** —— 实机截图与原型并排看过再说「已按原型」(前三轮每轮都说了「已按原型」,每轮都没并排看过)。

**列宽规矩**(实撞多次):每列都写 `width` 且取自 `src/lib/adminColumnWidths.ts` 档位;`scroll.x` **恰好等于**列宽之和(比和大会让固定列盖住左邻列,比可用宽大会挂无谓横滚);**不要写 `'max-content'`**。

### 3.3 页面调 T01 的服务层,不要自己写 Prisma

```
grep -nE "^export (async )?(function|const|interface|class)" src/lib/venues.ts
```
→ `VenueError` · `listVenues` · `gameVenueFacts` · `venueOfGame` · `createVenue` · `updateVenue` · `deleteVenue`
接口已在 `src/app/api/admin/venues/route.ts`(T01 交付,`games.manage`)。

**自动行「可禁不可删」**:删除要**被拒**并说清原因(`VenueError extends DomainError`)——
裸 `Error` 会变成 HTTP 500 +「服务器错误」,真实原因被吞掉。

### 3.4 生效值总览:未归属必须标红,不许静默

现有接口:
```
ls src/app/api/admin/game-plane/effective/
```
→ `route.ts`(现在按五层算「各游戏当前生效值」)

改成:每款游戏 → **归属场馆 + 归属原因 + 系数 + 返水/打码两条生效值**,并且**「未归属」显式标红**。
⚠️ 这一页同时是 **T06 物化脚本的导出源**(PRD §3.7),所以数据结构要够 T06 用 —— T06 要拿它对照「旧生效值 vs 新生效值」。

⚠️ **PO 尚未裁定的一支(战役裁决 D-21)**:租户**自建的一级分类**没有稳定 key,那类游戏解析不出归属、
会显示成「未归属」。**本单照实显示、标红即可**(这正是这一页该干的事:让 fail-closed 看得见),
但**不要自己发明兜底**。在回报里写清这一页上有多少款落在这一档。

### 3.5 旧页只摘返水那一段

```
grep -o "xpBps\|wagerBps\|rebate" src/app/admin/game-plane/GamePlaneForm.tsx | sort | uniq -c
```
→ `5 rebate` · `5 wagerBps` · `5 xpBps`(三旋钮各 5 处)

**只摘 `rebate` 那 5 处,`wagerBps` 与 `xpBps` 原样留着可编辑。**
页面上要留一句指路:返水已搬到新页(地址是对外资产,别让运营找不到)。

⚠️ **旧页地址 `/admin/game-plane` 保留**(拆页纪律第 3 条:高频页保留原地址)。

## 4. 完成判据

- [ ] **场馆页可用**:三种行都能建;自动行标「自动」,**禁用允许、删除被拒且有原因**;每行显示成员数与归属原因。
- [ ] **重叠拒绝有信号**:建一行与已有行冲突 → 拒绝并**列出被谁占了**(不是一句「服务器错误」)。
- [ ] **生效值总览**:每款游戏一行,未归属**标红**;归属原因说得出是哪条规则命中的。
- [ ] **旧页仍能改打码与经验**:摘掉返水后,打码贡献与经验比例两列**仍可编辑、保存后生效**。这条要**实机点一遍**(反向假配置面的唯一信号就是有人去点)。
- [ ] **菜单 + 图标同批**:新页在游戏管理组;`test/adminMenu.test.ts` 绿(每项有图标 · 无死键)。
- [ ] **权限**:只持 `games.manage` 的操作员**进得去**场馆页;没有的**进不去**。真登一次验。
- [ ] **列宽**:每列都有 `width` 且取自档位常量;`scroll.x` == 列宽之和。
- [ ] **比稿**:实机与原型并排看过,差异逐条说明(接受的写明为什么接受)。
- [ ] **计费零变化**:`rebateAccrual.ts` / `gamePlane.ts` / `gameCategories.ts` 零改动(`git show --stat` 自证)。
- [ ] 收尾:typecheck / test / docs:check 全绿,`; echo "EXIT=$?"` 收尾,**不许接 `head`**。
- [ ] **浏览器实机**(`docs/operations.md`「后台页面的实机验收」):布局 / 文案 / 交互 / **零 console 报错**。实机证据写页面文案原文与 DOM 断言(截图可选,这个环境产不出 PNG)。

## 5. 文件触碰面

```
src/app/admin/venues/                    ← 新建(页面)
src/app/api/admin/game-plane/effective/route.ts ← 改成归属总览 + 物化导出源
src/app/admin/game-plane/GamePlaneForm.tsx      ← 只摘 rebate 那 5 处
src/lib/permissions.ts                   ← 新页进菜单表
src/app/admin/AdminShell.tsx             ← ICONS 登记图标
src/lib/deploymentConfig.ts              ← 部署指南 href
src/lib/configAudit.ts                   ← 审计中文名
test/                                    ← 菜单/图标/骨架类守卫
docs/product-architecture.md             ← 若新增路由,路由计数 +1
```
**不许出现在提交里**:`rebateAccrual.ts` · `gamePlane.ts` · `gameCategories.ts` · `api/admin/tenant/route.ts` · `venues.ts` / `venueSpec.ts`(T01 的)· `admin/games/`(T03 在动)· 任何 `scripts/e2e-*.ts`。

**并行**:T02 碰 `catalog.ts` / `cronDegraded.ts` / `venues.ts`;T03 碰 `turnoverCoef` / `rebateAccrual.ts` / `admin/games/` / `api/admin/tenant/route.ts`。**都与本单无交集**。
⚠️ T03 也会改 `docs/product-architecture.md` 的路由计数 —— **你俩可能撞这一个文件**。谁后提交谁负责把数字调对,**提交前 `git diff --cached --stat` 看清楚**。

## 6. 规矩摘要

并行四条(同 T02 第 6 节 ①–④)+ 本单专属:
⑤ **新页面 = 菜单 + 图标 + 部署指南 + 审计名同批**,少一样不报错但会歪半格(已踩两次)。
⑥ **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**;在途的不碰,退回 T08。
⑦ 动手前读 `.claude/rules/admin-design.md`(整份;它就是为这类页写的)。

## 7. 验收方式

指挥官**对着提交核**(worktree 检出跑 typecheck + `git show --stat`);**页面由 PO 实机看**。
条款就是第 4 节。**「旧页仍能改打码与经验」这条必须实机**,它是本单唯一一条「做错了不会红」的判据。

## 回报请写清
1. 逐条自评;2. 证伪记录;3. **实机证据 + 比稿结论**;4. **生效值总览上有多少款「未归属」**(D-21 的量);
5. 触碰面差异;6. **自曝**(没有就明写)。

---

## ⚠️ 开工前必读:本单要改的文件里,有几个**此刻是别的会话的在途改动**

2026-09-07 17:5x 指挥官实测(`git status --porcelain`),与本单触碰面相交的在途文件:

| 文件 | 在途内容 | 对你的影响 |
|---|---|---|
| `src/lib/permissions.ts` | 别的会话在改菜单项名称(「游戏记录」→「游戏注单」,4 增 3 删) | T05 要在同一张菜单表里加一行 |
| `docs/product-architecture.md` | 别的会话已改(2 增 2 删) | T03 / T05 都要动路由计数 |
| `src/app/admin/games/GamesClient.tsx` · `src/lib/adminGameListSpec.ts` | 别的会话在改游戏目录页 | T03 的系数列长在这一页上 |
| `test/gameVendorLevel.test.ts` | 别的会话在改(5 增 2 删) | 它在本战役归宿清单上(A 阶段要删返水那几条) |
| `docs/features.gen.py` / `.xlsx` · `docs/handover-deployment.md` · `.claude/rules/admin-design.md` | 别的会话在改 | 收口单 T08 会碰 |

**做法(上一战役 D-18 实撞过,照那次的解法)**:

1. **开工前自己再跑一次 `git status --porcelain`** —— 上面这份是快照,几分钟就会变;
2. 这些文件**能不碰就不碰**;非碰不可时:
   - **绝不 `git add <整个文件>`**。那会把别人的改动一起提交,**归属全乱且零报错** ——
     本仓库实撞两次,一次某单的提交带走了另一单的全部工作;
   - 只暂存**你自己那一块**:`git diff -U0 -- <file> | grep "^@@"` 看清有几块,
     把属于你的那块导成 patch 再 `git apply --cached`;
   - **提交前 `git diff --cached --stat`**,逐条确认暂存区里每一个路径都是你的。
3. 如果某个文件在途改动太多、拆不干净,**退回收口单 T08 并在回报里写明**,别硬拆。
