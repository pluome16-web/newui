# TD1 · 把 `docs/flows.md` 拆小:超过 300 KiB 的文档体积守卫红了(T1 档:只改文档,无产品行为变化)

> 战役「风控与审计整改」批 3 / 批 5 合并收尾(指挥官发现,台账 D-374)。派单模式:自动(D-373)。档位 **T1**(D-372:只改文档,不改产品行为;CLAUDE.md 的 A 档,文档搬运)。模型 Sonnet 5。
> **来源**:批 3 / 批 5 的四张单(T53 冷静期 · T52 拆单 · T51 黑名单 · T36 操作员账号安全)每张都往 `docs/flows.md` 加了流程说明,合并 T36 后它涨到 **305 KiB(312210 字节)**,`test/docsEvidenceSize.test.ts` 的「docs/ 下不许出现超过 300 KiB 的文件」红了。守卫原文要求:**拆它,不许加进白名单**。

## 1. 要做的一件事

把 `docs/flows.md` 里**一整节**原样搬进一个新文件,让 `flows.md` 降到 **≤ 285 KiB**(留 15 KiB 余量,别刚好压线)。**推荐搬《六合彩(投注池 + 手动开奖 + 多人审核 + 自动结算)》那一节(约 32 KiB,`## 六合彩(投注池…` 起到下一个 `## ` 之前)**:它体量大、边界清楚、与提现 / 认证 / 风控这批改动无关。若你核完引用后发现搬它牵连太大,可以改搬别的整节(如「充值奖金触发(promoExecutor,L3 规则引擎)」约 22 KiB),回报里写「我选了 X,因为 Y」。

具体:
1. 新建 `docs/flows-lottery.md`(或按所搬那节起的名字 `docs/flows-<主题>.md`):文件头一句说明「本文是 `docs/flows.md` 的分册,原在其中『XXX』一节,2026-09-21 因文档体积守卫拆出」;正文**逐字搬,一个字不改**(含节内小标题、表格、勘误行)。
2. `docs/flows.md` 里原位置只留**一段指针**:节标题保留(便于原有锚点与目录),下面一两句话 + 指向新文件的链接。
3. **数同类(引用要跟着改)**:`grep -rn "flows.md" docs CLAUDE.md .claude src scripts test --include='*'` 与 `grep -rn "六合彩(投注池"`(按所搬节的标题)取所有引用:
   - `docs/modules.md` 里 `flows.md#…` 的锚点、`docs/change-map.md`、`docs/product-architecture.md`、`docs/handover-deployment.md` 等**指到被搬那一节内部**的链接 → 改指新文件;指到别的节的不动。
   - **`CLAUDE.md` 与 `.claude/rules/*.md` 是规则文本,不要改**(改规矩本身要 PO 过目);若它们里有指到被搬那一节的具体锚点,**不改、在回报第 ③ 段列出**,由指挥官交 PO。只写「`docs/flows.md`」整体指向的不用管。
   - `src/` 与 `scripts/` 里注释指向 `flows.md` 的(如 `src/lib/gamePlane.ts` · `src/integrations/elitehubz/wallet.ts`):只看它们指的是不是被搬的那一节,是就改注释里的路径(**这是注释改动,不改逻辑**),不是不动。
   - `test/` 里有没有守卫**读取 `docs/flows.md` 的内容当断言依据**(`grep -rn "flows" test --include='*.ts'`;守卫可能钉着「flows.md 里必须提到某某」)—— 搬走后守卫红了:按纪律 ②ᵈ **先判红得对不对**:若守卫的意图是「这条流程在文档里有说明」,把它的读取范围**扩到 `flows-*.md` 分册**(并在守卫注释里写明原判定为什么是错的:只认单文件会在拆分后失效);**不许改判定让它绿、不许加豁免、不许改被扫内容的措辞**。
4. `npm run docs:sync` 若有 AUTO 块变化一并提交(别手写计数)。

## 2. 明确不做

- **不改任何产品代码 / 测试逻辑**(除上面第 3 条「守卫读取范围扩到分册」这一种情形);不改 `CLAUDE.md` / `.claude/rules/`;不写 CHANGELOG;不碰 `prisma/`;**不许把 `docs/flows.md` 加进 `docsEvidenceSize` 的白名单**。
- 不做内容整理 / 措辞润色 / 合并重复段(逐字搬)。

## 3. 交付物与取证

- `docs/flows-<主题>.md`(新)· `docs/flows.md`(原节换成指针)· 引用改动的文件 · `docs/campaigns/2026-09-18-风控与审计整改/verify/td1/README.md`(搬了哪一节、前后字节数、引用清单与取数命令)

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 新增 / 改业务流程 → `docs/flows.md` | ✅ 这张单本身就是搬 `flows.md` 的一节到分册 | 逐字搬,不改内容 |
| 新增模块 → `docs/modules.md` | ✅ 只改指到被搬那一节内部的 `flows.md#…` 链接;AUTO 块由 `npm run docs:sync` 处理 | |
| 状态 / 功能清单 / schema / 命令 / 部署 | ❌ | 无产品变化 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证

```
$ wc -c docs/flows.md                                   ← 改前 312210
$ grep -n "^## " docs/flows.md | head -80                ← 节清单
$ grep -rn "flows" test --include='*.ts' | head -20       ← 读 flows.md 的守卫
```

## 4. 完成判据

### 先证明测量工具是对的
- 开工先跑基线 `npm test`,记 `# tests` / `# fail`:**预期基线恰有 1 条红,就是 `docs/ 下不许出现白名单以外、超过 300 KiB 的文件`(`docs/flows.md`)**;若你看到的不是这一条,先停下来说明差异。改后应为 0 红,`# tests` 总数**不变**(本单不增删测试)。
- 「正文逐字搬」要有证据:用一条命令证明搬走的那一节与新文件正文逐字相同(例:把原节抽出存成临时文件后与新文件正文 `diff`,输出为空;两个方向:故意改一个字必须 diff 非空)。

### 行为
1. `wc -c docs/flows.md` ≤ 292 KiB(285 KiB 为目标,292 为下限判据),新文件 ≤ 300 KiB。
2. 引用清单逐条处理并写进 README(改了哪些 / 为什么不用改)。
3. `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(判绿只认退出码,不加 `head`)。

### 证伪(1 份,留档,末行 `EXIT=1`;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`)
- F1 把新文件正文里任意一个字改掉 → 你的 diff 证明命令必须非空(证明测量工具会动)。

## 5. 文件触碰面

- 写:`docs/flows.md` · `docs/flows-<主题>.md`(新)· 引用改动涉及的 `docs/*.md`(`modules.md` · `change-map.md` · `product-architecture.md` 等)· 必要时 `src/` / `scripts/` 里指向被搬那一节的**注释** · 必要时把读取 `flows.md` 的守卫范围扩到分册 · `docs/campaigns/2026-09-18-风控与审计整改/verify/td1/`
- **不碰**:`CLAUDE.md` · `.claude/rules/` · `prisma/` · 产品逻辑代码 · `docs/CHANGELOG.md` · `docs/roadmap.md` · `docs/prd/` · 别的任务单。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并写明。

## 6. 规矩摘要

- 并行会话四条:只 `git add` 自己动过的路径,禁 `git add -A` / `.`;不认识的路径不碰;别人在途的文件一个都不许动(含 `git stash`)。
- 文档里不要手写计数(`docFacts` 会红);判绿只认 `; echo EXIT=$?`;zsh 通配符没匹配会中止整行,先 `ls`。
- **守卫红了三不许一必须**(纪律 ②ᵈ):这张单正是为一条红着的守卫而生 —— 它红得对(文件真的超了),修法是拆文件,不是加白名单。
- **worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`。

## 7. 验收方式

- 指挥官按协议 §8.3 核验(T1 档):合并验证目录三件套 + `wc -c` 两个文件 + 读 README 的引用清单 + 抽查一处被改指的链接真的落在新文件里。
