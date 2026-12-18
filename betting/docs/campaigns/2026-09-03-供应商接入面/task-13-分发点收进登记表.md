# task-13 · 把真分发点收进供应商登记表

## 1. 背景

本战役是「游戏供应商接入面」——三家游戏供应商(Pragmatic Play / cryptogame / EliteHubz)
的凭据从环境变量搬进平台后台,并给每家一个连接开关。

**你这一单是 PO 2026-09-04 追加的要求**:「以后新增的游戏厂商也需要统一配置和维护」。
它的可执行含义**不是**「写一句话说要统一」,而是:
> **接第四家时,忘了配的地方要自己叫。**

项目里已经有一个**正确形状的先例,照抄它**——`test/providerCapabilities.test.ts:43`:
从源码 grep 出所有 `*_PROVIDER` 常量,再逐个查能力表,**漏登记就红**,不靠人记得。

反例也已实证(盘点 #15):`test/betLimits.test.ts` 标题写「三个下注入口」却只扫了两家,
第三家靠另一条守卫兜着 —— **第四家漏加时全绿**。

⚠️ **不要照字面理解「把 21 处都收了」。** 指挥官已于 2026-09-04 逐处核过,按用法分四类,
**只有【类A】要收**(见 PRD §3.7)。收错类别会造出一堆对另外两家永远空转的代码。

## 2. 范围 + 明确不做

**范围 —— 只收【类A · 真分发点】三处:**

| 落点 | 现状 | 改成 |
|---|---|---|
| `src/integrations/launch.ts:20-27` | `switch (game.provider)`,三个 `case` + `default` —— **全仓唯一的真分发** | 登记表:`provider → Aggregator` |
| `src/lib/providerGames.ts` | `ppCode` / `cgCode` / `ehCode` 三个前缀函数 —— 与 `PROVIDER_CAPS.codePrefix` 是**第二份**同样的知识 | 归并到 `codePrefix` 那一处 |
| 目录同步 | `syncCryptoGameCatalog` / `syncPragmaticCatalog`(EH 的在 `src/integrations/elitehubz/catalog.ts`)—— 三个函数三处调用 | 登记进同一张表,调用方按表遍历 |

**明确不做(逐条都有理由,不要"顺手统一"):**
- **不动 `cryptogameSettlement.ts` / `cryptogameRecon.ts` / `cryptogameOrders.ts` / `scripts/cg-*.ts`**
  —— 这三个文件里常量的用法**全是 `where: { provider: CRYPTOGAME_PROVIDER }` 这种数据过滤条件,
  不是分支**。商业结算 / 注单拉取 / 孤儿扣款自愈是 cryptogame **独有的能力**
  (盘点已确认「唯一按厂商过滤的是商业结算,cg 专用」)。泛化 = 给另外两家造永远空转的代码
- **不动各家 adapter 给自己的行打自己标签的地方** —— 那不是分支
- **不做后台自助新增供应商**(PRD 非目标,PO 2026-09-04 拍板挡回去)
- 不动本战役其它单的产出(开关判定 / 后台页 / 调度器 / 拨测 / 拒收记录点)

## 3. 交付物

改 `src/integrations/launch.ts` · `src/lib/providerGames.ts` ·
`src/integrations/elitehubz/catalog.ts`(调用侧)· `src/lib/providerCapabilities.ts`(扩登记表)+ 对应 `test/`。

**登记表长在哪**:扩 `src/lib/providerCapabilities.ts` 的 `PROVIDER_CAPS`,**不新建第二张表**。
⚠️ 那张表现在是**纯模块无 IO**,而 Aggregator 是带 `server-only` 的 —— **不许把 Aggregator
直接塞进纯表**(会让所有 import 它的测试文件整个中止,本项目已有 14 个文件栽在这上面)。
做法:纯表只登记**可序列化的元数据**(前缀 / 有没有目录同步 / 同步函数名);
Aggregator 的映射放在 `launch.ts` 旁边一个带 `server-only` 的小表里,
**由守卫钉住两张表键集相等**。

## 4. 完成判据(= 验收考纲)

- [ ] `launch.ts` 里**没有 `switch (game.provider)`**,也没有任何 `case PP_PROVIDER` 这类分支
- [ ] `ppCode` / `cgCode` / `ehCode` 的前缀**只有一处事实源**(`PROVIDER_CAPS.codePrefix`);
      `grep -rn "'pp:'\|'cg:'\|'eh:'" src/` 确认没有第二份字面量
- [ ] 目录同步函数已登记;调用方**按表遍历**,不是三行硬编码调用
- [ ] 纯表里**没有** `server-only` 的东西;`test/` 里 import 那张纯表的文件能跑起来
- [ ] 守卫:两张表(纯元数据表 / Aggregator 映射表)**键集相等**
- [ ] **证伪 ①**:加一个假的 `export const FOURTH_PROVIDER = 'fourth'` 到 `providerGames.ts`,
      **不做任何其它登记** → 测试必须红,且报错信息说得出**缺的是哪张表**。
      (这条是本单的核心交付,把命令与红的输出贴进回复)
- [ ] **证伪 ②**:把 `launch.ts` 的登记表里删掉一家 → 必须红
- [ ] **行为不变**:三家的启动、目录同步、前缀解析在改动前后**逐一实测一致**
      (这是收口重构,不是改行为 —— 照 `providerCapabilities.test.ts` 第一条
      「既有两家的能力与改动前逐字相同」那个做法,先钉住不变量再动手)
- [ ] `npm run typecheck && npm test` 绿

## 5. 文件触碰面

`src/integrations/launch.ts` · `src/lib/providerGames.ts` · `src/lib/providerCapabilities.ts` ·
`src/integrations/elitehubz/catalog.ts` · 对应 `test/`

⚠️ **与 task-04 撞 `src/lib/providerGames.ts`** —— 两单不可同时派。建议**排在 task-04 之后**
(task-04 改的是 `listProviderGames` 的玩家口径那一支,本单改的是前缀与同步函数,
但同一个文件同时改会互相覆盖)。
**与 task-03 撞 `elitehubz/catalog.ts` 的邻居** `elitehubz/client.ts` —— 不同文件,可并行,但注意别顺手改。

## 6. 规矩摘要

**并行会话**:提交只 `git add` 自己动过的路径,**禁 `git add -A` / `git add .`**;
**在途那条线(玩家端搜索/游戏厅)的七个文件一律不碰**:`src/app/globals.css` ·
`src/components/aurora/TopBar.tsx` · `src/components/games/HallBrowser.tsx` ·
`src/components/ui/icons.tsx` · `test/gameHall.test.ts` · `test/playerNav.test.ts` · `tsconfig.json`
(另 `.claude/rules/frontend-aurora.md` 也在途)。
报「推没推」前先 `git fetch`;**合 master / 推远端只等 PO 点头**。

**本单涉及的敏感目录 rule(动手前读)**
- `src/lib/CLAUDE.md`
- `.claude/rules/money-and-ledger.md` —— `codePrefix` 是**幂等锚的命名空间**,
  「登记后绝不许改」:换前缀 = 换幂等域,后果是重投双发或该发的被误判成已发
- `.claude/rules/change-discipline.md` —— 「②‴ 守卫要红,得有一条用例真的走到它」·
  「②⁷ 至少有一处 ≠ 每一处」

**证伪纪律**:备份用 `cp`,**恢复那条命令里不许出现 `git`**;每次证伪各 `cp` 一份新的,
用完即弃;**改后缀不算破坏锚点,要改前缀**;**构建与证伪串行**。

## 7. 验收方式

- **自验**:第 4 节逐条 + 两次证伪的命令与红的输出贴进回复
- **第三方验收**:战役收口的关卡验收会话,考纲就是第 4 节。
  **证伪 ① 会被重跑** —— 那是本单唯一真正的交付判据
- 本单**无须浏览器实机**(但三家启动的行为不变要实测,可用 E2E 或直接打启动地址)
