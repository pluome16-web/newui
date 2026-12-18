# 【已取消】T03 · 测试分层 `test:unit` / `test:guard` + 收尾判据改写

> ⚠️ **本单已取消(2026-09-11 · 裁决 D-150),不许执行。**
> 取消理由:PO 本机实测全量 `npm test` 83.86 秒绿、typecheck 25 秒冷、`docs:check` 0.5 秒 ——
> 一轮收尾判据约 110 秒,而非立项时写的 7–10 分钟。为把 110 秒压到 40 秒去维护两份测试清单
> 并改收尾判据,不值得。文件保留仅为留痕。
>
> 战役 `docs/campaigns/2026-09-11-开发速度优化/`(**plan 已由 PO 批准 2026-09-11**)。
> **阶段二 · 依赖 T01 先落地。** 与 T06 都碰 `CLAUDE.md` → **T03 先,T06 后,不许并行。**
> ⚠️ **改的是收尾判据这条规矩,PO 必须先批那一行的新写法**,批完才许动 `CLAUDE.md`。

## 1. 背景(零上下文可读)

现在的收尾判据是「`npm run typecheck && npm test` 绿 + `docs:check` 绿」。
全量单测 295 个文件,加 typecheck,一个任务要等三五轮。
(**耗时基线由 T01 在本机补测** —— 诊断会话给的 4.5 分钟已作废,见 plan §7 B 更正。)

但 295 个测试里只有 **43 个**真跑业务代码;**185 个**是混合(既 import `src/` 又扫文本)、
**65 个**是纯文本守卫。改动过程中真正能抓住「逻辑写错了」的,是那 43 个 + 资金/隔离那一族。

**这一单不减任何守卫,只改「什么时候跑」。** 全量仍然一条不少地在合入前跑。

## 2. 范围 + 明确不做

**做**:
1. `package.json` 加两条脚本:
   - `test:unit` = **显式白名单**(行为测试 + 资金/账本 + 隔离/权限族)
   - `test:guard` = **全量减白名单,动态算出来**,不许再写第二份清单
   - `npm test` **保持不变 = 全量**(直接 `test/*.test.ts`,不靠拼接两个清单)

   > ⚠️ **为什么 guard 必须动态算**:两份手抄清单就是本仓库的 H4 形态
   > (「同一份清单存在两份以上,而只有一份是源头」)—— 新增一个测试文件时,
   > 两边都不加它就**谁也不跑,而且不报错**。动态算法让新文件**默认落进 guard**(安全的那一边)。
2. 分层清单落成文件(`test/_layers.md`),写明每族的归属判据,**不靠记忆维护**
3. `CLAUDE.md` 的收尾判据那一行改成两档:
   - 改动中 = `typecheck` + `test:unit` + `docs:check` 绿
   - **合入前 = `npm test` 全量绿**(不许省)
4. **连带**:新增 npm 脚本 → 按 Doc Maintenance 表更新 `docs/handover-deployment.md`

**明确不做**:
- **不删、不跳过、不改任何测试的断言** —— 一条都不动
- 不给测试做独立 tsconfig(T01 已把 `test/` 移出主检查面,够了)
- 不动 `src/` · `prisma/`
- 不改 CI / Gitea Actions 的判据 —— CI 照旧跑全量,本单只改本机开发回路

## 3. 交付物

1. `package.json` 两条新脚本 + `test/_layers.md` 分层清单
2. `docs/handover-deployment.md` 已分类新脚本
3. `CLAUDE.md` 收尾判据两档写法(PO 批后)
4. 回报里一张表:全量 / unit / guard 三者的用例数与秒数

## 4. 完成判据

1. **分层不漏人,两个方向都要断**:
   - ① **一条不漏**:`test:unit` 的 `# tests` + `test:guard` 的 `# tests` **等于** `npm test` 的 `# tests`。
     附三个数字。对不上就是有文件两边都没进(或进了两次),**先解释这个数字差**再往下
   - ①b **新增文件默认落进 guard**:临时造一个 `test/_probe.test.ts` → 它必须出现在 `test:guard` 里、
     且等式仍成立;验完删掉
   - ② **抽掉必被发现**:随机把一个行为测试从 unit 名单里拿掉 → 判据 ① 的等式必须当场不成立
2. **`npm run test:unit` ≤ 60 秒**,附秒数(`/usr/bin/time -p` 取,退出码单独取不经管道)
3. **`npm test` 仍是全量且仍绿**,用例数与改前一致 —— 这是战役红线,少一条就不许合入
4. **连带不许漏**:`test/handover.test.ts` 钉住「每个 npm 脚本必须被分类」——
   漏更新 `docs/handover-deployment.md` 这单当场红。回报里写明新脚本被分到哪一类
5. **`CLAUDE.md` 改法先给 PO 看原文再改** —— 拿到「可以」才动;PO 没批就只交前四条,判据 3 照跑
6. `npm run typecheck` · `npm test` · `npm run docs:check` 三绿

## 5. 文件触碰面

`package.json` · `test/_layers.md`(新增)· `docs/handover-deployment.md` · `CLAUDE.md`(仅收尾判据那一行)。
**不碰 `src/` `prisma/` `tsconfig.json`,不改任何 `test/*.test.ts` 的断言。**

## 6. 规矩摘要

并行会话五条。**本单相关**:`npm test` 的用例数会被别的会话在途改动影响 ——
判据 1 与 3 的三个数字要在**同一次 `git status` 干净的时刻**取,取完立刻记下当时的 `HEAD`,
否则「对不上」查不出是自己造成的还是别人推的。

## 7. 验收方式

PO 核(三个用例数相等 · unit 秒数 · 全量用例数与改前一致 · handover 已分类 · CLAUDE.md 那一行已获批)。
