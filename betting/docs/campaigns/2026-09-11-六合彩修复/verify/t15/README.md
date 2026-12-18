# T15 物证摘要 · 历史开奖批量导入

> ⚠️ **勘误(2026-09-13 晚,D-222 返修)**:下文 §4 的「春节表 102 次证伪」、§5 里「年界不一致提示」那一格、§8「春节表出处」
> 描述的是**第一版**(提交 `9707deb0`)。PO 当晚定:导入历史的生肖年全部依赖运营配置的年份映射,**不内置春节日期表**,
> `src/lib/lunarNewYear.ts` 与其单测已删除;`hko-lunar-new-year.txt` 保留作为那一版的取数记录,**已不对应任何代码**。
> 返修后的物证见文末 **§9**(第一版的数字原样留痕,不删)。

> 执行会话 2026-09-13,worktree `claude/kind-jemison-bbfdf6`,起点 master `c11d99c0`。
> 原始输出是同目录的 `*.log`(被 `.gitignore` 挡在 git 外,只留本机),按 `docs/review-protocol.md` §10 这里只放摘要 + sha256。
> 终点哈希 = 本目录随之提交的那个提交。

## 1. 三绿与回归

| 命令 | 退出码 | 关键数 | 原文(sha256 见 §7,只认那一份) |
|---|---|---|---|
| 开工基线:master 原样在独立 worktree 跑 `npm test` | 0 | tests 5096 · pass 5096 · fail 0 | `baseline-npm-test-master.txt`(摘要已进 git) |
| `npx tsc --noEmit` | 0 | 无输出 | `final-typecheck.log` |
| `npm test` | 0 | tests 5135 · pass 5135 · fail 0(比基线多 39 条,全是本单新增) | `final-npm-test.log` |
| `npm run docs:check` | 0 | 清单与代码一致 | `final-docs-check.log` |
| `SKIP_HTTP=1 npm run test:rewards` | 见 §6 | 见 §6 | `final-test-rewards.log` |

## 2. 数据库(只动 `betting_test`)

- `db push` 前预览 `db-push-preview-before.sql`:只有 `CREATE TABLE "LotteryHistoryDraw"` + 两条索引(一条唯一)。
- `prisma db push --skip-generate`(无 `--accept-data-loss`)最后一行:`Your database is now in sync with your Prisma schema.`
- 推后预览 `db-push-preview-after.sql`:`-- This is an empty migration.`
- 本机 `betting` 与主树 `generate` **未做**(派单:指挥官合入时做)。

## 3. E2E(HTTP 层,`scripts/e2e-lottery-history.ts`,实例 = 本 worktree `next dev` 连 `betting_test`)

13 组全部通过(`e2e-lottery-history.log`):
① 新站玩家近期开奖为空(复现问题)· ② 含错行整批不导、零落库 · ③ 已结算那天拒、作废 / 冲正那天可导入 ·
④ 导入 7 期、生肖按各自年份、不一致提示 2 行仍可导、审计记条数与期号范围 · ⑤ 玩家接口合并、按日期倒序 ·
⑥ 期号重复 / 与已导入同日 / 本批同日都拒 · ⑦ 只读账号列表 200、四个写接口 403 · ⑧ 跨租户列表看不到、改删 404 ·
⑨ 编辑跨春节生肖随之变、冲突改法被拒、审计留改前改后 · ⑩ 导入 + 编辑前后后台报表 · 仪表盘 · 平台报表 · 六合彩盈亏 · 返水 · 风控一个数不变 ·
⑪ 后建的同日已结算正式期次:玩家端只显示正式那条、后台标覆盖 · ⑫ 删除后玩家端消失、资金面不变 · ⑬ 三种动作各一条审计。
跑完残留:夹具租户 0、导入行 0、夹具账号 0。

## 4. 证伪(每条:新鲜备份 → 改坏 → 跑 → 核对报错点名被拆的那一项 → 备份恢复 + 字节比对)

- **单测层 13 / 13 成立**(`falsify-unit.log`):期号×已导入 · 期号×本批 · 已结算同日 · 日期×本批 · 日期×已导入 · 年界提示换成宽容版 · 删掉年界提示 ·
  在 `tenantReports.ts` 加一处读新表(白名单点名该文件)· 玩家接口不传导入历史 · 响应体不走合并 · 合并不剔同日导入行 · 页签不渲染 · 接口不复检写权限。
- **E2E 层 3 / 3 成立**(`falsify-e2e-and-lunar.log`):服务层把「已结算」放宽到作废 / 冲正 → ③ 红 · 报表偷读导入表 → ⑩ 红 ·
  ④ 之后抛异常 → 退出码 1 且两个夹具租户照样清干净。
- **春节表 51 年 × ±1 天 = 102 次,全部变红并点名那一年**。其中 **100 次只靠「日期窗口 / 年间隔 / 递增」三条会全绿**(只有 2006−1、2007+1 两次被它们抓到),
  抓住它们的是第四条独立判据「春节是香港时间的朔日」(Meeus 新月公式)与已知日期。

## 5. 实机(`next dev` · `betting_test` · 自建验收租户,年界同种子设在每年 1 月 1 日;截图在 `live/`,量数在 `live/live-results.json`)

| 面 | 结果 |
|---|---|
| 后台 1350 | 表格总宽 1200 / 容器 1037 → 横滚(不撤列,admin-design 口径);各列 = 档位值;行高一律 51;页面本身不横滚 |
| 后台 1920 | 表格铺满 1607、不横滚;各列按比例拉伸;行高 51 |
| 只读账号 1350 | 没有导入 / 编辑 / 删除按钮,操作列不渲染,行高 46 |
| 导入预览 | 错行原因逐行可读(号码重复 / 期号已导入 / 同日已有已开奖正式期次 / 表外日期);1 月初那几行出现「配置算作 X 年、春节表算作 Y 年」且仍标可导入;有错时「确认导入」不可点;改原文后旧预览标「原文改过了」 |
| 编辑 / 删除 | 弹窗回填正确;改日期跨春节后生肖年随之变;删除二次确认文案说明不涉及资金 |
| 玩家 375 | 上期号码 · 近期开奖抽屉 · 路单图(大小路 / 单双路 / 家野肖)都含导入数据;跨春节两期生肖不同 |
| 玩家 1440 | 上期号码、侧栏路单图与近期开奖都含导入数据 |
| 控制台 | 6 个场景 + 补拍一次,错误 / 警告 0 条 |

## 6. 回归聚合

`SKIP_HTTP=1 npm run test:rewards`(worktree 读不到 `.env`,测试库地址经 `E2E_DATABASE_URL` 传入,库名含 `betting_test`)→ 退出码 0,
`✅ 全量回归通过(246s)`:typecheck ✓ · 单测 ✓ · 服务层步骤 82 个 ✓ / 0 个 ❌(含「六合彩结算 E2E」)。
HTTP 层按 `SKIP_HTTP=1` 未跑 —— 本单新增的 HTTP E2E 已在 §3 单独对 `next dev` 实例跑过。
第一次跑时「单测」一步红过一次:原因是 `live/` 里两张 1440 宽 PNG 超过 300 KiB(`test/docsEvidenceSize.test.ts`),改存 JPG 后重跑即上面这一份。

## 7. 原文 sha256(本机)

```
1cf8ff6b8940bdde1ddca8a7b7db7a74c449123cc9ce8166172265903448369f  e2e-lottery-history.log
401562d96e8e94b90f48486a128546063338352aac7e1ed9a23d1da744028987  falsify-unit.log
59748fa1255c86d52670c476185ee0a5fcbdda609dfb77ce7fb029df34a080db  falsify-e2e-and-lunar.log
418a5c17f33c70e99b0cc0a07fce69191489cfedc94164bfa903785777c5bd4b  final-typecheck.log
6ee19b240fbd8fe39c9c876e50551ae04cdaaf08189589eff731c2147415d3c4  final-npm-test.log
d37cd59ba46861ec6b2951288da8ae205d686c7b2866eb7bd4932e2554e6f976  final-docs-check.log
14cda52102cebea72d334cb20215715aeea9d19a53d75a12896d88ac581345a4  db-push-betting_test.log
12e3eaf5572477ae84d94a2bf2300d7462b135b1c3926ec7c0167625650ed89e  final-test-rewards.log
```

## 9. 返修物证(D-222 春节表撤掉 + D-223 年界判定收紧)

分支上的提交:`bb88b9e0`(D-222)→ `3e94d075`(合入 master,含 T18;唯一冲突是 `docs/modules.md` 的自动生成块,保留本分支后 `docs:sync` 重算)→ 本节随之提交的 D-223。

**先证明测量工具是对的**(同一探针,运营只配 2026 / 2027 两年,导入 `24/050 2024-05-02`):
- 修前 `probe-unconfigured-before.txt`:预览 ok、生肖年 `DRAGON`(春节表给的)、确认导入成功、落库 1 行;
- 修后 `probe-unconfigured-after.txt`:该行报错(原因是 `requireYearMapping` 那句话,点名 2024)、确认导入整批拒、落库 0 行。

**schema 只改注释**:相对第一版只有模型上 3 行注释变化。对 `betting_test` 跑 `migrate diff`(`rework-migrate-diff.sql`)**不为空**:
它要删 `ChainScanStatus.lagMeasuredAt` / `lagSeconds` 两列 —— 这两列 master、主工作树、本仓库任何提交里都没有,
是别的会话推进测试库的在途结构,**与本单无关,未 `db push`**(推了会把别人的列删掉)。本单自己的表零差异。

**E2E**(`rework-e2e-lottery-history.log`,对本 worktree `next dev` 实例):16 组全过。比第一版多三组:
②′ 没配那一年(早于最早年界 / 漏配下一年)该行报错、整批不导 · ②″ **中间缺一年**:导入那行拒、整批不导,**正式建期同样拒建、原因同一句** ·
⑨′ 快照不回算(改年界后已导入的行不变,新预览按新配置)。「编辑跨春节」改为「编辑跨运营年界」。跑完夹具残留 0。

**证伪**(`rework-falsify.log` + `rework-falsify-rerun.log`):
- 单测层 19 条成立:导入生肖年来源被换掉 · 没配时换成自编文案 · 逐行判定里多一个来源 · 春节表引用回来(点名文件)·
  拆掉第四档 gapYear · 放宽 385 天阈值 · beforeAll 提示改回按公历年 · 建期不再原样抛出那句话 · 其余 11 条沿用第一版(判重三类 / 读者白名单 / 合并 / 接线 / 权限)。
- E2E 层 5 条成立:导入来源被换掉 → ②′ 红 · 拆掉第四档 → ②″ 红 · 已结算放宽到作废 / 冲正 → ③ 红 · 报表偷读导入表 → ⑩ 红 · ④ 之后抛异常 → 两个夹具租户照样清干净。
- **自曝两条不算数、已重跑**:「多一个来源」第一次插在 if / else 中间把语法弄断了,红在无关用例上;「抛异常」第一次锚点还是旧文案,脚本在改文件之前就断言失败(残留备份与现文件字节一致,已删)。重跑后两条都点名成立。

**实机**(`live/`,自建验收租户,年界同种子设在每年 1 月 1 日):
后台 1350 表格 1200 / 容器 1037 横滚 · 1920 铺满 · 各列 120/120/190/90/170/180/170/160 · 行高 51(只读 46)—— **与第一版逐项一致**;
只读账号零按钮;预览里「该年未配置」的错行文案(`2024-05-02` → 「请补一条起点早于 2024-05-02 的年界」,`2028-03-01` → 「2028 年的映射还没配」)替换了原「不一致提示」截图,有错时确认导入不可点;
玩家 375 / 1440 上期号码、近期开奖、路单图照常含导入数据;6 个场景控制台错误 / 警告 0 条。

**三绿与回归**(合入 master 之后、D-223 改完的工作树):

| 命令 | 退出码 | 关键数 | 原文 |
|---|---|---|---|
| `npx tsc --noEmit` | 0 | 无输出 | `rework-typecheck.log` |
| `npm test` | 0 | tests 5201 · pass 5201 · fail 0(合入 master 后的基数) | `rework-npm-test.log` |
| `npm run docs:check` | 0 | 清单与代码一致 | `rework-docs-check.log` |
| `SKIP_HTTP=1 npm run test:rewards` | 0 | `✅ 全量回归通过(268s)`;步骤 82 ✓ / 0 ❌ | `rework-test-rewards.log` |

```
418a5c17f33c70e99b0cc0a07fce69191489cfedc94164bfa903785777c5bd4b  rework-typecheck.log
bd96d3e4f4aa13080f9a8bc68ee4ae8ef1b1cc6d6676c076be6a1983513b3a68  rework-npm-test.log
398b08faaa8c3d75d8392b5aa3b83e6d10c2d7403a581e7ff59dade32ccd663f  rework-docs-check.log
e6b7f0f73c6ce4ee2e712e9a0770b981a45f0dece16f0232dd7b886736a12787  rework-test-rewards.log
f12054e614bc3c0db0b7bf4d56443b42c9c09c10cb7679d67a3e16882d63bbba  rework-e2e-lottery-history.log
77bd8a194af999808216fb62539214e93b0e27449f98dd6235558e07af1a9d34  rework-falsify.log
5be97ccf3479ac235c19f5ce67c3be5b1da4b0eee586bdbcfedbda9f6a6f0d97  rework-falsify-rerun.log
```

## 8. 春节表出处(⚠️ 已作废,见顶部勘误)

`hko-lunar-new-year.txt`:香港天文台《公曆與農曆日期對照表》逐年文本版 1999–2051 共 53 份,每份「正月」恰好一行;
表内收 2000–2050,与 `src/lib/lunarNewYear.ts` 逐年机器比对 51 年、不一致 0。
