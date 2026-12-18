// 归集回报链上验真与补录 E2E(PRD 2026-09-02-sweep-chain-verify)—— betting_test 专用。
//
// 覆盖:POST 归属校验(假 to / 假 from / 小写变体不误拒)· 锚含 token 维(同 txHash 双币)·
// 重复回报幂等 · 验真三态(VERIFIED / MISMATCH / RPC 挂保持 PENDING)· 补录(插行 + 游标幂等)·
// 处置后未处置计数归零 · 累计口径排除 MISMATCH。
// 取数全部注入桩 —— 真实取数打外网,测试里既慢又不可断言(与 solvency 同一口径)。
//
// 夹具:**整个租户自建、跑完删掉**(finally 清理,挂在「跑完」不挂在「跑绿」上 ——
// 挂绿上的话一次失败就把夹具永久留下,下一轮的红出现在别人身上)。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-sweep-verify.ts
import { prisma } from '../src/lib/prisma';
import { setPayoutSecret, setTreasuryAddresses, setRpcUrl } from '../src/lib/custody';
import { verifyPendingSweeps, backfillSweeps, countUnackedMismatches, normalizeSweepTxHashes } from '../src/lib/sweepVerify';
import { writeDailyChainSnapshot, readChainSnapshot, rescanChain, rescanState, markRescanTriggered } from '../src/lib/sweepByChain';
import { snapshotTotalCents } from '../src/lib/sweepByChainSpec';
import { networkConfig } from '../src/lib/networks';
import { POST } from '../src/app/api/internal/sweep/route';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const CHECKS: Array<[string, boolean, string?]> = [];
function check(name: string, ok: boolean, detail?: string) {
  CHECKS.push([name, ok, detail]);
  console.log(`${ok ? '✅' : '❌'} ${name}${!ok && detail ? ` —— ${detail}` : ''}`);
  if (!ok) process.exitCode = 1;
}

const SECRET = 'e2e-sweep-secret-0123456789abcdef';
// 库里存 checksum 形态(与真实派生一致),POST 用小写变体去打 —— R5 的两个方向都要走到。
const FROM = '0x1B48Bdb477f6e6beF0152868C2327e4C2d2d7Ab9';
const TREASURY = '0x94eB47559340e60828c747c058ff661B803A96FB';
const NET = 'ETHEREUM' as const;

async function post(body: Record<string, unknown>, secret = SECRET): Promise<{ status: number; json: any }> {
  const res = await POST(new Request('http://e2e.local/api/internal/sweep', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-payout-secret': secret },
    body: JSON.stringify(body),
  }));
  return { status: res.status, json: await res.json() };
}

async function main() {
  // 夹具要 setPayoutSecret(加密入库),没配加密钥时兜一个**仅测试**的:
  // 密文只活在本脚本生命周期内(finally 删租户),CI 无 .env 也能跑。
  // `encKey` 是调用时才读 env 的,这里赋值来得及。
  process.env.CUSTODY_ENC_KEY ??= 'e2e-only-custody-enc-key-not-a-secret-0123456789';

  // ── 结构哨兵(2026-09-03 悬案后装)────────────────────────────────────────
  // 2026-09-02 独占窗口内 SweepRecord 的新列曾被打回旧结构一次(疑似有会话在
  // 证伪覆盖 schema.prisma 期间跑了 `db push`,查无实据)。这里天天随聚合器跑:
  // 列再被打回会**当场红并说出根因方向**,而不是等某个功能莫名报错再倒查。
  const cols = await prisma.$queryRawUnsafe<Array<{ column_name: string }>>(
    "SELECT column_name FROM information_schema.columns WHERE table_name='SweepRecord'",
  );
  const have = new Set(cols.map((c) => c.column_name));
  for (const col of ['tokenContract', 'status', 'source', 'runId', 'acknowledgedAt']) {
    if (!have.has(col)) {
      throw new Error(`结构哨兵:SweepRecord.${col} 列不在库里 —— 结构被打回了。`
        + '先查是不是有会话拿旧 schema(比如证伪时用备份覆盖了 schema.prisma)跑了 db push;'
        + '修复:npx prisma db push(确认 schema.prisma 是最新提交的版本)。');
    }
  }
  const cfg = networkConfig(NET);
  const usdt = cfg.tokens.find((t) => t.symbol === 'USDT');
  const usdc = cfg.tokens.find((t) => t.symbol === 'USDC');
  // 前置断言(夹具丰富度,C-25):双币验锚扩维,缺一个就是整段空转。
  if (!usdt || !usdc) throw new Error(`前置断言失败:ETHEREUM 目录里缺 USDT/USDC(有 ${cfg.tokens.map((t) => t.symbol).join('/')})`);

  const slug = `swp-e2e-${Date.now().toString(36)}`;
  const tenant = await prisma.tenant.create({ data: { slug, name: 'Sweep Verify E2E', config: {} } });
  try {
    const u = await prisma.user.create({ data: { tenantId: tenant.id, username: `${slug}-p0`, passwordHash: 'x'.repeat(60) } });
    await setPayoutSecret(tenant.id, SECRET);
    await setTreasuryAddresses(tenant.id, 'EVM', [TREASURY]);
    // 补录按「这条链有没有 RPC」门控 —— E2E 环境未必配 RPC_URL_ETH,给一个假的过闸:
    // scanner 是注入的桩,这个 URL 不会被真的访问。
    await setRpcUrl(tenant.id, NET, 'https://rpc.e2e-example.com/v1');
    await prisma.depositOrder.create({
      data: {
        tenantId: tenant.id, userId: u.id, method: 'CRYPTO', channel: 'e2e', status: 'CREDITED',
        requestedCurrency: 'USDT', requestedAmount: '10', creditedUsdCents: 1000n,
        address: FROM, network: NET,
      },
    });
    const base = { tenant: slug, network: NET, toAddress: TREASURY, baseUnits: '1000000', tokenContract: usdt.contract };

    // ── POST 归属校验 ────────────────────────────────────────────────────────
    const badTo = await post({ ...base, fromAddress: FROM, toAddress: '0x0000000000000000000000000000000000000009', txHash: '0xe2e_t1' });
    check('假 to(非国库)被 400 拒且原因可读', badTo.status === 400 && /国库/.test(badTo.json.error ?? ''), JSON.stringify(badTo.json));
    const badFrom = await post({ ...base, fromAddress: '0x0000000000000000000000000000000000000008', txHash: '0xe2e_t1' });
    check('假 from(非本租户充值地址)被 400 拒', badFrom.status === 400 && /充值地址/.test(badFrom.json.error ?? ''), JSON.stringify(badFrom.json));
    const ok1 = await post({ ...base, fromAddress: FROM.toLowerCase(), txHash: '0xe2e_t1', runId: 'run_e2e_batch1' });
    check('小写地址的合法回报不被误拒(R5)', ok1.status === 200 && ok1.json.data?.recorded === true, JSON.stringify(ok1.json));
    const withRun = await prisma.sweepRecord.findFirst({ where: { tenantId: tenant.id, txHash: '0xe2e_t1' } });
    check('回报带批次号落库(2026-09-03 批次视图的数据源)', withRun?.runId === 'run_e2e_batch1', withRun?.runId ?? 'null');
    const dup = await post({ ...base, fromAddress: FROM, txHash: '0xe2e_t1' });
    check('重复回报只留一行(duplicate)', dup.status === 200 && dup.json.data?.duplicate === true, JSON.stringify(dup.json));
    // 大小写变体的合约不许绕锚开第二行
    const dupCase = await post({ ...base, fromAddress: FROM, tokenContract: usdt.contract.toUpperCase().replace('0X', '0x'), txHash: '0xe2e_t1' });
    check('合约大小写变体不绕锚(R5 归一化)', dupCase.status === 200 && dupCase.json.data?.duplicate === true, JSON.stringify(dupCase.json));
    // txHash 大小写变体不许绕锚(验收 B1/B3 阻塞):同一笔用 0xE2E_T1 再报 → duplicate,且库里只有一行
    const dupHashCase = await post({ ...base, fromAddress: FROM, txHash: '0xE2E_T1' });
    const hashRows = await prisma.sweepRecord.count({ where: { tenantId: tenant.id, tokenContract: usdt.contract.toLowerCase(), txHash: { equals: '0xe2e_t1', mode: 'insensitive' } } });
    check('txHash 大小写变体重报 → duplicate=true,库里仍只一行(B1/B3)',
      dupHashCase.status === 200 && dupHashCase.json.data?.duplicate === true && hashRows === 1,
      `${JSON.stringify(dupHashCase.json)} rows=${hashRows}`);
    const twoTok = await post({ ...base, fromAddress: FROM, tokenContract: usdc.contract, txHash: '0xe2e_t1' });
    check('同 txHash 第二个币各留一行(锚含 token 维)', twoTok.status === 200 && twoTok.json.data?.recorded === true, JSON.stringify(twoTok.json));
    const noRun = await prisma.sweepRecord.findFirst({ where: { tenantId: tenant.id, txHash: '0xe2e_t1', tokenContract: usdc.contract.toLowerCase() } });
    check('不带批次号也能报(第三方签名器兼容)→ 落库为 null 归「未分批次」组', noRun !== null && noRun.runId === null, noRun?.runId ?? 'row-missing');

    // ── 验真三态 ─────────────────────────────────────────────────────────────
    // 行要过 1 小时宽限期才验 —— 把 createdAt 拨老,别等。
    await prisma.sweepRecord.updateMany({ where: { tenantId: tenant.id }, data: { createdAt: new Date(Date.now() - 2 * 3600_000) } });
    const t = (await prisma.tenant.findUniqueOrThrow({ where: { id: tenant.id } }));

    // RPC 挂 → 全部保持 PENDING(既不误判也不误清)
    const down = await verifyPendingSweeps(t, async () => ({ ok: false }));
    check('RPC 挂时保持 PENDING,不误判', down.skipped === 2 && down.verified === 0 && down.mismatched === 0, JSON.stringify(down));

    // USDT 那行链上一致 → VERIFIED;USDC 那行金额谎报(链上只有一半)→ MISMATCH
    const v = await verifyPendingSweeps(t, async ({ row }) => ({
      ok: true,
      transfers: [{
        contract: row.tokenContract, from: row.fromAddress, to: row.toAddress,
        amount: row.tokenContract === usdt.contract.toLowerCase() ? 1_000_000n : 500_000n,
      }],
    }));
    check('链上一致 → VERIFIED;金额不符 → MISMATCH', v.verified === 1 && v.mismatched === 1, JSON.stringify(v));
    const mm = await prisma.sweepRecord.findFirst({ where: { tenantId: tenant.id, status: 'MISMATCH' } });
    check('MISMATCH 带可读原因(两个数)', /500000/.test(mm?.verifyNote ?? '') && /1000000/.test(mm?.verifyNote ?? ''), mm?.verifyNote ?? 'null');
    // T35:MISMATCH 同事务建 D03 差错单(amount_diff · 一般 · 差额 = 回报 − 链上)。
    const mmExc = await prisma.reconException.findFirst({ where: { tenantId: tenant.id, sweepId: mm!.id, dimension: 'D03' } });
    check('MISMATCH 同事务建出 D03 差错单(amount_diff · 一般)',
      mmExc?.kind === 'amount_diff' && mmExc?.severity === 'NORMAL' && mmExc?.diffMinor === 500_000n,
      JSON.stringify(mmExc && { kind: mmExc.kind, severity: mmExc.severity, diffMinor: mmExc.diffMinor?.toString() }));

    // ── 累计口径(R7)与处置(R3)──────────────────────────────────────────────
    const agg = await prisma.sweepRecord.aggregate({ where: { tenantId: tenant.id, status: { not: 'MISMATCH' } }, _sum: { usdCents: true } });
    // 1_000_000 个 USDT 最小单位(6 位)= $1 = 100 分:只剩 VERIFIED 那一行。
    check('累计已归集排除 MISMATCH', (agg._sum.usdCents ?? 0n) === 100n, `${agg._sum.usdCents}`);
    check('未处置的验真失败 = 1', (await countUnackedMismatches(tenant.id)) === 1);
    await prisma.sweepRecord.update({ where: { id: mm!.id }, data: { acknowledgedAt: new Date() } });
    check('处置后未处置计数归零、行保留', (await countUnackedMismatches(tenant.id)) === 0
      && (await prisma.sweepRecord.count({ where: { tenantId: tenant.id, status: 'MISMATCH' } })) === 1);

    // ── 补录(R4/R9)─────────────────────────────────────────────────────────
    const chainTx = '0xe2e_chain_tx9';
    const chainTxReported = '0xE2E_CHAIN_TX9'; // 桩故意回大写:补录入库也必须归一化
    const scanner = {
      async head() { return cfg.confirmations + 500; },
      async transfersTo() {
        return [
          { txHash: chainTxReported, contract: usdt.contract, from: FROM.toLowerCase(), to: TREASURY.toLowerCase(), amount: 2_000_000n },
          // 别人打进国库的钱不是归集 —— from 不在充值地址集合,必须被筛掉
          { txHash: '0xe2e_other', contract: usdt.contract, from: TREASURY.toLowerCase(), to: TREASURY.toLowerCase(), amount: 1n },
        ];
      },
    };
    const b1 = await backfillSweeps(t, scanner);
    const chainRow = await prisma.sweepRecord.findFirst({ where: { tenantId: tenant.id, txHash: chainTx } });
    check('丢失的回报被补录(VERIFIED / source=chain / 金额一致)',
      b1.backfilled === 1 && chainRow?.status === 'VERIFIED' && chainRow?.source === 'chain' && chainRow?.baseUnits === 2_000_000n,
      JSON.stringify({ b1, row: chainRow && { s: chainRow.status, src: chainRow.source, b: chainRow.baseUnits.toString() } }));
    check('补录入库的 txHash 已小写归一化(桩回的是大写)', chainRow !== null && chainRow.txHash === chainTx, chainRow?.txHash ?? 'row-missing');
    check('非归集转账(from 非充值地址)不入库',
      (await prisma.sweepRecord.count({ where: { tenantId: tenant.id, txHash: '0xe2e_other' } })) === 0);
    const b2 = await backfillSweeps(t, scanner);
    check('补录幂等:游标推进后再跑不重复插行', b2.backfilled === 0, JSON.stringify(b2));

    // ── 存量 txHash 归一化自愈(验收 B1/B3):绕过入库口直插大写行,验真轮开头自愈 ──
    await prisma.sweepRecord.create({ data: { tenantId: tenant.id, network: NET, fromAddress: FROM, toAddress: TREASURY,
      tokenContract: usdt.contract.toLowerCase(), baseUnits: 1n, usdCents: 0n, txHash: '0xE2E_LEGACY_UPPER', status: 'VERIFIED' } });
    // 变体重复行:小写形态已在库里(0xe2e_t1),再直插一行大写变体 → 归一化后撞锚 → 标 MISMATCH 不计累计
    await prisma.sweepRecord.create({ data: { tenantId: tenant.id, network: NET, fromAddress: FROM, toAddress: TREASURY,
      tokenContract: usdt.contract.toLowerCase(), baseUnits: 1_000_000n, usdCents: 100n, txHash: '0XE2E_T1', status: 'VERIFIED' } });
    const norm = await normalizeSweepTxHashes(tenant.id);
    const legacy = await prisma.sweepRecord.findFirst({ where: { tenantId: tenant.id, txHash: '0xe2e_legacy_upper' } });
    const variant = await prisma.sweepRecord.findFirst({ where: { tenantId: tenant.id, txHash: '0XE2E_T1' } });
    check('存量大写行被自愈成小写', norm.lowered === 1 && legacy !== null, JSON.stringify(norm));
    check('大小写变体重复行标 MISMATCH(不删行、不计累计)', norm.flagged === 1 && variant?.status === 'MISMATCH' && /变体/.test(variant?.verifyNote ?? ''), JSON.stringify(variant && { s: variant.status, n: variant.verifyNote }));
    // T35 第②段第5条:大小写重复行同一条语句里一并写 acknowledgedAt(系统判定无需处理),不建差错单。
    check('大小写变体重复行同一条语句已写 acknowledgedAt(不进未处置清单)', variant?.acknowledgedAt != null, JSON.stringify(variant?.acknowledgedAt));
    check('大小写变体重复行不建差错单', (await prisma.reconException.count({ where: { tenantId: tenant.id, sweepId: variant!.id } })) === 0);
    const aggAfter = await prisma.sweepRecord.aggregate({ where: { tenantId: tenant.id, status: { not: 'MISMATCH' } }, _sum: { usdCents: true } });
    check('自愈后累计不含变体重复行', (aggAfter._sum.usdCents ?? 0n) === 300n, `${aggAfter._sum.usdCents}(应 = 100 验真行 + 200 补录行)`);

    // ── 内部地址闸(2026-09-03 审查 G3/G4)────────────────────────────────────
    // 充值地址不许当提现收款地址 / 不许登记成国库 —— 否则形成
    // 「提现→打回充值地址→扫链再入账→触发充值奖励」的资损环。
    await prisma.depositAddress.create({
      data: { tenantId: tenant.id, userId: u.id, family: 'EVM', address: FROM, derivationIndex: 7 },
    });
    const { internalDepositAddressReason } = await import('../src/lib/withdrawalAddresses');
    check('充值地址被认成内部地址(大小写变体也认)',
      (await internalDepositAddressReason(tenant.id, 'EVM', FROM.toLowerCase())) !== null);
    check('外部地址不受影响', (await internalDepositAddressReason(tenant.id, 'EVM', TREASURY)) === null);
    const g4 = await setTreasuryAddresses(tenant.id, 'EVM', [FROM]).then(() => null, (e: Error) => e.message);
    check('充值地址不能登记为国库(G4)', g4 !== null && /充值地址/.test(g4 ?? ''), g4 ?? 'accepted!');

    // ── 按链待归集快照 + 重查(PRD sweep-ops-page)────────────────────────────
    await writeDailyChainSnapshot(t.id, [
      { network: NET, failed: false, disabled: false, addresses: [{ address: FROM, cents: 300n, tokens: [{ symbol: 'USDT', cents: 300n }] }] },
      { network: 'ARBITRUM', failed: true, failReason: 'RPC 超时', disabled: false, addresses: [] },
    ], new Date().toISOString());
    let snap = await readChainSnapshot(t.id);
    check('每日快照落盘:成功链有数、失败链标记而不是 0',
      snap?.chains.length === 2
      && snap.chains.find((c) => c.network === NET)?.unsweptCents === '300'
      && snap.chains.find((c) => c.network === 'ARBITRUM')?.failed === true,
      JSON.stringify(snap));
    check('快照合计口径', snapshotTotalCents(snap) === 300n, `${snapshotTotalCents(snap)}`);

    // 重查:桩返回新余额 → 只刷这条链;另一条链的数不动
    await rescanChain(t, NET, async () => 7_000_000n); // 每币 7 USDT = 700 分/币
    snap = await readChainSnapshot(t.id);
    const ethRow = snap?.chains.find((c) => c.network === NET);
    check('重查只刷单链且数字更新', (ethRow?.unsweptCents ?? '') !== '300' && snap?.chains.find((c) => c.network === 'ARBITRUM')?.failed === true,
      JSON.stringify(ethRow));
    // 重查失败:旧数保留、翻失败标记
    const before = ethRow?.unsweptCents;
    await rescanChain(t, NET, async () => { throw new Error('e2e-rpc-down'); });
    snap = await readChainSnapshot(t.id);
    const ethRow2 = snap?.chains.find((c) => c.network === NET);
    check('重查失败保留旧数并透出原因', ethRow2?.unsweptCents === before && ethRow2?.failed === true && /e2e-rpc-down/.test(ethRow2?.failReason ?? ''),
      JSON.stringify(ethRow2));
    // 节流:登记后 10 分钟内拒
    check('节流:从没查过时放行', (await rescanState(t.id, NET)).allowed === true);
    await markRescanTriggered(t.id, NET);
    const rs = await rescanState(t.id, NET);
    check('节流:触发后冷却期内拒并给剩余秒', rs.allowed === false && rs.remainSec > 0, JSON.stringify(rs));
  } finally {
    // T35:MISMATCH 现在同事务建 D03 差错单(`reconException` / `reconExceptionNote`)——
    // 这个脚本的「金额不符 → MISMATCH」用例会真的建出一张,不清理会在共享 betting_test 留残留。
    await prisma.reconExceptionNote.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.reconException.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.sweepRecord.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.depositOrder.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.depositAddress.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.systemState.deleteMany({ where: { key: { startsWith: `sweep-backfill:${tenant.id}` } } });
    await prisma.systemState.deleteMany({ where: { key: { startsWith: `sweep-bychain:${tenant.id}` } } });
    await prisma.systemState.deleteMany({ where: { key: { startsWith: `sweep-rescan:${tenant.id}` } } });
    await prisma.systemState.deleteMany({ where: { key: `signer-auth-fail:${tenant.id}` } });
    await prisma.auditLog.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.user.deleteMany({ where: { tenantId: tenant.id } });
    await prisma.tenant.delete({ where: { id: tenant.id } });
  }
  const fails = CHECKS.filter(([, ok]) => !ok).length;
  console.log(fails ? `\n归集验真 E2E:${fails} 条失败\n` : '\n归集验真 E2E:全部通过\n');
}

main().then(() => process.exit(process.exitCode ?? 0)).catch((e) => { console.error(e); process.exit(1); });
