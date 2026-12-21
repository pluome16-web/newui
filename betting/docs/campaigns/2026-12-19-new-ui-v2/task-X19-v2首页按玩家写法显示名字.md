# X19 · /v2 首页与顶栏按玩家自己的写法显示名字(验收后续 N1 · A 档 · T1)

> 来源:PO 验收会话 `REVIEW-new-ui-v2-2026-12-21.md` N1 + `FOLLOWUP-new-ui-v2-2026-12-21.md` §3(在分支 `claude/charming-gauss-oyhvgt`),PO 裁定「按你建议来」(D-729):开单,不挡 PR #1 合并,**首次上生产 / 给真实玩家开 /v2 之前必须合入**。派单模式:自动(协议 §8)。

## 1. 背景

注册 `RvBig…`,`/v2` 首页(375)与顶栏(1440)显示 `rvbig…`;`/v2/me` 与旧站显示原样。
原因:`src/app/v2/layout.tsx:27` 的 `currentMember()` 返回 `user.username`(注册时转小写的登录名);原样写法在 `user.displayName`。
已有先例:`src/app/v2/me/page.tsx:83` 与 `src/app/(member)/layout.tsx:47` 都写 `user.displayName || user.username`。

## 2. 范围 + 明确不做

**做:**
1. `currentMember()` 给显示用的名字取 `user.displayName || user.username`(与上面两处同一写法)。`HomeMobile.tsx` / `PcFrame.tsx` 只拿它显示 —— 动手前 grep 一遍 `currentMember` 的全部消费方,**逐个确认都只用于显示**;有拿它当登录名 / 键用的就停下报。
2. 测试:① 修前红、修后绿:displayName 有大写时显示原样;② `displayName` 为空(null / 空串)时回落到 `username`;③ 钉接线:layout 里给前端的那个名字来自这条取法(不是只测一个纯函数)。

**不做 / 遇到即停:**
- 不改注册、登录、改名接口;不改 `username` 的小写规则;不改旧站。

## 3. 交付物

改动 + 测试 + `verify/X19/`(summary + 截图 + 日志)。

### 文档回写(照 CLAUDE.md Doc Maintenance 表逐行过)

| 表里那一行 | 本单 | 说明 |
|---|---|---|
| 单一事实源那一份 | 视情况 | A 档只回单一事实源;若 `docs/design-system.md` / frontend-aurora「新玩家前端 /v2」节写了名字取法就核一遍,没写就不动 |
| `docs/CHANGELOG.md` | ❌ 免 | A 档,提交说明即记录 |
| 其余各行 | 不适用 | 无 schema / 流程 / 部署变更 |

## 4. 完成判据

**档位 A · T1**(单文件显示取值,不碰钱)。**基线 `# tests` = 9907**,已知红 15 条(全是 `# TODO PO 2026-09-24`);收尾 `not ok` 去编号逐条贴,须与这 15 条相同。

先证明测量工具是对的:新测试在改之前的代码上先跑一次,① ③ 必须红、文案点名「显示成了小写登录名」一类;② 改前改后都该绿,两个方向都要断。

证伪(字节级备份 → 拆 → 跑 → 恢复 → `cmp`;备份文件名以 `.log` 结尾,恢复命令里不许出现 `git`;报错文案要点名被拆项):
- **F1** 把取法改回 `user.username` → ① ③ 红。

实机:起 `betting_test` 实例(端口 3870–3879),注册一个带大写的账号,**375 首页、1440 顶栏、`/v2/me` 三处**截图(玩家页 375px 与桌面 1440px 各一份起),写法一致;页面报错为空。夹具跑完清掉,回查残留 0。

收尾:`npm run typecheck` · `npm test` · `npm run docs:check` 各一次,末行 `EXIT=`,写「基线 + 新增 = 终数」。

## 5. 文件触碰面

- 写:`src/app/v2/layout.tsx` · 新测试文件(名字你定,放 `test/`)· `docs/campaigns/2026-12-19-new-ui-v2/verify/X19/` ·(视情况)一份单一事实源文档
- 只读:全仓
- **不碰**:`src/lib/**` · 注册 / 登录接口 · 旧站 · `prisma/` · `.claude/` · `CLAUDE.md` · `.env*`
- 在途并行:X20(/v2 素材清理,端口 3880–3889)—— 文件不重叠。

## 6. 规矩摘要

- 数据库:实机只用 `betting_test`,夹具带本单前缀、跑完清;**5432 不通就停下报,不许启动或停止任何 Postgres 簇。** 不读 `.env` 的值、不打印连接串密码。
- 只 `git add` 第 5 节列的文件;add + 校验 + commit 写在同一条命令里。
- 守卫红了三不许一必须(②ᵈ);证伪恢复只用字节级备份(②⁵);判绿只认退出码(①″)。

## 7. 验收方式

指挥官按协议 §8.3 核验(T1):读 diff · 复证一份证伪 · 合并树全量重跑 · 看截图。合入后单独开合并请求(不进 PR #1,D-729)。
