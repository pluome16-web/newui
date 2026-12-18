# T05 · CHANGELOG 分月分片(物证出库已取消)

> 战役 `docs/campaigns/2026-09-11-开发速度优化/`(**plan 已由 PO 批准 2026-09-11**)。
> **阶段三。** 与 T06 触碰面零相交(T06 改版后不再碰 `test/`)。
> ⚠️ **原方案里的「大体积测试日志出库」已取消**,理由见 §2 —— 别照第一版执行。

## 1. 背景(零上下文可读)

`docs/CHANGELOG.md` 已经 1.9 MB / 21018 行,而规矩要求**每次迭代都往里追加一条**。
代价不在磁盘,在**扫描面**:每次 grep / 读文件都要穿过它。

> ⚠️ **先说清收益边界**:从 HEAD 移走内容**不会**缩小 `.git`(82 MB pack)—— 历史里仍在。
> 缩的是工作树扫描面与单次读取成本。**本单不做历史重写**
> (并行会话常年有线在半途,重写历史的代价远大于收益)。

## 2. 范围 + 明确不做

**做**:
1. ⚠️ **方案已改(2026-09-11 · 裁决 D-152),原「按月拆」作废**:
   **改为按体积滚动切片** —— 顺序切,**每片到约 250 KiB 就开新片**,文件名带起止日期
   (如 `docs/changelog/2026-07-03--07-19.md`);顶层 `CHANGELOG.md` **只留索引**,不留「最近一个月」。
   > **为什么改**:T07 的体积棘轮已合入 master,`docs/` 下新增超 300 KiB 的文件会被全量测试拦下。
   > 而按月拆出来的每一片**都超标**(指挥官实测:7 月 619.0 KiB · 8 月 663.2 KiB · 9 月才 11 天已 584.9 KiB),
   > 且**不能进白名单**(棘轮只许减不许增)。顶层留「索引 + 最近一个月」同样超标,
   > 所以原方案里「分片后 CHANGELOG 那条白名单自然掉出」根本不会发生。
   > 否决的另两条:**给 `docs/changelog/` 整个目录开豁免** = 目录级白名单,而 CHANGELOG 每天还在长约 54 KiB;
   > **把阈值提到 700 KiB** = 最小的物证 484 KiB,守卫等于失效。
2. 同步改 `scripts/changelog-completeness.mjs` 与**真的按路径读它**的那两个测试,
   让它们认新结构 —— **改完必须证明它们没有变成空扫**(判据 1)

**明确不做 —— 以下两项是复核后砍掉的,不许自行恢复**:
- ❌ **不动 `docs/` 下既有的 **10 份**大体积测试日志物证(484 KB – 989 KB)。**
  复核发现 `docs/reviews/` 下多份**已冻结**的报告(`REVIEW-*` / `INPUT-*` / `FREEZE-*`)
  和 9 处 markdown **按路径引用着**这些日志。定稿即冻结,挪走 = 打断冻结报告的引用链,
  而冻结件是验收条款的取处。**要治它,只能定「往后新的物证怎么留」的规矩,那是另一张单的事。**
- ❌ **不做 git 历史重写**(不 `filter-repo`、不 `bfg`)
- 不改 `docs/CHANGELOG.md` 的写法约定(每次迭代追加一条这条规矩不动)
- 不碰 `src/` · `prisma/` · `CLAUDE.md`

## 3. 交付物

1. `docs/changelog/YYYY-MM.md` 若干 + 改写后的顶层索引
2. 改后的 `scripts/changelog-completeness.mjs` + 两个真读它的测试
3. 回报里:分片前后总行数 · `docs/` 体积改前改后

## 4. 完成判据

1. **改完的守卫两个方向都要断**(本单重点 —— 分片最危险的失败形态是把守卫变成空扫,
   比红更坏,因为它不出声):
   - ① **故意漏写一条 CHANGELOG** → `npm run check:changelog` 必红
   - ② 正常状态 → 绿
   `test/retiredMechanisms.test.ts` 与 `test/tenantLaunch.test.ts` 同样各做一遍两个方向
2. **搬运无损**:分片后所有 `docs/changelog/*.md` 总行数 + 顶层索引 = **开工当场实测的行数**
   (21018 是 2026-09-11 早上的数,期间各会话一直在追加,**不许照抄**;开工第一件事是当场重数并记下 `HEAD`)。
   **对不上先解释这个数字差**,不许四舍五入
2b. **每一片都必须 ≤ 300 KiB**(T07 棘轮的硬线)。目标 250 KiB 是留 20% 余量给以后的追加 ——
   切完逐片列体积,最大的那片超过 280 KiB 就把切片再调小,不许压着线交
3. **先证明「只有 2 个测试真读它」是对的**:`grep -l CHANGELOG test/*.test.ts` 能匹到 10 个,
   但其中 8 个只是注释里提到。**逐个确认哪些真的按路径读**,与 2 对不上先解释
4. `docs/` 体积改前 / 改后对照(`du -sh docs`)
5. **删掉 T07 白名单里 `docs/CHANGELOG.md` 那一行** —— 分片后它会掉到 300 KiB 以下,
   而 T07 的「自清洁」判据会红着提醒删。**这一行必须在同一批里删掉**,否则收尾判据不会绿
6. `npm run typecheck` · `npm test` · `npm run docs:check` 三绿

## 5. 文件触碰面

`docs/CHANGELOG.md` · `docs/changelog/`(新增)· `scripts/changelog-completeness.mjs` ·
`test/retiredMechanisms.test.ts` · `test/tenantLaunch.test.ts` ·
**`test/docsEvidenceSize.test.ts`**(只删白名单里 CHANGELOG 那一行,不动守卫逻辑)。
**不碰 `src/` `prisma/` `CLAUDE.md` `package.json` `docs/reviews/` `docs/campaigns/` `docs/archive/`。**

## 6. 规矩摘要

并行会话五条。**本单相关**:`test/retiredMechanisms.test.ts` 同时读 CHANGELOG 和
`.claude/rules/change-discipline.md` —— 本单只改它读 CHANGELOG 那一半,rules 那一半别动。

## 7. 验收方式

PO 核(两个方向的证据齐 · 总行数守恒 · 「2 个真读者」已复核 · 既有物证零改动)。
