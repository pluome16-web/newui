# T26 · 提现「链下付款」的付款时间按租户时区保存,不再随运营电脑的时区漂

> 战役「六合彩修复」第 26 单(**B 档**:后台一个弹窗的输入组件 + 守卫,不改资金流程与接口语义、不改 schema;要改提现状态机或接口入参格式就停下来升档上报)。**本单自包含**,新会话零上下文可直接开工。
> **执行位置:worktree**(不在本地主工作树)。理由:主树常有别的会话在途;提现审核页是资金相关页面,改动必须隔开验证;卡片若开在主工作树,也要先 `git worktree add` 建独立目录;成果落在分支上,由指挥官核验、PO 批准后合入 master。
> 依据:T08 执行会话数同类查出(PO 2026-09-13 定开单,台账 D-224);依赖 T08 ✅(`src/components/admin/TenantDateTimePicker.tsx` 已在 master)。

## 1. 为什么要做(业务语言)

提现管理里「标记已付 → 链下付款」弹窗要求运营填「付款时间」。这个输入框按**运营电脑所在时区**解释,而后台列表与留痕按**租户时区**显示 —— 运营换一台时区不同的电脑填,存下的付款时间就差几个小时。付款时间是资金留痕字段,对账和追责都要看它。T08 已为六合彩建期修过同一个问题,后台只剩这一处。

## 2. 事实(指挥官已核,行号以你开工时为准,自己复核)

| # | 位置 | 现状 |
|---|---|---|
| ① | `src/app/admin/withdrawals/WithdrawalsManager.tsx` 约 `:865` | `<DatePicker showTime ... disabledDate={(d) => d.valueOf() > Date.now()} />`,`name="paidAt"` |
| ② | 同文件提交处(约 `:148-150`) | 入参类型 `paidAt?: { toISOString(): string }`,提交时 `.toISOString()` —— 按浏览器时区解释 |
| ③ | 同文件展示(约 `:131`) | 留痕文案「付款时间 ${fmt(m.paidAt)}」 |
| ④ | `src/components/admin/TenantDateTimePicker.tsx`(T08)| 按 `useAdminTime` 的租户偏移解释输入,对外收发 **UTC 时刻的 ISO 串**;换算在 `src/lib/tenantWallTime.ts`。**目前没有「禁选未来时刻」这类参数** |
| ⑤ | 守卫 `test/lotteryAdminTzInput.test.ts` | 只钉六合彩建期弹窗;`.claude/rules/admin-design.md` 已写明「后台日期 + 时刻输入一律用 `TenantDateTimePicker`」 |

## 3. 要做的

1. **「付款时间」换成 `TenantDateTimePicker`**,表单值直接是 UTC 时刻 ISO 串;提交处不再 `.toISOString()`,类型改成字符串。
2. **保住「不能选未来时刻」**:给组件加一个可选参数(例如按租户墙钟判断的上限),在组件里用同一个租户偏移判定,不许在页面里拿浏览器本地时间比。改组件要保持 T08 那两处调用行为不变。
3. **守卫推广到全后台**:扫 `src/app/admin`、`src/app/platform`、`src/components/admin` 下的 `.tsx`,**`DatePicker` 带 `showTime` 的写法一律不许出现**(注释不算);报错点名文件与行号并指向 `TenantDateTimePicker`。只选日期的 `DatePicker`(开奖日期、年界、报表日期)不受限。
4. **不碰存量**:已存的历史付款时间不回改。
5. **规矩文本**:`.claude/rules/admin-design.md` 那段现写「守卫目前只钉六合彩建期弹窗」,守卫推广后要改 —— **写出改法原文放进回报,交指挥官转 PO 过目,不直接提交**。

### 明确不做
- 不改提现状态机、「标记已付」的接口入参格式(仍收 ISO 串)与留痕结构;不改 schema;
- 不改六合彩页面;不动报表类只选日期的输入。

### 文档回写(照 `CLAUDE.md` 的 Doc Maintenance 表;本单**不新增模型**)
| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 后台页面 | ✅ | 提现审核页实机(§4) |
| 规矩文本 | ✅ | `admin-design.md` 那句的改法原文交 PO 过目,不提交 |
| 业务流程 | 核一次 | `docs/flows.md` 提现「标记已付」若写了付款时间口径,补一句按租户时区 |
| CHANGELOG | ❌ | 指挥官写 |

## 4. 完成判据

- [ ] **先证明测量工具是对的**:修前在 `betting_test` 自建租户(时区与浏览器不同),用本机 headless Chrome 设不同浏览器时区(`TZ` 或 CDP `Emulation.setTimezoneOverride`)在同一个「链下付款」弹窗填同一个付款时间,贴出落库值差几小时的原文;对照组(浏览器与租户同时区)一致。复现不出来先查为什么。夹具跑完清掉(两条出口都清)。
- [ ] **两个方向都要断**:① 修后不同浏览器时区填同一时刻,落库 UTC 一致、留痕显示一致;② 未来时刻仍选不了;③ 全后台守卫:在任一后台文件加一个 `DatePicker showTime` → 必红并点名文件;只写在注释里 → 不红;扫描面有下限且包含 `WithdrawalsManager.tsx`;④ 组件新参数不传时 T08 两处行为不变。每次证伪报错要点名被拆的那一项。
- [ ] **实机**(`next dev`):提现审核页在 **1350 / 1920** 两档的**各列宽度**、**`scroll.x`**(横滚有无)与**行高**修前修后不变;弹窗里付款时间标签带时区;控制台零报错。
- [ ] 全量:`npx tsc --noEmit` / `npm test`(开工实测基线)/ `npm run docs:check` 全 `EXIT=0`;回归 `SKIP_HTTP=1 npm run test:rewards` 一轮(提现相关 E2E 若读付款时间,核一次)。

## 5. 文件触碰面

```
src/app/admin/withdrawals/WithdrawalsManager.tsx      (只动付款时间输入与提交处)
src/components/admin/TenantDateTimePicker.tsx         (条件:加「禁选未来」可选参数)
src/lib/tenantWallTime.ts                             (条件:上限判定的纯函数)
test/                                                 (全后台守卫)
docs/campaigns/2026-09-11-六合彩修复/verify/t26/       (新)
```
**不碰**:提现接口与状态机 · `prisma/` · 六合彩页面 · `.claude/rules/*`(改法交 PO 过目)· `docs/CHANGELOG.md`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- src/app/admin/withdrawals src/components/admin/TenantDateTimePicker.tsx src/lib/tenantWallTime.ts` —— 有在途就停下来回报。
- **从当前 master 起分支**(显式写 `master`),独立 worktree,软链 `node_modules` 与 `.env`。
- **Bash 工具是 zsh**:变量不拆词,测试文件逐个写;`$变量` 紧挨 `:` 或中文写 `${变量}`;采证 `cmd > f 2>&1; echo "EXIT=$?"`;正文含反引号或 `$` 的脚本先用带引号的 here-doc 写成文件再跑。
- 提交进仓库的脚本不许写死本机绝对路径;只 `git add` 自己的路径,暂存区校验与 commit 同一条命令;不合并、不推、不动 master;守卫红了三不许一必须;证伪各自 `cp` 新备份,恢复不用 git、恢复后 `cmp`;写库只在 `betting_test`。

### 提交
```
提现链下付款的付款时间按租户时区保存(复用 TenantDateTimePicker);后台「日期 + 时刻」裸 DatePicker showTime 守卫推广到全后台
```

## 7. 验收方式

- 指挥官在独立 worktree 检出提交,试合到当前 master 跑三绿,读修前复现、证伪与实机物证,按 §4 逐条对。
- **回报固定五段**:① 做了什么 ② 物证 ③ 停下来的问题(含规矩文本改法原文)④ 未做的与原因 ⑤ 自曝。**第一句声明档位与理由。**
