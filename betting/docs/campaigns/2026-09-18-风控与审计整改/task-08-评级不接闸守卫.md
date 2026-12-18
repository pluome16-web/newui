# T08 · 客户评级「不接任何发钱路径」补一条真能红的守卫

> 战役「风控与审计整改」批 0(止血)。派单模式:自动。档位 **A**(一份新守卫 + 一句文档,不碰产品代码)。
> 依据:盘点 `docs/inventory/audit-2026-09-18-风控与审计.md` #22;裁决 D-310 ③(PO 选「补一条真能红的断言」)。

## 1. 背景

客户评级(L1–L4)是 PO 刻意定的「只看不用」:不进营销圈人、不碰 VIP、不参与提现判定。`docs/product-architecture.md:600` 写着「E2E 有一条反向断言钉着这件事」,但那条断言(`scripts/e2e-user-scoring.ts` ⑨,约 `:218-229`)只数「评级跑完之后账本有没有多出分录、有没有发奖」—— 有人把评级接进提现判定或营销圈人,评级自己跑的时候照样零分录,**它照样绿**。等于一句「已钉住」的话底下什么都没钉。本单补一条真能红的:**评级数据的读者只许是登记过的那几个文件,资金与圈人路径一律不许读**。

## 2. 范围 + 明确不做

### 做
1. 新守卫 `test/<名>.test.ts`:扫 `src/` 下所有文件,凡是读评级数据的(import `scoring*` 模块、访问 `prisma.userScore` / `.userScore.`、读 `effectiveTier`),必须在一张登记表里,每条写一句「为什么它可以读」;不在表里即红并点名文件。
2. 登记表同时**禁**一类路径:文件路径命中资金或圈人面(至少 `promo` · `segment` · `withdraw` · `risk` · `vip` · `rebate` · `cashback` · `referral` · `wallet` · `deposit` · `ledger`)的,登记了也红 —— 防止「登记一下就能接」。
3. 扫描面用 `test/scanFiles.ts`(已跟踪 ∪ 未跟踪未忽略),断言本单的代表性文件在集合里;扫到的读者数写下限不写等号。
4. `docs/product-architecture.md:600` 那句改成指向这条守卫(说清它钉的是「读者清单」,E2E ⑨ 钉的是「评级自己不发钱」,两者各管一半)。

### 明确不做
- 不改评级的任何逻辑、页面、E2E(`scripts/e2e-user-scoring.ts` 不动 —— 评级线可能在动,本单只读它)。
- 不做「评级接闸」的任何事(战役边界:评级刻意不接闸)。

## 3. 交付物与取证

- `test/<名>.test.ts`(新)· `docs/product-architecture.md`(仅 `:600` 那一句)· 证伪留档 `docs/campaigns/2026-09-18-风控与审计整改/verify/t08/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema / flows / modules / features / handover / knowledge-base | ❌ | 不改产品代码;不新增 `src/` 文件 |
| 功能状态 → `docs/product-architecture.md` | ✅ | 只改 `:600` 那句的依据说明,状态不变 |
| `docs/CHANGELOG.md` | ❌ | A 档免,提交说明即记录 |

### 取证(master `2fbd29bd`,2026-09-18,指挥官核过)

```
$ grep -n "接闸\|反向断言" docs/product-architecture.md
600:- ❌ **不接任何发钱路径**(PO 定):不进营销圈人条件、不碰 VIP(一个玩家可以既是 V3 又是 L2)、不参与提现判定。E2E 有一条反向断言钉着这件事。
$ sed -n 218,229p scripts/e2e-user-scoring.ts   ← ⑨ 只数账本分录与奖励发放
$ grep -rlnE "from '(@/lib/|\./|\.\./)*(lib/)?scoring[A-Za-z]*'|prisma\.userScore|\.userScore\.|effectiveTier" src | sort
src/app/admin/user-scoring/UserScoringClient.tsx · src/app/admin/user-scoring/page.tsx · src/app/admin/users/UsersManager.tsx
src/app/api/admin/user-scoring/route.ts · src/lib/adminUserList.ts · src/lib/scheduler.ts
src/lib/scoringConfig.ts · src/lib/scoringEngine.ts · src/lib/scoringMetrics.ts · src/lib/scoringReferenceDist.ts · src/lib/scoringView.ts
(11 个;没有一个落在营销 / 圈人 / 提现 / 风控 / VIP 路径上)
```

## 4. 完成判据

### 先证明测量工具是对的
- **两个方向都要断**:拿掉已知实例必红(从登记表删掉 `src/lib/adminUserList.ts` → 红并点名它)· 构造反例必红(构造一段 `src/lib/promoFake.ts` 读 `effectiveTier` 的源码 fixture → 红;把它登记进表 → 仍红,点名「资金 / 圈人路径」)。fixture 用构造的,不拿真实文件当唯一样本。
- 扫描面塌了要红:扫到的读者数 ≥ 11(写下限不写等号);本单新测试文件自己在扫描集合里。
- 回报给出新旧 `# tests` 总数并解释差值。

### 证伪(≥ 3 份,各一份留档,末行 `EXIT=1`,报错点名被拆项)
- 在 `src/lib/promoExecutor.ts` 临时加一行读 `userScore` → 红并点名该文件 · 删登记表一条 → 红并点名 · 把禁止路径词表里的 `withdraw` 删掉后登记一个提现路径读者 → 原判定红(证明词表在起作用)。
- 恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`(纪律 ②⁵)。

### 收尾
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(在提交之后的 worktree 上跑)。

## 5. 文件触碰面

- 写:`test/` 下一个新守卫文件 · `docs/product-architecture.md`(仅 `:600` 一句)· `docs/campaigns/2026-09-18-风控与审计整改/verify/t08/`
- **不碰** `src/` 下任何文件(证伪时临时改、用备份恢复,不进提交)· `scripts/e2e-user-scoring.ts`(只读)· `docs/CHANGELOG.md`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里(纪律 ②ᶠ)。
- 源码守卫要过滤注释行、按完整名字边界匹配(`scoring` 是不是别的名字的前缀?);扫全仓的守卫要排除自己(纪律 ②ʸ ②ᶻ″)。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 8 条逐条对本单第 4 节。
