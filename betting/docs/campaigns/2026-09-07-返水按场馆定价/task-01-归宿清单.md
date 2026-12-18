# T01 附件 · 存量守卫与夹具的归宿清单

> 战役:`plan.md`(任务台账 T01)· PRD:`docs/prd/2026-09-07-rebate-venue-split.md` §8
> 产出于 2026-09-07,由 T01 执行会话逐条重跑取证命令后写成。
>
> **为什么要这份清单**:PRD §8 要求「A 阶段开工前先列出每一条的归宿,**不许「先删了再说」**」。
> 五层继承链退役时,这些夹具与守卫会成批变红。红了之后有两条路 —— 改写口径,或者判定它已无对象、
> 退役掉。**当场决定与事后决定的差别很大**:事后是在一堆红里挑,容易把「该改写的」当成「该删的」
> 顺手删掉,而删掉的那条恰恰是唯一还在守着某个资金口径的东西。
>
> ⚠️ **本单只写清单,一条夹具/守卫都没改。** 改是后面各单的事(它们改计提,红的就是这些)。

---

## 0. 一句话结论

**16 个对象(6 个 E2E 夹具 + 6 个测试文件 + 4 项本单顺带查出来的),没有一条判定为「删除」。**
12 条改写、3 条随被验对象一起退役、1 条不在本战役范围内(见 §3 表末)。

---

## 1. 对象一:直接写 `config.gamePlane` 的 E2E 夹具(6 个)

取证(2026-09-07 重跑,与派单一致):

```
grep -n "gamePlane" scripts/e2e-cryptogame.ts scripts/e2e-lottery.ts scripts/e2e-promo-wiring.ts \
  scripts/e2e-rewards-concurrency.ts scripts/e2e-round-reversal.ts scripts/e2e-settle-batch.ts
```

⚠️ **四个用的是 `default` 层,而新模型里没有「默认行」**(PRD §3.2 明写不做)。
所以这四条**不能只改个键名**,必须换成「先建一行真的场馆行,再把费率挂上去」。

| # | 夹具 | 现在写的层 | 它在验什么 | 阶段 | 归宿 | 换成哪种场馆行 | 谁来改 |
|---|---|---|---|---|---|---|---|
| F1 | `scripts/e2e-cryptogame.ts:161` | `groups.cryptoindex` 10% 实时 | 三方(cryptogame)下注 → 按**一级分类**的费率实时计提 | **A** | **改写** | `vendor` 行:`vendorKey='cryptogame' + categoryKey='cryptoindex'`(与 T02 自动建的那一行同形,可直接复用自动行) | T03(计提改分桶那一单) |
| F2 | `scripts/e2e-lottery.ts:153` | `groups.lottery` 1% 实时 | 六合彩投注 → 彩票组实时计提 | **A** | **改写** | `vendor` 行:`vendorKey='inhouse' + categoryKey='lottery'`。⚠️ **同时是「六合彩归并」的第一条真链路验证**:`hk6:tema` / `hk6:zhengma` 必须落同一行(纯层已钉,这里验端到端) | T03 |
| F3 | `scripts/e2e-promo-wiring.ts:65` | **`default`** 10% 实时 | 营销接线:一笔注要能产出返水 | **A** | **改写** | 该夹具的注落在哪个一级,就建哪个一级的 `vendor` 行。**不要建一行「全都算」的行去顶替 default** —— 那就是把默认层用另一个名字建回来了 | T03 |
| F4 | `scripts/e2e-rewards-concurrency.ts:274` | **`default`** 0.5% 实时 | 并发下零超发 | **A** | **改写** | 同 F3。⚠️ 这条**换行时要保住并发形状**:改夹具时别顺手把并发降成串行,那是这个脚本唯一的价值 | T03 |
| F5 | `scripts/e2e-round-reversal.ts:28 / :32` | **`default`** ×2(realtime + daily) | 冲正/回滚后返水记欠 | **A** | **改写** | 同 F3,**两处各建一行**(一行实时结算、一行日结)—— 现在是同一个 default 配两种模式,新模型里结算模式按场馆行配(PRD §3.3) | T03 |
| F6 | `scripts/e2e-settle-batch.ts:66` | **`default`** 1% **日结** | 日结批按分组分桶 | **A** | **改写** | 同 F3。⚠️ 这条是**分桶键语义改变**的主验收点(`RebateSettlement.groupKey` 从「哪一层定的价」变成场馆 key),换夹具时要连断言一起改,不能只换配置 | T03 |

### 勘误:PRD §8 在这里点错了对象

PRD §8 写的是「E2E 夹具直接写 `config.gamePlane` 的 `e2e-cryptogame-settlement` / `e2e-refund-wagering` / `e2e-settle-batch`」。
实测**前两个各 0 处命中**:

```
grep -c gamePlane scripts/e2e-cryptogame-settlement.ts scripts/e2e-refund-wagering.ts
→ 两个都是 0
```

- `e2e-cryptogame-settlement`:验的是**平台↔游戏方的商业结算**(日单/月结/超窗回滚),与返水配置无关。**不在本战役范围内**,B/C 阶段也不动它。
- `e2e-refund-wagering`:验的是 **`BonusGrant.wageringGameScope` 快照的 v1 解析**。它不读 `config.gamePlane`,读的是**冻结在奖金上的快照**。**B 阶段(打码)相关,但归宿是「一行不改」** —— PRD §3.4 明写存量快照走旧解析器、不迁移,`e2e-refund-wagering` 保持绿正是那条的验收(PRD §4「存量快照」)。**别在 B 阶段顺手改它**,改了就等于把「旧快照仍按旧规则算」这条验收拆了。

PRD 已定稿冻结,不改;勘误记在 `plan.md` §11。

---

## 2. 对象二:PRD §8 点名的六个测试文件

取证(2026-09-07 重跑):

```
for f in test/vip.test.ts test/gameVendorLevel.test.ts test/categoryOverrides.test.ts \
         test/promoRules.test.ts test/vipStipendGate.test.ts test/playerRewardsPanel.test.ts; do
  printf "%-34s 行数:%-5s gamePlane命中:%s\n" "$f" "$(wc -l < $f)" "$(grep -c gamePlane $f)"; done
```

| # | 文件 | 命中 | 它到底在守什么(逐处看过,不是按文件名猜) | 阶段 | 归宿 | 谁来改 |
|---|---|---|---|---|---|---|
| T1 | `test/vip.test.ts` | 17 | **真正的五层继承链用例**:`gameXpBps` / `resolveRebate` / `gameWagerBps` / `effectiveKnob` 的四层回落(`game → vendor → group → default → 10000`) | 返水那部分 **A**;打码 **B**;经验 **C** | **分三批退役**(不是改写):被验对象 `gamePlane.ts` 本身按 PRD §0 分阶段退役,这些用例随它走。⚠️ **退一批要同时删该批的用例**,不能整文件一次删 —— 剩下两个旋钮还靠它守着 | A: T03/T04 · B: B 阶段单 · C: C 阶段单 |
| T2 | `test/gameVendorLevel.test.ts` | 10 | **厂商层**(2026-08-28 加的第四层)的解析与 zod 接线,含 `api/admin/tenant` 的 `d.gamePlane.vendors` 那条源码断言 | **A**(返水)+ **B**(打码) | **退役**:厂商层在新模型里不再是"一层",它变成 `vendor` 场馆行的成员规则 —— 被验的那条继承关系不复存在。⚠️ **退役前先把它守的那件事搬走**:「厂商键 = `vendorCode ?? provider`」这条口径仍然承重(纯层 `venueSpec.vendorKeyOf` 已接手,T01 已有单测),别连它一起没了 | T03(返水那半)+ B 阶段单 |
| T3 | `test/categoryOverrides.test.ts` | 3 | ⚠️ **不是配置,是 `gamePlaneKeys` 这个函数**:三处都在断言 `export async function gamePlaneKeys` 存在、以及它函数体里那条「二级只在挂着的一级下才计费」 | **A / B / C 全程**,`gamePlaneKeys` 退到最后 | **改写**:那条「二级只在挂着的一级下生效」的判据**必须活下来** —— T01 已把它搬进纯层 `venueSpec.subcatUsable` 并配了行为断言(「二级被挪到别的一级 → 不再命中该 subcat 行」)。⚠️ **这三条守卫在 `gamePlaneKeys` 真退役的那一单才改**,改的时候锚点换成 `venueSpec`,**不许直接删** —— 删了那条判据就只剩一处实现、零守卫 | `gamePlaneKeys` 退役那一单(C 阶段收口) |
| T4 | `test/promoRules.test.ts` | 2 | 营销规则 zod **拒绝**把逐游戏费率表塞进来,理由写着「`tenant.config.gamePlane` 是那份数据的唯一事实源」 | **A** | **改写(只改一句话)**:断言本身(「费率表不许进 promo 规则」)一个字不用动,要改的是**注释里那个指针** —— 事实源从 `config.gamePlane` 变成场馆表 + `rebate` 块。⚠️ 这正是「删一个机制要 grep 它在文案里的名字」那条:留着旧指针,下一个人会去 `config.gamePlane` 找一份已经不存在的数据 | T04(返水配置块那一单) |
| T5 | `test/vipStipendGate.test.ts` | 3 | ⚠️ **两处根本不是 gamePlane 用例**:`:223` 与 `:258` 用 `'  gamePlane: z'` 当 `regionFrom` 的**收尾锚点**去切 `vip: z` 那一段(切的是 VIP 块)。只有 `:582` 是真的(返水页提交体 `JSON.stringify({ gamePlane …`) | **A**(:582)· 锚点那两处 **A 或 B,取决于谁先删掉 `gamePlane: z`** | **改写**。两件事分开做:① `:582` 跟着返水页改;② **那两个锚点会在 `gamePlane: z` 从 `api/admin/tenant/route.ts` 消失的那一刻断掉** —— 好消息是它们走 `regionFrom`,锚点找不到会**直接断言失败并说清是哪个锚**(纪律 ②ᵃ 那条基建),不会静默变绿。删 zod 块的那一单顺手把锚点换成新的下一个块即可 | T04 / T09(谁先删 `gamePlane: z` 谁改) |
| T6 | `test/playerRewardsPanel.test.ts` | **0** | 派单已点出它零命中。逐处看过:它守的是**玩家 360 面板/返水块的形状** —— `rebateEmptyReason({totalCents, vipEnabled, rateRowCount})` 的三档空态、以及「面板不许自算费率」(禁用 `resolveRebate` / `rebateRateBps` 等符号) | **A** | **留在名单上,归宿是「改写」**。理由:它虽然不碰 `gamePlane`,但 `rateRowCount`(比例表有几行)在新模型里语义变了 —— 从「配了几档分组费率」变成「该玩家可见的场馆行有几行」,而**三层展示**(一级 → 场馆行 → 费率)会让"零行"多出一种新来源(游戏全都未归属)。⚠️ 那条「面板不许自算费率」的禁用符号名单**要跟着加新符号**(`venueOf` / `resolveVenueRate` 之类),否则新模型下面板可以自算而守卫不响 | T04(玩家端返水中心那一单) |

---

## 3. 本单顺带查出来的四项(不在 PRD §8 名单里,但同族)

写清单时按「数同类」扫了一遍,PRD §8 的名单**不全**。补四条:

| # | 对象 | 它守什么 | 阶段 | 归宿 | 谁来改 |
|---|---|---|---|---|---|
| X1 | `test/adminDesign.test.ts:407` | 断言 `gameCategories.ts` 里有 `LOTTERY_CODES.has(args.gameCode)`(彩票目录码也要按彩票判类,2026-07-31 那个「同一处修复的第三个遗漏点」) | 不动 | **一行不改**。T01 把 `LOTTERY_CODES` 搬进 `lotteryCodes.ts` 后 `gameCategories.ts` 仍从 `./games` 引、源码里那个字符串原样在,守卫已实测保持绿 | — |
| X2 | `src/lib/gamePlane.ts` 的 8 个导出(`gameXpBps` / `gameWagerBps` / `resolveRebate` / `rebateSource` / `effectiveKnob` / `REBATE_LAYERS` / `rebateRowKeys` + `RebateConfig` 类型) | 五层解析本体 | A / B / C 分批 | **分批退役**,最后整文件删。⚠️ **删的那一单必须同时进 `src/lib/retiredMechanisms.ts`**,并登记**中文别名**「五层继承」「默认层」—— 只登记标识符 = 只扫自己写的那一半,而运营文案里写的从来是中文那个词(PRD §4「改名与退役」已列,这里记的是**别忘了中文别名**这半) | C 阶段收口单 |
| X3 | `src/lib/reporting.ts` 的捕获归属名单 | 每张表必须显式登记「上报中心 / 排除」 | **A(已完成)** | **本单已办**:`RebateVenue` / `RebateVenueGame` 登记进 `CAPTURE_INCLUDED_TABLES`(理由见那里的注释:它们**就是**费率的分桶维度,自托管重建后少了它们每款游戏都变「未归属」→ 不返水、打码 0%,而那是 fail-closed、不会报错)。⚠️ **`gamePlane` 退役时不要顺手把它们排除掉** | — |
| X4 | `docs/knowledge-base-player.md`(AI 客服知识库源文) | 玩家可见的返水口径 | **A** | **改写**。PRD §3.6 已列(「不落任何场馆的游戏不返水」等逐条改)。这里补一条 §8 没写的:**它漂了的形态是 AI 拿旧规则跟玩家说话,页面上完全看不出来** —— 所以它必须跟返水口径**同批**改,不能排到收口 | T04 |

---

## 4. 需要 PO / 指挥官定的(T01 判断不了)

1. **F3 / F4 / F5 / F6 那四条 `default` 夹具换成哪个一级**:换行时要挑一个一级类别,而挑哪个会决定这些脚本以后"代表"哪条业务线。技术上任选皆可,**但它决定了这四个脚本将来还能不能当作某条链路的回归**。建议 T03 派单时一次性定死并写进派单。
2. **T2(`gameVendorLevel.test.ts`)退役的时机**:它同时守返水与打码两半,返水在 A、打码在 B。**要么 A 阶段只删返水那几条、B 阶段删剩下的**(两次动同一个文件),**要么整体推到 B**(A 阶段容忍它红一批)。T01 倾向前者(不留红),但「容忍多久的红」是排期决定。

---

## 5. 这份清单的维护规矩

- **每一条都要有阶段与去向,不许写「待定」**(PRD §8)。上面 §4 那两条是**给 PO 的问题**,不是清单里的待定项 —— 清单里 16 条的归宿全部已定。
- 后续各单**改完一条就在本文件划掉并注明提交**;清单本身不当状态追踪器,状态看 `plan.md` 台账。
- **新发现同族对象往 §3 追加**,别另开一份 —— 两份清单必漂,而漂了之后没人知道该看哪份。
