# T32 · 备份看门狗查出备份已停时,服务状况页也写「核出问题」

> 战役「对账优化」一期插队小卡。派单模式:自动(协议 §8)。执行模型 Sonnet 5(D-430)。
> 依据:PO 2026-09-24 当面答「改」(T31 回报第 ③ 段列的同形态候选,D-442);T31 已建的登记表 `DEGRADED_FACT_KEYS`(`src/lib/cronSpec.ts:219`)。
> 流程档 **A**(单文件逻辑 + 配套测试,不跨层、不碰资金)· 验证档预判 **T1**(只改一张登记表,标签判定函数不动;降级信号、黄灯、告警一条都不变)。执行者在回报第一句声明,可推翻。

## 1. 背景

T31 让服务状况页把「任务跑成功了、只是查出来的事实是坏的」这一类写成「核出问题」,不再写「没干成」(读起来像任务本身坏了)。当时按 PO 原话只登记了账本自洽核对与偿付能力核对两条。备份看门狗是同一形态(`src/lib/cronDegraded.ts:712-715`:任务照常跑,查到备份停了才降级;`:727-728` 注释也写明账本核对「与备份看门狗同一形态」),PO 已定也改。

## 2. 范围 + 明确不做

### 做
1. `src/lib/cronSpec.ts:219` 的 `DEGRADED_FACT_KEYS` 加 `'backup-watchdog'`;同文件 `:212-217` 那段注释(「只登记这两条」与「`backup-watchdog` 等不在此列、留给 PO 定」)改成已定(写 PO 2026-09-24 定、D-442)。
2. `test/cronSpec.test.ts:185-206`:登记表断言改成三条(**相等**断言,不是「至少」);「不在登记表里」的对照组去掉 `backup-watchdog`,其余三条保留;注释同步。

### 明确不做
- 降级判定本身(`cronDegraded.ts` 不动)、黄不黄、告不告警、说明列文案(仍是「跑完了但没干成:…」,T31 已约定不受这张表影响)。
- 其他任务 —— 本单只加这一条;以后要再加,仍由 PO 定(范围是产品决定)。
- 本单不新增模型。

## 3. 交付物与取证

- `src/lib/cronSpec.ts` · `test/cronSpec.test.ts` · 留档 `docs/campaigns/2026-09-02-对账优化/verify/t32/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema / flows / modules / product-architecture / change-map | ❌ | 只改一个标签词的登记范围 |
| handover-deployment | ❌ | `docs/handover-deployment.md` 讲的是说明列的「跑完了但没干成」,本单不改说明列 |
| knowledge-base-player | ❌ | 后台词,玩家不可见 |
| 后台页面 → 实机 | ✅ | 见第 4 节 |
| `docs/CHANGELOG.md` | ❌ | A 档免,提交说明即记录 |

### 取证(master `26bcfd4c`,2026-09-24,指挥官核过)

```
$ sed -n 219p src/lib/cronSpec.ts
export const DEGRADED_FACT_KEYS: readonly string[] = ['ledger-audit', 'solvency-check'];
$ sed -n 238p src/lib/cronSpec.ts
if (r.degraded) return r.key && DEGRADED_FACT_KEYS.includes(r.key) ? '核出问题' : '没干成';
$ sed -n 712-715p src/lib/cronDegraded.ts
'backup-watchdog': (s) => { const stale = …?.stale; return stale === true ? (str(s,'detail') ?? '数据库备份已停') : null; }
$ grep -n "backup-watchdog" test/cronSpec.test.ts
188(注释)· 203(对照组:仍写「没干成」)
```

## 4. 完成判据

**档位 T1**(理由见页首)。基线 `# tests` 由指挥官在派单消息里给出(T3 合并后的全量数);15 条 todo 是 PO 定「照跑照报、不判红」的远端遗留(ADR-54),**不许去改**。收尾写「基线 + 新增 = 终数」并解释差值。

### 先证明测量工具是对的
- 登记表断言用相等比较,且三条逐个断言降级时标签为「核出问题」;对照组(`bonus-expire` 等)降级时仍为「没干成」。

### 行为
1. 备份看门狗降级时,服务状况页状态格写「核出问题」;说明列、黄灯、告警与改前完全一致。
2. 其他不在登记表里的任务降级时仍写「没干成」。

### 实机(服务状况页 1440 一份;自己的实例、`betting_test` 数据)
- 看一眼平台视角 `/platform/services`:页面正常渲染、备份看门狗那一行在正常态下标签不变、控制台零报错(在 `next dev` 上看)。**降级态不在实机造** —— 要造就得写全局单例表 `SystemState`,那是禁止的(L-170);降级态由上面的纯函数测试证明。「列宽 / 横滚 / 行高:未改」,量一次确认。
- 读者:平台运营(中心托管);自托管实例的服务状况页同一组件、同一判定,写一句。

### 证伪(1 份,末行 `EXIT=1`,报错点名被拆项)
- 从登记表里拿掉 `'backup-watchdog'` → 测试红并点名这一条。恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`。日志放你自己的 worktree `verify/t32/`。

### 收尾
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`(在提交之后的 worktree 上跑)。

## 5. 文件触碰面

- 写:`src/lib/cronSpec.ts` · `test/cronSpec.test.ts` · `docs/campaigns/2026-09-02-对账优化/verify/t32/`
- **不碰** `src/lib/cronDegraded.ts` · `src/app/admin/services/` · `src/lib/scheduler.ts` · 本战役 `plan.md`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明(本单预计不写 `docs/*.md`)。
- **`git commit` 之前先 `git diff --cached --stat`**,确认暂存区里没有不是本单触碰面的路径;`git add` + 校验 + `git commit` 写在同一条命令里。
- worktree 里绝不跑 `prisma db push` · `prisma generate` · `npm run build`。worktree 没有 `node_modules` 软链就先补(L-163)。
- **共享库**:不许写任何无 `tenantId` 的全局单例表(`SystemState` 等,L-170)。实机起实例用自己的端口(不要 3000),先探端口;截图前等加载态结束(L-169)。
- 原始日志一律存成 `.log`(已被忽略)。判绿只认 `; echo EXIT=$?`。本机 shell 是 zsh。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验(第 8 条逐条对本单第 4 节)。
- 一期关卡 G1 与 PO 走查时带上服务状况页。
