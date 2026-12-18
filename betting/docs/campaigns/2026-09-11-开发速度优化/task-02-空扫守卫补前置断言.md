# T02 · 空扫守卫补非空前置断言(7 个)

> 战役 `docs/campaigns/2026-09-11-开发速度优化/`(**plan 已由 PO 批准 2026-09-11**)。
> **阶段一 · 正确性单,不是速度单(D-144)。** 与 T01 / T04 触碰面零相交,可同时跑。
> ⚠️ **名单已于 2026-09-11 复核换过一轮**,见 §2 的作废说明 —— 别用诊断会话第一版那 8 个。

## 1. 背景(零上下文可读)

有一类守卫的形状是:遍历一批文件 → 逐条断言。但**没有任何一条断言说「这批文件不为空」**。

后果:扫描面一旦塌成 0(路径改了 · 中文路径没转义 · 正则写错 · 目录被挪走),
它**全绿,而且一声不响** —— 也就是它现在可能什么都没在测。

这正是本仓库记过的 L-38 形态(「中文路径让扫描面塌成 0 而测试全绿」)。
那一族当时装了判据,但**没有回头扫存量** —— 这一单补的就是那个缺口。

全仓真正做目录遍历(`repoFiles(` 或 `readdirSync(`)的测试共 **81 个**,其中 **7 个**对遍历结果没有非空断言。

## 2. 范围 + 明确不做

**名单(2026-09-11 复核版,7 个)**:

| 文件 | 遍历写法 |
|---|---|
| `test/adminQueryFilter.test.ts` | `repoFiles(` |
| `test/adminTable.test.ts` | `repoFiles(` |
| `test/betTriggerScope.test.ts` | `repoFiles(/^src\/.*\.(ts\|tsx)$/)` |
| `test/roundReversal.test.ts` | `repoFiles(/^src\/.*\.ts$/)` |
| `test/trackPaths.test.ts` | `repoFiles(` |
| `test/tronRate.test.ts` | `repoFiles(/^src\/.*\.ts$/)` |
| `test/withdrawEntry.test.ts` | `repoFiles(/^src\/.+\.(ts\|tsx)$/)` |

> ⚠️ **第一版名单作废(教训 L-89)**:诊断会话给的 8 个里有 4 个是假阳
> —— `adminShellHydration`(粗筛的 `glob` 撞上了 `globalThis`)、`lobbyFloors` 与
> `playerPageShell`(撞上了 `globals.css`)、`effectiveOverview`(它其实有非空断言)。
> 同时**漏了 3 个**:`adminQueryFilter` · `adminTable` · `trackPaths`。
> **本单名单也是正则判出来的,同样可能有假阳 / 假阴 —— 判据 2 就是为此设的,别跳过。**

**做**:给这 7 个(以判据 2 复核后的真实名单为准)补「扫描面非空」的前置断言。

**明确不做**:
- **不改它们原有的业务断言一个字** —— 只加前置断言,不动判据本身
- 不改扫描面的范围(不扩也不缩)
- 不碰 `src/` —— 若前置断言加上去**当场红了**(说明它真的在空扫),
  **停下来报 PO**,不要顺手改 `src/` 去凑绿。那属于另一张单
- 不给其余 74 个做遍历的测试加同类断言 —— 那归 T04 盘点后的后续派单
- 不改 `test/scanFiles.ts`(`repoFiles` 的实现本体)—— 动它会牵连全部 81 个

## 3. 交付物

1. 7 个(或复核后的真实数量)测试文件,各加一条非空前置断言
2. 回报里一张表:文件 · 扫描面是什么 · 加前置断言后是绿是红 · 红的那些的处置

## 4. 完成判据

1. **每条新断言两个方向都要断**:
   - ① **拿掉已知实例必红** —— 临时把扫描面的正则改成一个匹配不到任何东西的值,
     该守卫必须红,且报错要说得出「扫描面为空」
   - ② **恢复必绿**
   逐个留证(命令 + 输出片段),**不许只跑一个方向**
2. **先证明这份名单是对的**:§2 的名单是按「有 `repoFiles(`/`readdirSync(` 且正则判不出非空断言」筛的。
   **逐个读码复核**:确认这 7 个真的没有非空断言,同时在其余 74 个里抽查 10 个确认没有漏。
   **真实数量与 7 对不上,先解释这个数字差**,再往下做
3. 复核时顺手记:7 个里**当场就在空扫**的有几个(加了前置断言立刻红的)——
   这个数要单独报,它是「守卫治理有多少是假的」的直接证据
4. **不许用 `--force` 或改判据去让红的那条变绿**
5. `npm run typecheck` · `npm test` · `npm run docs:check` 三绿(判据 4 触发的红除外,那种如实报)

## 5. 文件触碰面

`test/adminQueryFilter.test.ts` · `test/adminTable.test.ts` · `test/betTriggerScope.test.ts` ·
`test/roundReversal.test.ts` · `test/trackPaths.test.ts` · `test/tronRate.test.ts` ·
`test/withdrawEntry.test.ts`。
**不碰 `src/` `docs/` `prisma/` `package.json` `tsconfig.json` `test/scanFiles.ts`,不碰名单外的任何测试。**

## 6. 规矩摘要

并行会话五条。**本单相关**:验证与证伪一律在独立 worktree 做
(`git worktree add --detach` + 软链 `node_modules` → 跑 → `remove --force` + `prune`),
主工作树里别人的在途文件一个都不许动,**含 `git stash`**。
T01 正在清 worktree —— 本单新建的临时 worktree 用完当场 `remove`,别留下新的残留。

## 7. 验收方式

PO 核(每条两个方向的证据齐 · 真实数量与 7 的差已解释 · 抽查了 10 个确认没漏 ·
空扫数量单独报 · 原有断言零改动)。
