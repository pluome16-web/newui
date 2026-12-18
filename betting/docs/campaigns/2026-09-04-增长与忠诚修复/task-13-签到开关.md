# T13 · 每日签到给租户一个开关(**战役外新需求**)

> ⚠️ **这不是「增长与忠诚」盘点 14 条里的任何一条**,是 PO 2026-09-05 提的新需求。
> 放在本目录只为不丢;**不阻塞战役收口**。
> **规模判定:单任务,不走 PRD** —— 同一体系里已有两个形状完全一样的开关可抄
> (`vipEnabled` / `referralEnabled`),语义也已由 PO 逐条拍板(见第 2 节),没有待定项。

## 1. 背景(零上下文可读)

**每日签到现在没有任何开关** —— 租户想停掉它做不到。取证:
```
grep -rn "checkinEnabled" src/
```
→ 零命中。

签到奖励是**即时入账的现金**(不是领取制),所以不存在「已攒下没领走」的存量问题 ——
这一点与返水不同,别照搬返水那套「关掉仍可领存量」的处理。

## 2. 范围(PO 2026-09-05 逐条拍板,照单执行,不要重新裁)

### 2.1 开关本身 —— 照 `referralEnabled` 抄,**默认开**

取证(现成形状):
```
sed -n '104,109p' src/lib/referralConfig.ts
```
→ ```
// 关掉只停**新的计提**,不动已经算出来的待结算佣金 ——
export function referralEnabled(tenant?: Tenant | null): boolean {
  const v = loyaltyConfig(tenant).referralEnabled;
  return typeof v === 'boolean' ? v : true;
}
```
**`?? true` 这个写法很关键**:未配 = 开。**存量租户一行都不用回填**,上线不会让任何人的签到突然消失。

### 2.2 **zod 必须声明这个键**(漏了会被静默丢弃)

`z.object()` 默认剥掉未声明的键,**不报错、不警告**。本仓库 2026-08-06 为此栽过:
提现白名单与新地址冷静期两个开关运营开了、界面显示开着、保存时被静默吃掉,
**两道防盗提币的闸一直是关的**。

守卫 `test/loginAlert.test.ts` 会逐键比对「Config 类型里的键」与「PUT 的 zod」——
**漏声明它会红**,别把守卫改宽。

### 2.3 后台开关入口

`/admin/checkin` 配置页(`CheckinForm.tsx`)加这个开关。
**关闭时奖励档位仍然可编辑** —— 运营要能先配好再开(我定的,理由:配置入口长在它所属的对象上,
「关了就不让配」会逼人先开再配,中间那段时间玩家能签到)。

### 2.4 配置审计要认得它

`src/lib/configAudit.ts` 加一行,照隔壁:
```
grep -n "loyalty.referralEnabled" src/lib/configAudit.ts
```
→ `68:  'loyalty.referralEnabled': { label: '推广返佣开关', fmt: 'bool' },`

不加的话,运营改这个开关时审计流水上是一条读不懂的记录。

### 2.5 **服务端必须真的拒**(不能只藏界面)

`claimCheckin` 在关闭时要拒绝,并给出**运营看得懂的原因**。
只藏入口不拦接口的形态是:玩家直接打接口照样领钱,而后台显示「已关闭」。

### 2.6 藏入口 —— **四处,一处都不能漏**(PO 选「入口也一起藏起来」)

数同类数出来的,逐处取证过:

| # | 落点 | 取证 |
|---|---|---|
| ① | 个人中心菜单项 + 「今日可领」角标 | `src/components/aurora/MemberMenu.tsx:51` |
| ② | `/account` 待办列表里的「今日可签到」 | `src/app/(member)/account/page.tsx:58` |
| ③ | **首页/大厅的签到条** | `src/components/lobby/CheckinStrip.tsx` |
| ④ | `/checkin` 页面本身 | `src/app/(member)/checkin/page.tsx` |

> ①② 的数据源是同一个:`src/lib/memberBadges.ts:63` 的 `checkinAvailable`。
> 在那里关掉能同时盖住两处,**但守卫要按落点各钉一条,不许合并成「至少有一处藏了」** ——
> 合并的那一刻,守卫守的就从「每一处」变成了「还剩至少一处」(纪律 ②⁷)。
> ③ 有没有自己的数据源要**自己查**,别假设它跟着 badges 走。

### 2.7 页面兜底:入口藏了,**地址还在**

⚠️ **这一条是「藏入口」的必然连带项,不是我加的需求。**
租户后台配的 Banner `ctaHref` 与玩家的旧书签都可能指向 `/checkin` ——
玩家端的对外地址是**资产**。所以关闭时 `/checkin` 仍要能打开,显示「签到暂未开放」,
**不要 404、不要空白页、不要渲染一个点不动的签到面板**。

### 2.8 明确不做

- **不写任何清零代码。** PO 已定「就让它自然断签」——连签判定本来就是「昨天签过才算连」,
  关闭期间玩家签不了 → 断签 → 开回来自然从第 1 天。**多写一次全租户写库反而是新的风险。**
- **不动奖励档位、不动连签判定口径**(`checkinDays.ts` 一个字不碰)。
- **不碰 VIP / 返水 / 返佣的开关**。
- 不做「关闭期间补签」之类的扩展。

## 3. 交付物

| 交付物 | 路径 |
|---|---|
| 开关取值 | `src/lib/checkin.ts` 或同层配置文件(照 `referralConfig.ts` 的位置摆) |
| 类型 + zod | 租户 Config 类型 + `admin/tenant` PUT 的 zod |
| 后台开关 | `src/app/admin/checkin/CheckinForm.tsx` |
| 审计登记 | `src/lib/configAudit.ts` |
| 服务端闸 | `claimCheckin`(+ `/api/account/checkin`) |
| 四处入口 | `MemberMenu.tsx` · `(member)/account/page.tsx` · `lobby/CheckinStrip.tsx` · `(member)/checkin/page.tsx`(兜底态) |
| 守卫 | 四个落点**各一条** + 服务端拒绝 + zod 声明 |
| 文档 | `docs/knowledge-base-player.md`(玩家可见口径变了:签到可能「暂未开放」)· `docs/features.gen.py` 的 `ROWS` · `docs/CHANGELOG.md` |

> 文档那三份是跑血缘反查列的:**改了玩家侧规则/状态词** → 知识库(漏了的形态是 AI 客服
> 拿旧规则跟玩家说话,页面上看不出来);**新增/改已实现功能** → `features.gen.py` 的 `ROWS`
> (`features.xlsx` 由 prebuild 自动重生成,**别手改 xlsx**)。
> **开工前逐份 `git status` 查在途,在途的一份都不碰**,退回并在回报里写明。

## 4. 完成判据(逐条可判定)

- [ ] **默认开**:未配这个键的租户,签到行为与改动前**完全一致**(存量零回填)。
- [ ] **关了真的关**:关闭后 `claimCheckin` 拒绝,**直接打接口也拿不到钱**;拒绝原因运营看得懂。
- [ ] **zod 不吃键**:后台开关保存后刷新,状态还在(这条正是 2026-08-06 那个缺陷的形态)。
- [ ] **四处入口各验一次**:关闭后 ①菜单项 ②`/account` 待办 ③首页签到条 ④`/checkin` 页面,
      逐处确认。**守卫按落点各钉一条**,拆掉任一处 → 对应那条守卫红(**四次证伪各贴一次**)。
- [ ] **地址还活着**:关闭时直接访问 `/checkin` → 显示「暂未开放」,**不 404、不空白**。
- [ ] **不清零**:关闭再开启后,玩家的 `checkinStreak` 字段**没有被代码改过**
      (断签是判定的自然结果,不是写库写出来的)。**证伪:全仓 grep 不到任何给 streak 置 0 的新代码。**
- [ ] **审计**:改这个开关,审计流水里显示得出中文名与开/关。
- [ ] **隔离**:开关按租户取,不串租户。
- [ ] 🖥 **实机**:开关各拨一次,玩家端四处都看过;零 console 报错。
- [ ] 收尾:`npm run typecheck && npm test` 绿 + `npm run docs:check` 绿。
      ⚠️ **判退出码,别用 `head` 看输出**(npm banner 正好占满前 3 行)。

## 5. 文件触碰面

```
src/lib/checkin.ts(或新增配置取值处)· src/lib/configAudit.ts · src/lib/memberBadges.ts
租户 Config 类型 + admin/tenant PUT 的 zod
src/app/admin/checkin/CheckinForm.tsx
src/app/api/account/checkin/route.ts
src/components/aurora/MemberMenu.tsx · src/components/lobby/CheckinStrip.tsx
src/app/(member)/account/page.tsx · src/app/(member)/checkin/page.tsx
docs/knowledge-base-player.md · docs/features.gen.py · docs/CHANGELOG.md
```

⚠️ **开工前 `git status` 看这些文件有没有在别人手里** —— 这棵树上常有多个会话在写。
`src/app/(member)/account/page.tsx` 与 `MemberMenu` 附近刚被本战役改过、已提交,但别的会话仍可能在动。

## 6. 规矩摘要

1. **禁 `git add -A` / `git add .`**;只 add 自己动过的路径。不认识的路径一个都不碰。
2. **不动 schema**(开关住在 `Tenant.config` 的 jsonb 里,不是新列),不跑 `db push` / `prisma generate`。
3. **写 `Tenant.config` 只能经 `updateTenantConfig`**,且**读也要在锁内** ——
   锁外读子对象、改一格、再整包写回,会把同一顶层键里别人刚改的值打回旧值
   (`.claude/rules/money-and-ledger.md` 有这条)。
4. 验证与证伪**一律在独立 worktree**;主树里别人的在途文件一个都不许动,**含 `git stash`**。
5. **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一律不碰、退回并写明。
6. 报「推没推」前先 `git fetch`。**只提交,不推远端。**
7. 证伪:`cp` 备份与证伪修改**写在同一条命令里**,恢复那条命令里**不许出现 `git`**;
   每次各自备份、用完即弃;**构建与证伪串行**。

**敏感目录 rule**:`.claude/rules/frontend-aurora.md`(玩家端入口、按屏宽形态拆开钉)·
`.claude/rules/admin-design.md`(后台表单)· `.claude/rules/money-and-ledger.md`(签到是发钱路径)·
`.claude/rules/multi-tenant-isolation.md`

## 7. 验收方式

- **本单自验**:第 4 节逐条;四次证伪各贴一次(红在哪一行)。
- **实机**:开关各拨一次,玩家端四处都看过,文字证据即可(截图可选,这个环境产不出 PNG)。
