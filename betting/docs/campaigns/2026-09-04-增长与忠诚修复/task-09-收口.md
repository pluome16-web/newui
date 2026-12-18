# T09 · 战役收口:金额口径 + 文档回写 + 三处勘误(#12 + 文档)

> 战役:`docs/campaigns/2026-09-04-增长与忠诚修复/plan.md` · **本战役最后一张单**
> 前置:T08 必须先完成并提交(它是 14 条里的最后一条功能项)。

## 1. 背景(零上下文可读)

「增长与忠诚」板块 2026-09-04 盘点开出 14 条 + 1 处文档漂移。到本单为止,**13 条已落地**,
T08 在做第 14 条。本单负责把**剩下的那一条(#12 金额口径)**做掉,并把这一整轮该回写的文档
一次性写完 —— 包括几处**在修复过程中新查出来的、指着已删文件的路**。

文档漂移的形态是:**新人读了旧文档会被误导**。本仓库为此栽过 ——
文档教人去接一个已经删掉的文件,而没有任何东西会红。

## 2. 范围

### 2.1 #12 · 金额别再自己拼(**盘点记的是 4 处,现在只有 3 处**)

取证:
```
grep -nE "Number\([^)]*\)\s*/\s*100|/\s*100\)\.toFixed" src/lib/vipRewards.ts src/lib/referrals.ts src/lib/vipView.ts
```
→
```
src/lib/vipView.ts:15:  return (bps / 100).toFixed(2)...           ← ⚠️ 不许碰,见下
src/lib/referrals.ts:308:  ...(Number(minClaim) / 100).toFixed(2)  ← 要改
src/lib/referrals.ts:581:  reward: (m.rewardCents / 100).toFixed(2) ← 要改
src/lib/vipRewards.ts:112: (Number(args.amountCents) / 100).toFixed(2) ← 要改
```

盘点原记的第四处(`referrals.ts:633` 附近)**已经不在了** —— T06 重写返佣漏斗时那段代码整体消失。
**别去找它**,也别因为「说好四处」而硬凑一个。

> ⚠️ **`vipView.ts:15` 是个陷阱,长得一模一样但绝不能改**:它是
> `(bps / 100)` —— **基点转百分比**,不是分转美元。照「四处一起换」把它换成 `money.ts`
> 的金额函数,返水比例表上的百分比会当场全错,而 typecheck 与单测都不会红
> (两边都是数字进、字符串出)。**改之前逐处确认单位是「分」还是「基点」。**

三处一律改走 `src/lib/money.ts`。**注意选对函数** —— 喂小数串的和喂分的是两个,
喂错的形态是 `$820,530.00` 而不是报错。

### 2.2 文档漂移三处(**动手前逐份 `git status` 查在途**)

| 位置 | 现状(已取证) | 改成 |
|---|---|---|
| `docs/change-map.md:41` | 仍点名 **`PP pp/wallet.ts`**,而该文件在 `db811ce` 已删。取证:`grep -c "pp/wallet" docs/change-map.md` → `1` | 去掉这家,只留自研 / cryptogame / 六合彩三条链路 |
| `docs/flows.md:197` | 写着三方钱包「同样走事务后 best-effort 链(…`accrueRealtimeRebate`)」,**而同一件事 `change-map.md:41` 写的是「cryptogame 钱包不直调返水/返佣,靠 `promoSubscribers` 事件覆盖」** —— 两份文档互相打架 | 统一成订阅者口径。**这是本条真正要修的那一半**(PP 的文件名已被别的会话改掉了,别以为修完了) |
| `docs/flows.md:196` | 文件清单写 `src/lib/{provablyFair,bonus,vip,vipXp,referrals}.ts`,其中 **`vip.ts` 已不存在**(花括号缩略形式,直接 grep 路径扫不到)。取证:`ls src/lib/vip.ts` → No such file | 从花括号里删掉 `vip` |

**边界**:只改「直调 vs 订阅者」这一句和已删的文件名,**不碰 PP 退役的存废叙述**。

### 2.3 冻结件里两处指着已删的 draft(裁决 D-06)

`docs/inventory/audit-2026-09-04-增长与忠诚.md` 的第 15 行与第 163 行都写着
「修复走战役 `draft-2026-09-04-增长与忠诚修复`」—— **那个 draft 文件已按指挥官协议删除**
(内容已吸收进战役目录)。取证:`grep -n "draft-2026-09-04" docs/inventory/audit-2026-09-04-增长与忠诚.md` → 2 行。

改成指向 `docs/campaigns/2026-09-04-增长与忠诚修复/`。

> ⚠️ **只改这两条路径,一个结论都不许动。** 盘点冻结件的「冻结」冻的是结论,
> 不是一条指向已删文件的路。**尤其不要**把「14 条全部未修」改成「已修 13 条」——
> 那是盘点当天的事实,进度看 `plan.md`。

### 2.4 恒定量表勘误(`.claude/rules/change-discipline.md`)

「规模 = 极小」那一行的已知存量里写着「`vipRewards.ts` 两处一次性加载全租户用户、无分页」,
其中至少两项已经过期(`settleStipend` / `settleBirthday` 2026-08-25 改游标分批;
`referralFunnel` 2026-09-05 由 T06 下推)。

**别照抄本单这段话** —— **自己核一遍当前实情再写**,写的时候按该文件的勘误约定
(同一行带「勘误」二字,勘误说明与状态标记分行),否则会触发扫描守卫。
**那份 rule 是每个人都读的文件**,一句过期的话会让人不再去看这个维度。

### 2.5 两项进任务池(PO 2026-09-05 定)

写进 `docs/roadmap.md` 的任务池,各一行,**写清楚是什么、为什么现在不做**:

1. **返水比例表恒列 8 个一级分类**,未单配的继承默认档显示;而计提时落 `default` 桶、
   明细里叫「其他」—— **表里说 8 行,明细里只可能出现其中 2 行**。既有行为(2026-08 起),
   要不要改成「只列真配了费率的一级 + 其他」是产品决定。
2. **奖金页「打码范围」只认两层**(`/api/account/bonus` 的 `describeScope`):厂商与自建二级
   被忽略,游戏那一档显示裸游戏码 —— 与本轮 #10 同族、另一个页面。

### 2.6 CHANGELOG

按既有格式追加本轮条目(业务语言,说清楚**对运营/玩家意味着什么**)。
T02–T08 各自已经写过自己那段,本单补 #12 与文档这一批,并**核一遍前面几条都在**。

### 2.7 明确不做

- **不碰任何功能代码**(除 2.1 那三处金额格式化)。
- **不改盘点冻结件的任何结论**(只改两条失效路径)。
- **不碰 PP 退役的存废**。
- **不重报已在 roadmap 的项**:日结返水水位回补 · `gameCode` 为空的 BET 兜底 ·
  stripMode 散 3 处 · 领取记录轻查询。
- **不写跨会话台账** —— 见第 3 节最后一行,那份文件在仓库外,归 PO。

## 3. 交付物

| 交付物 | 路径 |
|---|---|
| 金额口径 | `src/lib/referrals.ts`(2 处)· `src/lib/vipRewards.ts`(1 处) |
| 文档漂移 | `docs/change-map.md` · `docs/flows.md` |
| 冻结件路径 | `docs/inventory/audit-2026-09-04-增长与忠诚.md`(**只改 2 行路径**) |
| 恒定量表勘误 | `.claude/rules/change-discipline.md` |
| 任务池 | `docs/roadmap.md`(2 行) |
| 迭代历史 | `docs/CHANGELOG.md` |
| **跨会话台账的文本(不落盘,交 PO)** | 把要追加的内容写进完成回报:新缺陷类 **C-28**(冲正只撤了一部分下游)· **C-29**(缺席的事实不产生证据)· 新根因类 **R-06**(兄弟路径的纪律不传染)· **R-07**(缺席的事实不产生证据,根因面),以及模块 #14「增长与忠诚」从 ⬜ 未盘改为已盘。**那份文件在 `~/Documents/AI/betting-saas-audit/`,仓库外,由 PO 或主线会话写入** |

## 4. 完成判据

- [ ] **#12**:三处改完走 `money.ts`;**`vipView.ts:15` 一个字没动**(它是基点转百分比)。
- [ ] **#12 反向验**:返水比例表的百分比显示与改动前一致(证明没误伤那处陷阱)。
- [ ] **文档三处**:`grep -c "pp/wallet" docs/change-map.md` → `0`;`flows.md` 里
      「三方直调 `accrueRealtimeRebate`」那句已改成订阅者口径;`src/lib/{...}` 里没有 `vip` 了。
- [ ] **两份文档不再互相打架**:`change-map.md` 与 `flows.md` 对「三方是直调还是订阅者」说法一致。
- [ ] **冻结件**:`grep -c "draft-2026-09-04" docs/inventory/audit-2026-09-04-增长与忠诚.md` → `0`;
      **结论一个字没动**(`git diff` 只有那两行路径)。
- [ ] **勘误**:按当前实情写,且遵守该文件的勘误约定;`npm test` 里扫描类守卫不因它变红。
- [ ] **任务池**:roadmap 两行都在,各说清楚是什么、为什么现在不做。
- [ ] **台账文本**:四条新类别 + 模块状态的待写内容,已完整写进完成回报交给 PO。
- [ ] 收尾:`npm run typecheck && npm test` 绿 + `npm run docs:check` 绿。
      ⚠️ **判退出码,别用 `head` 看输出**(npm banner 正好占满前 3 行)。

## 5. 文件触碰面

```
src/lib/referrals.ts        (仅 2 处金额格式化)
src/lib/vipRewards.ts       (仅 1 处金额格式化)
docs/change-map.md
docs/flows.md
docs/inventory/audit-2026-09-04-增长与忠诚.md   (仅 2 行路径)
.claude/rules/change-discipline.md
docs/roadmap.md
docs/CHANGELOG.md
```

⚠️ **这几份文档都是高频写入面** —— 第三个会话与别的战役都在写。
**逐份 `git status` 查在途,在途的一份都不碰**,把它退回并在回报里写明,不要硬改。

## 6. 规矩摘要

1. **禁 `git add -A` / `git add .`**;只 add 自己动过的路径。不认识的路径一个都不碰。
2. **不动 schema**,不跑 `db push` / `prisma generate`。
3. 验证与证伪**一律在独立 worktree**;主树里别人的在途文件一个都不许动,**含 `git stash`**。
4. 报「推没推」前先 `git fetch`。**本单不推远端。**
5. **`docs:sync` 只在自己新增了 lib/路由文件时跑** —— 别人在途的新文件会被写进文档,
   而那行改动会跟着谁先提交 `docs/modules.md` 走,归属全乱。
6. 证伪:`cp` 备份与证伪修改**写在同一条命令里**,恢复那条命令里**不许出现 `git`**。

**敏感目录 rule**:`.claude/rules/money-and-ledger.md`(金额口径)· `.claude/rules/change-discipline.md`(本单要改它)

## 7. 验收方式

- **本单自验**:第 4 节逐条。
- **指挥官核实**:冻结件的 `git diff` 必须只有两行路径(结论零改动)—— 这条我会亲自查。
- 本单完成后**战役收口**,由指挥官出收口报告(含复盘:教训台账逐条核对归宿是否兑现)。
