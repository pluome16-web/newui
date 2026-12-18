# T28 · 告警、服务状况页、站内信与后台提示里的字面星号 / 反引号全收,并装全仓守卫

> 战役「六合彩修复」第 28 单(**B 档**:多模块的文案字面量 + 守卫,不改任何判定、阈值、发送时机;**做着做着发现要改判定逻辑或消息结构,当场停下来升档上报**)。**本单自包含**,新会话零上下文可直接开工。
> **执行位置:worktree**(不在本地主工作树)。理由:要改的文案分散在风控、负余额、无锚入账、密钥健康等资金 / 安全相关模块,主树常有别的会话在途,证伪要临时改源码,必须隔开;成果落在分支上,由指挥官核验、PO 批准后合入 master。
> 依据:T27 回报 ③ 数同类(PO 2026-09-14 定开一张 B 档单全收,台账 D-230)。T27 已收掉游戏目录核对那一句(`catalogAuditSpec.ts`),本单收其余。

## 1. 为什么要做(业务语言)

后台告警、服务状况页、发给租户运营与玩家的站内信、后台几处提示,都**不解析 markdown**,而这些文案里写着 `**…**` 与反引号 —— 运营和玩家看到的是一串星号,最要紧的那半句(「提不了现也下不了注」「已拒收,玩家没有多拿钱」「这些值已经废了」)反而最难读。同一形态在同一周第二次出现(T06 降级登记表 → T27 目录核对 → 本单),按本仓库「同一形态第二次出现就升级成机器判据」,这次要装**全仓守卫**,不再逐处修。

## 2. 事实(指挥官已逐处抽查,行号以你开工时为准,自己复核)

| # | 位置 | 进哪里 | 现状 |
|---|---|---|---|
| ① | `src/lib/secretHealthSpec.ts` 约 `:52/:54` | 平台服务状况页顶部运行时提醒 · 告警 | `**这些值已经废了,必须在后台重新填一遍**` · 反引号包 `npm run secrets:reencrypt` |
| ② | `src/lib/negativeBalanceSpec.ts` 约 `:91-92` | 负余额告警正文 | `**提不了现也下不了注**` · `**去追这笔钱**` |
| ③ | `src/lib/unanchoredCredit.ts` 约 `:185` | 无锚入账 critical 告警正文 | `**已照常入账**` |
| ④ | `src/lib/risk.ts` 约 `:211/:213/:255` | 发给租户运营的「风控告警」站内信 | `**此前已转为可提现真金 $X**` · `**打码额 $X**` · `**已拒收,玩家没有多拿钱**` |
| ⑤ | `src/lib/agentReset.ts` 约 `:186` | **玩家**站内信(客服发起密码重置)| `这**不是**你本人…` |
| ⑥ | `src/lib/providerVendorSpec.ts` 约 `:154/:161` | 后台游戏上架页提示 | `**不会**` · `**照常放行**` |
| ⑦ | `src/lib/profileMetricDefs.ts` 约 `:83` | 后台画像指标说明 | `**注册地**` |
| ⑧ | 未核实 | 抛出的报错文案经「首例错误」进降级说明? | `src/lib/promoSubscribers.ts:54`(`**不当 0 处理**`)· `src/lib/secretBox.ts:55`(`**不要回退用 AUTH_SECRET**`)|
| ⑨ | 已核实不进页面 / 告警(T27)| — | `solvencySpec.ts:128`(只在「未核实」档,告警只在资不抵债时发)· `elitehubzHealth.ts:104`(只进日志)|

## 3. 要做的

1. **先核实三件事,再改**:⑤ 玩家站内信页面到底渲不渲染 markdown(渲染的话 ⑤ 不是缺陷,登记理由);⑥⑦ 所在后台页面是 antd `<Text>` 原样显示还是有 markdown 渲染;⑧ 两句报错能不能走到服务状况页 / 告警(顺着调用链核,写清链路)。
2. **①~⑦(以及 ⑧ 核实会进页面的)去掉 markdown**,措辞与意思不变(强调那半句保留原文);反引号包的命令保留命令本身。
3. **全仓守卫(本单重点)**:扫 `src/`(至少 `src/lib`、`src/integrations`、`src/app/api`)非注释字符串字面量 / 模板字面量,出现 `**` 或成对反引号包裹的片段即红,报错点名文件:行与那一句;**豁免只许登记式**(登记表里每条写清「这段文字的消费方确实渲染 markdown」及那个消费方的文件),登记项自清洁(那一处没了就红提示删登记)。注释不算;扫描面有下限并断言包含上面 ①~⑦ 的文件。
4. **承重的四处告警 / 页面(①~④)另各钉一条喂真实产出的断言**:构造输入真跑,断言产出文字无 markdown、且那半句关键话还在(防「删光也算干净」)。

### 明确不做
- 不改任何判定、阈值、发送时机、收件人、消息结构;不改页面布局;
- `catalogAuditSpec.ts`(T27 已收)、降级登记表(T06 已收)不重复改;注释里的 markdown 不动。

### 文档回写(照 `CLAUDE.md` 的 Doc Maintenance 表)
| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| 新增模块 / 文件落点 | 可能 | 守卫若抽出纯层扫描模块 → `docs/modules.md`(AUTO 块 `docs:sync`)|
| 玩家侧文案 | 核一次 | ⑤ 若改,`docs/knowledge-base-player.md` 有无同句(不写具体数值);没有就说明没有 |
| 规矩文本 | 核一次 | 若认为要在 `.claude/rules/change-discipline.md` / `admin-design.md` 加一句「告警与提示文案不许写 markdown」,**写出原文放进回报交 PO 过目,不直接提交** |
| 后台页面 / 玩家可见面 | ✅ | §4 实机 |
| CHANGELOG | ❌ | 指挥官写 |

## 4. 完成判据

- [ ] **先证明测量工具是对的**:全仓守卫先在**修前代码**上跑,必须红且点名 ①~⑦ 每一处(列出命中清单,与 §2 对账;多出的逐条判「进不进页面」);红不全说明扫描面或匹配漏了,先修守卫。
- [ ] **两个方向都要断**:① 任一处放回 `**` 或反引号 → 红并点名文件:行;② 注释里写 → 不红;③ 登记豁免指向不存在的文件或那一处已无 markdown → 自清洁红;④ 扫描面去掉 `src/lib` → 下限断言红;⑤ ①~④ 各自的真实产出断言:放回 markdown 红、删掉关键半句也红。每次证伪报错要点名被拆的那一项,点不到名的红不算数。
- [ ] **实机**(`next dev`,`betting_test`,夹具跑完两条出口都清):
  - 平台服务状况页(① 的运行时提醒)与风控告警 / 站内信页(④)、后台游戏上架页(⑥)、画像指标说明(⑦)在 **1350 / 1920**:文案无星号、句子完整;**各列宽度、`scroll.x`(横滚有无)、行高**修前修后一致;
  - 玩家站内信页(⑤)**375 与桌面(1440)**各看一眼;
  - 负余额 / 无锚入账告警(②③)构造一次,看告警落点显示;
  - 控制台零报错(`next dev` 上看)。
- [ ] 全量:`npx tsc --noEmit` / `npm test`(开工实测基线)/ `npm run docs:check` 全 `EXIT=0`。

## 5. 文件触碰面

```
src/lib/secretHealthSpec.ts · src/lib/negativeBalanceSpec.ts · src/lib/unanchoredCredit.ts · src/lib/risk.ts
src/lib/agentReset.ts · src/lib/providerVendorSpec.ts · src/lib/profileMetricDefs.ts
src/lib/promoSubscribers.ts · src/lib/secretBox.ts        (仅当 §3.1 核实会进页面)
test/                                                    (全仓守卫 + 四处真实产出断言)
docs/campaigns/2026-09-11-六合彩修复/verify/t28/          (新,摘要;原始输出存 .log)
```
**不碰**:任何判定 / 阈值 / 发送逻辑 · `catalogAuditSpec.ts` · `cronDegraded*.ts` · 页面组件 · `.claude/rules/*`(改法交 PO)· `docs/CHANGELOG.md`。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- src/lib/secretHealthSpec.ts src/lib/negativeBalanceSpec.ts src/lib/unanchoredCredit.ts src/lib/risk.ts src/lib/agentReset.ts src/lib/providerVendorSpec.ts src/lib/profileMetricDefs.ts src/lib/promoSubscribers.ts src/lib/secretBox.ts` —— 有在途就停下来回报。
- **从当前 master 起分支**(显式写 `master`),独立 worktree,软链 `node_modules` 与 `.env`;若 `tsc` 报 Prisma 模型缺失,**不要在软链目录里 `prisma generate`**,把报错原文停下来回报。
- **Bash 工具是 zsh**:变量不拆词,测试文件逐个写;`$变量` 紧挨 `:` 或中文写 `${变量}`;采证 `cmd > f 2>&1; echo "EXIT=$?"`;正文含反引号或 `$` 的脚本先用带引号的 here-doc 写成文件再跑;输出里不打印库址与密钥。
- 只 `git add` 自己的路径,暂存区校验与 commit 同一条命令;不合并、不推、不动 master;守卫红了三不许一必须;证伪各自 `cp` 新备份,恢复不用 git、恢复后 `cmp`;写库只在 `betting_test`;构建与证伪不共享同一段时间。

### 提交
```
告警 / 服务状况 / 站内信 / 后台提示文案去掉字面 markdown;全仓守卫禁止非注释字面量写 markdown(登记式豁免 + 自清洁)
```

## 7. 验收方式

- 指挥官在独立 worktree 检出提交,试合到当前 master 跑三绿,读修前守卫命中清单、证伪与实机物证,按 §4 逐条对。
- **回报固定五段**:① 做了什么 ② 物证(含 §3.1 三件核实的结论与修前命中清单)③ 停下来的问题(含规矩文本改法原文,若有)④ 未做的与原因 ⑤ 自曝。**第一句声明档位与理由。**
