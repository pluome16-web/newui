# T05 续跑 · L-132 重活闸「命令没运行」判据升级(B 档)

> 战役「三方游戏修复」T05 主体已合入 master(`52910f31`)后,指挥官核验时发现指挥官撰写 `task-05-钱包测试进流水线与文档回写.md` 时 §2 正文漏列了这项(裁决见 `plan.md` L-132 勘误),不是子代理漏做。**本单是独立小单,不依赖 T05 主体的其它任何文件**,新会话零上下文可直接开工。
> 计划 `docs/campaigns/2026-09-15-三方游戏修复/plan.md`,对应教训 **L-132**、任务台账「T05 续跑」行。
> **从 master 起分支**(当前 HEAD 或更新),在自己的 worktree 里干活。

## 1. 背景

本战役里,「worktree 里没有 `node_modules/.bin`,裸调命令被 shell/子进程报 ENOENT(退出码 127)」这件事**连续三次**被误读成"证伪跑出来是红的"(实际是命令压根没运行):T03 在 worktree 里单跑测试连着两次退出码 127;T02 前两轮证伪 15 条全是 `EXIT=127`;指挥官跑派单格式守卫时绕过 npm 直调重活闸,同样 `EXIT=127`。按本仓库纪律(`.claude/rules/change-discipline.md` L-132 那条 · 协议 §6 第③档),同一形态第三次出现,必须升级成机器判据,不许再写纪律提醒。

**取证现状**(`scripts/heavy-gate.mjs` 与 `scripts/heavyGateSpec.mjs`,指挥官已核过):
- `heavy-gate.mjs` 的 `run()` 函数**已经**处理了子命令起不来的情况(`child.on('error')` 分支):打印 `[重活闸] 起不来「${parsed.cmd}」:${e.message}` 并 `process.exit(127)`。这部分行为是对的,但**从来没有被证伪验证过**——`grep -n "ENOENT\|起不来\|127" test/heavyGate.test.ts` **零命中**,这条分支是一条没人测过的代码路径。
- `heavyGateSpec.mjs` 里**已经**有一个命名常量 `EXIT_QUEUE_TIMEOUT = 75`,并配了专门的 `timeoutMessage()` 辅助函数,生成的提示语明确写着"退出码 75 表示没跑,不是没过"。这是排队超时场景的判据,**已经做对了、已经有测试**——本单要做的是把"命令起不来"这个场景做成与它同等级别的判据,不是重新发明。
- 127 这个退出码目前在 `run()` 里是**裸写的数字字面量**,没有命名常量,也没有专门的消息生成函数。

## 2. 范围 + 明确不做

### A · 给「命令起不来」一个命名常量与专门的消息文案

在 `scripts/heavyGateSpec.mjs` 里(与 `EXIT_QUEUE_TIMEOUT`/`timeoutMessage` 同一处风格):
- 新增命名常量,建议 `EXIT_COMMAND_NOT_FOUND = 127`(Unix 惯例的 command-not-found 退出码,沿用而不是发明新数字——发明新数字会让这条闸的退出码和"外部工具/CI 平台按 Unix 惯例解读 127"的通用做法冲突)。
- 新增一个消息生成函数(建议 `commandNotFoundMessage(cmd, err)`),文案要点:明确写「没有运行」而不是「失败」,点出可能原因(worktree 没有 `node_modules/.bin`),给出补救建议(用 `npm run`/`npm test`,或主树 `node_modules/.bin`)。
- `heavy-gate.mjs` 的 `run()` 函数里的 `child.on('error')` 分支改用这个常量与消息函数,不再裸写 `127` 和裸拼字符串。

### B · 补测试证伪这条分支

`test/heavyGate.test.ts` 补一条(或几条)用例:构造一个不存在的命令(如 `node scripts/heavy-gate.mjs <label> -- this-command-definitely-does-not-exist-xyz`),断言:
- 退出码 = `EXIT_COMMAND_NOT_FOUND`(127)。
- stderr 文案精确点名命令名(不存在的那个名字要出现在错误信息里),且明确说"没有运行"/"起不来"这类词,不是"失败"/"报错"这类会被误读成"测试真的红了"的词。
- **两个方向都要证伪**:① 构造不存在的命令 → 闸报"未运行"(127,消息精确);② 正常命令(如 `node -e "process.exit(0)"` 或类似)→ 闸正常放行、不误报"未运行"。方向②防止判据过宽把真实成功的命令也误判。

### C · 证伪留档的判定口径(协议文档,需 PO 过目)

`docs/review-protocol.md` 里关于"怎么判证伪结果算不算数"的说明段落(§10 或对应位置,自己 grep 定位)补一句:**退出码 127(命令未找到)与 75(重活闸排队超时)都代表"这一步没有真正运行",证伪/复核时看到这两个退出码不能直接当"红了、判据生效"来记账,要先确认换个跑法(`npm run`/`npm test`,或补 `node_modules/.bin`)重新拿到一次真实结果**。

**这段协议文本改动只许追加,不许改写该文档其它任何内容**。回报里必须把追加的原文逐字抄一遍,转交 PO 过目,过目之前不算最终生效(与 T05 主体那两段规则原文同一档,D-249④)。

### 明确不做

- 不改 `heavy-gate.mjs` 排队/占锁/等待那部分逻辑(`EXIT_QUEUE_TIMEOUT=75` 那条判据已经做对、已经有测试,不动)。
- 不改 `package.json` 里 `typecheck`/`test` 脚本的调用方式。
- 不新增"自动检测 worktree 缺 `node_modules/.bin` 并自动补链接"这类主动修复机制——本单只管"报得清楚",不管"自动绕过"(过度设计,详见 `docs/product-goals.md` 第七节)。
- 不碰 T05 主体已合入的任何文件(`scripts/e2e-{elitehubz,cryptogame}.ts`/`test/tenantScopeGuard.test.ts` 等)。

## 3. 交付物与取证

| # | 交付物 |
|---|---|
| 1 | `scripts/heavyGateSpec.mjs`:新增 `EXIT_COMMAND_NOT_FOUND` 常量 + `commandNotFoundMessage()` 函数 |
| 2 | `scripts/heavy-gate.mjs`:`run()` 的 `child.on('error')` 分支改用上面两样 |
| 3 | `test/heavyGate.test.ts`:两个方向的证伪用例 |
| 4 | `docs/review-protocol.md`:追加一句判据说明(逐字抄进回报,待 PO 过目) |
| 5 | 证伪留档 `docs/campaigns/2026-09-15-三方游戏修复/verify/t05b/` |

### 文档回写

| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 改了 `schema.prisma` | ❌ | 不涉及 |
| 新增 / 改业务流程或账本副作用 | ❌ | 纯测试基建 |
| 新增模块 / 新文件落点 | ❌ | 不新增文件 |
| 规则文本(`.claude/rules/*.md` 与协议文档) | ✅(待过目) | `docs/review-protocol.md` 追加一句,回报里逐字抄原文交 PO |
| 每次迭代发布 CHANGELOG | ❌(不归你) | 指挥官统一写 |

### 取证(指挥官已核,2026-09-15)

```
$ grep -n "EXIT_QUEUE_TIMEOUT\|EXIT_USAGE" scripts/heavyGateSpec.mjs
27:export const EXIT_QUEUE_TIMEOUT = 75;
28:export const EXIT_USAGE = 64;
94:    + `「${label}」没有运行 —— 退出码 ${EXIT_QUEUE_TIMEOUT} 表示没跑,不是没过。稍后单独再跑一次。`;

$ grep -n "ENOENT\|起不来\|127" test/heavyGate.test.ts
(零命中 —— 这条分支从未被证伪)

$ grep -n "child.on('error'" scripts/heavy-gate.mjs
  child.on('error', (e) => {
    console.error(`[重活闸] 起不来「${parsed.cmd}」:${e.message}`);
    server?.close();
    process.exit(127);
  });
```

## 4. 完成判据

### 行为
- [ ] 构造不存在的命令跑 `node scripts/heavy-gate.mjs <label> -- <不存在的命令>` → `EXIT=127`,stderr 精确点名命令名 + 说明「没有运行」。
- [ ] 正常命令(真实存在、成功退出)→ 不误报「未运行」,行为与改动前一致。
- [ ] `EXIT_QUEUE_TIMEOUT=75` 那条既有判据行为不变(不许被本单改动)。

### 守卫与证伪
- [ ] `test/heavyGate.test.ts` 两个方向的新用例都跑起来、都能证伪(拆掉常量/消息函数的实现 → 用例红且点名)。

### 收尾(判绿只认退出码;在合并提交上跑)
- [ ] `npm run typecheck` → `EXIT=0`;`npm test` → `EXIT=0`,`# tests` 只增不减;`npm run docs:check` → `EXIT=0`。

## 5. 文件触碰面

```
scripts/heavyGateSpec.mjs · scripts/heavy-gate.mjs
test/heavyGate.test.ts
docs/review-protocol.md(追加,待过目)
docs/campaigns/2026-09-15-三方游戏修复/verify/t05b/
```
**不碰**:T05 主体已合入的任何文件、`package.json` 脚本定义、任何钱包/资金相关代码。

## 6. 规矩摘要

- **开工第一步**:`git status --short -- <§5 每个路径>`,有人在途就在回报里写明。
- **只 `git add` 自己动过的路径**;`git commit` 前先 `git diff --cached --stat`。
- **证伪纪律**:每次证伪前 `cp` 出字节级新鲜备份,恢复只用 `cp`,不出现 `git checkout/restore/stash`;报错必须点名被拆的那一项。
- **worktree 环境**:没有 `node_modules/.bin`——这正是本单要修的问题本身,测试仍经 `npm test`(在主工作树或已软链 `node_modules` 的 worktree 里跑)。
- 守卫红了怎么办:先判红得对不对,不许改判定/加豁免让它绿。
- **协议文档改动**(§2 C)是本单唯一"改了但不能直接算数"的地方,原文逐字进回报,过目前不算最终生效。
- 不合并、不推、不动 master。

### 提交
```
T05 续跑:重活闸「命令没运行」给专门退出码与消息 + 证伪 + 协议文档补判据说明(待过目)
```

## 7. 验收方式

- **指挥官按协议 §8.3 八条核**:提交在触碰面内;合并验证 worktree 跑三绿;证伪两个方向都点名;协议文档追加原文核对逐字。
- 本单不碰页面,§8.3 第 7 条不适用。
- **回报固定五段、中文**:① 做了什么 ② 物证(`EXIT=`)③ 停下来的问题(没有写「无」)④ 未做的与原因(含协议文档追加原文逐字抄录)⑤ 自曝(没有写「这轮没有」)。回报第一句声明档位(B)与理由。
