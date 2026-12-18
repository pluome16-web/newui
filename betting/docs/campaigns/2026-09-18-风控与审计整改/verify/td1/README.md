# TD1 取证 · `docs/flows.md` 拆出六合彩一节

> 档位 T1(只改文档,无产品行为变化)。原始日志都存成 `.log`(被忽略,不进 git),本文件只放摘要。

## 搬了哪一节(我选了 X,因为 Y)

**选了「六合彩(投注池 + 手动开奖 + 多人审核 + 自动结算)」**(任务单推荐项),因为:体量大(32,414 字节)、边界清楚(原 `flows.md` 第 331–512 行,只有这一个二级标题、没有节内 `##`/`###`)、与本批提现 / 认证 / 风控改动无关,且核完引用后没有任何活文档 / 代码 / 守卫指到这一节内部,搬它零牵连。

| | 改前 | 改后 |
|---|---|---|
| `docs/flows.md` | 312,210 字节(305 KiB) | **280,190 字节(273.6 KiB)** ≤ 285 KiB 目标 |
| `docs/flows-lottery.md`(新) | — | 32,815 字节(32.0 KiB):4 行文件头 + 32,414 字节正文 |

`flows.md` 原位置:节标题保留,下面只留一段指针(指向 `flows-lottery.md`)。新文件头说明「本文是 `docs/flows.md` 的分册」及拆出日期与原因,正文从第 5 行起是原节全文(含 `## ` 节标题、表格、勘误行)。

## 正文逐字搬的证据

`verbatim-proof.log`:改前 `flows.md` 第 331–512 行(测量前 `cp` 存下的备份)与新文件第 5 行起逐字节比较,`DIFF: empty (byte-identical)`,`EXIT=0`(32414 = 32414 字节)。
证伪 `falsify-F1.log`:把新文件正文里一个词改掉(「手动开奖」→「手动开炸」),同一条比较命令 `DIFF: non-empty`,并点名到被改的那一行,末行 `EXIT=1`;恢复只用改前 `cp` 的字节级备份(恢复命令里没有 git),`cmp` 回读 `RESTORE_CMP=0`,恢复后重跑证明命令回到 `EXIT=0`。

## 引用清单(逐条处理)

取数命令:

```
grep -rnI "flows" src scripts test .claude CLAUDE.md          # 代码 / 守卫 / 规则文本
grep -rnI "flows" docs --include='*.md' -l                     # 文档,排除 campaigns / CHANGELOG / changelog / releases / archive / reviews / inventory / prd 后剩 10 份
grep -rnI "六合彩(投注池" .                                    # 按节标题找
```

| 引用方 | 指向 | 处理 |
|---|---|---|
| `docs/modules.md` 的 `flows.md#充值` / `#提现` / `#投注结算` / `#奖金` | 别的节 | 不动(都不在被搬的那一节里) |
| `docs/change-map.md`(`flows.md`「放松管控判定」「一笔注怎么算出返水」· `flows.md#提现`)· `docs/product-architecture.md`(「人工入账统一入口」「操作员账号安全」「五层继承的残余」等)· `docs/data-model.md`(`flows.md#账户类触发`) | 别的节 | 不动(逐个用 `grep` 核过,标题都不在 331–512 行) |
| `docs/operations.md` · `handover-deployment.md` · `review-protocol.md` · `roadmap.md` · `decisions.md` · `handover/dev-onboarding.md` | 只出现 `flows.md` 文件名(或 `.gitea/workflows/` 这类同名子串) | 不动 |
| `src/lib/gamePlane.ts` · `src/integrations/elitehubz/wallet.ts` 的注释 | `flows.md`「五层继承的残余」/ 三方钱包各节 | 不动(不是被搬的那一节) |
| `test/` 里读 `docs/flows.md` 的守卫 | 只有 `docsEvidenceSize.test.ts`(读体积、断言扫描面里有 `docs/flows.md`)| 不动;它正是要变绿的那条,`docs/flows.md` 仍在扫描面里 |
| `test/docFacts` 一类扫全部 `.md` 的守卫 | 扫描面 = 已跟踪 ∪ 未跟踪未忽略,新文件自动纳入 | 不动;全量通过 |
| **`docs/modules.md` §8.5 六合彩** | (原本没有「流程」一行) | **新增一行**「流程:`flows-lottery.md`」——让找六合彩链路的人从模块表直达分册 |
| `CLAUDE.md` · `.claude/rules/*.md` · `.claude/hooks/remind-doc-sync.sh` | 都只写「`docs/flows.md`」整体,没有指到被搬那一节的具体锚点 | **不改**(规矩文本,改要 PO 过目);见回报第 ③ 段「无」 |
| 冻结类文档:`docs/prd/*`(如「`flows.md` 六合彩一节」「`flows.md` 第 326 行附近」)、`docs/campaigns/*`、`docs/CHANGELOG*` / `docs/changelog/*`、`docs/releases/*`、`docs/reviews/*`、`docs/inventory/*` | 部分按「`flows.md` 六合彩一节」的口吻指到这一节 | **不动**:定稿即冻结 / 历史记录,改它们是改历史;读者顺着 `flows.md` 里那段指针就能找到分册 |

被搬正文里的节内相对引用(「见下『续跑』」「见上『收尾』」)两处都在这一节内部,随节一起搬走仍然成立。

## 完成判据

| 判据 | 结果 | 日志 |
|---|---|---|
| 基线 `npm test`(改前) | `# tests 7582` / `# fail 1`,唯一红 = `docs/ 下不许出现白名单以外、超过 300 KiB 的文件`(与任务单预期一致) | `baseline-npm-test.log` 末行 `EXIT=1` |
| `wc -c docs/flows.md` ≤ 292 KiB(目标 285 KiB) | 280,190 字节 = 273.6 KiB | 见上表 |
| 新文件 ≤ 300 KiB | 32,815 字节 | 见上表 |
| `npm run typecheck` | 绿 | `typecheck.log` 末行 `EXIT=0` |
| `npm test`(改后) | `# tests 7582`(不变)/ `# fail 0` | `after-npm-test.log` 末行 `EXIT=0` |
| `npm run docs:check` | 绿(`docs:sync` 无 AUTO 块变化) | `docs-check.log` 末行 `EXIT=0` · `docs-sync.log` 末行 `EXIT=0` |

没有把 `docs/flows.md` 加进 `docsEvidenceSize` 的白名单;没有改任何测试、代码、`CLAUDE.md`、`.claude/rules/`、CHANGELOG。
