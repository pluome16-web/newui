#!/usr/bin/env node
// 手动 HTTP 回归入口:保留类型检查、共享夹具与 HTTP 层 E2E。
// 用法:npm run test:http   ·  跳过 HTTP 层:SKIP_HTTP=1 npm run test:http
//
// 单测与服务层 E2E 已按 PO 2026-09-24 决定永久删除。HTTP 层 E2E 仅供手动运行,不在发布门槛中。
// DATABASE_URL 自动从 .env 推导并把库名换成 betting_test;绝不碰生产库。
//
// ⚠️ **勘误(2026-09-12,战役「E2E 只许连测试库」T01)**:本行原写「各脚本内部还有自己的 betting_test 守卫,双保险」—— 那句话**对一部分脚本不成立**。
// `scripts/e2e-lottery.ts` 当时只有一句文件头注释写着「betting_test 专用」,**没有一行代码在拦**;
// 而这句「双保险」被当成事实引用了很久(包括派单与指挥官的判断),于是没人去补 ——
// 「把一句没验证过的话写进文档等于给它上了锁」的又一例。
//
// 闸现在是真的了,但**别再凭这句话推断**:哪个脚本在哪一档,看登记表 `scripts/dbScriptScopes.ts`。
//   · `test-only`:模块顶层调 `assertTestDb()` —— 库名不含 betting_test 就退非零;
//   · `prod-ok`(回填 / 导入 / 迁移 / 实例供给 / 联调探针 / 对账 CLI):**刻意不装**,
//     给它们加闸会让生产运维动作全部失效;理由逐条写在表里。
// 每个连库脚本仍通过 `assertTestDb()` 拦截非 betting_test 数据库。
// 判据与下面那条 `TEST_URL.includes('betting_test')` 是**同一条**(手动运行的 E2E_DATABASE_URL 也要过)。
//
// ── 2026-07-25:HTTP 层 E2E 并入(原 #226)────────────────────────────────────
// `e2e-admin-promo-rules` / `e2e-admin-reward-budgets` 要一个真的在跑的服务实例,
// 这些用例仍需手动运行,因为它们检查 HTTP、zod、adminScope 鉴权与审计写入。发布工作流不再执行回归测试。
// 现在由本脚本自己起一个指向 betting_test 的实例(端口 3101),跑完关掉。
//
// **不在这里 build**:build 会重写 `.next`,而生产实例正读着它 —— 那是上一轮 6 个页面
// 白屏的成因。所以这里只**检查构建是否比源码新**,陈旧就红并告诉你去 `npm run deploy`。
// 拿一个旧构建跑 HTTP 测试是最坏的形态:测的是上一版代码,却报绿。

import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, existsSync, statSync, readdirSync } from 'node:fs';
import net from 'node:net';
import { SPAWN_MAX_BUFFER, stepFailure } from './deploySpawn.mjs';
import { fillEnvFromFile, describeEnvFill, rejectMessage } from './e2eEnvFill.mjs';

const root = new URL('..', import.meta.url).pathname;

// 测试库地址有两个来源,**安全断言只有一条**(见下):
//  · 本机:从 .env 推导(把库名换成 betting_test);
//  · 手动 CI 调试时可由 `E2E_DATABASE_URL` 显式喂入。
// 两条路都必须过「URL 里含 betting_test」这道闸 —— 那是"绝不碰生产库"的唯一结构性保证,
// 不许因为"CI 上不方便"而放宽。
function deriveTestUrl() {
  const fromEnv = (process.env.E2E_DATABASE_URL ?? '').trim();
  if (fromEnv) return fromEnv;
  let envLine;
  try {
    envLine = readFileSync(new URL('../.env', import.meta.url), 'utf8')
      .split('\n').find((l) => l.startsWith('DATABASE_URL='));
  } catch {
    console.error('既没有 E2E_DATABASE_URL,也读不到 .env —— 无法确定测试库地址');
    process.exit(1);
  }
  if (!envLine) { console.error('未在 .env 找到 DATABASE_URL'); process.exit(1); }
  return envLine.replace(/^DATABASE_URL=/, '').replace(/^"|"$/g, '').replace('/betting?', '/betting_test?');
}
const TEST_URL = deriveTestUrl();
if (!TEST_URL.includes('betting_test')) {
  // ⚠️ **不回显 URL 本身**(2026-09-14):连接串里带密码,而这条错误会打进终端、
  // CI 日志、以及任何抄走这段输出的地方。原来这里直接拼了 `+ TEST_URL`,
  // 实测在库名不是 `betting` 的部署上(如 Neon 默认的 `neondb`)必然触发,
  // 于是**每个跑一次本机回归的人都会把生产库密码打印一遍**。
  // 口径与 `scripts/assertTestDb.ts` 对齐 —— 那份从一开始就写着「不回显」,
  // 而这一处是同一条红线的另一半,当时漏了。
  // ⚠️ **这个 if 块里不许出现右花括号** —— `test/deployPipeline.test.ts` 钉的正则是
  // 「if 条件到 process.exit(1) 之间不含 `}`」,用来证明这道闸真的会退出而不只是
  // 一串还在源码里的字。模板字符串的 `${...}` 会把它截断,所以这里用字符串拼接。
  const dbName = (TEST_URL.match(/\/([A-Za-z0-9_-]+)(\?|$)/) ?? [])[1] ?? '(解析不出来)';
  console.error(
    '测试库 URL 必须含 betting_test(拒绝对其它库跑 E2E)。当前库名:' + dbName + '\n'
    + '  · 本机推导规则是把 `/betting?` 换成 `/betting_test?` —— 库名不叫 betting 时不生效;\n'
    + '  · 这种部署上请显式喂:E2E_DATABASE_URL=\'postgresql://…/…betting_test…\' npm run test:http',
  );
  process.exit(1);
}

// 加密密钥从 .env **补缺**进本进程,随下面每一处 `...process.env` 传给子进程(为什么只补这两把、为什么不整份加载:
// 见 `scripts/e2eEnvFill.mjs` 文件头;下方「三家凭据」那段有这件事的来龙去脉)。**必须在任何 spawn 之前**。
// shell 里的钥匙与 .env 不一致(含设成空串)→ **拒绝运行,不设逃生口**(PO 2026-09-13 定):
// 按 shell 那把跑,测试库里上一轮用 .env 那把写的密文会全部解不开,红出现在与加密无关的地方。
const ENC_FILL = fillEnvFromFile(new URL('../.env', import.meta.url));
if (ENC_FILL.reject.length > 0) { console.error(rejectMessage(ENC_FILL)); process.exit(1); }
for (const line of describeEnvFill(ENC_FILL)) console.log(line);

// 端口可覆盖:被别的项目占住时(见下面 portBusy 的注释)换一个就能跑,
// 不必去杀别人的服务 —— `E2E_PORT=3111 npm run test:http`。
const PORT = Number(process.env.E2E_PORT || 3101);
const BASE_URL = `http://localhost:${PORT}`;

/** 纯服务层 / 纯源码守卫,不需要起服务。 */
const steps = [
  ['typecheck', 'npx', ['tsc', '--noEmit']],
  ['E2E 共享夹具', 'npx', ['tsx', 'scripts/seed-e2e-fixture.ts']],
];

/** 需要一个真在跑的实例。 */
const httpSteps = [
  ['后台营销活动 HTTP E2E', 'scripts/e2e-admin-promo-rules.ts'],
  ['后台营销预算 HTTP E2E', 'scripts/e2e-admin-reward-budgets.ts'],
  // ⚠️ 原「cryptogame 钱包 HTTP E2E」「EliteHubz 钱包 HTTP E2E」两条已改直调、挪进上面
  // 无条件会跑的 `steps` 表(2026-09-15 T05)。这条表本身就是它们此前"停跑四天没人发现"
  // 的现场:两条脚本只在 `SKIP_HTTP=1` 未设置、且有人手动起了 :3101 实例时才会跑,
  // 09-06~09-10 那四天没人满足这个前提。挪走之后不留死链接,别再往这里加同名条目。
  // 供应商关闭语义(2026-09-04 task-10,PRD §3.4):关闭后**新注被拒(业务码 1007,不是 500)**、
  // **在飞的钱照常入账**(派彩 / 冲正)、**结清侧照常跑**(日对账单 / 月度应付 / 逐笔对账 / 孤儿自愈,
  // 含调度器分流:结清侧 ran、玩法侧 skipped)、**配置改动 5 秒内在另一个进程生效**。
  // 最后一条只有跨进程才测得到 —— 同进程写入口是同步刷新的,量出来永远是 0ms。
  ['供应商关闭语义 HTTP E2E', 'scripts/e2e-provider-integration.ts'],
  // 后台调额:由人直接决定金额的路径,幂等/分权/上限/隔离只有真发一次 HTTP 才算数
  ['后台调整余额 HTTP E2E', 'scripts/e2e-admin-adjust.ts'],
  // 资金类审计与业务同一事务的路由层(2026-09-19 T17):被拒 / 转审批的留痕、成功审计经入账函数落库(解绑邮箱 / 结算导入逐行审计两段已随功能下线删除)——
  // 注入点是进程内变量,HTTP 注入不到,所以「写失败回滚」在服务层那条 E2E 里;这里验路由接线与状态码 / 文案不变。
  ['资金类审计同事务 HTTP E2E', 'scripts/e2e-audit-same-tx-http.ts'],
  ['原因必填 HTTP E2E(标记打款失败 / 撤销奖金;已下线的整期冲正须被拒)', 'scripts/e2e-reason-required-http.ts'],
  // 人工入账统一入口(2026-09-19 战役「风控与审计整改」T11,PRD §3.1):确认到账(法币 / 加密)· 结算导入 · 手工补记 · 向 SGPay 反查五种来源各自的闸,
  // 走真实路由 —— 上限(没配 = $1,000)/ 原因必填 / 链上哈希全平台只入一次(含跨租户、含批准后执行时的锁内再查)/ 状态闸 /
  // 审批闸(提交后余额不动、批准时上限读那一刻的配置、旧 payload 仍可执行)/ manual_credit 标记 / 一批里被拒的行只跳过那一行。
  ['人工入账统一入口 HTTP E2E', 'scripts/e2e-manual-deposit-http.ts'],
  // 操作员账号安全四件(2026-09-20 战役「风控与审计整改」T36,PRD `2026-09-20-operator-account-security`):锁号(三个调用点各走一遍:登录密码错 / 登录动态码错 / 改密码旧密码错,
  // 恰好一条审计 + 该通知的人各一条站内信、别的租户与无权限者收不到、锁定期内不重复)· 陌生设备提醒(换设备 / 换国家 / 每日上限 / 总开关关着照落行不通知 / 平台操作员不落行 / 冷启动种子)·
  // 超管强制两步验证(页面被弹回、放行、先改密后绑 2FA、超管关 2FA 被拒)· 替人重置(三道闸、原因必填、会话全删、并发只写一条、被重置的超管重新被强制)。
  // 陌生设备那一半要真的解析出国家,所以**实例必须信任转发头**(下面起实例时带了 `TRUSTED_PROXY=1`,与生产一致);脚本开头有前置断言,没带会当场说清。
  ['操作员账号安全 HTTP E2E', 'scripts/e2e-operator-security-http.ts'],
  // 审批闸接线行为用例(2026-09-19 战役「风控与审计整改」T12,PRD §3.2):审批注册表里**每个动作各一组**、走真实路由,三态各有断言 ——
  // 闸开(提交后业务效果没发生 + 审批单在且待批)· 批准(另一名操作员走真实审批接口批准 → 效果发生)· 闸关(同一提交点直接生效、不产生审批单)。
  // 替掉 `test/approvalWiring.test.ts` 原来拼接路由文本 grep 动作名的那条(那条只证明字在,证明不了钱真的没动);
  // 新增审批动作没补它,`test/approvalWiring.test.ts` 的覆盖清单守卫会红。
  ['审批闸接线行为用例 HTTP E2E', 'scripts/e2e-approval-wiring-http.ts'],
  // 审批语义(2026-09-20 战役「风控与审计整改」T14,PRD §3.4 + 台账 D-341):上一条只验「闸开 / 批准 / 闸关」三态,
  // 这条验语义 —— 设一个凑不齐的人数当场被拒 · 减审批人的三个入口逐个挡 · Q8=B 的单人锁死出口 ·
  // 执行前重核(投票人被停用 / 提交人失去提交权限 → FAILED 且业务效果一点没发生)·
  // 过期 / 中断 / 失败各写一条审计(不重复)并给提交人发站内信 · 通知隔离两个方向 · 公告修改的内容指纹 · 按动作的批准权限。
  ['审批语义行为用例 HTTP E2E', 'scripts/e2e-approval-semantics-http.ts'],
  // ⚠️ 原「解绑玩家邮箱同闸 HTTP E2E」一条已随「解绑玩家邮箱」功能整体下线(2026-09-22)一并删除
  // (`scripts/e2e-approval-email-unbind-http.ts` 已不存在)。
  // 六合彩封盘后作废并入审批引擎(2026-09-20 战役「风控与审计整改」T15,PRD §3.5):上面两条验的是三态与语义,
  // 这条验**谁点得动** —— 批准权限从 `approvals.review` 换成了 `lottery.review`,而审批待办页的菜单权限仍是前者,
  // 所以开奖管理页那组按钮必须让只有 `lottery.review` 的复核员批得动(反方向:只有 `approvals.review` 的人批不动)。
  // 另外两件同样只有真发 HTTP 才验得出来的:这一类不许被调成 0 · 总开关关着也要判减审批人的门槛。
  ['六合彩封盘后作废权限边界 HTTP E2E', 'scripts/e2e-lottery-void-approval-http.ts'],
  // 「放松管控」判定的接线(2026-09-19 战役「风控与审计整改」T13a,PRD §3.3):判定本身是纯函数(单测逐项喂两个方向),这条验的是
  // 真把请求打到 `PUT /api/admin/tenant` / `PUT /api/admin/approvals/config` 后审计表里写下了什么 —— 收紧不标、放松标 `weakened` + 路径、
  // 混合保存只列真放松的一项(按有效值比,「写成默认值」不算)、风控规则关掉标、审批人数调低 / 关总开关标;保存仍然直接生效。
  ['放松管控判定 HTTP E2E', 'scripts/e2e-control-weakening-http.ts'],
  // 拆单配置面:整组保存回读一致(zod 不吞字段)· 越界值 400 且配置不动 · 三个叶子的放松方向进审计 —— 配置面的失败形态是「页面显示已保存、闸按默认值在跑」
  ['拆单配置面 HTTP E2E', 'scripts/e2e-split-withdrawal-http.ts'],
  ['放松管控审批接线 HTTP E2E', 'scripts/e2e-control-relax-http.ts'],
  // 六合彩赔率 / 限额与托管国库 / 出款密钥并入「放松管控」(2026-09-19 战役「风控与审计整改」T13c,PRD §3.3):
  // 这两类**不在租户配置里**(模板在 `LotteryConfig.plays`、本期在 `LotteryDraw.plays`),执行时要在各自那一行的锁内比对改前值;
  // 本期那一档还多一种结局 —— 批准时期次已封盘,**这一项作废并写明**而不是整单失败。出款密钥的明文在 payload / 摘要 / 审计里逐处断言查不到。
  ['六合彩与托管并入放松管控 HTTP E2E', 'scripts/e2e-lottery-custody-relax-http.ts'],
  // 差错台熔断记录 · 放行/重跑接口(T8a 第③段,战役「对账优化」):权限 recon.manage、租户作用域只信
  // 会话、原子占用(条件更新,并发点两次第二次明确拒绝)、放行立即建单不看门槛、重跑先让取数层单窗口函数
  // 重新跑一遍(trigger:MANUAL,绕过批量 sweep 入口的幂等短路)再判定、跨租户隔离、维度前缀分派登记表
  // (D02:TRON 未接入 → 明确拒绝不静默成功,给 T8b 预留)。判定与建单本身由服务层 E2E 覆盖。
  ['熔断记录放行重跑接口 HTTP E2E', 'scripts/e2e-crypto-recon-circuit.ts'],
  // 六合彩期次赔率接口(2026-09-11 战役「六合彩修复」T01 · 盘点 #1):「确认赔率并开盘」「改本期赔率」
  // 走的接口曾把单选项接单上限静默剥掉,每一期都不封顶 —— 服务层 E2E 全部直调 setDrawOdds,
  // 那条接口的校验一次都没被打到。请求体照后台页面同形组装(先 GET 配置再合并),不手拼。
  ['六合彩期次赔率 HTTP E2E', 'scripts/e2e-lottery-http.ts'],
  // 六合彩历史开奖导入(2026-09-13 战役「六合彩修复」T15):权限分读写(只读账号直接调写接口要拒)、
  // 确认导入时服务端重新判重、玩家接口按开奖日期合并 —— 三件都长在接口层,只有真发 HTTP 才打得到。
  // 另钉「导入 / 改 / 删前后报表 · 仪表盘 · 平台报表 · 返水 · 风控的数一个不变」(PRD §4)。
  ['六合彩历史开奖导入 HTTP E2E', 'scripts/e2e-lottery-history.ts'],
  // 六合彩后台期次列表(2026-09-13 战役「六合彩修复」T09):原来一律只给最近 100 期,第 101 期以后在
  // 期次页、冲正、开奖管理待办、注单页期号下拉里同时消失。132 期夹具逐页取完不重不漏、翻到最早一期真冲正。
  ['六合彩期次列表 HTTP E2E', 'scripts/e2e-lottery-draw-list.ts'],
  // 风控告警 / 审批工作台 / 六合彩注单三张列表的服务端分页(2026-09-18 战役「风控与审计整改」T03):
  // 09-15 删掉三处上限后,接口一次返回整张表。三张表各自逐页取完不重不漏、总数 = 筛选下全量、
  // 风控待处理数与唯一那个计数函数一致、注单每页玩家名与期号都齐 —— 页码透传只有真发 HTTP 才打得到。
  ['三张列表服务端分页 HTTP E2E', 'scripts/e2e-admin-list-paging.ts'],
  // 六合彩玩法规则(2026-09-13 战役「六合彩修复」T16):只有 `lottery.manage` 能读写(只读账号直接调接口要拒)、
  // 玩家接口按会话取租户(A 读不到 B)、「有没有规则」由近期开奖接口带出、清空保存 = 删行 = 入口消失、
  // 超 20,000 字的原因透到响应里 —— 全部长在接口层。渲染安全是纯层的事,不在这里。
  ['六合彩玩法规则 HTTP E2E', 'scripts/e2e-lottery-rules.ts'],
  // 模拟法币通道生产闸(2026-09-19 战役「风控与审计整改」T18,PRD §3.8):默认关时玩家不带 gateway 的法币建单 400、
  // 模拟回调(对密钥 / 错密钥 / 无密钥)一律 404、SGPay 回调路径照常。玩家充值接口那一支要 cookie 会话,只有真发 HTTP 才打得到。
  ['模拟法币通道生产闸 HTTP E2E', 'scripts/e2e-mock-fiat-http.ts'],
  // 行为埋点接口:全站唯一一个由浏览器直接写事件表的口子 ——
  // 匿名闸 / 租户来源 / type 白名单 / query 剥离,四条只有真发 HTTP 才算数
  ['行为埋点 /api/track HTTP E2E', 'scripts/e2e-track.ts'],
  // 获客来源采集:三段跑在三处(edge middleware → 玩家端 beacon → 写入路由),
  // 中间那两跳只有真发 HTTP 才存在 —— 重定向后来源还在不在、cookie 编解码对不对,
  // 服务层测试一条都覆盖不到
  ['获客来源采集 HTTP E2E', 'scripts/e2e-acquisition.ts'],
  // 客户评级 L1–L4(2026-09-14)。单测钉的是公式,这条钉的是**取数与编排**:
  // 窗口切在哪、账本聚合算不算得对、分布建不建得起来、月度评审的幂等锚有没有真短路。
  // 末尾两条是反向断言:评级跑完账本零新增分录(不接发钱路径)、同一天重跑不堆快照。
  ['客户评级 L1–L4 端到端', 'scripts/e2e-user-scoring.ts'],
  // 内部入口(watch/jobs 拆分,§3.2)。**放最后**:jobs 那条 tick 会把 31 条任务
  // 在 betting_test 上真跑一轮(含外部同步类,慢),放前面会拖慢并搅动其他 E2E 的夹具。
  ['内部入口 HTTP E2E', 'scripts/e2e-internal-endpoints.ts'],
];

// ── 三家凭据不再由这里注入(2026-09-04,供应商接入面 task-10)────────────────────
// 以前这里有一份 `CG_ENV = { CRYPTOGAME_OPERATOR_ID, CRYPTOGAME_SECRET_KEY }`,同时喂给测试实例
//(验签方)与 E2E 脚本(加签方)。凭据搬进后台(`ProviderIntegration` 表)之后配置层**不读 env 了**
//(PO 决定 #13:不给配置层加 env 回退),这份注入就成了摆设 —— 更糟的是它并非完全无效:实例首读
// 时若库里没有那一行,会从 env **自愈导入一次**,于是「库里有行 → 注入无效 → 1003」与
// 「库里没行 → 注入生效」两种结果取决于上一轮留下了什么。现在改成**每个脚本自己经唯一写入口
// 写那一行、跑完原样放回**(`scripts/providerIntegrationFixture.ts`),实例最长 5 秒后读到。
//
// 还留一样必须两边一致的东西:**加密密钥** `CUSTODY_ENC_KEY`(脚本写进去的密文实例要能解开)。
// **这里不发明一把,只从 .env 补缺**:本机两边都从 `.env` 拿到同一把 —— 实例由 `next start` 自己读 .env,
// 脚本那一侧由文件顶部的 `fillEnvFromFile` 把 .env 里的加密密钥补进本进程、再随 `...process.env` 传下去
//(只补 `CUSTODY_ENC_KEY` / `CUSTODY_ENC_KEY_OLD`、只补未定义的,口径见 `scripts/e2eEnvFill.mjs`);
// CI 没有 .env,由 workflow 现造一个喂给全部步骤,补缺那一步安静跳过。
// ⚠️ 勘误(2026-09-13,战役「聚合器加密密钥透传」T01):本段原写「脚本则在 import `src/lib/prisma` 时由 Prisma Client 顺手把 .env 整份装进 `process.env`」。
// 勘误:这个假设不成立 —— 指挥官实测进程起始 / import @prisma/client 之后 / import src/lib/prisma 之后三个时点,process.env 里都没有这把钥匙;
// 勘误:T01 用本聚合器在 shell 无该变量时复现:第 4 步「SGPay 法币充值 E2E」红在「CUSTODY_ENC_KEY 未配置」,同形态的还有密码找回 / 登录提醒,
// 勘误:红在被测逻辑之前、一条断言都没走到。下面 ⚠️ 那次的结论(聚合器不发明钥匙)没错,缺的只是「也没把 .env 里那把真的传下去」。
// ⚠️ 第一版在这里写了 `process.env.CUSTODY_ENC_KEY || '<E2E 专用值>'` 喂给每个子进程 —— 本机 shell 里
// 没有这个变量,于是**每个子进程都被那个专用值盖掉了 .env 里的真钥匙**,库里所有用真钥匙加密的行
//(比如 task-04 配好的 cryptogame)全部解不开 → fail-closed → 那家 12 款游戏从目录消失 →
// 「分类本站覆盖 E2E」红在「夹具不足」上,而报错离加密两个话题远。**聚合器不该知道钥匙长什么样。**

// ── 测试实例必须**关掉后台域名分离**(2026-08-13)────────────────────────────
// `PLATFORM_ADMIN_HOST` 一旦配上(生产必配,见 handover ⑦),`adminHostContext` 就进入
// enforced:平台后台只在那个域名、租户后台只在自己登记过的域名,**其余域名一律不提供后台**。
// 而测试实例跑在 `localhost:3101` —— 它两样都不是,于是 `getOperator()` 对**任何**会话
// 都返回 null,全部后台 HTTP E2E 拿到 401。
//
// 这**不是缺陷,正是那道闸在按设计工作**:实测这天用户为上线配了这个变量,
// 第二天回归里「后台营销活动 HTTP E2E」当场红在「平台运营不代租户管营销规则」上 ——
// 而真实原因与营销、与平台/租户之分都没有关系,是整条会话链路被域名闸挡住了。
//
// 所以这里显式清空它:这些 E2E 验的是**应用层授权**(adminScope 的 tenantOnly / 权限键),
// 不是域名分离。域名分离没有 E2E,也不该由这里冒充 —— 它的验证方式写在
// `docs/handover-deployment.md`「后台域名分离:配 + 验」那节(从白名单外访问一次,确认被拒),
// 必须在**真实反代**上做,localhost 上做不出那个形态。
const ADMIN_HOST_OFF = { PLATFORM_ADMIN_HOST: '' };

// 模拟法币通道生产闸(2026-09-19 战役「风控与审计整改」T18,PRD §3.8):**默认关**是要验的那一态,所以起实例时
// 把 `ENABLE_MOCK_FIAT` 显式压成空串 —— Next 加载 `.env` 时不覆盖已存在的进程变量,开发机 `.env` 里就算写了 1 也压得住;
// 同时给实例与 HTTP 脚本注入**同一把**回调密钥(否则「对密钥也是 404」证明不了什么;该密钥只有模拟回调路由在读,而它默认关)。
// 进程内脚本(e2e-fiat-sgpay / elitehubz / roundno-player / tenant-suspend)是自己在 main 里把开关设成 '1' 的,不经这里。
// 测试实例**信任转发头**(2026-09-20 T36,与生产 `fly.toml` 一致):操作员「陌生设备 / 陌生国家」提醒读的是请求来源 IP 解析出的国家,
// 不信转发头的话服务端取不到我们发的 IP、国家全是 null,地理维度整个不参与,断言「换国家要提醒」根本验不了。
// 只有**带了 X-Forwarded-For 头**的请求才受影响;其余 HTTP 脚本不发这个头,行为不变。
const TRUSTED_PROXY_ON = { TRUSTED_PROXY: '1' };

const MOCK_FIAT_HTTP_SECRET = 'e2e-mock-fiat-http-secret';
const MOCK_FIAT_OFF_ENV = { ENABLE_MOCK_FIAT: '', PAYMENT_WEBHOOK_SECRET: MOCK_FIAT_HTTP_SECRET };
// 测试实例**放行测试网**(2026-12-21 X6,X5 分诊 `docs/campaigns/2026-12-19-new-ui-v2/verify/X5/triage.md` §5/6/9/10/11):
// 实例是 `next start` 起的,运行时 `NODE_ENV=production`;生产运行时测试网(Arb Sepolia / NILE)一律不准入账
//(`src/lib/networks.ts` isProductionRuntime / isNetworkAllowed)。而 HTTP E2E 造的充值 / 认领 / 回补全用测试网
//(真链的币不该出现在测试里),脚本注释写的假设就是「非生产、测试网放行」。作者机器的 `.env` 里有这一项所以一直绿,
// 换到一台 `.env` 没有它的机器就成片红在「这条链在当前环境不允许入账(测试网的币不入生产账)」上。
// **只进测试实例的进程环境**:不写 `.env` / `.env.example` / 部署配置 / 交接文档 —— 这个开关在生产是资损级的
//(真站点开了它,测试网的币就能记成真余额)。HTTP 脚本那一侧是 tsx 跑的、本来就不是 production,不需要也不注入。
const TESTNET_DEPOSITS_ON = { ALLOW_TESTNET_DEPOSITS: '1' };

function run(name, cmd, args, extraEnv = {}) {
  const t = Date.now();
  process.stdout.write(`▶ ${name} … `);
  // 上限必须写:不写就是 Node 默认的 1MB,输出一超子进程就被杀 —— 单测输出
  // 2026-09-11 已约 1.05MB,当天实测聚合器在这一步报「失败于「单测」」而单测是全绿的。
  // 成败只由 stepFailure 判(先看 error 再看退出码):经 npm 转一手被杀时退出码也是 1,只看退出码分不出来。
  const r = spawnSync(cmd, args, { cwd: root, env: { ...process.env, DATABASE_URL: TEST_URL, ...extraEnv }, encoding: 'utf8', maxBuffer: SPAWN_MAX_BUFFER });
  const failure = stepFailure(name, [cmd, ...args].join(' '), r);
  if (failure !== null) {
    console.log('❌');
    console.error(r.stdout?.slice(-3000) ?? '');
    console.error(r.stderr?.slice(-3000) ?? '');
    console.error(`\n${failure}`);
    return false;
  }
  console.log(`✓ ${((Date.now() - t) / 1000).toFixed(1)}s`);
  return true;
}

/** 源码树里最新的改动时间(用于判断 .next 是否陈旧)。 */
function newestSourceMtime(dir, newest = 0) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = `${dir}/${e.name}`;
    if (e.isDirectory()) newest = newestSourceMtime(p, newest);
    else newest = Math.max(newest, statSync(p).mtimeMs);
  }
  return newest;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 端口上**有没有人应答**,不等于**应答的是我们**。
// 2026-07-26 实测:另一个项目的 next-server(v15)占着 3101,我们的 `next start` 因
// EADDRINUSE 当场退出(stdio 被丢弃,没人看见),而 waitReady 从那个陌生服务拿到 200
// 就宣布"实例已就绪 ✓"。随后整轮 HTTP E2E 都在测别人的应用,断言 401 拿到 404。
// 这与几小时前 3000 端口那次是**同一类**:拿状态码当身份证。
// 判据:确认端口上的进程是自己起的那个,别信状态码。
async function portBusy(port) {
  return new Promise((resolve) => {
    const sock = net.connect({ port, host: '127.0.0.1' });
    const done = (v) => { sock.destroy(); resolve(v); };
    sock.once('connect', () => done(true));
    sock.once('error', () => done(false));
    setTimeout(() => done(false), 1500);
  });
}

async function waitReady(ms = 90_000, alive = () => true) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    // 子进程死了就别再等 —— 再等下去只会等到别人的服务应答。
    if (!alive()) return false;
    try {
      const r = await fetch(`${BASE_URL}/admin/login`, { redirect: 'manual' });
      if (r.status < 500) return true;
    } catch { /* 还没起来 */ }
    await sleep(500);
  }
  return false;
}

async function main() {
  const t0 = Date.now();
  for (const [name, cmd, args] of steps) {
    if (!run(name, cmd, args)) process.exit(1);
  }

  if (process.env.SKIP_HTTP === '1') {
    // **响亮地跳过**:静默跳过会让"没跑"看起来像"跑过了都绿"。
    console.log('\n⚠️  已跳过 HTTP 层 E2E(SKIP_HTTP=1)—— 鉴权 / zod / 审计写入这三层本轮无覆盖。\n');
  } else {
    const buildMs = existsSync(`${root}.next/BUILD_ID`) ? statSync(`${root}.next/BUILD_ID`).mtimeMs : 0;
    const srcMs = Math.max(newestSourceMtime(`${root}src`), newestSourceMtime(`${root}prisma`));
    if (!buildMs) {
      console.error('\n❌ 没有构建产物(.next)—— HTTP 层 E2E 需要一个真实实例。先 `npm run deploy`。');
      process.exit(1);
    }
    if (srcMs > buildMs) {
      console.error(`\n❌ 构建比源码旧(构建 ${new Date(buildMs).toLocaleString()},源码 ${new Date(srcMs).toLocaleString()})。`);
      console.error('   拿旧构建跑 HTTP 测试会"测上一版代码却报绿"。先 `npm run deploy`,或 SKIP_HTTP=1 明确跳过。');
      process.exit(1);
    }

    process.stdout.write(`▶ 起测试实例 :${PORT} … `);
    if (await portBusy(PORT)) {
      console.log('❌');
      console.error(`\n端口 ${PORT} 已被占用 —— 那不是我们的实例。`);
      console.error('  继续跑的话,整轮 HTTP E2E 会去测占用它的那个应用(实测过:断言 401 拿到 404)。');
      console.error(`  先腾出端口:lsof -nP -iTCP:${PORT} -sTCP:LISTEN`);
      process.exit(1);
    }
    const srv = spawn('npx', ['next', 'start', '-p', String(PORT)], {
      cwd: root, env: { ...process.env, DATABASE_URL: TEST_URL, PORT: String(PORT), ...ADMIN_HOST_OFF, ...MOCK_FIAT_OFF_ENV, ...TESTNET_DEPOSITS_ON, ...TRUSTED_PROXY_ON },
      stdio: ['ignore', 'pipe', 'pipe'], detached: true,
    });
    // 起不来的原因(EADDRINUSE / 构建损坏)原来被 stdio:'ignore' 吞掉了,留着备查。
    let srvLog = '';
    srv.stdout.on('data', (d) => { srvLog += d; });
    srv.stderr.on('data', (d) => { srvLog += d; });
    let srvExited = false;
    srv.on('exit', () => { srvExited = true; });

    let failed = false;
    try {
      if (!await waitReady(90_000, () => !srvExited)) {
        console.log('❌');
        console.error(srvExited ? '\n测试实例启动后立刻退出了:' : '\n测试实例 90s 内没起来:');
        console.error(srvLog.trim().split('\n').slice(-15).join('\n') || '(无输出)');
        process.exit(1);
      }
      console.log('✓');
      for (const [name, script] of httpSteps) {
        if (!run(name, 'npx', ['tsx', script], { BASE_URL, PAYMENT_WEBHOOK_SECRET: MOCK_FIAT_HTTP_SECRET })) { failed = true; break; }
      }
    } finally {
      try { process.kill(-srv.pid); } catch { try { srv.kill(); } catch { /* 已退出 */ } }
    }
    if (failed) process.exit(1);
  }

  console.log(`\n✅ HTTP 回归通过(${((Date.now() - t0) / 1000).toFixed(0)}s)`);
}

main().catch((e) => { console.error(e); process.exit(1); });
