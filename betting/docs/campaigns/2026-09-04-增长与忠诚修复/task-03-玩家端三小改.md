# T03 · 玩家端三小改:关了 VIP 也能领走已挣到的返水(#4 + #11 + #9)

> 战役:`docs/campaigns/2026-09-04-增长与忠诚修复/plan.md` · 路:乙(与甲路 T02 并行,文件无交集)
> 依据 PRD:`docs/prd/2026-09-04-growth-audit-fixes.md` §3.3(**2026-09-04 已定稿冻结**)

## 1. 背景(零上下文可读)

三件事,都在玩家看得见的那一面:

1. **#4 —— 租户后台一关 VIP 开关,玩家已经计提但还没领的返水当场既看不见也领不了。**
   那笔钱是玩家打码挣到的。而**同一个模块里的返佣开关是相反语义**,源码注释写得明明白白:
   ```
   sed -n '103,107p' src/lib/referralConfig.ts
   ```
   → ```
   // 关掉只停**新的计提**,不动已经算出来的待结算佣金 ——
   // 那笔钱是推广人已经挣到的,开关是运营策略,不是没收工具。
   ```
   返水这一半没人写下来,于是写成了「关掉 = 没收」。**本单把返水对齐到返佣这个口径。**

2. **#11 —— 门槛配成 0 时,可领 $0 的玩家会看到一个可点的「领取到余额」按钮,点了报错。**

3. **#9 —— 签到页的返回箭头在任何屏宽都不显示**,而移动端没有左菜单,那一页**回不去**;
   同时该页在移动端没有 h1(读屏软件播报不出这是哪一页)。

## 2. 范围

### 2.1 #4 · 返水开关语义对齐返佣

**当前实况**,取证:
```
grep -n "vipEnabled\|canClaim\|enabled" src/app/api/vip/rebate/claim/route.ts
```
→ ```
22:    if (!vipEnabled(tenant)) return jsonOk({ enabled: false });
28:      enabled: true,
33:      canClaim: ov.claimableCents >= ov.minClaimCents,
44:    if (!vipEnabled(tenant)) return jsonError('VIP 未开放', 400);
```

**改成**:
- **GET**:VIP 关闭时**不再**直接返 `enabled: false`,改为返回真实的三数字(累计 / 可领取 / 已领取)
  与 `canClaim`,并带一个 `accrualStopped: true` 标记;
- **POST**:VIP 关闭时**不再** 400,允许领取存量;
- **计提侧一个字都不许改** —— `accrueRealtimeRebate` / `settleDailyRebate` 仍然在 VIP 关闭时不计提。
  这一条与返佣完全一致(取证见上,`referrals.ts:141` 的闸也只在计提侧)。

**玩家页文案**,当前实况取证:
```
grep -n "暂未开放\|view.enabled\|canClaim" "src/app/(member)/rebate/RebateCenter.tsx"
```
→ ```
46:  if (!view.enabled) return <Shell>...<p ...>返水暂未开放。</p></Shell>;
87:          <button className="au-btn" disabled={busy || !claim.canClaim} onClick={doClaim}>
90:          {!claim.canClaim && (
```
- **停止计提但仍有可领取** → 显示「返水已停止计提,你还有 $X 可领取」,**领取按钮照常可用**;
- **停止计提且可领取为 0** → 维持现有「返水暂未开放」。

⚠️ **那个 `$X` 必须走 `money.formatUsdCents`,不许自己拼 `$`。**
玩家端的美元金额只有一个口径(2026-08-30 用户实机报过「一会有 `$` 一会没有」,
查下来同一个余额全站有五种写法)。守卫 `test/usdDisplayGuard.test.ts` 扫这个。

### 2.2 #11 · 可领 $0 时按钮不许可点

同上取证的 `route.ts:33`:`canClaim: ov.claimableCents >= ov.minClaimCents`。
门槛配成 0 时 `0 >= 0` 为真 → 按钮亮着 → 点了报错。

改成**同时要求可领取 > 0**。判定放在服务端(`canClaim` 那一处),**不要只在前端 `disabled` 上加条件** ——
只在前端拦等于没拦。

### 2.3 #9 · 签到页页头去掉屏宽条件

**当前实况**,取证:
```
sed -n '14,18p' "src/app/(member)/checkin/page.tsx"
```
→ ```
    <div className="space-y-4">
      <div className="hidden lg:block">
        <MemberHeader title="每日签到" subtitle="连续签到,奖励逐日递增" />
      </div>
```
**对照**——个人中心其余 8 个页面都是无条件渲染,取证:
```
grep -n "MemberHeader" "src/app/(member)/rebate/page.tsx"
```
→ `15:        <MemberHeader title="返水中心" subtitle="打码自动计提返水,满门槛一键领取到可用余额。" />`

**改法**:去掉那层 `<div className="hidden lg:block">` 包裹,`MemberHeader` 直接渲染。

为什么这一条会漏这么久:`MemberBackButton` 自身带 `lg:hidden`(只在窄屏显示),
外面再套一层 `hidden lg:block`(只在宽屏显示)—— **两个条件互斥,返回箭头在任何屏宽都不出现**,
而桌面有左菜单,肉眼完全看不出来。

### 2.4 明确不做

- **不碰计提侧任何代码** —— `rebateAccrual.ts` / `vipRewards.ts` 是甲路 T02/T05 的文件,动了就撞车。
- **不改返水的展示口径与命名**(#3 / #10)—— 那是本路下一张单 T04(`vipView.ts` / `api/vip/rewards`)。
- **不动 `rebateClaim.ts` 的领取事务与 advisory lock 结构** —— 本单只改「什么时候允许领」,不改「怎么领」。
- **不做返水的反滥用闸**。
- 个人中心其余页面一律不碰(只改 `checkin/page.tsx` 一个文件)。

## 3. 交付物(必须落成文件)

| 交付物 | 路径 |
|---|---|
| 接口两处判定 + `accrualStopped` 标记 | `src/app/api/vip/rebate/claim/route.ts` |
| 玩家返水页文案与按钮 | `src/app/(member)/rebate/RebateCenter.tsx` |
| 签到页页头 | `src/app/(member)/checkin/page.tsx` |
| 守卫 | 三条各钉一条(见第 4 节),落在 `test/memberCenter.test.ts` 或新文件 |
| **实机截图** | 关闭 VIP 且有可领取 / 关闭且可领取为 0 / 签到页移动端(≤1023px)三张 |
| AI 客服知识库口径 | `docs/knowledge-base-player.md` ⚠️ **见第 6 节第 5 条,可能要退回 T09** |

## 4. 完成判据(逐条可判定)

- [ ] **#4 功能**:关闭 VIP 后玩家**仍能看到**三数字、**仍能领取**存量返水;
      领取后账本一条 `rebate_claim`、借贷相抵;**关闭期间新下注不再计提**(三件事都要验)。
- [ ] **#4 口径一致**:返水开关的行为与 `referralEnabled` 逐条对齐 —— 只停新计提,已挣到的不动。
- [ ] **#11**:门槛 = 0 且可领取 = 0 时,按钮**不可点**;可领取 > 0 时可点。
      **判定在服务端** —— 把前端的 `disabled` 条件删掉,接口仍必须返回 `canClaim: false`。
- [ ] 🖥 **#9 实机(必须开浏览器)**:窄屏(≤1023px)进 `/checkin` —— 返回箭头**看得见、点得回去**;
      该页有且只有一个 h1。桌面维持原样。
- [ ] 🖥 **#4 实机(必须开浏览器)**:关闭 VIP 开关后打开玩家返水页,看到的是
      「已停止计提 + 还有 $X 可领取」,**不是**「返水暂未开放」。
- [ ] **金额口径**:新加的 `$X` 走 `money.formatUsdCents`;`test/usdDisplayGuard.test.ts` 通过。
- [ ] **守卫按落点各钉一条,不许合并成 `some`** —— 三处是三个会各自出错的单位,
      合并成一条全文件正则后,删掉其中一处照样绿(纪律 ②⁷)。
- [ ] **证伪**:三条守卫各拆一次,贴出红在哪一行。
- [ ] 收尾:`npm run typecheck && npm test` 绿 + `npm run docs:check` 绿。
      ⚠️ **判退出码,别用 `head` 看输出**(npm banner 正好占满前 3 行,`head -3` 恒定看不到错误)。

## 5. 文件触碰面(指挥官据此排他)

```
src/app/api/vip/rebate/claim/route.ts
src/app/(member)/rebate/RebateCenter.tsx
src/app/(member)/checkin/page.tsx
test/memberCenter.test.ts(或新守卫文件)
docs/knowledge-base-player.md   ⚠️ 条件性,见第 6 节
```

**甲路 T02 同时在跑**,它的触碰面是 `prisma/schema.prisma`、`src/lib/{roundReversal,rebateAccrual,vipRewards,lottery,cryptogameRecon}.ts`、
`src/integrations/cryptogame/wallet.ts`、`test/referralReversal.test.ts` —— 与本单无交集。**不要顺手改甲路的文件。**

## 6. 规矩摘要

**并行会话(当前工作树里有多个会话在写,已实测):**
1. 提交只 `git add` 自己动过的路径;**禁 `git add -A` / `git add .`**。不认识的路径一个都不碰。
2. **本单不动 schema**,不许跑 `db push` / `prisma generate`(甲路 T02 正要动 schema,两边一起跑会互相打架)。
3. 验证与证伪**一律在独立 worktree 做**;主工作树里别人的在途文件一个都不许动,**含 `git stash`**。
4. 报「推没推」前先 `git fetch`。
5. ⚠️ **`docs/knowledge-base-player.md` 开工时是别的会话的未提交文件**(2026-09-04 指挥官实测:
   `git status --porcelain` → ` M docs/knowledge-base-player.md`)。
   **开工前重查一次**:仍在途 → **一个字都不许碰**,把这条交付物**退回收口单 T09** 并在回报里写明;
   已提交且工作区干净 → 本单顺手改。**凡本单要写的 `docs/*.md` 一律照此判。**

**实机验收(本单有三条界面判据,PO 已定「执行会话自验」):**
- 按 `docs/operations.md`「后台页面的实机验收」另起 `betting_test` 实例 + 程序化会话(**不用密码**);
- ⚠️ **绝不对 `betting`(生产库)做写操作**;
- 截图进交付物。**渲染层缺陷 typecheck 与单测全绿也抓不到** —— 这一维没有机械载体,只有实机。

**证伪纪律:**
- 改文件做证伪前,**`cp` 备份与证伪修改写在同一条命令里**;恢复那条命令里**不许出现 `git`**。
- **每次证伪各自 `cp` 一份新的,用完即弃,不跨证伪复用**。
- **构建与证伪串行**,不共享同一段时间(陈旧产物会冒充本次证据 —— 2026-09-03 实撞过,
  症状与代码写错一模一样)。

**敏感目录 rule(动手前读):**
- `.claude/rules/frontend-aurora.md`(玩家端设计系统,本单核心)
- `.claude/rules/money-and-ledger.md`(#4 碰领取)· `.claude/rules/change-discipline.md`

## 7. 验收方式

- **本单自验**:第 4 节逐条;两条 🖥 判据必须有截图。
- **关卡验收**:本单属乙路,不进甲路那次资金关卡;**由指挥官在收口轮核实交付物与判据**。
  若 PO 要求并入关卡验收会话,考纲直接用本单第 4 节。
