// 资金类审计与业务同一事务 · 服务层 E2E(betting_test 专用)。
// 战役「风控与审计整改」批 1 · T17(PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.7)。
//
// ── 它证明什么 ──────────────────────────────────────────────────────────────
// 「审计写不进去,钱就不动」—— 用 `audit.ts` 里**仅测试用**的注入点(`_setAuditFailureForTest`)
// 让指定动作的审计写入抛错,然后逐条数:余额 / 订单状态 / 账本分录 / 发放留痕 / 邮箱,**一样都没变**。
// 三处:调额(加 · 扣)· 手工补记 · 法币 / 加密确认到账 + 冲正。
// ⚠️ 原「结算导入某一行」已随结算导入改只读核对(T5,战役「对账优化」,2026-09-25)一并删除
// (那条路径不再入账,审计与本文件证的「审计写不进去、钱就不动」这件事无关了)。
// ⚠️ 原「解绑邮箱」已随该功能整体下线(2026-09-22)一并删除。
// 再证明:被拒也记(原因原文在 `rejectReason` 里)、被拒审计写失败时拒绝本身不变、幂等短路不多写一条。
//
// 为什么是服务层而不是 HTTP:注入点是进程内变量,HTTP 打进去的是另一个进程 —— 注入不到。
// 路由层的接线(权限 / 参数 / 转审批的留痕)由 `test/auditSameTx.test.ts` 的源码守卫钉。
//
// 全程自建租户(`trackTenant`,正常跑完与异常出口都由 `runE2E` 清),不碰共享夹具租户。
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { keys } from '../src/lib/rewards';
import { adjustUserBalance, AdminAdjustError } from '../src/lib/adminAdjust';
import { DEFAULT_MAX_ADJUST_PER_TX_CENTS } from '../src/lib/adjustLimits';
import { ManualCreditError } from '../src/lib/manualCredit';
import { creditFiatDeposit, confirmCryptoDeposit, reverseDeposit, DepositError } from '../src/lib/deposits';
// T11:补记 / 结算导入并入人工入账统一入口(`submitManualDeposit`),本脚本原来直调的 `manualCreditDeposit` / `importSettlement` 已不存在。
import { submitManualDeposit, type ManualRunResult } from '../src/lib/manualDeposit';
import { networkConfig } from '../src/lib/networks';
import { updateTenantConfig } from '../src/lib/tenant';
import {
  writeAudit, _setAuditFailureForTest, writeRejectionAudit, writePendingApprovalAudit,
} from '../src/lib/audit';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

const INJECTED = '审计写入失败(测试注入)';
const hex = (n: number) => crypto.randomBytes(n).toString('hex');

/** 跑 fn,期望它抛错;返回错误对象(没抛返回 null)。 */
async function thrown(fn: () => Promise<unknown>): Promise<Error | null> {
  try { await fn(); return null; } catch (e) { return e instanceof Error ? e : new Error(String(e)); }
}

async function main() {
  const stamp = Date.now();
  const tenant = await prisma.tenant.create({ data: { slug: `e2e-t17-${stamp}`, name: 'T17 Audit E2E' } });
  trackTenant(tenant.id); // 建完立刻登记
  const tenantId = tenant.id;

  const mkUser = (n: string) => prisma.user.create({
    data: { tenantId, username: `t17-${n}-${stamp}-${Math.floor(Math.random() * 1e6)}`, passwordHash: 'x'.repeat(60) },
  });
  const player = await mkUser('p');

  const balance = async () =>
    (await prisma.account.findFirst({ where: { tenantId, userId: player.id, type: 'USER', currency: 'USD' } }))?.balance ?? 0n;
  const auditRows = (action: string) => prisma.auditLog.findMany({ where: { tenantId, action }, orderBy: { createdAt: 'asc' } });
  const auditCount = (action: string) => prisma.auditLog.count({ where: { tenantId, action } });
  // 「这一步新写的那几行」按 id 差集取,**不按 createdAt 取最后一行** —— createdAt 只到毫秒,
  // 两次连着的被拒(如 ③b→③c,③c 在格式校验就被拒、不碰库)在快机器上会落进同一毫秒,
  // 排序先后不定,「最后一行」可能是上一条的(2026-09-23 CI #515 实撞:③c 拿到了 ③b 的原因)。
  const auditIds = async (action: string) => new Set((await auditRows(action)).map((r) => r.id));
  const addedSince = async (action: string, beforeIds: Set<string>) =>
    (await auditRows(action)).filter((r) => !beforeIds.has(r.id));
  const journalCount = () => prisma.journalEntry.count({ where: { tenantId } });
  const meta = (row: { metadata: unknown } | undefined) => (row?.metadata ?? {}) as Record<string, unknown>;

  const failOn = (...actions: string[]) => _setAuditFailureForTest((a) => actions.includes(a));
  const failOff = () => _setAuditFailureForTest(null);

  try {
    // ── 前置:注入点真的会让 writeAudit 抛(否则下面全部「回滚」断言都在空转)──────
    console.log('前置:注入点自检');
    failOn('t17.probe');
    const probe = await thrown(() => writeAudit({ tenantId, action: 't17.probe' }));
    failOff();
    check('前置:注入点让 writeAudit 抛可读错误', !!probe && probe.message.includes(INJECTED), probe?.message ?? '没抛');
    await writeAudit({ tenantId, action: 't17.probe' });
    check('前置:注入点关掉后 writeAudit 正常写入', (await auditCount('t17.probe')) === 1);

    // ── ① 人工调额:加钱 ──────────────────────────────────────────────────────
    console.log('① 调额 · 加钱');
    const opAdd = `e2e-t17-add-${hex(4)}`;
    const addArgs = { tenantId, userId: player.id, currency: 'USD', amount: '10.00', opRef: opAdd, reason: '客诉补偿', actorLabel: 'op@t17' };
    failOn('user.adjust');
    const e1 = await thrown(() => adjustUserBalance(addArgs));
    failOff();
    check('①a 审计写失败 → 调额抛可读错误', !!e1 && e1.message.includes(INJECTED), e1?.message ?? '没抛');
    check('①b 余额没动', (await balance()) === 0n);
    check('①c 没有发放留痕(RewardGrant)', (await prisma.rewardGrant.count({ where: { tenantId, idempotencyKey: keys.adminAdjust(player.id, opAdd) } })) === 0);
    check('①d 没有账本分录', (await journalCount()) === 0);
    check('①e 没有审计', (await auditCount('user.adjust')) === 0);
    check('①f 不是「被拒」—— 审计故障不写 .rejected', (await auditCount('user.adjust.rejected')) === 0);

    const r1 = await adjustUserBalance(addArgs);
    check('①g 不注入时与今天一致:入账 $10.00', !r1.duplicated && (await balance()) === 1000n);
    const a1 = await auditRows('user.adjust');
    check('①h 审计恰好一条,形状不变', a1.length === 1 && meta(a1[0]).amount === '1000' && meta(a1[0]).opRef === opAdd
      && meta(a1[0]).currency === 'USD' && meta(a1[0]).reason === '客诉补偿' && a1[0].targetType === 'user' && a1[0].targetId === player.id);
    const r1b = await adjustUserBalance(addArgs);
    check('①i 幂等重放:不再动钱、不多写审计', r1b.duplicated && (await balance()) === 1000n && (await auditCount('user.adjust')) === 1);

    // ── ② 人工调额:扣钱 ──────────────────────────────────────────────────────
    console.log('② 调额 · 扣钱');
    const opSub = `e2e-t17-sub-${hex(4)}`;
    const subArgs = { ...addArgs, amount: '-5.00', opRef: opSub };
    const jBefore = await journalCount();
    failOn('user.adjust');
    const e2 = await thrown(() => adjustUserBalance(subArgs));
    failOff();
    check('②a 审计写失败 → 扣钱抛可读错误', !!e2 && e2.message.includes(INJECTED), e2?.message ?? '没抛');
    check('②b 余额没动', (await balance()) === 1000n);
    check('②c 没有扣款留痕(RewardGrant)', (await prisma.rewardGrant.count({ where: { tenantId, idempotencyKey: keys.adminAdjust(player.id, opSub) } })) === 0);
    check('②d 没有新分录', (await journalCount()) === jBefore);
    check('②e 审计仍只有加钱那一条', (await auditCount('user.adjust')) === 1);
    const r2 = await adjustUserBalance(subArgs);
    check('②f 不注入时与今天一致:扣 $5.00', !r2.duplicated && (await balance()) === 500n && (await auditCount('user.adjust')) === 2);
    const r2b = await adjustUserBalance(subArgs);
    check('②g 幂等重放:不再动钱、不多写审计', r2b.duplicated && (await balance()) === 500n && (await auditCount('user.adjust')) === 2);

    // ── ③ 调额被拒也记 ───────────────────────────────────────────────────────
    console.log('③ 调额被拒');
    const over = `${(DEFAULT_MAX_ADJUST_PER_TX_CENTS / 100n) + 1n}.00`;
    const rejectCase = async (label: string, amount: string, errIncludes: string, opts: { kind?: 'admin' | 'any'; reasonIncludes?: string } = {}) => {
      const reasonIncludes = opts.reasonIncludes ?? errIncludes;
      const beforeIds = await auditIds('user.adjust.rejected');
      const err = await thrown(() => adjustUserBalance({ ...addArgs, amount, opRef: `e2e-t17-rej-${hex(4)}` }));
      const added = await addedSince('user.adjust.rejected', beforeIds);
      const last = added[0];
      check(`${label} 拒绝本身照旧(${opts.kind === 'any' ? '业务错' : 'AdminAdjustError'}):${err?.message}`,
        !!err && (opts.kind === 'any' || err instanceof AdminAdjustError) && err.message.includes(errIncludes));
      check(`${label} 写了一条 .rejected,原因原文在 rejectReason`,
        added.length === 1 && String(meta(last).rejectReason).includes(reasonIncludes)
        && meta(last).amountInput === amount && meta(last).reason === '客诉补偿' && last.targetId === player.id);
      return last;
    };
    await rejectCase('③a 超单笔上限', over, '单笔调额不得超过');
    await rejectCase('③b 金额为 0', '0', '金额不能为 0');
    await rejectCase('③c 金额格式不对', 'abc', '金额格式不正确');
    const rejD = await rejectCase('③d 扣到负数(余额不足)', '-900.00', 'INSUFFICIENT_FUNDS', { kind: 'any', reasonIncludes: '用户余额不足' });
    check('③e 余额不足那条 rejectReason 是给运营看的中文', String(meta(rejD).rejectReason).includes('用户余额不足'));
    check('③f 被拒的调额没有动钱', (await balance()) === 500n);

    // 被拒审计写失败:拒绝本身不变
    failOn('user.adjust.rejected');
    const nBefore = await auditCount('user.adjust.rejected');
    const e3 = await thrown(() => adjustUserBalance({ ...addArgs, amount: over, opRef: `e2e-t17-rej-${hex(4)}` }));
    failOff();
    check('③g 被拒审计写失败 → 拒绝本身不变(仍是同一句 AdminAdjustError)',
      e3 instanceof AdminAdjustError && e3.message.includes('单笔调额不得超过'), e3?.message ?? '没抛');
    check('③h 且没有留下 .rejected 行(吞掉的是它自己的失败)', (await auditCount('user.adjust.rejected')) === nBefore);

    // ── ④ 手工补记 ───────────────────────────────────────────────────────────
    console.log('④ 手工补记');
    const NETWORK = 'ARBITRUM_SEPOLIA' as const; // 测试网;非生产运行时允许
    const cfg = networkConfig(NETWORK);
    const token = cfg.tokens[0];
    check('前置:测试链的代币已配置', !!token, token?.symbol ?? '(空)');
    const addrStr = `0x${hex(20)}`;
    const addr = await prisma.depositAddress.create({
      data: { tenantId, userId: player.id, family: 'EVM', address: addrStr, derivationIndex: 990_001, watchUntil: new Date(Date.now() + 86_400_000) },
    });
    // T11:补记走人工入账入口(闸关着,直接执行);入口返回 `{ pending: false, result }`。
    const actor = { tenantId, operatorId: 'e2e-op', actorLabel: 'op@t17' };
    type McArgs = { txHash: string; network: string; toAddress: string; amount: string; logIndex: number; reason: string };
    const mcArgs = (tx: string, over2: Partial<McArgs> = {}): McArgs => ({
      network: NETWORK, txHash: tx, toAddress: addrStr, amount: '25', logIndex: 0, reason: '扫链漏了', ...over2,
    });
    const manualCreditDeposit = async (a: McArgs): Promise<Extract<ManualRunResult, { source: 'manual' }>> => {
      const out = await submitManualDeposit(actor, { kind: 'manual', ...a });
      if (out.pending || out.result.source !== 'manual') throw new Error('闸关着不该转审批');
      return out.result;
    };
    const txA = `0x${hex(32)}`;
    const balBeforeMc = await balance();
    const flagsBefore = await prisma.riskFlag.count({ where: { tenantId, userId: player.id } });
    failOn('deposit.manualCredit');
    const e4 = await thrown(() => manualCreditDeposit(mcArgs(txA)));
    failOff();
    check('④a 审计写失败 → 补记抛可读错误', !!e4 && e4.message.includes(INJECTED), e4?.message ?? '没抛');
    check('④b 余额没动', (await balance()) === balBeforeMc);
    check('④c 没有建订单', (await prisma.depositOrder.count({ where: { tenantId, txHash: txA } })) === 0);
    check('④d 没有风控标记', (await prisma.riskFlag.count({ where: { tenantId, userId: player.id } })) === flagsBefore);
    check('④e 没有审计、也不是 .rejected', (await auditCount('deposit.manualCredit')) === 0 && (await auditCount('deposit.manualCredit.rejected')) === 0);

    const ok4 = await manualCreditDeposit(mcArgs(txA));
    check('④f 不注入时与今天一致:入账 $25.00', ok4.status === 'credited' && (await balance()) === balBeforeMc + 2500n, ok4.status);
    const a4 = await auditRows('deposit.manualCredit');
    check('④g 审计恰好一条,形状不变(result 恒为 credited)',
      a4.length === 1 && a4[0].targetType === 'depositAddress' && a4[0].targetId === addr.id
      && meta(a4[0]).txHash === txA && meta(a4[0]).amount === '25' && meta(a4[0]).reason === '扫链漏了'
      && meta(a4[0]).result === 'credited' && meta(a4[0]).network === NETWORK);
    check('④h 风控标记照挂(软控告警没被改坏)', (await prisma.riskFlag.count({ where: { tenantId, userId: player.id } })) === flagsBefore + 1);

    const rejMc = async (label: string, args: McArgs, includes: string, expectTarget: boolean) => {
      const beforeIds = await auditIds('deposit.manualCredit.rejected');
      const err = await thrown(() => manualCreditDeposit(args));
      const added = await addedSince('deposit.manualCredit.rejected', beforeIds);
      const last = added[0];
      // T11:业务拒绝都是 `DepositError` 的子类(补记的地址 / 网络 / 金额类是 ManualCreditError,原因为空是入口的 ManualDepositError)。
      check(`${label} 拒绝本身照旧(DepositError 一族):${err?.message}`, err instanceof DepositError && err.message.includes(includes));
      check(`${label} 写了一条 .rejected,rejectReason = 原因原文`,
        added.length === 1 && meta(last).rejectReason === err?.message && meta(last).txHash === args.txHash);
      check(`${label} 目标${expectTarget ? '带上地址 id(地址属于本租户)' : '不硬造(地址不属于本租户或没验到)'}`,
        !!last && (expectTarget ? last.targetId === addr.id : last.targetId === null));
    };
    await rejMc('④i 同一哈希再补', mcArgs(txA, { logIndex: 1 }), '该交易哈希已入过账', true);
    await rejMc('④j 原因为空', mcArgs(`0x${hex(32)}`, { reason: '  ' }), '请填写补记原因', false);
    await rejMc('④k 地址不属于本租户', mcArgs(`0x${hex(32)}`, { toAddress: `0x${hex(20)}` }), '地址不属于本租户', false);
    await updateTenantConfig(tenantId, (c) => { c.deposit = { ...((c.deposit as object) ?? {}), manualCreditMaxUsd: 10 }; });
    await rejMc('④l 超单笔上限', mcArgs(`0x${hex(32)}`), '单笔人工入账不得超过', true);
    await updateTenantConfig(tenantId, (c) => { const d = { ...((c.deposit as Record<string, unknown>) ?? {}) }; delete d.manualCreditMaxUsd; c.deposit = d; });

    // 没真的入账(低于最低额):不是抛错,但同样要记一条
    const beforeSkipIds = await auditIds('deposit.manualCredit.rejected');
    const skipped = await manualCreditDeposit(mcArgs(`0x${hex(32)}`, { amount: '0.5' }));
    const skipRows = await addedSince('deposit.manualCredit.rejected', beforeSkipIds);
    check('④m 低于最低额:返回 skipped、不入账', skipped.status === 'skipped', skipped.status);
    check('④n 并写一条 .rejected(未入账 + 原因)', skipRows.length === 1 && String(meta(skipRows[0]).rejectReason).includes('未入账'));

    failOn('deposit.manualCredit.rejected');
    const nMc = await auditCount('deposit.manualCredit.rejected');
    const e4b = await thrown(() => manualCreditDeposit(mcArgs(txA, { logIndex: 2 })));
    failOff();
    check('④o 被拒审计写失败 → 拒绝本身不变', e4b instanceof ManualCreditError && e4b.message.includes('该交易哈希已入过账'), e4b?.message ?? '没抛');
    check('④p 且没有留下 .rejected 行', (await auditCount('deposit.manualCredit.rejected')) === nMc);

    // ── ⑤ 确认到账 / 冲正(入账函数的 audit 参数)──────────────────────────────
    console.log('⑤ 确认到账与冲正');
    const mkFiat = (amount: string) => prisma.depositOrder.create({
      data: { tenantId, userId: player.id, method: 'FIAT', channel: 'mock-fiat-bank', requestedCurrency: 'USD', requestedAmount: amount },
    });
    const auditFor = (action: string, orderId: string, extra: Record<string, unknown> = {}) => ({
      tenantId, actorLabel: 'op@t17', action, targetType: 'deposit', targetId: orderId,
      metadata: { method: 'x', amount: 'x', currency: 'USD', reason: '', ...extra },
    });

    const fiat = await mkFiat('30');
    const bal5 = await balance();
    const j5 = await journalCount();
    failOn('deposit.credit');
    const e5 = await thrown(() => creditFiatDeposit({ orderId: fiat.id, tenantId, via: 'manual', audit: auditFor('deposit.credit', fiat.id) }));
    failOff();
    const fiatNow = await prisma.depositOrder.findUnique({ where: { id: fiat.id } });
    check('⑤a 审计写失败 → 确认到账抛可读错误', !!e5 && e5.message.includes(INJECTED), e5?.message ?? '没抛');
    check('⑤b 订单状态没变(仍待处理)、余额没动、没有新分录', fiatNow?.status === 'CREATED' && (await balance()) === bal5 && (await journalCount()) === j5, fiatNow?.status);
    check('⑤c 没有审计', (await auditCount('deposit.credit')) === 0);
    const c5 = await creditFiatDeposit({ orderId: fiat.id, tenantId, via: 'manual', audit: auditFor('deposit.credit', fiat.id, { reason: '银行到账' }) });
    check('⑤d 不注入时与今天一致:CREDITED,+$30.00,审计一条', c5.status === 'CREDITED' && (await balance()) === bal5 + 3000n && (await auditCount('deposit.credit')) === 1);
    await creditFiatDeposit({ orderId: fiat.id, tenantId, via: 'manual', audit: auditFor('deposit.credit', fiat.id) });
    check('⑤e 幂等短路(已入账)不多写审计、不多入账', (await auditCount('deposit.credit')) === 1 && (await balance()) === bal5 + 3000n);

    // 不带 audit(自动路径):行为与今天一字不变 —— 入账,且不写任何审计
    const fiatAuto = await mkFiat('12');
    const autoBefore = await prisma.auditLog.count({ where: { tenantId } });
    const cAuto = await creditFiatDeposit({ orderId: fiatAuto.id, tenantId, via: 'webhook' });
    check('⑤f 自动路径(不传 audit):照常入账、不写审计', cAuto.status === 'CREDITED' && (await prisma.auditLog.count({ where: { tenantId } })) === autoBefore);

    // 加密订单的人工确认
    const crypto1 = await prisma.depositOrder.create({
      data: { tenantId, userId: player.id, method: 'CRYPTO', channel: 'mock-crypto', requestedCurrency: 'USDT', requestedAmount: '7' },
    });
    const balC = await balance();
    const txC = `0x${hex(32)}`;
    failOn('deposit.credit');
    const e5c = await thrown(() => confirmCryptoDeposit({ orderId: crypto1.id, txHash: txC, amount: '7', audit: auditFor('deposit.credit', crypto1.id) }));
    failOff();
    const cryptoNow = await prisma.depositOrder.findUnique({ where: { id: crypto1.id } });
    check('⑤g 加密确认:审计写失败 → 抛错、订单状态不变、余额不动',
      !!e5c && e5c.message.includes(INJECTED) && cryptoNow?.status === 'CREATED' && (await balance()) === balC, cryptoNow?.status);
    const cc = await confirmCryptoDeposit({ orderId: crypto1.id, txHash: txC, amount: '7', audit: auditFor('deposit.credit', crypto1.id) });
    check('⑤h 加密确认:不注入时入账 + 审计', cc.status === 'CREDITED' && (await balance()) === balC + 700n && (await auditCount('deposit.credit')) === 2);

    // 冲正
    const balR = await balance();
    const jR = await journalCount();
    failOn('deposit.reverse');
    const e5r = await thrown(() => reverseDeposit({ orderId: fiat.id, tenantId, reason: '拒付', audit: auditFor('deposit.reverse', fiat.id, { reason: '拒付' }) }));
    failOff();
    const fiatAfter = await prisma.depositOrder.findUnique({ where: { id: fiat.id } });
    check('⑤i 冲正:审计写失败 → 抛错、订单仍是 CREDITED、余额不动、没有新分录',
      !!e5r && e5r.message.includes(INJECTED) && fiatAfter?.status === 'CREDITED' && (await balance()) === balR && (await journalCount()) === jR, fiatAfter?.status);
    const rv = await reverseDeposit({ orderId: fiat.id, tenantId, reason: '拒付', audit: auditFor('deposit.reverse', fiat.id, { reason: '拒付' }) });
    check('⑤j 冲正:不注入时 REVERSED、−$30.00、审计一条', rv.status === 'REVERSED' && (await balance()) === balR - 3000n && (await auditCount('deposit.reverse')) === 1);
    await reverseDeposit({ orderId: fiat.id, tenantId, reason: '拒付', audit: auditFor('deposit.reverse', fiat.id) });
    check('⑤k 已冲正再冲正(幂等短路)不多写审计', (await auditCount('deposit.reverse')) === 1);

    // ⚠️ 原「⑥ 结算导入:逐行一条审计」一整段已随结算导入改只读核对(T5,战役「对账优化」,2026-09-25)
    // 一并删除 —— `submitManualDeposit({ kind: 'settlement' })` 已不存在,这条路径不再入账、
    // 不再写 `settlement.credit` / `settlement.import` / `settlement.import.failed`。
    // 新的只读核对行为 E2E 在 `scripts/e2e-recon-statement.ts`。
    //
    // ⚠️ 原「⑦ 解绑邮箱」一整段已随「解绑玩家邮箱」功能整体下线(2026-09-22)一并删除 ——
    // `unbindEmailByAgent` 已不存在。

    // ── ⑧ 转审批 / 被拒 helper ────────────────────────────────────────────────
    console.log('⑧ 转审批与被拒 helper');
    await writePendingApprovalAudit({
      tenantId, actorLabel: 'op@t17', action: 'user.adjust', targetType: 'user', targetId: player.id,
      approvalId: 'appr-e2e', requiredCount: 2, metadata: { currency: 'USD', amountInput: '10.00', reason: '客诉补偿' },
    });
    const pend = await auditRows('user.adjust.pending_approval');
    check('⑧a 转审批留痕:金额 / 原因 / 审批单 id / 所需人数都在', pend.length === 1 && meta(pend[0]).amountInput === '10.00'
      && meta(pend[0]).reason === '客诉补偿' && meta(pend[0]).approvalId === 'appr-e2e' && meta(pend[0]).requiredCount === 2);
    failOn('user.adjust.rejected', 'user.adjust.pending_approval');
    const h1 = await thrown(() => writeRejectionAudit({ tenantId, action: 'user.adjust', reason: 'x' }));
    const h2 = await thrown(() => writePendingApprovalAudit({ tenantId, action: 'user.adjust', approvalId: 'a', requiredCount: 1 }));
    failOff();
    check('⑧b 被拒 / 转审批留痕自己写失败:helper 吞掉、不抛', h1 === null && h2 === null);
  } finally {
    failOff();
  }

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T17 审计同事务 E2E');
