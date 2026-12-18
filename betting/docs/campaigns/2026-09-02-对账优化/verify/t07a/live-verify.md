# T07a 实机验收(2026-09-26)

**环境**:`betting_test`,两批一次性夹具(见下)+ 一次性超管会话;dev 服务器起在端口 3101(非 3000),`DEPLOYMENT_MODE=instance`(自托管形态,只有这个形态的租户视图才会渲染全部 51 条定时任务列表,常规 SaaS 租户视图只显示六合彩那一行——这是既有机制,不是本卡新增);用完即 `rm -rf .next`;`node_modules` 本 worktree 原来完全缺失一份符号链接(既有环境缺口,与本卡改动无关,已自行补链接,不影响其它并行会话的主工作树)。

## 步骤

1. `adminLiveFixture.ts up --prefix t7alive-` 建一个平台超管会话 —— **误判**:平台账号打不开 `/admin/services`(它是租户后台页面),浪费一轮。
2. 改用 `adminLiveFixture.ts up --prefix t7alv2- --spec '{"operators":{"a":{"super":true}}}'` 建一个**租户超管**(自动带出一个 `t7alv2-probe` 探测租户)。
3. 手写脚本把探测租户的 `config.custody.treasury.tron` 配上一个国库地址、`DepositAddress` 建一条 NILE 地址(`derivationIndex:0`)。
4. 直接调用 `runDueJobs(now, [JOBS.find(chain-evidence-tron 那条)])`(调度器真实执行路径,不是绕过它的捷径)手动触发一轮(`now` 设成比实际时间晚 3 小时,让"昨天窗口已过日界+1小时"这个前置判断放行,不用真的等)。
5. `rm -rf .next` → `DEPLOYMENT_MODE=instance PLATFORM_ADMIN_HOST= node scripts/withTestEnv.mjs -- node_modules/.bin/next dev -p 3101` 起服务。
6. 浏览器注入 `bs_admin_session` cookie,打开 `/admin/services`。

## 结论

- **新任务正确出现在「后台定时任务」表里**:任务名「链上独立取数(TRON 同源)」、业务列「账本与对账」(与 `jobAreas.ts` 登记一致)、运行频率「每 1 小时」、状态「运行中」(绿)、最近一次时间正确显示为刚才手动触发的那一轮。
- **说明列显示的是通用文案**(「正常:每 1 小时运行一次,上一次在 N 分钟前」),**不包含覆盖率 / 「未接入对账」列表的具体数字**——这是「现有机制」对没有配专属状态覆盖函数(如 `central-recon` 那条有 `centralReconRowOverride`)的任务的默认行为,本卡没有为这条任务另写专属展示逻辑(任务卡范围内没有要求这一层,`docs/flows.md` 已写明"尚无消费页面,健康页留给 T6c")。**实际的覆盖率 / 未接入对账数据已经真实落库**(直接查 `SystemState['cron:chain-evidence-tron']` 确认:`entries` 数组带每租户每网络的 `expected`/`scanned`/`status`/`reason`,`notWiredNetworks` 正确列出 `["ARBITRUM","ARBITRUM_SEPOLIA","ETHEREUM"]`),只是这一轮验收没有在页面上找到专属的人类可读展示位置——**这一点如实报告,不掩盖**,见下方「需要你定」。
- **真实网络调用**:夹具的国库地址是随手写的占位字符串(不是合法的 TRON base58 地址),这一轮实际打到了真实的 Nile 测试网 TronGrid 端点,返回 HTTP 400,系统正确记成「核不了(地址 X 翻页未完)」而不是崩溃或吞掉错误——顺带验证了真实网络异常下的容错行为。
- **控制台**:刷新页面后零控制台错误(此前重启 dev server 那几秒钟内浏览器自动轮询打到旧端口报了 6 条 `ERR_CONNECTION_REFUSED`,新页面重新加载后核对该时间点之后的网络请求全部 200 OK,判断是重启过程的正常瞬时噪音,不是本卡代码问题)。

## 自曝(实机这一段)

- ①第一次建的夹具租户用平台超管账号,`/admin/services` 是租户后台专属页面,平台账号被直接拒绝跳转 —— 白跑一轮才想起看 `adminDeniedNotice.ts` 的判断逻辑,换成租户超管账号才打开。
- ②第一次手写探测租户的 `config` 时把 `treasury` 写在了 `config` 顶层(`{ custody: {...}, treasury: {...} }`),而 `treasuryAddressSet()` 真正读的路径是 `config.custody.treasury.tron`——导致第一轮跑出 `expected:0`(国库地址没被识别)。这与写 E2E 脚本时踩过的同一个坑重复踩了一次(E2E 脚本里已经改对,这次手写的临时验证脚本又写错了一遍),改对后才拿到有意义的覆盖数字。
- ③默认(非 self-hosted)的租户服务状况页根本不渲染全部 51 条定时任务列表,只有 `DEPLOYMENT_MODE=instance` 的自托管视图才会——起初没设这个环境变量,页面上完全看不到任何 cron 表,一度以为任务没接线成功,排查后发现是查看方式不对,不是代码问题。

## 清理

`adminLiveFixture.ts down --prefix t7alv2-` 与 `--prefix t7alive-` 各跑一遍,回查租户/操作员/角色/会话均为 0。**额外发现并手工清理**:最早手写的第一个独立测试租户(`t7alive-recon`,建在切换到 `adminLiveFixture` 方案之前,不在它的清理登记范围内)未被上面两条 `down` 覆盖,显式按 `tenantId` 逐表(`DepositAddress`/`ReconRun`/`ReconObservation`/`ReconSourceHealth`/`ReconSourceDaily`/`Tenant`)删除并回查为 0。最终按 `slug LIKE 't7al%'`、`address LIKE '%T7aLiveVerify%'`、`dimension='CHAIN:NILE'`、`sourceKey='NILE:SAME_SOURCE'`、`email LIKE '%t7al%'` 五个维度分别回查,全部为 0。`.next` 已删除,dev 服务器已 `pkill` 停止,浏览器标签页已关闭,viewport 已恢复默认。
