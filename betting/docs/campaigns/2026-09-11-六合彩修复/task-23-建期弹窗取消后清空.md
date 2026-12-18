# T23 · 建期弹窗点「取消」后不清空,重开时带着上一次填的开奖日期

> 独立单(**A 档**:单文件、不跨层、不碰资金;若要改接口或别的页面,**当场升档停下来上报**)。**本单自包含**,新会话零上下文可直接开工。
> PO 2026-09-13 定:取消后要清空(裁决 D-215)。来源:循环引用告警单(方案戊)执行会话实机时顺带发现,修前就有,不是那一单引入的。
> **从当前 master 起分支**(显式写 `master`;必须含循环引用告警的合入 —— 同一个文件第 330 行已改成 `setFieldsValue`),在自己的 worktree 里干活。

## 1. 问题

后台「六合彩 · 期次管理」→「建期」弹窗(`src/app/admin/lottery-draws/LotteryDrawsClient.tsx`):
- **建期成功**那条路(`:184` 附近)是 `setOpen(false); form.resetFields(); setDrawDateTouched(false); reload();` —— 会清;
- **取消**那条路(`:321` 附近 `onCancel`)只有 `setOpen(false); setDrawDateTouched(false);` —— **没有 `form.resetFields()`**。

于是运营填了一半点取消,再打开时期号 / 截止时间 / 开奖日期都还是上次的值,而「运营是否手改过开奖日期」的记录(`drawDateTouched`)已经被重置 —— 两份状态对不上。每次建期是独立的一期,带着旧日期打开容易没注意就建错。

## 2. 要做的

1. `onCancel` 补上 `form.resetFields()`,与建期成功那条路同一个顺序与写法;点遮罩 / 按 Esc 关闭走的也是 `onCancel`,确认一遍。
2. 守卫(并入既有的 `test/lotteryDrawDate.test.ts` 或新文件):建期弹窗的 `onCancel` 里必须调 `form.resetFields()`。**两个方向都要断**:① 删掉这一句 → 必红且报错点名「取消后不清空」;② 注释里写 `form.resetFields()` → 不算。

### 明确不做
- 不改建期成功那条路、不改自动带出开奖日期的逻辑(`:330` 那一行刚由循环引用告警单改过,别动);
- 不改作废弹窗(它的取消已经 `voidForm.resetFields()`);
- 不点「建期」提交(不往共享测试库写草稿);不写 CHANGELOG(A 档免,提交说明即记录)。

### 文档回写(照 `CLAUDE.md` 的 Doc Maintenance 表)
| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| schema / 业务流程 / 新功能 / 玩家口径 | ❌ | 本单不新增模型、不改流程 |
| **后台页面** | ✅ | `next dev` 实机(§3) |
| CHANGELOG | ❌ | A 档免 |

## 3. 完成判据

- [ ] **先证明测量工具是对的**:修前在 `next dev`(开发构建)上复现 —— 填期号、改截止时间让开奖日期自动带出、点取消、重开:三个框都还有值。复现不出来就先查为什么。
- [ ] 修后同一实例:① 取消后重开三个框都空;② 重开后改截止时间,开奖日期照常自动带出;③ 先手改开奖日期再改截止时间,不被覆盖;④ 控制台**零报错**:尤其不许出现 `useForm is not connected`(`admin-design.md`「配置页表单的回填时机」)与 `There may be circular references`(守卫 `test/noSingularSetFieldValue.test.ts`);⑤ 全程零非 GET 请求。
- [ ] **两个方向都要断**(见 §2 第 2 条),证伪各自 `cp` 新备份,恢复不用 git、恢复后 `cmp`。
- [ ] **实机三维**:`/admin/lottery-draws` 列表在 **1350 / 1920** 两档的**各列宽度**、**`scroll.x`**(有无横滚)与**行高**修前修后不变(量了记下;没有数据行就量空态行并说明)。记端口、构建类型、起实例时的提交哈希。
- [ ] 全量:`npx tsc --noEmit` / `npm test` / `npm run docs:check` 全 `EXIT=0`。

## 4. 文件触碰面

```
src/app/admin/lottery-draws/LotteryDrawsClient.tsx     (只改建期弹窗 onCancel)
test/lotteryDrawDate.test.ts                            (或新守卫文件)
docs/campaigns/2026-09-11-六合彩修复/verify/t23/        (新)
```
**不碰**:`src/lib/` · `prisma/` · `:330` 自动带出那一行 · 作废弹窗 · `.claude/rules/*` · `docs/CHANGELOG.md`。

## 5. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- src/app/admin/lottery-draws/ test/lotteryDrawDate.test.ts` —— 有在途就停下来回报。
- **Bash 工具是 zsh**:变量不拆词、`${变量}` 紧挨 `:` 或中文要加花括号;采证 `cmd > f 2>&1; echo "EXIT=$?"`。
- 提交进仓库的脚本不许写死本机绝对路径;只 `git add` 自己的路径,暂存区校验与 commit 同一条命令;不合并、不推、不动 master;守卫红了三不许一必须。

### 提交
```
六合彩建期弹窗:点取消后清空表单(与建期成功那条路一致),守卫钉住
```

## 6. 验收方式

- 指挥官在独立 worktree 检出提交跑三绿,读修前复现与修后实机物证、守卫证伪。
- **回报固定五段**:① 做了什么 ② 物证(`EXIT=` · 修前复现 · 修后五条 · 三维数字 · 守卫报错文案)③ 停下来的问题 ④ 未做的与原因 ⑤ 自曝。**第一句声明档位与理由。**
