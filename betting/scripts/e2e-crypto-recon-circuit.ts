// 差错台熔断记录 · 放行 / 重跑接口(HTTP 层 E2E,betting_test 专用)。
// T8a 第③段,战役「对账优化」。判定与建单本身(D01)由 `e2e-crypto-recon-d01.ts` 服务层 E2E 覆盖,
// 这条只验**接口这一层**:权限、租户作用域只信会话、原子占用、维度分派登记表——只有真发 HTTP、
// 真过 `adminScope` 鉴权才打得到。
//
// ── 它验什么 ──────────────────────────────────────────────────────────────
// ① 放行:GET 能列出本租户 OPEN 记录(含 `dimensionLabel`,按 `dimension` 显示,不写死 D01)→
//    POST release → 响应里 `judge.status !== 'circuit_broken'` 且 `builtExceptions` 等于候选数
//    (101 张,不看门槛逐笔建单)→ 数据库里这些差错单**立即**建出来了(不是"下一轮"),
//    熔断记录状态变 RELEASED。
// ② 同一条记录点两次:第二次 POST(release 或 rerun 皆可)拿到明确拒绝,记录状态不变、
//    没有产生第二批差错单——原子占用靠条件更新 `status:'OPEN'`,不是先读后写。
// ③ 重跑:POST rerun → 取数层单窗口函数被真实调用一次(`trigger:'MANUAL'`,新 `ReconRun` 行,
//    绕过批量 sweep 入口那道"已有 ReconRun 就跳过"的幂等短路),随后判定按这次取数层的结论
//    走。⚠️ 本机/沙箱没有配置真实 RPC 节点,取数层这一步会如实落"核不了"而不是伪造成功——
//    见下方 ③ 段落内的详细自曝注释,以及最终回报的自曝小节。
// ④ 权限:没有 `recon.manage` 的操作员 GET/POST 都拿 403。
// ⑤ 跨租户隔离:租户 B 的操作员 GET 看不到租户 A 的记录;POST 租户 A 的记录 id 拿到"记录不存在"
//    (不是把它当成 B 自己的记录处理),A 的记录状态不受影响。
// ⑥ 维度前缀分派:一个**未登记**前缀(`D99:TRON`)的 OPEN 记录 —— GET 能列出、`dimensionLabel`
//    没有文案登记时原样显示前缀(不隐藏、不报错);POST release 拿到"这个维度还没有接入放行"
//    的明确拒绝,记录状态原样不动(不静默成功、也不被误当 D01 处理)。⚠️ T8b 勘误(2026-09-27):
//    这里原用 `D02:TRON` 做例子,T8b 把 D02/D03 登记进放行/重跑表之后 `D02:TRON` 已经是"接入过"
//    的前缀,再用它做"未接入"的反例会如实断言失败——原意不是"D02 永远不接入",是"没登记的
//    前缀不能被静默处理",改用永远不会被登记的虚构前缀 `D99` 保留这条不变式,D02 现在确实生效
//    的断言见 `scripts/e2e-crypto-recon-d02-d03.ts` 的 ⑨。
//
// 前置:另起一个指向 betting_test 的实例,`PLATFORM_ADMIN_HOST=` 置空(与既有后台 HTTP E2E 同一手法):
//   BASE_URL=http://localhost:3112 npx tsx scripts/e2e-crypto-recon-circuit.ts
// 会话程序化签发(插一行 OperatorSession,token 的 sha256),全程不涉及密码。
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { recordRun, recordObservation } from '../src/lib/reconEvidence';
import { tenantDayStr } from '../src/lib/reconEvidenceSpec';
import { dimensionOf as chainDimensionOf } from '../src/lib/chainEvidenceSpec';
import { networkConfig } from '../src/lib/networks';
import { CIRCUIT_BREAKER_THRESHOLD } from '../src/lib/cryptoReconSpec';
import { runE2E, trackTenant, purgeTenants } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3112';
const COOKIE = 'bs_admin_session';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

let failed = 0;
function check(label: string, cond: unknown, detail = ''): void {
  if (cond) { console.log(`  ✓ ${label}`); return; }
  failed += 1;
  console.error(`  ✗ ${label}${detail ? ` —— ${detail}` : ''}`);
}
function j(x: unknown): string {
  return JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

interface Resp { status: number; body: Record<string, unknown> }
async function call(token: string, path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST'): Promise<Resp> {
  const r = await fetch(`${BASE}${path}`, {
    method, headers: { 'content-type': 'application/json', cookie: `${COOKIE}=${token}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await r.text();
  try {
    return { status: r.status, body: text ? (JSON.parse(text) as Record<string, unknown>) : {} };
  } catch {
    return { status: r.status, body: { error: `非 JSON 响应:${text.slice(0, 200)}` } };
  }
}
const dataOf = (r: Resp) => (r.body.data ?? {}) as Record<string, unknown>;
const errOf = (r: Resp) => String(r.body.error ?? '');

const NETWORK = 'ARBITRUM_SEPOLIA' as const;
const CHAIN_DIM = chainDimensionOf(NETWORK);
const TOKEN = networkConfig(NETWORK).tokens[0];
const CFG = networkConfig(NETWORK);

function evmRaw(args: { txHash: string; logIndex: number; from: string; to: string; baseUnits: bigint }) {
  return { transactionHash: args.txHash, logIndex: args.logIndex, from: args.from, to: args.to, value: args.baseUnits.toString(), token: TOKEN.symbol };
}

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空,next dev 即可)`);

  const stamp = Date.now();
  const rnd = () => crypto.randomBytes(4).toString('hex');
  const mkTx = (tag: string) => `0x${tag}${stamp}${rnd()}`.toLowerCase().padEnd(66, '0').slice(0, 66);

  const tenantA = await prisma.tenant.create({
    data: {
      slug: `e2e-t8a-cb-a-${stamp}`, name: 'T8a 熔断接口 E2E · A', status: 'ACTIVE',
      config: { timezone: 0, custody: { enabled: [NETWORK], evm: { verified: true } } },
    },
  });
  trackTenant(tenantA.id);
  const tenantB = await prisma.tenant.create({ data: { slug: `e2e-t8a-cb-b-${stamp}`, name: 'T8a 熔断接口 E2E · B(隔离对照)' } });
  trackTenant(tenantB.id);
  const playerA = await prisma.user.create({ data: { tenantId: tenantA.id, username: `t8a-cb-player-${stamp}`, passwordHash: 'x'.repeat(60) } });
  // 必须是合法的 20 字节 EVM 地址格式(不能用 `0xdep<stamp>` 这种退化占位符)——重跑会真的走到
  // `runEvmChainEvidenceForTenantNetwork`,它用 `ethers.getAddress` 校验配置的充值地址列表,
  // 格式不对会在拿到 RPC 结果之前就抛出(与 `e2e-crypto-recon-d01.ts` 不同:那条脚本只调
  // `runD01ForTenantNetwork`,从不触达这层校验,所以退化占位符在那里从没暴露过)。
  const depositAddrA = `0x${crypto.randomBytes(20).toString('hex')}`.toLowerCase();
  await prisma.depositAddress.create({ data: { tenantId: tenantA.id, userId: playerA.id, family: 'EVM', address: depositAddrA } });

  async function mkRole(tenantId: string, perms: string[], tag: string) {
    return prisma.adminRole.create({ data: { tenantId, name: `t8a-cb-${tag}-${stamp}`, permissions: perms } });
  }
  async function mkOperator(tenantId: string, roleId: string, tag: string) {
    const op = await prisma.operator.create({
      data: { tenantId, email: `t8a-cb-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T8a-CB ${tag}`, roleId, isSuper: false },
    });
    const token = crypto.randomBytes(32).toString('hex');
    await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
    return { op, token };
  }

  const roleRecon = await mkRole(tenantA.id, ['recon.manage'], 'recon');
  const { token: tokenRecon } = await mkOperator(tenantA.id, roleRecon.id, 'recon');
  const roleNone = await mkRole(tenantA.id, ['users.view'], 'none');
  const { token: tokenNone } = await mkOperator(tenantA.id, roleNone.id, 'none');
  const roleReconB = await mkRole(tenantB.id, ['recon.manage'], 'reconB');
  const { token: tokenReconB } = await mkOperator(tenantB.id, roleReconB.id, 'reconB');

  async function markChainRunOk(tenantId: string, windowDate: string) {
    await recordRun({
      tenantId, dimension: CHAIN_DIM, windowDate, trigger: 'SCHEDULED', sourceKind: 'SAME_SOURCE',
      consistentCount: 0, mismatchCount: 0, unresolvableCount: 0, pendingCount: 0, startedAt: new Date(), finishedAt: new Date(),
    });
  }
  async function seedOursMissingBatch(windowDate: string, n: number, tag: string) {
    for (let i = 0; i < n; i++) {
      const tx = `0x${tag}${stamp}${String(i).padStart(6, '0')}`.toLowerCase().padEnd(66, 'f').slice(0, 66);
      await recordObservation({
        tenantId: tenantA.id, dimension: CHAIN_DIM, windowDate, sourceKind: 'SAME_SOURCE',
        factKey: `${tx}:0`, raw: evmRaw({ txHash: tx, logIndex: 0, from: '0xplayer', to: depositAddrA, baseUnits: 1_000_000n }),
      });
    }
  }

  // ══ ①② 放行 + 并发点两次 ═══════════════════════════════════════════════════
  const WINDOW_RELEASE = '2026-02-01';
  await markChainRunOk(tenantA.id, WINDOW_RELEASE);
  await seedOursMissingBatch(WINDOW_RELEASE, CIRCUIT_BREAKER_THRESHOLD + 1, 'rel-');
  // 直接调本租户的 D01 判定(与 E2E ⑨ 同一手法)触发熔断,不经 HTTP —— 接口本身不负责建熔断记录。
  const { runD01ForTenantNetwork } = await import('../src/lib/cryptoRecon');
  const rSeed = await runD01ForTenantNetwork(tenantA, NETWORK, WINDOW_RELEASE, { pointQuery: async () => ({ lookupFailed: true }) });
  check('前置:候选 101 张触发熔断', rSeed.status === 'circuit_broken', j(rSeed));
  const cbRelease = await prisma.reconCircuitBreak.findFirst({ where: { tenantId: tenantA.id, dimension: `D01:${NETWORK}`, windowDate: WINDOW_RELEASE, status: 'OPEN' } });
  if (!cbRelease) throw new Error('前置:熔断记录没有落地');

  const getResp = await call(tokenRecon, '/api/admin/reconciliation/circuit-breaks');
  check('①a GET 200', getResp.status === 200, j(getResp.body));
  const items = (dataOf(getResp).items ?? []) as Array<Record<string, unknown>>;
  const gotItem = items.find((it) => it.id === cbRelease.id);
  check('①b GET 列出了这条记录', !!gotItem, j(items));
  check('①c dimensionLabel 显示"充值勾对"(不是原始维度字符串)', gotItem?.dimensionLabel === '充值勾对', j(gotItem));
  check('①d candidateCount/threshold 与库一致', gotItem?.candidateCount === CIRCUIT_BREAKER_THRESHOLD + 1 && gotItem?.threshold === CIRCUIT_BREAKER_THRESHOLD, j(gotItem));

  const excCountBeforeRelease = await prisma.reconException.count({ where: { tenantId: tenantA.id, dimension: 'D01', windowDay: WINDOW_RELEASE } });
  check('①e 放行前一张差错单都没建(熔断挡住了)', excCountBeforeRelease === 0, String(excCountBeforeRelease));

  const releaseResp = await call(tokenRecon, '/api/admin/reconciliation/circuit-breaks', { id: cbRelease.id, action: 'release' });
  check('①f POST release 200', releaseResp.status === 200, j(releaseResp.body));
  const releaseData = dataOf(releaseResp);
  check('①g 响应 status=RELEASED', releaseData.status === 'RELEASED', j(releaseData));
  const releaseJudge = releaseData.judge as Record<string, unknown> | null;
  check('①h 立即判定成功且不再看门槛(builtExceptions=101)', releaseJudge?.status === 'complete' && releaseJudge?.builtExceptions === CIRCUIT_BREAKER_THRESHOLD + 1, j(releaseJudge));
  const cbAfterRelease = await prisma.reconCircuitBreak.findUnique({ where: { id: cbRelease.id } });
  check('①i 数据库里记录状态变 RELEASED', cbAfterRelease?.status === 'RELEASED', cbAfterRelease?.status);
  const excCountAfterRelease = await prisma.reconException.count({ where: { tenantId: tenantA.id, dimension: 'D01', windowDay: WINDOW_RELEASE } });
  check('①j 差错单立即建出来了(不是"下一轮")', excCountAfterRelease === CIRCUIT_BREAKER_THRESHOLD + 1, `${excCountAfterRelease}`);

  // ② 同一条记录再点一次(这次选 rerun)—— 明确拒绝,不静默成功
  const doubleClickResp = await call(tokenRecon, '/api/admin/reconciliation/circuit-breaks', { id: cbRelease.id, action: 'rerun' });
  check('②a 第二次操作明确拒绝(非 200)', doubleClickResp.status >= 400, j(doubleClickResp.body));
  check('②b 拒绝原因说的是"已处理过"', /已被处理过/.test(errOf(doubleClickResp)), errOf(doubleClickResp));
  const cbAfterDouble = await prisma.reconCircuitBreak.findUnique({ where: { id: cbRelease.id } });
  check('②c 记录状态仍是 RELEASED(没被第二次操作改成别的)', cbAfterDouble?.status === 'RELEASED', cbAfterDouble?.status);
  const excCountAfterDouble = await prisma.reconException.count({ where: { tenantId: tenantA.id, dimension: 'D01', windowDay: WINDOW_RELEASE } });
  check('②d 没有产生第二批差错单', excCountAfterDouble === excCountAfterRelease, `${excCountAfterDouble}`);

  // ══ ③ 重跑:取数层真实被触达一次,判定按这次取数层的结论走 ══════════════════════
  // 这个窗口必须是"今天"(而不是像 WINDOW_RELEASE 那样随便挑一个历史日期)——D01 判定按
  // `createdAt ∈ [窗口起, 窗口止+缓冲]` 圈定候选订单(`cryptoRecon.ts` 的 `ordersRaw` 查询),
  // 只有窗口本身也是此刻,后续若要用真实订单验证"数据源问题被修正"才圈得到(与自愈判据 ⑫a
  // 治的是同一类"扫链迟到"问题)。
  //
  // ⚠️ 环境限制(自曝,写进最终回报):`.env` 里 `RPC_URL_ARBSEPOLIA` **配的是真实节点**
  // (不是空),`rerunD01Window` 第一步调的是**生产同一个函数** `runEvmChainEvidenceForTenantNetwork`
  // (真实链上取数层,无法像 `runD01ForTenantNetwork` 那样注入桩)——这一步因此会真的发一次
  // 网络请求,结果随本机当时的网络状况在两种**都安全**的结局间摆动:节点没追上/连不上 →
  // `unresolvable`(D01 判定如实继承"核不了",0 建单);节点答上了但扫描不到这批虚构地址的
  // 真实链上数据 → `resolvable` 且这一轮"新增观测"为空,于是我方手写进库的 101 条虚构观测
  // 原样还在、候选数原样是 101 → 判定按候选数重新算,再次撞到门槛 → 再熔断(**新记录**,
  // 任务卡「仍超门槛就再熔断」那一支)。两种结局都不是本卡要防的"误判成功"或"崩",所以下面
  // 断言接受这两种结局中的任意一种,只钉死"无论哪种,都不会静默把没验证过的数据当成已建单"
  // 这条不变式;③e 单独钉死"取数层真的被触达了一次"(与结局无关,两种结局下都成立)。
  const WINDOW_RERUN = tenantDayStr(new Date(), 0);
  await markChainRunOk(tenantA.id, WINDOW_RERUN);
  await seedOursMissingBatch(WINDOW_RERUN, CIRCUIT_BREAKER_THRESHOLD + 1, 'rer-');
  const rSeed2 = await runD01ForTenantNetwork(tenantA, NETWORK, WINDOW_RERUN, { pointQuery: async () => ({ lookupFailed: true }) });
  check('前置:第二个窗口同样触发熔断', rSeed2.status === 'circuit_broken', j(rSeed2));
  const cbRerun = await prisma.reconCircuitBreak.findFirst({ where: { tenantId: tenantA.id, dimension: `D01:${NETWORK}`, windowDate: WINDOW_RERUN, status: 'OPEN' } });
  if (!cbRerun) throw new Error('前置:第二条熔断记录没有落地');

  const runsBeforeRerun = await prisma.reconRun.count({ where: { tenantId: tenantA.id, dimension: `D01:${NETWORK}`, windowDate: WINDOW_RERUN } });

  const rerunResp = await call(tokenRecon, '/api/admin/reconciliation/circuit-breaks', { id: cbRerun.id, action: 'rerun' });
  check('③a POST rerun 200', rerunResp.status === 200, j(rerunResp.body));
  const rerunData = dataOf(rerunResp);
  check('③b 响应 status=RERUN', rerunData.status === 'RERUN', j(rerunData));
  const rerunJudge = rerunData.judge as Record<string, unknown> | null;
  const rerunStatus = rerunJudge?.status;
  check(
    '③c 重跑真实触达取数层后,结局只落在"如实核不了"或"仍超门槛再熔断"两种安全结局之一(不是误判成功、不是崩)',
    rerunStatus === 'unresolvable' || rerunStatus === 'circuit_broken',
    j(rerunJudge),
  );
  check('③d 无论哪种结局,都没有把没验证过的候选当成已建单去用(builtExceptions=0)', rerunJudge?.builtExceptions === 0, j(rerunJudge));
  const runsAfterRerun = await prisma.reconRun.count({ where: { tenantId: tenantA.id, dimension: `D01:${NETWORK}`, windowDate: WINDOW_RERUN } });
  check('③e 取数层单窗口函数被真实调用一次(ReconRun 多了一行)', runsAfterRerun === runsBeforeRerun + 1, `${runsBeforeRerun} → ${runsAfterRerun}`);
  const cbAfterRerun = await prisma.reconCircuitBreak.findUnique({ where: { id: cbRerun.id } });
  check('③f 原来那条记录状态变 RERUN(不是被复用成别的状态)', cbAfterRerun?.status === 'RERUN', cbAfterRerun?.status);
  const newBreakAfterRerun = await prisma.reconCircuitBreak.findFirst({ where: { tenantId: tenantA.id, dimension: `D01:${NETWORK}`, windowDate: WINDOW_RERUN, status: 'OPEN' } });
  if (rerunStatus === 'circuit_broken') {
    check('③g「仍超门槛再熔断」结局:落了一条新记录(不是复用旧记录)', !!newBreakAfterRerun && newBreakAfterRerun.id !== cbRerun.id, j(newBreakAfterRerun));
    check('③g′ 新记录候选数与这一轮的候选数一致(101,因为没有任何一笔被验证掉)', newBreakAfterRerun?.candidateCount === CIRCUIT_BREAKER_THRESHOLD + 1, j(newBreakAfterRerun));
  } else {
    check('③g「核不了」结局:判定在触到熔断评估之前就已经返回,不会凭空多出一条 OPEN 记录', newBreakAfterRerun === null, j(newBreakAfterRerun));
  }

  // ══ ④ 权限:没有 recon.manage 拿 403 ═══════════════════════════════════════
  const getNoPerm = await call(tokenNone, '/api/admin/reconciliation/circuit-breaks');
  check('④a 无权限 GET → 403', getNoPerm.status === 403, j(getNoPerm.body));
  const postNoPerm = await call(tokenNone, '/api/admin/reconciliation/circuit-breaks', { id: cbRerun.id, action: 'release' });
  check('④b 无权限 POST → 403', postNoPerm.status === 403, j(postNoPerm.body));

  // ══ ⑤ 跨租户隔离 ════════════════════════════════════════════════════════════
  const getFromB = await call(tokenReconB, '/api/admin/reconciliation/circuit-breaks');
  check('⑤a 租户 B GET 200', getFromB.status === 200, j(getFromB.body));
  const itemsB = (dataOf(getFromB).items ?? []) as Array<Record<string, unknown>>;
  check('⑤b 租户 B 看不到 A 的任何记录', itemsB.length === 0, j(itemsB));
  const postFromB = await call(tokenReconB, '/api/admin/reconciliation/circuit-breaks', { id: cbRerun.id, action: 'release' });
  check('⑤c 租户 B 操作 A 的记录 id → 明确拒绝(记录不存在,不是当成自己的处理)', postFromB.status >= 400, j(postFromB.body));
  const cbAfterCrossTenant = await prisma.reconCircuitBreak.findUnique({ where: { id: cbRerun.id } });
  check('⑤d A 的记录没被 B 的操作动过(仍是 RERUN)', cbAfterCrossTenant?.status === 'RERUN', cbAfterCrossTenant?.status);

  // ══ ⑥ 未接入的维度前缀 → 明确拒绝,不静默成功 ══════════════════════════════
  // ⚠️ T8b 勘误(2026-09-27):这一段原本用 `D02:TRON` 做"未接入"的反例——写这段时 D02 确实
  // 还没接入(见本文件头部注释"给 T8b 预留的登记表")。T8b 已经把 D02/D03 登记进
  // `RELEASE_FNS`/`RERUN_FNS`(`reconCircuitBreakActions.ts`),`D02:TRON` 现在会被**接受**,
  // 原断言("放行 D02:TRON → 明确拒绝")因此会如实变红——这不是回归,是这段测试的前提被
  // T8b 的既定目标本身改变了(任务卡 §1 第7条明文要求这个登记)。改用一个**永远不会被登记**
  // 的虚构前缀 `D99`,保留这一条本来要验的不变式("未接入的前缀 → 明确拒绝,不静默处理"),
  // 不再绑定"D02 是否已接入"这个会变的事实。D02 现在确实生效的断言见
  // `scripts/e2e-crypto-recon-d02-d03.ts` 的 ⑨。
  const cbD99 = await prisma.reconCircuitBreak.create({
    data: { tenantId: tenantA.id, dimension: 'D99:TRON', windowDate: '2026-02-03', trigger: 'SCHEDULED', candidateCount: 150, threshold: CIRCUIT_BREAKER_THRESHOLD, status: 'OPEN' },
  });
  const getD99 = await call(tokenRecon, '/api/admin/reconciliation/circuit-breaks');
  const itemD99 = ((dataOf(getD99).items ?? []) as Array<Record<string, unknown>>).find((it) => it.id === cbD99.id);
  check('⑥a GET 列出 D99:TRON 记录', !!itemD99, j(itemD99));
  check('⑥b dimensionLabel 没有文案登记时原样显示前缀"D99"(不隐藏、不报错)', itemD99?.dimensionLabel === 'D99', j(itemD99));
  const releaseD99 = await call(tokenRecon, '/api/admin/reconciliation/circuit-breaks', { id: cbD99.id, action: 'release' });
  check('⑥c POST release → 明确拒绝(非 200)', releaseD99.status >= 400, j(releaseD99.body));
  check('⑥d 拒绝原因说的是"还没有接入放行"', /还没有接入放行/.test(errOf(releaseD99)), errOf(releaseD99));
  const cbD99After = await prisma.reconCircuitBreak.findUnique({ where: { id: cbD99.id } });
  check('⑥e 记录状态原样不动(仍是 OPEN,没被静默处理)', cbD99After?.status === 'OPEN', cbD99After?.status);

  // ── 收尾:显式回查零残留 ─────────────────────────────────────────────────────
  console.log('收尾:删除夹具数据并回查残留');
  const allTenantIds = [tenantA.id, tenantB.id];
  await purgeTenants(allTenantIds);
  const leftoverCb = await prisma.reconCircuitBreak.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverExc = await prisma.reconException.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverOrder = await prisma.depositOrder.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverObs = await prisma.reconObservation.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverRun = await prisma.reconRun.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverTenant = await prisma.tenant.count({ where: { id: { in: allTenantIds } } });
  check('收尾a ReconCircuitBreak 零残留', leftoverCb === 0, `实际 ${leftoverCb}`);
  check('收尾b ReconException 零残留', leftoverExc === 0, `实际 ${leftoverExc}`);
  check('收尾c DepositOrder 零残留', leftoverOrder === 0, `实际 ${leftoverOrder}`);
  check('收尾d ReconObservation 零残留', leftoverObs === 0, `实际 ${leftoverObs}`);
  check('收尾e ReconRun 零残留', leftoverRun === 0, `实际 ${leftoverRun}`);
  check('收尾f 夹具租户本身也删干净了', leftoverTenant === 0, `实际 ${leftoverTenant}`);

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T8a 熔断记录 · 放行/重跑接口 HTTP E2E');
