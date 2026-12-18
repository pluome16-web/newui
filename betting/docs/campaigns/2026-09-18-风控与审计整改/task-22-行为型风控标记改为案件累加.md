# T22 · 行为型风控标记改为「案件累加」:同一玩家同一类只有一个未结案件,反复命中只更新最近命中时间(10 分钟写入节流)

> 战役「风控与审计整改」批 2(风控案件模型)第二张。**T21 已合并并已 `generate` + 两库 `db push`**(`RiskFlag.lastHitAt DateTime?` 已在 Prisma 客户端里)。派单模式:自动。档位 **C**(风控判定写入路径 · 风险类型登记 · 热路径写入)。受战役附加约束 3 管 —— 指挥官在提交上跑 typecheck,逐条复核证伪留档。
> **规格 = 已批 PRD**:`docs/prd/2026-09-18-risk-case-model.md` §3.1 · §3.4 · §四格 · §4 · §8(PO 2026-09-19 批;台账 D-343 / D-344 / D-345)。**本单不重新设计;PRD 与本单冲突时以 PRD 为准,冲突本身停下来报。** 任务单里写了「发现 X 就停下来报」的地方,就停下来报,不要自己做一个大的替代方案。

## 1. 背景

风控命中一次就新开一条 `RiskFlag`(带一个 5 分钟到 24 小时不等的窗口去重),风险分按条数计分 —— 一个每分钟下大注的正常大户几分钟被刷成高风险,运营每分钟收一封站内信(盘点 #3、#16)。T01 只把窗口拉到 24 小时止血,注明「批 2 案件模型上线时随它退役」。

本单把 **9 种「行为型」类型**改成案件累加(PRD §3.1 表):同一 `(租户, 玩家, 类型)` 已有未结行就不新开,只在必要时更新 `lastHitAt` / `severity` / `detail`;**10 种「事件型」写入路径一字不动**。另顺手修 #14 的两处孤立小毛病(PRD §3.4)。风险档改按类计分是 T23,告警页是 T24,不在本单。

## 2. 范围 + 明确不做

### 做(逐条对应 PRD)

1. **类型种类登记表**(`src/lib/riskTypeLabels.ts`,纯层;与中文名同一模式):`RISK_CASE_KIND: Record<RiskFlagType, 'behavior' | 'event'>`(按 `RiskFlagType` 穷举 —— 新增类型没登记种类编译不过)+ 导出判定函数(如 `isBehaviorFlagType`)。**行为型恰为这 9 种**:`large_bet` · `bet_velocity` · `large_deposit` · `deposit_velocity` · `large_withdrawal` · `rapid_withdrawal` · `pass_through` · `multi_account` · `hedge_betting`;**其余 11 个键全部登记为事件型**(含只作提现复核原因、不建风控标记的 `high_risk_user`,仅为类型完备)。单测:类型层穷举 + 集合相等(行为型恰为上面 9 种)。
2. **案件累加**(`src/lib/risk.ts#raiseFlag`;PRD §3.1 逐条):
   - 行为型走新分支,事件型走**原来的路径一字不动**(窗口去重 `dedupeWindowMs` / `dedupeMode` 参数保留给事件型;**行为型调用点不许再传它们**,守卫钉)。
   - **判定抽成纯函数**放 `src/lib/riskDedupeSpec.ts`(无 IO、无 `server-only`,可喂真实形状单测):输入「同一玩家同一类最新一条未结行(严重度 / `lastHitAt` / `createdAt`)或 null + 这一次严重度 + 现在」,输出 `create` / `skip` / `update` / `escalate`。规则:无未结行 → `create`;有未结行且 `lastHitAt ?? createdAt` 距现在 **< 10 分钟**且这次严重度**不高于**已有 → `skip`(**什么都不写、不加锁、不通知**);严重度更高 → `escalate`(更新并通知;**不受 10 分钟节流约束**);其余过了窗口 → `update`。10 分钟做成具名常量(如 `CASE_TOUCH_INTERVAL_MS`)放同一个文件。
   - **写路径**:先**不加锁**读一次「最新一条未结行」(`findFirst`,`orderBy createdAt desc`,`status: 'OPEN'`,带租户条件);判定为 `skip` 就直接返回 `false`。需要写时进事务(调用方传了事务客户端就用它;**没传就自己开一个**,advisory 锁只能在事务里取):先取 `pg_advisory_xact_lock(hashtextextended('risk-case:<租户>:<玩家>:<类型>', 0))`(64 位,键里带租户与类型;见 `money-and-ledger.md`「加锁纪律」),**加锁后重新读一遍**再决定;`update` / `escalate` 用**条件更新** `updateMany({ where: { id, tenantId, status: 'OPEN' } })` 写 `lastHitAt = 现在` · `severity = 较高者` · `detail = 这一次的详情`;**命中 0 行**(运营在读与写之间刚好结了案 —— 结案路由不取这把锁)→ 视作没有未结行、`create` 新开一条(`lastHitAt` 不设,读侧回落 `createdAt`)。
   - **返回值含义不变**:`true` = 这一次「新开或升级」(现有调用点全是 `if (created) notifyOperators…`),`skip` / 普通 `update` 返回 `false`。**不许悄悄改变含义**;`raiseFlag` 的签名文本(`test/riskTypeLabels.test.ts` 用 `regionFrom(src, 'async function raiseFlag(', '): Promise<boolean>', …)` 钉着)保持可被它找到。
   - 不加数据库唯一约束、不建新表、不回填存量。库里已有的重复未结行**不合并**:新命中只更新「最新一条」。
3. **调用点迁移**(逐个核,别漏,别误伤事件型):行为型 9 种的全部 `raiseFlag` 调用点 —— 大额投注 / 高频投注(`evaluateBetRisk`,现用 `SUSTAINED_PLAY_DEDUPE_MS` + `sameOrLower`)· 大额充值(5 分钟)· 充值高频(6 小时)· 提现三类经 `hits` 结构的一处(`h.dedupeWindowMs` 60 分钟)· 多账号**两条**写入路径(实时命中与每 20 小时巡检,各 24 小时)· 对冲下注(24 小时):去掉它们传的窗口 / 模式参数,走案件累加;**多账号两条路径同走一个累加**(盘点 #16:不再每 40 小时重复新开)。**事件型不动**:`big_win`(仍用 `SUSTAINED_PLAY_DEDUPE_MS` + `sameOrLower`)· `chargeback`(1 小时)· `bonus_leak`(10 分钟)· `promo_review` · 及直接写库的 `manual_credit` / `unanchored_credit` / `negative_balance` / `payout_transfer_contested` / `voided_round_credit` / `risk_eval_error`。`SUSTAINED_PLAY_DEDUPE_MS` 与 `dedupeSwallows` **保留给大额中奖**,行为型不再引用(守卫钉:大额投注 / 高频投注调用点不含它)。
4. **通知**:新开与升级各发一次,重复命中不发(PRD:对所有行为型统一为「升级重发」;原来只有大额投注 / 高频投注 / 大额中奖三种升级重发,其余被窗口吞掉 —— 这是一处小的行为统一)。
5. **顺手修两处孤立小毛病**(PRD §3.4):
   - `clearNegativeBalanceAlert`(`src/lib/risk.ts`,`deposits.ts` 三处充值抵平后调用,调用点**不动**)在收运维告警之外,**把该玩家未结的 `negative_balance` 标记一并置为已结**(`updateMany` 带租户 + `status: 'OPEN'`;`resolvedById` 空、`resolvedAt` 现在、`resolution` 写「欠款已抵平,系统自动结案」);**事务外、尽力而为**(失败只在服务端日志留一行,与该函数现有取舍一致,不阻塞入账)。先读清三个调用点是不是只在「保护态因欠款而解除」时才调(别在没欠款的玩家身上空跑或误结别的类型)。
   - 去掉两条**平台运维告警**里的 `href: '/admin/risk'`(`risk.ts` 欠款告警、`src/lib/unanchoredCredit.ts` 无锚入账告警):已核实它们经 `reportCondition` → `fireAlert`(`opsAlert.ts`)发给**平台**,平台账号进不了租户的 `/admin/risk`。`OpsAlert.href` 若为必填则改成合适的处理并说明,若可选则直接删。
6. **roadmap 加两行**(`docs/roadmap.md` 任务池,各带来源 PRD·批2 §3.4 / §3.1 与 D-345;**只加这两行,不移出别的行**,那两行的移出是 T24 的事):① 「无锚入账的运维告警永不收回(需要新增收回判据)」② 「多账号关联的规模:巡检一次性读近 7 天会话进内存、手动关联扫描在一次 HTTP 请求里同步跑(先用 bench 量出曲线再定改哪条)」。
7. **测试与守卫**(每项各一条,不合并;纯函数按真实数据形状喂,纪律 ②ˣ):
   - 纯判定 `create / skip / update / escalate` 各种形状(无未结、窗内同级、窗内更低、窗内升级、过窗、`lastHitAt` 为空回落 `createdAt`、多行未结取最新)。
   - **写入次数断言**(节流的机器判据):库里一条未结行,窗内连打 N 次同级命中 → 行的 `lastHitAt` / `detail` 不变、无新行、无通知(构造过窗用直接改库把 `lastHitAt` 拨到 11 分钟前,不要 sleep);过窗后一次命中 → `lastHitAt` 更新;升级 → 更新且通知;返回值分别为 `false` / `false` / `true`。
   - **并发**:同一玩家同一类并发 20 次命中(含与「结案」并发)→ 仍只有一行未结;结案与命中竞争时被结掉的案件不被复活、命中落在新开的那条上;**跨租户互不影响**。
   - **事件型不变**:十种事件型的写入 / 去重 / 通知逐条与改前一致(既有守卫与 E2E **不改断言**);大额中奖 24 小时 `sameOrLower` 去重仍在。
   - **接线**(钉调用点,纪律 ②⁗):9 个行为型调用点都不传窗口 / 模式参数;多账号两条路径都经累加;大额投注 / 高频投注调用点不含 `SUSTAINED_PLAY_DEDUPE_MS`;`raiseFlag` 对事件型仍走原路径(种类登记是分派依据)。
   - 两处小修各一条行为用例(抵平后未结欠款标记被结、其余类型不受影响;告警对象不含 `href`)。
   - **既有 E2E 随案件累加改断言**(`scripts/e2e-risk-detection.ts` ⑨「一分钟内三次同类命中只落一条」仍成立,⑫「大额充值去重窗仍是 5 分钟、6 分钟前的标记挡不住新的一条」**不再成立** —— 大额充值现在是行为型,6 分钟 < 10 分钟窗 → 不新开;把这类断言改成新口径并在回报 ② 逐条列出「哪条为什么改」,意图:行为型不再新开重复行 / 事件型不变)。

### 明确不做

- **不做**风险档改按类计分(T23)、告警页排序 / 持续列 / 详情展开(T24)、认领 / 结论三选一 / 结案联动 / 未判信号 / 存量合并(D-343 判不做)。
- **不改**事件型的任何写入路径与去重口径;不改 `withdrawals.ts` 的 `closeContestedFlags` / 争用标记、`lotteryPostSettle.ts` 的大奖标记识别;不改结案接口 `src/app/api/admin/risk/route.ts`。
- 不改 schema(T21 已做,别再动)、不新增配置项 / 权限 / 页面。
- 不改 `riskProfile.ts`(T23)。
- 多账号巡检的规模问题只进 roadmap,不在本单优化。

## 3. 交付物与取证

- `src/lib/risk.ts`(`raiseFlag` 分派与案件累加 · 各调用点 · `clearNegativeBalanceAlert` · 欠款告警 `href`)· `src/lib/riskTypeLabels.ts`(种类登记 + 判定函数)· `src/lib/riskDedupeSpec.ts`(节流常量 + 纯判定;保留大额中奖用的部分)· `src/lib/unanchoredCredit.ts`(告警 `href`)· 守卫 / 单测 / E2E · `docs/flows.md` · `docs/product-architecture.md` · `docs/roadmap.md`(两行)· 证伪留档 `docs/campaigns/2026-09-18-风控与审计整改/verify/t22/`

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表逐行过了一遍)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | T21 已做 |
| 业务流程 → `docs/flows.md` | ✅ | 风控 / 提现风控相关段:行为型案件累加、10 分钟写入节流、事件型不变;欠款抵平自动结案 |
| 新模块 → `docs/modules.md` | ❌(若新增文件则 ✅) | 不新增文件则不动;有则 `npm run docs:sync` |
| 功能状态 → `docs/product-architecture.md` | ✅ | 风控那一行:案件累加(改动 T23 / T24 后统一写全,本单写到写入路径为止) |
| 功能清单 / handover / 玩家口径 | ❌ | 无新功能、无运维动作、玩家不可见 |
| `docs/roadmap.md` | ✅ | 只加做 6 那两行 |
| `docs/CHANGELOG.md` | ❌ | 指挥官写 |

### 取证(master `a98d4b5c`(T21 合入后),2026-09-19,指挥官核过;行号以函数名为准)

```
$ sed -n 60,95p src/lib/risk.ts                       ← raiseFlag:窗口内 findMany + dedupeSwallows + create;可选事务客户端
$ grep -n "raiseFlag({" -A7 src/lib/risk.ts | grep "type:\|dedupeWindowMs\|dedupeMode"   ← 各类型窗口:大额投注 / 高频投注 / 大额中奖 24h+sameOrLower;大额充值 5min;充值高频 6h;退单 1h;bonus_leak 10min;提现三类 60min(经 hits);多账号 24h×2;对冲 24h
$ sed -n 15,45p src/lib/riskDedupeSpec.ts             ← SUSTAINED_PLAY_DEDUPE_MS + dedupeSwallows(大额中奖保留)
$ sed -n 264,282p src/lib/risk.ts                     ← clearNegativeBalanceAlert(只收运维告警)
$ grep -n "clearNegativeBalanceAlert" src/lib/deposits.ts   ← 三处调用点
$ sed -n 254,258p src/lib/risk.ts ; sed -n 183,190p src/lib/unanchoredCredit.ts   ← 运维告警 href: '/admin/risk'
$ sed -n 95,110p src/lib/opsAlert.ts                  ← reportCondition → fireAlert(平台运维告警)
$ sed -n 1,60p test/riskFlagWriteScan.ts              ← 按写入口取数的扫描器(不再按字面值)
$ sed -n 175,190p scripts/e2e-risk-detection.ts ; sed -n 405,425p scripts/e2e-risk-detection.ts   ← ⑨ ⑫ 去重断言
```

## 4. 完成判据(= PRD §4 相关条目逐条)

### 先证明测量工具是对的
- 新守卫与新断言**两个方向都要断**:拿掉修复必红 · 构造的正常样例必绿;fixture 用构造的数据。
- 回报给出新旧 `# tests` 总数(基线以你开工时实测为准)并解释差值。
- 行为用例走真实入口(`betting_test` 自建租户 / 玩家,用完删净),不是只测纯函数。

### 行为
1. 行为型:同一玩家同一类连续命中 → 库里只有**一行**未结;窗内(< 10 分钟)重复命中**零写入**(断言);过窗命中更新 `lastHitAt` 与 `detail`;严重度取最高;新开与升级各通知一次,重复命中不通知;返回值符合约定。
2. 并发 20 次(含与结案并发)→ 一行;结案后再命中 → 新开一行;跨租户互不影响。
3. 事件型十种逐条不变;大额中奖 24 小时 `sameOrLower` 去重仍在。
4. 类型登记:行为型恰为 9 种;类型层穷举;`test/riskTypeLabels.test.ts` / `test/riskFlagWriteScan.ts` 全绿。
5. 存量:已有重复未结行**不被合并**、不报错;新命中只更新最新一条;`test/` 与 `scripts/` 里不出现清理 / 合并脚本。
6. 多账号两条路径同走累加(不再重复新开)。
7. 两处小修:抵平后未结 `negative_balance` 标记被结(结论文案可查)、其它类型不受影响;两条运维告警不含 `href`。
8. T01 去重窗:大额投注 / 高频投注调用点不再引用 `SUSTAINED_PLAY_DEDUPE_MS`,大额中奖仍引用。
9. `test/tenantScopeGuard.test.ts` · `test/rawSqlTenantGuard.test.ts` 绿(新查询带租户条件;advisory 锁的 `$executeRaw` 不碰业务表,先例见 `emailVerify.ts`)。
10. 不动记账、不动 schema;既有相关 E2E(`e2e-risk-detection` · `e2e-risk-band` · `e2e-risk-eval-signal`)按第 2 节 7 的说明改断言后全绿,其余既有守卫不改断言。

### 证伪(≥ 12 份,各一份留档,末行 `EXIT=1`,报错点名被拆项;恢复只用改前 `cp` 的字节级备份,恢复命令里不许出现 `git`,纪律 ②⁵;**证伪一律顺序跑**)
- F1 去掉写入节流(窗内命中也写)· F2 升级也被节流吞掉 · F3 加锁后不重读 · F4 更新不带 `status: 'OPEN'` 条件(结案被复活)· F5 无未结行以外的情形也 `create`(重复新开)· F6 `skip` 时也通知 / 返回 `true` · F7 某个行为型调用点仍传窗口参数 · F8 多账号巡检路径绕过累加 · F9 把一个事件型误登记成行为型(或反过来)· F10 大额投注调用点重新引用 `SUSTAINED_PLAY_DEDUPE_MS` · F11 去掉抵平自动结案 · F12 把 `href` 加回去 · F13 advisory 锁键不带租户。
- 每份核错误文案点名了被拆的那一项(纪律 ②ᵉ);「没走到那一行」不算证伪(纪律 ②‴ · ②⁶):尤其 F3 / F4 这类只在并发下才有差别的,要**构造确定性的交错**(注入点或拨库),不要靠概率;第一版不红先查有没有更早的判据先挡住(T11 的 F6 教训)。

### 收尾(判绿只认退出码;在提交之后的 worktree 上跑)
- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`;改动的 E2E 在 `betting_test` 上跑一遍末行 `EXIT=0`。

## 5. 文件触碰面

- 写:见第 3 节交付物 · `test/` 下新守卫与因形状改锚的既有守卫(`riskDedupeSpec.test.ts` · `riskTypeLabels.test.ts` 等,只改锚、意图不变,回报 ② 逐条列出)· `scripts/e2e-risk-detection.ts` · 新 E2E 脚本(并发 / 写入次数)+ 聚合器 / 库址档位 / 清理登记(`scripts/test-rewards.mjs` · `scripts/dbScriptScopes.ts`)· `docs/flows.md` · `docs/product-architecture.md`(仅风控那一行)· `docs/roadmap.md`(仅两行)· `docs/campaigns/2026-09-18-风控与审计整改/verify/t22/`
- **不碰**:`src/lib/riskProfile.ts` · `src/lib/adminRiskList.ts` · `src/app/admin/` 下任何页面 · `src/app/api/admin/risk/route.ts` · `src/lib/withdrawals.ts`(争用标记那两处是事件型,不动)· `src/lib/lotteryPostSettle.ts` · `prisma/` · `docs/CHANGELOG.md` · `.claude/rules/` · 其余 `docs/`。

## 6. 规矩摘要

- 并行会话四条(CLAUDE.md「并行会话」):**只 `git add` 自己动过的路径,禁 `git add -A` / `git add .`**;不认识的路径不碰;验证与证伪在自己的 worktree 做;别人在途的文件一个都不许动(含 `git stash`)。
- **凡本单要写的 `docs/*.md`,开工前逐份 `git status` 查**,在途的一份都不碰、退回指挥官并在回报里写明。
- 敏感目录 `src/lib/`(风控 / 资金):先读 `src/lib/CLAUDE.md` 与 `.claude/rules/money-and-ledger.md`(「加锁纪律」)· `.claude/rules/change-discipline.md` 里「搬运 = 未审视 / 至少一处不等于每一处 / 走到那一行」几条。**热路径**:`evaluateBetRisk` 在每注之后调用,`skip` 分支必须只有一次索引查询、不开事务、不加锁。
- 业务拒绝用 `DomainError` 子类,不抛裸 `Error`(有基线棘轮锁);运营可见文案 / 告警文案不写 markdown。
- **共享库**:`betting_test` 是共用的,造的租户 / 玩家 / 标记用完删掉,清理挂在「跑完」上;不许清空任何全局表(`test/e2eSharedDbScope.test.ts`);起实例用自己的端口(本战役已用过 3102–3107、3213–3217,建议 3108 起)。
- 跑验证命令时不加 `head`;判绿只认 `; echo EXIT=$?`(纪律 ①″)。本机 shell 是 zsh:多个路径别塞进一个变量;`echo ======` 这种以 `=` 开头的词会让整条命令中止;`grep --include=*.ts` 要加引号。
- **守卫红了三不许一必须**(纪律 ②ᵈ)。**worktree 里三样绝不许跑**:`prisma db push` · `prisma generate` · `npm run build`(T21 已生成的客户端在共享 `node_modules` 里)。
- 回报第 ③ 段有**范围 / 口径 / 与既有冲突 / 真金**类问题:选择题 + 你的推荐,不自己猜。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验,第 8 条逐条对本单第 4 节;附加约束 3:指挥官在合并提交上独立复跑 typecheck 与新 E2E(并发 / 写入次数 / 事件型不变),逐份 `tail` 证伪留档核点名。
- 批 2 关卡验收(G2)会把本单纳入回看范围。
