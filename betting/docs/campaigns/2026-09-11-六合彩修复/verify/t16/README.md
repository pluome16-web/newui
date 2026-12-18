# T16 物证摘要(玩法规则)

原始输出存成同目录 `*.log`(被 `.gitignore` 忽略,只在执行 worktree 本机);这里只提交摘要、SQL 与实机记录(`docs/review-protocol.md` §10)。

## 依赖与构建(D-172 R-3,顺序承重)

| 步骤 | 结果 |
|---|---|
| worktree 里 `node_modules` 核验 | 开工时是**实目录不是软链**(来历不明),照派单删掉重来:`npm ci` EXIT=0(`01`) |
| 装包 | `npm install --save-exact react-markdown@9.1.0 remark-gfm@4.0.1` EXIT=0(`02`);`package.json` 为确切版本 |
| `prisma generate` | 只写进本 worktree 的 `node_modules/.prisma`(`lotteryRuleDoc` 命中 24 次);主树共享客户端命中 0 次(`03`) |
| 生产构建 `NEXT_DIST_DIR=.next-verify npx next build` | 第一次 EXIT=0(`13`);页面改完后按最终代码**重建一次** EXIT=0(`19`),`/admin/lottery-config` · `/api/admin/lottery/rules` · `/api/lottery/rules` · `/lottery/[code]` 均在产物清单里。构建自动往 `tsconfig.json` 加的 `.next-verify/types` 已按备份还原(`cmp` 一致) |
| 未跑 `prebuild` | 本机默认 `python3` 没有 `openpyxl`、`/usr/bin/python3`(3.9)读不了 `features.gen.py` 的长行 → 直接跑 `next build`;`features.xlsx` 用 scratchpad 里单独建的 venv 重生成 |

## 测试库建表(不 `db push`)

- `04-migrate-diff-before.sql`:预览 = `ChainScanStatus` 删两列(在途分支的,**不动**)+ `LotteryRuleDoc` 建表 + 唯一索引。
- `05-create-lottery-rule-doc.sql`:只摘本单两句,`prisma db execute` 执行成功(`06`)。
- `07-migrate-diff-after.sql`:复查只剩 `ChainScanStatus` 那两列。本机 `betting` 未碰。

## 三绿(最终代码)

| 项 | 结果 |
|---|---|
| `npx tsc --noEmit` | EXIT=0(`16`) |
| `npm test` | EXIT=0 · **5345 / 5345**(`17`;开工后第一轮 5344 条红 3 条:路由计数文档 196→198、xlsx 未重生成、新 E2E 未登记档位 —— 三处都是真该补的,已补) |
| `npm run docs:check` | EXIT=0(`18`) |

## 渲染安全证伪(`12-falsify-summary.log`,每例新鲜备份 → 注入 → 只跑相关测试 → `cp` 恢复 → `cmp` 一致)

| 例 | 注入的破坏 | 红在(点名) |
|---|---|---|
| F0 测量工具 | 加 `rehype-raw` **且**去掉允许清单(完全不安全) | 12 条:`<script>` / `<img onerror>` / markdown 图片 ×3 / iframe / style / svg / 表格里的 HTML / 「原始 HTML 原样显示成文字」/「图片」。报错正文里出现了真 `<script>alert(1)</script>` 元素 —— 断言看得见它 |
| F1 | 只加回 `rehype-raw`(清单保留) | 「原始 HTML 原样显示成文字 —— 加回 rehype-raw 这条就红」 |
| F2 | `img` 放进允许清单 | markdown 图片 ×3 +「图片:允许清单里没有 img」 |
| F3 | 放行 `javascript:` | javascript 链接 5 种写法 +「危险链接丢掉链接、保留文字」 |
| F4 | 后台预览直接引 `react-markdown` 另配一份 | 「渲染配置只有一份」×2(直接引用 / 后台没渲染共用组件) |
| F5 / F5b | `lottery.ts`(placeBets)/ 下注路由引规则服务 | 读者白名单 +「热路径不读规则」点名对应文件 |
| F6 / F6b | 首屏接口调 `getRuleDoc` / `hasRuleDoc` 连原文一起选 | 「首屏接口只问『有没有』,不读原文」 |
| F7 | 入口不看 `hasRules` | 「接线:玩家入口只在配了规则时渲染」 |
| F8 | 上限 20,000 → 20,001 | 「上限 20,000 字」 |
| F9 | 录号权限也能改规则 | 「权限:读写都要 lottery.manage」 |
| F10 | 玩家规则接口从查询串取租户 | 「玩家原文接口:租户取自会话」 |
| F11 | `hasRules` 缺省成 true | 「玩家首屏:hasRules 不传 = false」 |

`rehype-raw@7.0.0` 装在 scratchpad 的独立目录里供 F0/F1 引用,**没有进本 worktree 的依赖**。

## E2E(`betting_test`,实例 = 本 worktree 的 `.next-verify` 生产构建,`lsof` 核过 cwd)

| 脚本 | 结果 |
|---|---|
| `e2e-lottery-rules.ts`(新,已进聚合器 HTTP 段 + `dbScriptScopes` 两档登记) | 第一次 8/8(`14`);最终构建上再跑 8/8(`24`) |
| `e2e-lottery-history.ts`(T15,首屏接口被本单改过) | 16 组全过(`24`) |
| `e2e-lottery-http.ts` | 9 组全过(`24`) |
| `e2e-lottery.ts`(非 HTTP 结算链路) | 55 断言全过(`23`) |
| 残留 | `lot-rules-*` / `lot-hist-*` / `lot-e2e-*` / `lot-http*` / `bf-*` 租户均 0;无主规则行 0;实机夹具已删 |

## `SKIP_HTTP=1 npm run test:rewards`(**没有跑完整一轮**)

- 第一轮(`20`):红在第 8 步「补漏 ×2 E2E」(期望缺口 1,实际 89 —— 全库扫描,撞上别的会话同时写库);单独重跑 7 组全过(`21`)。
- 第二轮(`22`):前 21 步全绿,红在「活动报名制 E2E」⑧「本期开始前就报名的人,本期要发」。**在 master `09fe1584` 的独立 worktree 上同一脚本同样红**(时间 2026-09-14 周一 00:28,UTC+8),与本单无关;聚合器遇红即停,之后的步骤本轮没跑到 —— 其中与本单相关的六合彩三条已单独跑过(上表)。

## 实机

见 `15-live-verify.md`(后台 1350 / 1920 · 玩家 375 / 1440 · 昼夜 · 三态 · 有入口 / 无入口)。
