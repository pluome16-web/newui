# T16 · 玩法规则:运营在后台写一篇 markdown,玩家在六合彩页点「玩法规则」就能看到

> 战役「六合彩修复」第 16 单(**C 档**:新增 schema 模型 + 新依赖 + 后台 / 玩家两端 + 注入安全面)。**本单自包含**,新会话零上下文可直接开工。
> **执行位置:worktree**(不在本地主工作树)。理由:本单要**装新依赖**,而工作树里默认软链的 `node_modules` 是全部会话共用的 —— 在主树或软链目录里 `npm install` 会直接改掉所有人的依赖;本单还加一张表,测试库上另有在途分支的结构,必须隔开。卡片若开在主工作树,也要先 `git worktree add` 建独立目录;成果落在分支上,由指挥官核验、PO 批准后合入 master。
> 依据:PRD `docs/prd/2026-09-11-lottery-history-and-rules.md` **§3.2 / §4 F2 各条 / §5 / §7 / §8**(已批冻结,正文与勘误都算数)· 台账 `docs/campaigns/2026-09-11-六合彩修复/plan.md` §2 T16 行 · 裁决 **D-163**(不提供默认文案,清空 = 入口消失)· **D-166**(规则放六合彩配置页新 Tab;允许元素;新依赖与样式基元)· **D-172 R-1 / R-3**(另存一张小表;依赖独立装、独立构建)· **D-225**(T15 已合,本单解锁)。
> **动手前先读 PRD §3.2 全文**,本单只摘承重的几条,冲突时以 PRD 为准。

## 1. 为什么要做(业务语言)

六合彩玩法多、和局与特码规则各家说法不同,玩家下注前找不到「这家平台怎么算」,只能问客服。租户想自己写一份规则给玩家看。平台**不提供默认文案**(内容正确性归租户,D-163),只保证两件事:玩家看到的就是租户写的原文,以及写进去的东西**执行不了代码**。

## 2. 事实(指挥官已核,行号以你开工时为准,自己复核)

| # | 位置 | 现状 |
|---|---|---|
| ① | `package.json` | 零 markdown 渲染器(`react-markdown` / `remark-gfm` / `marked` / `markdown-it` / `dompurify` 零命中)|
| ② | `src/app/lottery/[code]/LotteryPlay.tsx` 约 `:343` | 可见标题 `<h1>香港六合彩</h1>`(另有 `:309` 一个 `sr-only` 的 h1,是另一种状态分支,**别让一页出现两个 h1**)|
| ③ | `src/components/ui/Modal.tsx` | 已有 `sheet` 参数:移动端底部抽屉、≥sm 居中弹窗 |
| ④ | `src/app/api/lottery/draws/route.ts` | 取数后原样返回纯模块 `lotteryPlayerSpec.playerDrawsPayload(...)` 的产出(T15 刚把导入历史并进来)—— `hasRules` 应从这里带出 |
| ⑤ | `src/lib/lotteryConfig.ts` `loadLotteryConfig` | 不带 `select`、整行读;每笔下注读两次(下注路由 + `placeBets`)—— 所以规则**不许**进 `LotteryConfig`(D-172 R-1)|
| ⑥ | `src/lib/reporting.ts` 约 `:174` | 模型登记表(T15 刚登记 `LotteryHistoryDraw`,照它的写法登记新表)|
| ⑦ | 六合彩配置页 `src/app/admin/lottery-config/` | 页签容器开工时自己定位(PRD 要求新 Tab「玩法规则」,权限 `lottery.manage`)|
| ⑧ | `docs/design-system.md` §3 | 玩家端组件基元清单(新基元登记在这里)|
| ⑨ | **测试库结构** | `betting_test` 上另有在途分支推进来的 `ChainScanStatus` 两列(不在 master)。**对它跑 `db push` 会删掉那两列** |

## 3. 要做的(按 PRD §3.2)

1. **存储**:新表(如 `LotteryRules`:`tenantId` · `lotteryCode` · 原文 · 更新人 · 时间;`@@unique([tenantId, lotteryCode])`),**不进 `LotteryConfig`、不碰 `lotteryConfig.ts`**;清空保存 = 删掉那一行;「有没有规则」= 那一行在不在。上报中心登记。
2. **渲染配置一份**:允许元素清单、链接处理、`remark-gfm` 放进一个模块,后台预览与玩家弹层都用它,只是外层样式不同。**不引 `rehype-raw`、清单里没有 `img`**;链接只放行 `http` / `https` / `mailto`,新窗口 + `rel="noopener noreferrer"`;支持标题、段落、粗体 / 斜体、有序 / 无序列表、表格、引用、分隔线、链接、行内代码。
3. **后台**:六合彩配置页新 Tab「玩法规则」:等宽文本框 + 实时预览(桌面并排、窄屏上下)+ 字数;上限 **20,000 字**,超了保存被拒并说清原因;保存进审计;新路由(**不碰 `src/app/api/admin/lottery/route.ts`** —— T25 在改它)。业务拒绝抛 `DomainError` 子类。
4. **玩家端**:标题旁「玩法规则」入口,桌面与移动都在,**没配规则时整个入口不渲染**;`hasRules` 由近期开奖接口带出(只判那一行在不在,不读原文);原文**点开时才取**(新玩家路由,租户取自会话);`ui/Modal` `sheet`,标题「玩法规则」,加载中 / 失败 / 空三态;排版用新基元(如 `.au-prose`,颜色只用 `--au-*`,昼夜都成立),登记进 `design-system.md` §3。
5. **新依赖**(D-172 R-3,**顺序承重**):
   - 在你的 worktree 里**先删掉 `node_modules` 软链**,`npm ci` 出独立的一份,再装 `react-markdown` 9.x、`remark-gfm` 4.x(锁确切版本),`package-lock.json` 一起提交;
   - 新 schema 之后的 `prisma generate` 只写进这份独立 `node_modules`(**绝不能**写进主树共享客户端);
   - 用独立的 `NEXT_DIST_DIR` 跑一次 `next build` 并留证(只发 ESM 的客户端包,「typecheck + 单测绿」不等于能构建);`test/clientBundleSafety.test.ts` 必须仍绿。
   - **不许**在主树或任何软链目录里跑 `npm install` / `npm ci`;合入后主树装依赖由指挥官报 PO、PO 点头后执行。
6. **测试库建表**:**不许对 `betting_test` 跑 `db push`**(⑨)。做法:`prisma migrate diff --from-url <betting_test> --to-schema-datamodel prisma/schema.prisma --script` 先预览、落 `verify/t16/`,**只挑出你这张表的建表与索引语句**另存一份,用 `prisma db execute` 执行,再预览一次确认只剩那两列的差异。**不碰本机 `betting`**(合入时指挥官只建这一张)。

### 明确不做
- 不提供默认规则文案(D-163);不改 AI 客服知识库 `docs/knowledge-base-player.md`(D-166 ④);
- 不渲染原始 HTML、不渲染图片;不新增权限键;不碰 `lotteryConfig.ts` / `lottery.ts` / `api/admin/lottery/route.ts`;
- 下注与读六合彩配置的路径**不读**规则表。

### 文档回写(照 `CLAUDE.md` 的 Doc Maintenance 表逐行过)
| 回写表的行 | 命中? | 落到哪 |
|---|---|---|
| `prisma/schema.prisma` | ✅ | `docs/data-model.md`(新表)· `docs/architecture.md` 若列了模型清单则同步 |
| 新增模块 / 文件落点 | ✅ | `docs/modules.md` 六合彩一节(手写正文 + AUTO 块 `docs:sync`)|
| 新增功能 | ✅ | `docs/product-architecture.md` · `docs/features.gen.py` 加一行 → `npm run features` → `features.xlsx` 一起提交 |
| 玩家端组件基元 | ✅ | `docs/design-system.md` §3(`frontend-aurora.md` 不逐个列基元,**不改规矩文本**)|
| 业务流程 | 核一次 | `docs/flows.md` 六合彩一节补一句「规则不进下注 / 结算链路」|
| 新增 npm 依赖 | ✅ | `docs/handover-deployment.md` 若有「依赖变更要装一次」类条目就核一次;发布说明「装依赖」栏由 `release:notes` 自动算,不手写 |
| 后台页面 / 玩家可见面 | ✅ | §4 实机 |
| CHANGELOG | ❌ | 指挥官写 |

## 4. 完成判据

- [ ] **先证明测量工具是对的**:恶意样例渲染断言要先在「故意不安全」的配置下红过 —— 临时在证伪副本里加上 `rehype-raw`,确认 `<script>` / `<img onerror>` 真的出现在渲染出的 HTML 字符串里(说明断言看得见它),再恢复。看不见就先修断言。
- [ ] **两个方向都要断**:
  ① 恶意样例(`<script>`、`<img src=x onerror=…>`、`[点我](javascript:…)`、`![](http://x/a.png)`)→ 渲染结果无可执行内容、无 `img`、无 `javascript:`;正常样例(标题 / 列表 / 表格 / 链接 / 行内代码)→ 每种元素都真的渲染出来(**防「全删光也算安全」**);
  ② 加回 `rehype-raw` → 红 · 把 `img` 放进允许清单 → 红 · 放行 `javascript:` → 红 · 后台与玩家各配一份渲染配置(不走同一模块)→ 红;
  ③ 下注路由 / `placeBets` / `loadLotteryConfig` 读到规则表 → 守卫红;近期开奖接口读了规则**原文**(而不只是存在性)→ 红;
  ④ 没配规则 → 玩家入口不渲染;清空保存 → 那一行被删、入口消失;20,001 字 → 保存被拒并说清原因;
  ⑤ 隔离:玩家接口按会话取租户,A 租户读不到 B 的规则;只有 `lottery.manage` 能写,只读权限直接调接口被拒。
  每次证伪报错要点名被拆的那一项,点不到名的红不算数。
- [ ] **构建**:独立 `NEXT_DIST_DIR` 生产构建 `EXIT=0`,日志落 `verify/t16/`;构建与证伪不共享同一段时间。
- [ ] **实机**(`next dev`,`betting_test`,夹具租户自建、跑完两条出口都清):
  - 后台「玩法规则」Tab 在 **1350 / 1920** 两档:编辑区与预览的宽度、有无横向滚动(本页若有表格则各列宽度与 `scroll.x`)、行高无错位;字数与超限提示;保存成功 toast 讲结果;
  - 玩家六合彩页 **375 与桌面(1440)**、**昼夜两模式**:入口有 / 无两态、弹层(移动底部抽屉 / 桌面居中)三态、表格窄屏可横滑不撑宽页面;与后台预览排版一致;
  - 两端控制台零报错(在 `next dev` 上看)。
- [ ] 全量:`npx tsc --noEmit` / `npm test`(开工实测基线)/ `npm run docs:check` 全 `EXIT=0`;新增 E2E 进聚合器(`test/regressionCoverage.test.ts` 会查)、对 `betting_test` 跑一轮全过、残留 0;`SKIP_HTTP=1 npm run test:rewards` 一轮。

## 5. 文件触碰面

```
prisma/schema.prisma                                  (只加一个模型)
src/lib/reporting.ts                                  (登记新表)
src/lib/                                              (渲染配置模块 · 规则读写服务,均新文件)
src/lib/lotteryPlayerSpec.ts                          (只加 hasRules)
src/app/api/lottery/draws/route.ts                    (取存在性)
src/app/api/lottery/                                  (新:玩家规则原文路由)
src/app/api/admin/lottery/                            (新:后台规则读写路由;不碰 route.ts)
src/app/admin/lottery-config/                         (新 Tab)
src/app/lottery/[code]/LotteryPlay.tsx                (入口 + 弹层)
src/app/globals.css                                   (新基元)
package.json · package-lock.json
test/ · scripts/e2e-*.ts(新)· 聚合器登记
docs/{data-model,modules,product-architecture,design-system,flows}.md · docs/features.gen.py · docs/features.xlsx
docs/campaigns/2026-09-11-六合彩修复/verify/t16/      (新)
```
**不碰**:`src/lib/lotteryConfig.ts` · `src/lib/lottery.ts` · `src/app/api/admin/lottery/route.ts` · `.claude/rules/*` · `docs/knowledge-base-player.md` · `docs/CHANGELOG.md` · 本机 `betting` 库。

## 6. 规矩摘要

- **开工第一步**:`git -C /Users/luckin/Documents/AI/betting-saas status --short -- prisma/schema.prisma package.json package-lock.json src/lib/reporting.ts src/lib/lotteryPlayerSpec.ts src/app/api/lottery src/app/admin/lottery-config "src/app/lottery/[code]" src/app/globals.css` 与 `git -C /Users/luckin/Documents/AI/betting-saas diff HEAD -- prisma/schema.prisma` —— 有在途就停下来回报。
- **从当前 master 起分支**(显式写 `master`),独立 worktree;`.env` 可软链,**`node_modules` 不许软链**(§3.5)。
- **Bash 工具是 zsh**:变量不拆词,测试文件逐个写;`$变量` 紧挨 `:` 或中文写 `${变量}`;采证 `cmd > f 2>&1; echo "EXIT=$?"`;正文含反引号或 `$` 的脚本先用带引号的 here-doc 写成文件再跑;输出里不打印库址与密钥。
- **证伪期间用备份临时覆盖 `prisma/schema.prisma` 的那几秒里,绝不跑 `db push` / `generate`**;对 `betting_test` 不跑 `db push`(§3.6)。
- 提交进仓库的脚本不许写死本机绝对路径;只 `git add` 自己的路径,暂存区校验与 commit 同一条命令;不合并、不推、不动 master;守卫红了三不许一必须;证伪各自 `cp` 新备份,恢复不用 git、恢复后 `cmp`;e2e 不许裸跑、写库只在 `betting_test`。

### 提交
```
六合彩 T16:玩法规则(独立小表 + 同一份渲染配置 + 后台 Tab 预览 + 玩家页入口与弹层;不渲染 HTML 与图片)
```

## 7. 验收方式

- 指挥官在独立 worktree 检出提交,试合到当前 master 跑三绿(独立 `node_modules`),读构建留证、恶意样例证伪与实机物证,按 §4 逐条对。
- **回报固定五段**:① 做了什么 ② 物证 ③ 停下来的问题 ④ 未做的与原因(含「合入后主树要装依赖」原样提醒)⑤ 自曝。**第一句声明档位与理由。**
