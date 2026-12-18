# T03 · 修 `e2e-withdraw-tracking` 常红 + 跑通聚合器一次

> 粘进**新会话**第一条消息。自包含。小单,预计一轮。

## 1. 背景

`npm run test:rewards`(回归聚合器)自 2026-09-02 起在 master 上是**红**的,断在
`scripts/e2e-withdraw-tracking.ts`:抛「这条链此刻没有出款代币,提现暂不可用」。

根因不是环境:资金第二轮盘点 #1(提交 `50be479`)要求**建单那一刻把出款代币的合约与小数位钉进单据**,
它跟着改了五个 E2E 夹具,**唯独漏了这一个**。对照 `scripts/e2e-withdrawal-concurrency.ts:63`
的写法(`payoutTokenContract: networkConfig(NETWORK).payoutToken?.contract ?? ''`)。

**聚合器遇错即停**,所以断点之后的 31 条服务层与 7 条 HTTP 用例这两天覆盖为零 ——
T02 是绕开聚合器逐条跑才拿到 HTTP 证据的。CI 里有这个闸(`.gitea/workflows/deploy.yml` e2e job),
但 CI 只在**推 master 时**触发,而本地攒了 14 个提交两天没推,所以闸没响。

## 2. 范围 · 明确不做

- 修 `scripts/e2e-withdraw-tracking.ts` 的夹具,让它带上出款代币合约/小数位(照并发那个脚本的写法);
- **跑通整个 `npm run test:rewards` 一次**,输出留档;
- 数同类:`grep` 其余 e2e 脚本建提现单的地方,确认没有第三个漏网的(**这一步不许省** —— 漏一个就是同一个洞);
- **不做**:不改产品代码(除非查出漏的是产品侧而非夹具,那种情况停下来回报,不自行扩大范围)·
  不推远端 · 不动别的会话在途文件。

## 3. 交付物

- `scripts/e2e-withdraw-tracking.ts`(修好的夹具)
- `docs/reviews/evidence-2026-09-04-资金补验/test-rewards-full-after.txt`(聚合器全量输出,末行 `EXIT=$?`)
- CHANGELOG 一条

## 4. 完成判据

1. `npm run test:rewards` **EXIT=0**,输出里服务层与 HTTP 段的条数都对得上(不是断在中途);
2. 数同类的结果写进回报:扫了哪些脚本、有没有第三个漏网的;
3. `npm run typecheck` 与 `npm test` 绿;
4. 采证按纪律:`cmd > file 2>&1; echo "EXIT=$?"`,**不用 `| head`**,不看后台通知的退出码(它拿的是外层 shell 的)。

## 5. 文件触碰面

`scripts/e2e-withdraw-tracking.ts` · `docs/reviews/evidence-2026-09-04-资金补验/`(新增一份)· `docs/CHANGELOG.md`。
跑聚合器需要起实例:**不在主工作树 `npm run build`**;按 T02 输入包 §4 的做法(独立 worktree)或复用现成的 `.next-verify`
——**起前确认没有别的会话正在构建它**(2026-09-04 实撞:撞进别人构建窗口,拿到半截产物)。

## 6. 规矩摘要

提交只 `git add` 自己动过的路径(**禁 `-A`**)· 不 push · `git checkout/restore/stash` 禁用 ·
数据库只 `betting_test` · 别人在途文件不碰,由此引起的文档漂移不修也不 `docs:sync`。

## 7. 验收方式

PO 看聚合器 EXIT=0 的原始输出即可,不单开验收会话。**本单合入后才冻结窗口开 G1 补验关卡** ——
G1 的验收会话会跑聚合器,现在开它会红在一条不属于考纲的用例上。
