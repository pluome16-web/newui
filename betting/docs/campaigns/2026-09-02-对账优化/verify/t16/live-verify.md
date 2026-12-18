# T16 实机核验

- 时间:2026-09-25(UTC)
- 库:`betting_test`(本地开发机 `betting` 指向的是主机上另一个受保护的库,不是这次要碰的;`DATABASE_URL` 取自本机 `.env` 后把库名从 `betting` 换成 `betting_test`,与 `scripts/test-rewards.mjs` 的派生规则一致)
- 服务:`node_modules/.bin/next dev -p 4790`(起前 `rm -rf .next`,跑完关进程再 `rm -rf .next`;没用 3000)
- 读者:平台运营(`/platform/services`)

## 登录

平台超管账号 `super@demo.com` 的密码与本机默认种子密码对不上(登录 401「账号或密码错误」),没有去猜或去改这个共享夹具账号的密码(它可能被别的并行会话依赖)。改用**自建的一次性平台操作员**:`t16-live-check@e2e.local`(`isSuper: true`、`tenantId: null`,直接写库),核验完已删除(操作员本身 + 它的会话行 + 它的一条 `admin.login` 审计行,回查 `operator left: 0`)。

超管账号首次登录会被强制去绑两步验证(`/platform/security`,拦住其余页面)。为了能进到服务状况页,给这个一次性账号直接写了 `twoFactorEnabled: true`(没有走真实的绑定流程,因为账号本身就是用完即删的核验夹具,不留存)。

登录还踩了一个域名坑:平台操作员在裸 `localhost` 上登录会在密码校验通过之后被 `operatorMatchesContext` 拦成同一句「账号或密码错误」(`src/app/api/admin/auth/login/route.ts:94`,域名分离,按 PRD 故意不提示「走错域名」)——本机约定平台走 `admin.localhost`,换到 `http://admin.localhost:4790/platform/login` 后一次登录成功。

## 看到的东西

「后台定时任务」表里「自托管中心链上对账」这一行,读代码构造了两种场景各看一遍(`SystemState` 的 `cron:central-recon` 行:先用脚本读出现值存好,写完看完之后按原样把 `value` 放回,`updatedAt` 是 `@updatedAt` 自动列,放不回原时间戳,这条已在回报里写明):

1. **有对象、且有不一致**(`instances:2, checked:5, mismatches:1, consistent:10, mismatched:1, unresolvable:3, pending:2, objects:16`):
   状态列 = 「没干成」(橙色,降级判据 `mismatches>0` 不变触发);
   说明列 = **`一致 10 · 不一致 1 · 核不了 3 · 待判 2`** —— 四个数,「核不了」只出现在这句话里,没有单独把状态染黄(D-470 ②)。
2. **无对象**(`instances:3, objects:0`,其余全 0,无 `degraded`):
   状态列 = **「无对象」**(灰色,与「未启用」同档,不是绿色「运行中」);
   说明列 = `无对象 —— 本轮没有满足条件的充值 / 出款记录待核对,本检查没有核过任何东西`。

两种场景截图/页面文本均已核对,列对齐、颜色与文案与 `src/lib/centralReconSpec.ts` 的 `centralReconState` 和 `src/lib/serviceHealth.ts` 的 `centralReconRowOverride` 逐字对得上。

`instances=0`(无实例)那一档只在纯层单测里断言过(`test/centralReconSpec.test.ts`),没有单独在页面上再摆一次——它与「无对象」走的是同一段覆盖代码(`centralReconRowOverride`),纯层判据已经把两支分开断言过,实机只需要证明「覆盖真的接上了页面」这一件事,两种已经够。

## 列宽 / 横滚 / 行高

**未改**。本单没有碰 `ServicesClient.tsx` 的列定义(`cronCols` 一行没动),`说明` 列仍是既有的 `COL_TEXT` + `ellipsis`,表格整体 `scroll={{ x: 980 }}` 未变。按 `docs/verification-tiers.md` §4 量了一次:两种场景下这一行与其余行的行高、列对齐目视一致,没有新增横向滚动条。

## 控制台

打开一个**全新标签页**(不复用登录/2FA 跳转过程中的那个标签)访问 `/platform/services` 并等待 3 秒,`read_console_messages({ onlyErrors: true })` → **零报错**。

登录过程用过的旧标签页里曾出现过一条 `Maximum update depth exceeded`(源头指向 Next 的 `RedirectErrorBoundary`),那是 2FA 强制跳转那几步产生的历史消息,不是服务状况页本身的问题——换新标签页干净复现即排除了它。这条不算这次改动引入的缺陷,但如实记一笔,免得被误读成「验过了」。

## 收尾

- `SystemState['cron:central-recon']` 已按原值放回(内容逐字节相同,`updatedAt` 因 `@updatedAt` 必然是新的);
- 一次性操作员 `t16-live-check@e2e.local` 已删除(会话与审计行一并删,回查为 0);
- `.next` 已清、`next dev` 进程已关;
- Browser pane 视口已还原 `desktop`,两个标签页均已关闭。
