# src/games · 可证明公平与结算敏感区

> 编辑本目录时自动加载。游戏引擎的正确性直接关系到资金与平台公信力。

## 红线

- 可证明公平算法固定为 `HMAC-SHA256(serverSeed, clientSeed:nonce)`(见 `src/lib/provablyFair.ts`)。**绝不**更换哈希/随机方法,否则历史局无法复算、公示作废。
- 流程不可改:下注前公示 `sha256(serverSeed)` 承诺 → 轮换后揭示原始种子 → 任何人可公开复算。
- 结算必须原子:下注+判定+账本过账+种子推进在同一事务;余额变动走 `postJournal`(见 `.claude/rules/money-and-ledger.md`)。
- 纯函数(赔率/胜率/派彩)与服务层(账本/种子/事务)分离;纯函数要保持可单测。

## 已知陷阱

- 庄家优势(house edge)是**每款游戏自己的常量**(`defs/*.ts` 的 `edgeBps`,边际下沉后不再读租户配置);改它要连带复核返水率上限(返水不能超过边际,否则负毛利)。长程期望由单测守护。
- 新增自研游戏:复用通用引擎 + 双分录结算,别另起一套结算路径。
  例外:营销小游戏(`src/games/minigames/`)刻意另起薄引擎、写独立局表,为的是结构上不进打码 / 返水 / 返佣 / VIP / 活动;下注闸与通用引擎对齐由守卫钉住。见 PRD `2026-09-19-minigames-wheel-chohan` §3.1 与 ADR-53。
- 第三方(无缝钱包)游戏不走本目录引擎,走 `src/lib/providerGames.ts`;别混淆两条结算链路。
- **nonce 每轮换一次种子就从 0 重来**(`seed.ts` 的 `rotateSeed`),所以同一个玩家、同一款游戏的 nonce **会重复**。
  任何拿「玩家 + 游戏 + nonce」当唯一标识的东西(幂等键、唯一约束、按它反查一局)都会在轮换后撞车 —— 要带上
  `serverSeedHash`(同一颗种子下 nonce 才唯一)。2026-09-11 实撞:记账幂等键原来就是这么编的,轮换后回到玩过的
  游戏整局回滚 + HTTP 500,一分钱没动、零告警。已改键,`scripts/e2e-seed-rotate.ts` 钉住。

## 改完必做

`npm run typecheck && npm test`(provablyFair / 赔率结算 / 长程庄家优势)。
