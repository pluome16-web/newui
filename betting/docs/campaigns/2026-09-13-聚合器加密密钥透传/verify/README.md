# T01 验证物证索引

> 所有文件都已按「不含真密钥 / 不含真库址 / 不含假钥匙原文」扫过(逐文件计数为 0;`03-证伪-F3.txt` 里的两个 `postgresql://x@localhost/betting` 是守卫夹具里的假串)。
> 条件:聚合器一律在子 shell 里以 `env -u CUSTODY_ENC_KEY -u CUSTODY_ENC_KEY_OLD SKIP_HTTP=1` 跑,输出首行自证「子shell内 CUSTODY_ENC_KEY 变量数=0」。

## 第一轮(提交 `06614339`:只补缺)

| 文件 | 是什么 | 结论 |
|---|---|---|
| `01-修前-聚合器-shell无密钥.txt` | 修前(`16185c26`)聚合器原样跑 | `EXIT=1`,3 步通过,第 4 步「SGPay 法币充值 E2E」红在「CUSTODY_ENC_KEY 未配置」 |
| `03-证伪-F1.txt` | 拆掉聚合器顶层 `fillEnvFromFile(...)` 调用 | 红 1 条(接线),报错点名 CUSTODY_ENC_KEY |
| `03-证伪-F2.txt` | 白名单里拿掉 `CUSTODY_ENC_KEY` | 红 6 条,首条「加密层读 CUSTODY_ENC_KEY,而聚合器的补缺白名单…里没有它」 |
| `03-证伪-F3.txt` | 补缺改成整份加载 .env 的键(反例) | 红 2 条,「补缺把白名单外的键带进了聚合器进程:DATABASE_URL, …」 |
| `03-证伪-F4.txt` | 聚合器自己 `Object.assign(process.env, 整份 .env)`(反例) | 红 1 条,「出现了整份加载环境的写法 —— .env 里的 DATABASE_URL(betting)会进聚合器进程」 |
| `04-修后-聚合器-shell无密钥.txt` | 第一轮修后聚合器 | `EXIT=1`,72 步通过;SGPay / 密码找回 / 账号安全 / 登录提醒 全绿;第 73 步「账本自洽核对 E2E」红(09-05 残留凭证,见下) |
| `05-对照-master-shell有密钥.txt` | master `16185c26` + shell 里 export `.env` 那把 | `EXIT=1`,72 步通过,同样红在第 73 步;与 `04` 逐步状态完全一致(`diff` 为空) |

第 73 步那条红当时查明是 `betting_test` 里一条 2026-09-05 的单腿 `ADJUSTMENT`(-100)。指挥官已按 PO 批准删除(台账 D-214),第二轮跑前只读复核全库不相抵凭证 **0**。

## 第二轮(§8:不一致拒绝运行 · 夹具去掉自编钥匙)

| 文件 | 是什么 | 结论 |
|---|---|---|
| `02-新守卫-修后.txt` | `test/e2eEnvFill.test.ts` + `test/providerIntegrationFixture.test.ts` | 21/21 |
| `06-拒绝-shell假钥匙.txt` | 子 shell `CUSTODY_ENC_KEY=<假值>` 跑聚合器 | `EXIT=1` · 耗时 0 秒 · 起过步骤 0 个 · 假值原文命中 0 |
| `06-拒绝-shell空串.txt` | 子 shell `CUSTODY_ENC_KEY=`(空串)跑聚合器 | `EXIT=1` · 起过步骤 0 个 |
| `07-证伪-F5.txt` | 拆掉聚合器顶层的拒绝退出 | 红 1 条,「顶层没有『ENC_FILL.reject 非空就打印 rejectMessage 并 process.exit(1)』」 |
| `07-证伪-F6.txt` | 同一句退出挪进 `main()`、排到第一处 spawn 之后 | 红 1 条,「拒绝退出排在第一处 spawn 之后 —— … 再退出为时已晚」 |
| `07-证伪-F7.txt` | 纯函数:空串不再判拒绝 | 红 1 条,「shell 里 CUSTODY_ENC_KEY 是空串而 .env 里有值,却没被判成拒绝」 |
| `07-证伪-F8.txt` | 夹具把 `process.env.CUSTODY_ENC_KEY ??= '<专用值>'` 加回来 | 红 1 条,「模块顶层又碰了 CUSTODY_ENC_KEY —— 夹具不许给加密密钥兜底」 |
| `08-第二轮-聚合器-shell无密钥.txt` | 第二轮修后聚合器(跑前不相抵凭证 0) | `EXIT=1`,38 步通过,**第 39 步「密码找回 E2E」红**(见下,与本单改动无关) |

### 第 39 步那条红:测试夹具自己留下的状态,只报不修

失败断言:`⑦ 客服发起协助重置成功 —— 你今天已协助重置 1 次,达到上限(1 次/天)`,连带 ⑦ 后续 4 条。

只读查 `betting_test` 与源码得到的完整链条:
1. `scripts/e2e-password-reset.ts` 第⑦组末尾把共享夹具租户的 `agentResetDailyMax` 改成 **1**(测「超过上限被拦」),
   靠 `onCleanup` 在收尾时改回 10、并删掉自建玩家;
2. 但 `main()` 结尾自己调了 `process.exit(failed)` —— 进程当场退出,`runE2E` 在 `main` 返回之后才跑的清理**一次都没执行**(成功路径上;异常路径才会跑);
3. 于是上限停在 1、协助重置令牌留在库里,而用量按**滚动 24 小时**、按**操作员**数;
4. 夹具租户有 **2 个操作员**,脚本用不带排序的 `findFirst` 取操作员:
   15:55 那轮(第一轮修后)取到甲 → 上限 10 → 过,留下上限 1 + 甲的令牌;
   15:59 那轮(master 对照)取到乙 → 乙当天 0 次 < 1 → 过,留下乙的令牌;
   16:21 这轮再取到二者之一 → 1 ≥ 1 → 红。
   库里对应:协助令牌两条(15:55:40 甲 / 15:59:21 乙)· `e2e-pwreset` 玩家 15:55 / 15:59 / 16:21 三批各 6 个都没删 · 当前上限 = 1。

后果:在这两个令牌满 24 小时之前,本机聚合器都会停在第 39 步,第 40 步起(账号安全 / 登录提醒 / … / 账本自洽核对 …)**本轮没跑到,是没覆盖,不是绿**。
同形态(`runE2E` 包着、`main` 里却自己 `process.exit`):`scripts/e2e-login-alert.ts:347`、`scripts/e2e-category-override.ts:100`
—— 前者留下了 15:59 那批 9 个 `e2e-loginalert` 玩家(它开局会清上一批,所以只剩最近一批);后者开局也会清覆盖行,危害较小。

每次证伪都现做字节备份、恢复不用 git、恢复后 `cmp` 一致,收尾扫 `FALSIFY` 残留为 0。
