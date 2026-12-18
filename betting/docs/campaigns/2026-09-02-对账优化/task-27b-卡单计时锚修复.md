# T27 第②段 · 两条卡单报警不再被无效写入刷新：充值线确认数没变就不写，待打款线从首次领取起算

> 战役「对账优化」一期。派单模式：自动(协议 §8)。执行模型 Sonnet 5(D-430)。
>
> 依据:
> - 第①段实证 `docs/campaigns/2026-09-02-对账优化/verify/t27/实证结论.md`(已合本地 master `90e5a640`);
> - 台账 D-487(实证结论 · 充值线修法由指挥官定 · 第①段 E2E 的承重缺陷)· **D-488**(PO 选 A:待打款线从首次领取起算)· L-190(实证类证伪要双向)。
>
> 前置:T27 第①段已合本地 master。
>
> 流程档 **C**(改动落在充值入账函数所在文件 + 出款卡单判定 + 资金监控接口 / 页面，跨 3 层)· 验证档 **T3**。**本卡不改表结构**,一段做完。执行者在回报第一句声明档位，可推翻。

## 1. 背景

资金监控页有两条卡单报警，第①段已实证会失效:

| 线 | 失效原因(实证) | 本卡修法 |
|---|---|---|
| 充值长时间确认中 | `deposits.ts:697` `creditCryptoTransfer` 的 CONFIRMING 分支，确认数没变也 `update`,`updatedAt` 每轮被刷新 | **确认数没变就不写库**(D-487,与 09-11 `payoutWatcher.noteCheckIssue` 同一做法)。改完后计时含义 = 确认数多久没推进 |
| 卡在待打款 | `withdrawals.ts:973-975` 领单租约 10 分钟 < 15 分钟门槛，每次重新领取都刷新 `updatedAt` | **从首次领取起算**(D-488,PO 选 A):有 `payoutFirstClaimedAt` 就按它算;从没被领过的单，按 `updatedAt` 算(没人领就没人写，它不会被刷新) |

后果是真有单卡住时页面显示「没有卡单」、零报错;待打款那条对应的是已从玩家余额扣掉、还没打到链上的钱。

## 2. 范围 + 明确不做

### 做

1. **充值线**(`src/lib/deposits.ts`,CONFIRMING 分支):
   - 现有单状态是 `CONFIRMING` 且确认数与这次扫到的相同 → **不写**;
   - `CREATED → CONFIRMING`、确认数变化 → 照写;
   - 只改这一个分支，入账分支(确认数够了)一个字不动。
2. **判定条件抽成一份**:把 `src/app/api/admin/reconciliation/funds/route.ts:42` 的局部变量 `longConfirmingWhere` 抽成导出函数(放在与 `payoutStuck.ts` 对称的位置，文件名自定),路由与 E2E 调同一份。
3. **待打款线**(`src/lib/payoutStuck.ts` `stuckQueuedWhere`):
   - 时长条件改为:`payoutFirstClaimedAt < olderThan`,**或**(`payoutFirstClaimedAt` 为空 且 `updatedAt < olderThan`);
   - 退避中不报(`payoutRetryAt` 在未来)的条件保持不变，包括它上面那段三值逻辑的注释与写法;
   - 列表排序改按同一个起算时刻，最早卡住的在前。
4. **页面上显示的「卡了多久 / 起算时间」与判定用同一个时刻**(合入清单第 6 条:判定用首次领取、页面却显示 `updatedAt`,就是两套并存)。改接口带出的字段与资金监控页那一列;列名写清「自首次领取」或「自最后变化」,两种来源在页面上分得出。
5. **E2E 翻转**(`scripts/e2e-stuck-anchor-proof.ts`,第①段已登记进 `test-rewards.mjs`,**不许删这条**):
   - 充值线：回拨时间之后**重新读一次**作为「刷新前」;「确认数没变」一轮之后断言**卡单线仍数得到**(count = 1)、`updatedAt` 没变;另加一轮「确认数 +1」→ 数不到了(确认数推进了，计时应重置)。
   - 待打款线：领单 ×3 轮之后断言**仍数得到**;另加「从没被领过、`updatedAt` 超时」→ 数得到;「退避中」→ 数不到;「首次领取不到 15 分钟」→ 数不到。
   - 对照组(已广播未确认)保持原断言。
   - **删掉所有判定写死 `true` 的「只记结论」断言**(L-190)。
6. **L-181 消费方核查(承重，先做再改)**:
   - `grep` 所有读 `DepositOrder.updatedAt`(尤其是 `status = CONFIRMING` 的)与 `Transaction.updatedAt` 在 QUEUED / STALLED 上的地方;
   - 逐个判断：跳过无变化写入之后，它的行为会不会变。重点排查有没有代码把「扫链又写了一次」当作「这笔交易链上还在」的心跳(例如重组、交易消失的判断)。有就停下报告，不许自己改口径;
   - 核查结果写进回报与 `flows.md`。
7. **文档**:`docs/flows.md`(卡单三线的计时口径)· `docs/product-architecture.md` 一句 · `docs/modules.md`(`docs:sync`)· CHANGELOG 一条 · `docs/incident-runbook.md`(若有卡单告警的分诊条目，同步计时口径)。

### 明确不做

- 不改门槛常量(15 分钟、确认中那条的分钟数)与领单租约时长。
- 不改已广播未确认那条线。
- 不改表结构(不加「进入待打款时刻」列,D-488 排除了 C 选项)。
- 不改入账逻辑本身(确认数够了之后的入账分支)。

## 3. 交付物与取证

- 至少一个提交，不 amend。
- `docs/campaigns/2026-09-02-对账优化/verify/t27b/`:原始日志 `.log`(被 gitignore,留在工作区磁盘上,L-187),**每份末行都有 `EXIT=<码>`**;入库的 `证伪摘要.md` 与 `live-verify.md`。

### 文档回写(照 CLAUDE.md 的 Doc Maintenance 表)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| schema | ❌ | 不改表 |
| flows | ✅ | 卡单三线计时口径 · 消费方核查结论 |
| modules | ✅ | `docs:sync` |
| product-architecture | ✅ | 一句 |
| rules | 视情况 | `money-and-ledger.md` 若有卡单口径就同步 |
| handover / knowledge-base-player | ❌ | 无运维步骤;玩家不可见 |
| 后台页面 → 实机 | ✅ | 资金监控页，见第 4 节 |
| CHANGELOG | ✅ | 一条 |

### 取证(本地 master `90e5a640`,2026-09-26,第①段实证 + 指挥官复证)

```
src/lib/deposits.ts:692-699                      CONFIRMING 分支：确认数没变也 update
src/lib/withdrawals.ts:902-915 / :973-975        claimQueuedPayouts:按 tenantId 领单;租约 TTL 10 分钟
prisma/schema.prisma:1494-1497                   payoutClaimedAt(租约)· payoutFirstClaimedAt(首次领取，release 不动它)· payoutRetryAt
src/lib/payoutStuck.ts                           stuckQueuedWhere(本卡改)· stuckSentWhere(对照组，不改)
src/app/api/admin/reconciliation/funds/route.ts:42   longConfirmingWhere 局部变量(本卡抽出)
scripts/e2e-stuck-anchor-proof.ts                第①段 E2E;充值线两条断言恒真(D-487 复证)
```

## 4. 完成判据

**档位 T3**。基线由指挥官在派单消息里给出;15 条 todo 按 ADR-54 照跑照报。收尾写「基线 + 新增 − 删除 = 终数」。

### 先证明测量工具是对的

纯层 / 条件逐格断言(若判定抽成纯函数就直接断，否则在 E2E 里断):
- 待打款：首次领取 16 分钟前(报)· 14 分钟前(不报)· 从未领取且 `updatedAt` 16 分钟前(报)· 退避中(不报)· `payoutRetryAt` 为空的 STALLED 单(报,**三值逻辑那一格**);
- 充值：确认数相同(不写)· 确认数 +1(写)· `CREATED → CONFIRMING`(写)。

### 行为(E2E,第 2 节第 5 条)

全部断言承重：每一条在缺陷存在时必须红。

### 实机(1440;自己的实例、`betting_test`、自己的夹具租户)

- 资金监控页：造一张首次领取超过 15 分钟、刚被重新领取的待打款单 → 页面出现在「卡在待打款」里，显示的起算时间是首次领取时刻;造一张确认数不动的确认中充值 → 超过门槛后出现在「充值长时间确认中」里。
- 控制台零报错;改了列就写各列实测列宽 / 横滚 / 行高，没改就写「未改」并量一次。
- 读者：租户财务 / 运营。中心托管与自托管各写一句。
- 用完删夹具并回查为 0。**不借用现成租户**。

### 证伪(4 份，双向(L-190),末行必须是 `EXIT=1`,报错点名被拆项)

1. 充值线恢复「确认数没变也写」→ E2E 充值线「仍数得到」红;
2. 待打款线恢复按 `updatedAt` 算 → E2E 「领单 ×3 之后仍数得到」红;
3. 去掉「从没被领过按 `updatedAt`」那一支 → 「从没被领过」那格红;
4. 页面起算时间改回显示 `updatedAt` → 实机或接口断言红(接口断言也可以，写进 E2E)。

恢复只用改前 `cp` 的字节级备份，命令里不许出现 `git`。

### 收尾

- `npm run typecheck` · `npm test` · `npm run docs:check` 末行 `EXIT=0`。
- `test-rewards.mjs` 里名字带「充值」「扫链」「出款」「提现」「签名器」「卡单」「对账」的 E2E 全部实跑，原始日志存 `verify/t27b/`。
- 已知旧红:`scripts/e2e-approval-semantics-http.ts` 第 ⑦ 段(**不许在本卡改**)。

## 5. 文件触碰面

**写**:
- `src/lib/deposits.ts`(只动 CONFIRMING 分支)· `src/lib/payoutStuck.ts` · 新的确认中判定文件(或放进已有的对称位置)
- `src/app/api/admin/reconciliation/funds/route.ts` · 资金监控页组件(只改起算时间那一列)
- `test/`(新纯层测试;同步现有测试，不许放宽)
- `scripts/e2e-stuck-anchor-proof.ts`(翻转断言)
- `docs/flows.md`(或分册)· `docs/product-architecture.md` · `docs/modules.md`(`docs:sync`)· `docs/incident-runbook.md`(视情况)· `.claude/rules/money-and-ledger.md`(视情况，改前在回报里列原文与改后文)· `docs/CHANGELOG.md` · `docs/changelog/`
- `docs/campaigns/2026-09-02-对账优化/verify/t27b/`

**不碰**:
- `prisma/` · `src/lib/withdrawals.ts`(只读，领单与租约不改)· `src/integrations/payoutWatcher.ts` · `src/integrations/chainWatcher.ts` · `src/lib/ledger.ts`
- 本战役 `plan.md` · `docs/prd/` · `docs/inventory/`

## 6. 规矩摘要

- **第一步：祖先校验**(L-179):`git merge-base --is-ancestor <派单提交> HEAD && echo OK` 单独跑，必须看到 OK;没有 OK 且工作区干净 → `git switch -C "$(git branch --show-current)" <派单提交>` 再校验;还不通过就停下报告。
- **并行会话四条**:
  - 只 `git add` 自己动过的路径，禁 `git add -A` / `git add .`;
  - 不认识的路径不碰;
  - 验证与证伪在自己的 worktree 做;
  - 别人在途的文件一个都不许动(含 `git stash`)。
- `git commit` 前 `git diff --cached --stat`;不 amend;单个 `-m`。
- **worktree 里绝不跑 `prisma db push` · `prisma generate` · `npm run build`**(L-185)。起服务一律用 `PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p <端口>`,起之前和关掉之后都 `rm -rf .next`,关掉用 `pkill -f "next dev -p <端口>"`。
- `node_modules` / `.env` 没软链先补，绝不提交 `.env`。
- **C 档**:动手前 Read `.claude/rules/change-discipline.md`,回报列「这次验证把什么维度恒定住了」;动 `src/lib/` 前读 `src/lib/CLAUDE.md` · `.claude/rules/money-and-ledger.md` · `.claude/rules/multi-tenant-isolation.md`;后台页读 `.claude/rules/admin-design.md`。
- **资金红线**:`deposits.ts` 只动 CONFIRMING 分支的「写不写」,入账、分录一概不碰。
- **共享库**(L-170 / L-189):夹具只在自己的租户里;不借用现成租户;调扫链 / 领单的真实函数只对夹具租户的行。实机用自己的端口(不要 3000)。
- 原始日志存 `.log`;判绿只认 `; echo EXIT=$?`;本机 shell 是 zsh。

## 7. 验收方式

- 指挥官按协议 §8.3 八条核验(T3:全量重跑 + 复证 1–2 份;第 8 条逐条对本卡第 4 节)。
- 第一步先 `ls verify/t27b/`,没有原始日志直接退回(L-187)。
