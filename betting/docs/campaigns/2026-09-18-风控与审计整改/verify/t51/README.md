# T51 · 收款地址黑名单 · 取证索引

## 文件

| 文件 | 内容 |
|---|---|
| `F1.md` … `F9.md` + `F3b.md` | 证伪各一份,末行 `EXIT=1`(E2E 判据的退出码);每份里有 E2E 层与单测层两段错误文案,并逐条核对「点名的正是被拆的那一项」 |
| `live-ui.md` | 实机验收:后台一节(空态 / 有数据 / 添加 / 重复 / 移除二次确认 / 置灰说明 / 平台侧被拒)与玩家页(桌面 + 手机 375 的拒绝话术 DOM 证据),1350 / 1920 的列宽、`scroll.x`、行高、控制台 |
| `rule-text-proposal-blacklist.md` | 规则文本拟改稿(黑名单那半 + 与 T53 合并后的整段),**不改 `.claude/rules/` 本体** |

## 证伪的做法

- 每份先把要改的文件 `cp` 成字节级备份(放在被忽略的目录),注入破坏,跑判据,**只用这份备份恢复**(恢复命令里没有 git),恢复后回读锚点并 `filecmp` 字节比对,备份即删。顺序跑,证伪期间不起构建、不起实例。
- 判据两层:**E2E**(`scripts/e2e-withdrawal-address-block.ts`,自建 3 个租户,走真实路由处理函数,跑完删净)+ **单测**(`npm test`)。
- 单测层的基线是绿的才有意义:功能清单 xlsx 与 `ROWS` 的一致性守卫在本单里**注定红**(任务单要求只改 `features.gen.py`、不提交 xlsx,由指挥官合并后统一重生成),所以证伪期间在工作树里**临时**重生成了 xlsx(不提交),证伪结束后按字节备份还原。

## 一条自曝级发现:第一版单测守卫对 5 个注入是瞎的

第一轮单测层证伪里,F1 / F2 / F3b / F5 / F9 **五份单测层全绿**(E2E 层都红)。原因是同一个形状:守卫断言「`findBlockedAddress(` 出现过」,而注入是 `if (false && …)` / `if (Date.now() < 0) await …` / 写入时不用规范化后的值 —— 字符串都还在,指的东西变了(纪律 ②ˣ,规则里 `if (false && overBetLimit(...))` 的旧教训)。
已把守卫收紧成「判定直接构成 if 条件、命中后直接走审计再抛、写入与查询真的用规范化之后的值、移除与添加的审计无条件执行」,然后**全部十份重跑单测层**:每份恰好红在点名对应项的那一条上(F4 另有租户隔离红线守卫一并红)。上面各份 `.md` 的单测层段是**收紧之后**那一轮的结果。

## 收尾判据(在提交之后的树上跑,详见回报 ②)

`npm run typecheck` · `npm test` · `npm run docs:check` · `scripts/e2e-withdrawal-address-block.ts`(betting_test)· 本单碰过的既有 E2E(`e2e-withdrawal-address-cooldown` / `e2e-promo-withdrawal-holds` / `e2e-password-reset`)。
`npm test` 里的 xlsx 一致性那一条在提交树上红(见上),临时重生成 xlsx 后 `# tests 7497` / `# fail 0` / `EXIT=0`。
