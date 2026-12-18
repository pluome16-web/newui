import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  solvencyVerdict, summarizeSolvency, totalLiabilityCents, fiatDepositFacts, frozenKey, frozenTargetsFrom,
  readSolvencySnapshotLevel, solvencyLevelLabel, type TenantSolvencyFacts,
  solvencyNoticeDecision, solvencyNoticeMessage, SOLVENCY_NOTICE_ADVICE, SOLVENCY_NOTICE_PAGE,
  type SolvencyConclusion,
} from '../src/lib/solvencySpec';
import { DEGRADED_OF } from '../src/lib/cronDegraded';

// 偿付能力核对(批五)的判据守卫。
// 这条检查的失败形态全是资金级的:误报「资不抵债」会让真警报失去信用;
// 把「查不到」当 0 会拉响假警;漏报则是玩家挤兑那天才发现。
//
// 2026-09-28(PRD §3.15 + 战役台账 D-570):负债四块、冻结资产单列、「核不了」带原因、文案改美元。

const BASE: TenantSolvencyFacts = {
  tenantId: 't', slug: 's',
  // 负债 = 玩家余额 + 未决提现 + 待领返佣 + 待领返水。夹具里四块都给,
  // 免得下一个人以为 liabilitiesCents 还是旧口径。
  assetsCents: 100_000n, liabilitiesCents: 60_000n,
  playerBalanceCents: 40_000n, pendingWithdrawalCents: 10_000n, pendingReferralCents: 6_000n, pendingRebateCents: 4_000n,
  lockedBonusCents: 0n, frozenCents: 0n, frozenLines: [], hasFiatDeposits: false, fiatNetDepositCents: 0n,
  addressesChecked: 3, unsweptCents: null, fetchFailures: 0, failedNetworks: [], noKnownAddresses: false,
};

test('负债合计 = 四块之和(待领返佣 / 返水也算,锁定奖金不在里面)', () => {
  assert.equal(totalLiabilityCents(BASE), 60_000n);
  // 值断言逐块钉:删掉任何一个加号都要红(纪律 ②ˣ:只喂手搓 facts 的判定测试走不到这行算术)。
  assert.equal(totalLiabilityCents({ ...BASE, pendingReferralCents: 0n }), 54_000n);
  assert.equal(totalLiabilityCents({ ...BASE, pendingRebateCents: 0n }), 56_000n);
  assert.equal(totalLiabilityCents({ ...BASE, pendingWithdrawalCents: 0n }), 50_000n);
});

// ── 结论一:覆盖(ok)────────────────────────────────────────────────────────

test('覆盖 · 正:可用资产 ≥ 负债 → ok,说明里带上核对了几个地址', () => {
  const v = solvencyVerdict(BASE);
  assert.equal(v.level, 'ok');
  assert.equal(v.unverifiedReason, null);
  assert.match(v.detail, /3 个地址/);
});

test('覆盖 · 边界:可用资产恰好等于负债 → ok(边界不许误报)', () => {
  assert.equal(solvencyVerdict({ ...BASE, assetsCents: 60_000n }).level, 'ok');
});

test('覆盖 · 反:冻结的钱已从可用资产里扣掉,剩下的不够 → 不是 ok', () => {
  // 链上一共 $1000,其中 $500 被冻结:可用只剩 $500 < 负债 $600。
  const v = solvencyVerdict({ ...BASE, assetsCents: 50_000n, frozenCents: 50_000n });
  assert.notEqual(v.level, 'ok');
  assert.match(v.detail, /冻结资产 \$500\.00/, '冻结的钱要说出来,否则运营看不懂为什么链上有钱却判不够');
});

test('覆盖 · 部分链没查到但已查到的下界就已盖过负债 → ok 成立', () => {
  // 已查到的是一个**下界**:没查到的那些只会让资产更多。下界都够了,结论就成立。
  const v = solvencyVerdict({ ...BASE, assetsCents: 100_000n, fetchFailures: 1, failedNetworks: ['Tron (TRC20)'] });
  assert.equal(v.level, 'ok');
  assert.match(v.detail, /不影响结论/);
  assert.match(v.detail, /Tron/, '要说出哪条链没查到,即使结论是 ok');
});

// ── 结论二:资不抵债(insolvent)─────────────────────────────────────────────

test('资不抵债 · 正:可用资产 < 负债,且从未有过法币入账 → insolvent,缺口按美元', () => {
  const v = solvencyVerdict({ ...BASE, assetsCents: 10_000n });
  assert.equal(v.level, 'insolvent');
  assert.match(v.detail, /缺口 \$500\.00/);
  assert.match(v.detail, /冷钱包/, '不给下一步动作的话,收到警报的人不知道先查什么');
  // 负债各块用业务词说出来
  assert.match(v.detail, /待领返佣 \$60\.00/);
  assert.match(v.detail, /待领返水 \$40\.00/);
});

test('资不抵债 · 反:同样的缺口,只要有过法币入账就不判资不抵债', () => {
  const v = solvencyVerdict({ ...BASE, assetsCents: 10_000n, hasFiatDeposits: true, fiatNetDepositCents: 30_000n });
  assert.notEqual(v.level, 'insolvent');
});

test('资不抵债 · 反:锁定奖金是或有负债,不参与判定', () => {
  // 可用 $600 = 负债 $600;再加 $1000 锁定奖金也不许把结论推成资不抵债。
  const v = solvencyVerdict({ ...BASE, assetsCents: 60_000n, lockedBonusCents: 100_000n });
  assert.equal(v.level, 'ok');
  assert.match(v.detail, /锁定奖金 \$1,000\.00 属或有负债/);
});

// ── 结论三:核不了 · 有法币入账 ─────────────────────────────────────────────

test('核不了 · 有法币入账 · 正:资产不足 + 有过法币入账 → unverified / fiat_deposits,带净入金参考数', () => {
  const v = solvencyVerdict({ ...BASE, assetsCents: 10_000n, hasFiatDeposits: true, fiatNetDepositCents: 30_000n });
  assert.equal(v.level, 'unverified');
  assert.equal(v.unverifiedReason, 'fiat_deposits');
  assert.match(v.detail, /累计净入金 \$300\.00/);
});

test('核不了 · 有法币入账 · 反:有法币入账但资产够 → 仍是 ok(法币只在不够时才改结论)', () => {
  const v = solvencyVerdict({ ...BASE, hasFiatDeposits: true });
  assert.equal(v.level, 'ok');
});

// ── 结论四:核不了 · 没有已知地址 / 部分链没查到 ───────────────────────────

test('核不了 · 没有已知地址 · 正:一个地址都没有 → unverified / no_known_addresses,告诉运营怎么配', () => {
  const v = solvencyVerdict({ ...BASE, assetsCents: null, frozenCents: null, addressesChecked: 0, noKnownAddresses: true });
  assert.equal(v.level, 'unverified');
  assert.equal(v.unverifiedReason, 'no_known_addresses');
  assert.match(v.detail, /资金托管|自报/, '要告诉运营怎么把这项配起来');
});

test('核不了 · 没有已知地址 · 反:有地址时不会落到这一档', () => {
  assert.notEqual(solvencyVerdict({ ...BASE, assetsCents: 0n }).unverifiedReason, 'no_known_addresses');
});

test('核不了 · 部分链没查到 · 正:查到的不够时不下结论(取数失败绝不当 0)', () => {
  const v = solvencyVerdict({ ...BASE, assetsCents: 10_000n, fetchFailures: 1, failedNetworks: ['Ethereum (ERC20)'] });
  assert.equal(v.level, 'unverified');
  assert.equal(v.unverifiedReason, 'partial_chains');
  assert.match(v.detail, /不下结论/);
  assert.match(v.detail, /Ethereum/, '要说出是哪条链没查到 —— 运维得知道去看哪个节点');
});

test('核不了 · 部分链没查到 · 反:有链没查到时**永远不判 insolvent**,有法币入账也先报链的问题', () => {
  const v = solvencyVerdict({ ...BASE, assetsCents: 0n, fetchFailures: 5, failedNetworks: ['Ethereum (ERC20)', 'Tron (TRC20)'] });
  assert.equal(v.level, 'unverified');
  assert.equal(v.unverifiedReason, 'partial_chains');
  // 两种原因同时成立时报「部分链没查到」:那是要修的故障(黄灯),法币那条是常态口径。
  const both = solvencyVerdict({ ...BASE, assetsCents: 0n, fetchFailures: 1, failedNetworks: ['Arbitrum One'], hasFiatDeposits: true });
  assert.equal(both.unverifiedReason, 'partial_chains');
});

// ── 法币事实 / 冻结目标 / 文案 ─────────────────────────────────────────────

test('法币事实:净入金 = 已入账 − 其中已冲正;「有法币入账」含后来被冲正的', () => {
  const f = fiatDepositFacts([
    { status: 'CREDITED', count: 2, creditedUsdCents: 30_000n },
    { status: 'REVERSED', count: 1, creditedUsdCents: 5_000n },
  ]);
  assert.equal(f.hasFiatDeposits, true);
  // 已入账合计 = 30000 + 5000(冲正单保留入账额),其中已冲正 5000 → 净 30000
  assert.equal(f.fiatNetDepositCents, 30_000n);
  const onlyReversed = fiatDepositFacts([{ status: 'REVERSED', count: 1, creditedUsdCents: 5_000n }]);
  assert.equal(onlyReversed.hasFiatDeposits, true, '入过账后被冲正也算「有过法币入账」(D-570 ②)');
  assert.equal(onlyReversed.fiatNetDepositCents, 0n);
  assert.deepEqual(fiatDepositFacts([]), { hasFiatDeposits: false, fiatNetDepositCents: 0n });
  // 未入账状态不算(防御:调用方哪天把筛选条件放宽了)
  assert.equal(fiatDepositFacts([{ status: 'CREATED', count: 3, creditedUsdCents: 0n }]).hasFiatDeposits, false);
});

test('冻结目标:同一(链, 地址, 代币)两张未关单只成一个键 —— 扣减只扣一次', () => {
  const snap = { network: 'TRON', address: 'TXyz', tokenContract: 'TR7NHq', symbol: 'USDT', frozenBalanceUsdCents: '999' };
  const set = frozenTargetsFrom([snap, { ...snap }]);
  assert.equal(set.size, 1);
  assert.ok(set.has(frozenKey('TRON', 'TXyz', 'TR7NHq')));
});

test('冻结目标:地址 / 合约大小写不同也认成同一个(EVM 库里有小写与校验和两种写法)', () => {
  const set = frozenTargetsFrom([{ network: 'ETHEREUM', address: '0xAbCd', tokenContract: '0xDAC1' }]);
  assert.ok(set.has(frozenKey('ETHEREUM', '0xabcd', '0xdac1')));
  // 承重入参喂错必须查不到:换链、换地址、换合约都不命中
  assert.ok(!set.has(frozenKey('ARBITRUM', '0xabcd', '0xdac1')), '别的链上同一地址不许被当成冻结');
  assert.ok(!set.has(frozenKey('ETHEREUM', '0xabce', '0xdac1')), '别的地址不许被当成冻结');
  assert.ok(!set.has(frozenKey('ETHEREUM', '0xabcd', '0xdac2')), '同一地址上别的币不许被当成冻结');
});

test('冻结目标:快照缺链 / 地址 / 合约的单子跳过,不猜', () => {
  assert.equal(frozenTargetsFrom([{ address: 'a', tokenContract: 'c' }, null, 'x', { network: 'TRON', address: '', tokenContract: 'c' }]).size, 0);
});

test('判定文案一律按美元写,不出现「N 分」(盘点 #16)', () => {
  const cases: TenantSolvencyFacts[] = [
    BASE,
    { ...BASE, assetsCents: 10_000n },
    { ...BASE, assetsCents: 10_000n, hasFiatDeposits: true, fiatNetDepositCents: 1n },
    { ...BASE, assetsCents: 10_000n, fetchFailures: 1, failedNetworks: ['Tron (TRC20)'] },
    { ...BASE, assetsCents: 100_000n, fetchFailures: 1, failedNetworks: ['Tron (TRC20)'] },
    { ...BASE, assetsCents: 50_000n, frozenCents: 1_234n, lockedBonusCents: 99n },
    { ...BASE, assetsCents: null, noKnownAddresses: true },
  ];
  for (const f of cases) {
    const d = solvencyVerdict(f).detail;
    assert.doesNotMatch(d, /\d\s*分/, `文案里还有按「分」写的金额:${d}`);
  }
  assert.match(solvencyVerdict({ ...BASE, assetsCents: 10_000n }).detail, /\$100\.00/);
});

// ── 旧快照读侧兼容 ──────────────────────────────────────────────────────────

test('旧快照兼容:skipped → 核不了 · 没有已知地址;不带原因的 unverified → 部分链没查到;认不出 → null', () => {
  assert.deepEqual(readSolvencySnapshotLevel({ level: 'skipped' }), { level: 'unverified', unverifiedReason: 'no_known_addresses' });
  assert.deepEqual(readSolvencySnapshotLevel({ level: 'unverified' }), { level: 'unverified', unverifiedReason: 'partial_chains' });
  assert.deepEqual(readSolvencySnapshotLevel({ level: 'unverified', unverifiedReason: 'fiat_deposits' }), { level: 'unverified', unverifiedReason: 'fiat_deposits' });
  assert.deepEqual(readSolvencySnapshotLevel({ level: 'ok', unverifiedReason: 'fiat_deposits' }), { level: 'ok', unverifiedReason: null });
  assert.deepEqual(readSolvencySnapshotLevel({ level: 'insolvent' }), { level: 'insolvent', unverifiedReason: null });
  assert.equal(readSolvencySnapshotLevel({ level: 'bogus' }), null, '认不出的级别不许编结论,更不许当正常');
  assert.equal(readSolvencySnapshotLevel({}), null);
  assert.equal(readSolvencySnapshotLevel(null), null);
});

test('级别标签:核不了三种原因各有业务词,且都不叫「覆盖」', () => {
  assert.equal(solvencyLevelLabel('ok', null), '资产覆盖负债');
  assert.equal(solvencyLevelLabel('insolvent', null), '资不抵债');
  assert.equal(solvencyLevelLabel('unverified', 'fiat_deposits'), '核不了 · 有法币入账');
  assert.equal(solvencyLevelLabel('unverified', 'no_known_addresses'), '核不了 · 没有已知地址');
  assert.equal(solvencyLevelLabel('unverified', 'partial_chains'), '核不了 · 部分链没查到');
});

test('读侧:两个页面的级别都走同一个兼容口径,平台页「核不了」不许绿', () => {
  // 2026-09-29 T28:租户侧偿付块从旧对账接口搬到资金安全页的纯层映射(`reconSafetyViewSpec.solvencySnapshotView`)。
  for (const f of ['src/app/api/platform/solvency/route.ts', 'src/lib/reconSafetyViewSpec.ts']) {
    assert.match(readFileSync(f, 'utf8'), /readSolvencySnapshotLevel\(/, `${f} 没走读侧兼容口径 —— 旧快照的 skipped 会原样漏到页面上`);
  }
  const ui = readFileSync('src/app/platform/solvency/SolvencyOverviewClient.tsx', 'utf8');
  const at = ui.indexOf('function solvencyTagColor');
  assert.ok(at >= 0, '平台偿付页没有 solvencyTagColor —— 这条守卫的目标没了');
  const fn = ui.slice(at, ui.indexOf('\n}', at));
  assert.match(fn, /if \(level === 'ok'\) return 'green';/);
  // 除 ok 那一行外,不许再出现 green
  assert.equal((fn.match(/'green'/g) ?? []).length, 1, '「核不了」被映射成了绿色');
});

// ── 汇总与降级 ──────────────────────────────────────────────────────────────

test('汇总:核不了三种原因分开计数', () => {
  const s = summarizeSolvency([
    { level: 'ok', unverifiedReason: null }, { level: 'ok', unverifiedReason: null },
    { level: 'insolvent', unverifiedReason: null },
    { level: 'unverified', unverifiedReason: 'partial_chains' },
    { level: 'unverified', unverifiedReason: 'fiat_deposits' }, { level: 'unverified', unverifiedReason: 'fiat_deposits' },
    { level: 'unverified', unverifiedReason: 'no_known_addresses' },
  ]);
  assert.deepEqual(s, { ok: 2, insolvent: 1, unverifiedPartialChains: 1, unverifiedFiatDeposits: 2, unverifiedNoKnownAddresses: 1 });
});

// ── 接线 ──────────────────────────────────────────────────────────────────

test('接线:降级判据 —— 资不抵债与「部分链没查到」要黄;「有法币入账」「没有已知地址」不许黄', () => {
  const pred = DEGRADED_OF['solvency-check'];
  assert.ok(pred, '偿付能力核对没登记降级判据');
  const zero = { tenants: 3, ok: 0, insolvent: 0, unverifiedPartialChains: 0, unverifiedFiatDeposits: 0, unverifiedNoKnownAddresses: 0 };
  assert.match(String(pred({ ...zero, insolvent: 1, ok: 2 })), /覆盖不了/);
  assert.match(String(pred({ ...zero, unverifiedPartialChains: 2, ok: 1 })), /没查到/);
  assert.equal(pred({ ...zero, ok: 1, unverifiedNoKnownAddresses: 2 }), null,
    '「没有已知地址」被标黄了 —— 那是常态,这一行会永远黄着');
  assert.equal(pred({ ...zero, ok: 1, unverifiedFiatDeposits: 2 }), null,
    '「有法币入账」被标黄了 —— PO 2026-09-22 定为常态口径');
});

test('接线:负债取数 —— 返佣只取正数、返水先按玩家合计再夹 0、门槛不参与(行为断言在 e2e-solvency ①)', () => {
  // 这两处夹 0 在 SQL / 查询条件里(按租户聚合出一个数,不把十万玩家拉回来),单测喂不进数据;
  // 真实行为由 E2E ① 用「一正一负返佣 · 欠着的返水玩家」逐人现算对比。这里只钉形状不回退。
  const src = readFileSync('src/lib/solvency.ts', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const fn = src.slice(src.indexOf('export async function tenantLiabilityParts'), src.indexOf('export async function tenantFiatDepositFacts'));
  assert.match(fn, /type: 'REFERRAL', currency: ACCOUNT_CURRENCY, balance: \{ gt: 0n \}/, '返佣没按正数取 —— 欠款会抵掉别人的负债');
  assert.match(fn, /GREATEST\(per_user\.net, 0\)/, '返水没有按玩家夹 0');
  assert.match(fn, /GROUP BY "userId"/, '返水不是先按玩家合计再夹 0');
  assert.match(fn, /WHERE "tenantId" = \$\{tenantId\}/, '返水聚合没带租户条件');
  assert.doesNotMatch(fn, /rebateClaimMinCents|minClaim/, '门槛以下的返水也要算(D-570 ①),取数里不许出现门槛');
});

test('接线:任务登记进调度器,资不抵债接到告警通道', () => {
  const src = readFileSync('src/lib/scheduler.ts', 'utf8');
  assert.match(src, /key: 'solvency-check'/, '没进 JOBS —— 判据写了没人跑');
  const solvencySrc = readFileSync('src/lib/solvency.ts', 'utf8');
  assert.match(solvencySrc, /reportCondition\(/, '资不抵债没接告警通道');
  assert.match(solvencySrc, /r\.level === 'insolvent'/, '告警条件没绑在 insolvent 上');
});

test('接线:签名器自报的接收侧存在,且校验了地址格式', () => {
  const src = readFileSync('src/app/api/internal/payouts/route.ts', 'utf8');
  assert.match(src, /x-signer-addr-evm/, '平台没读自报头 —— 签名器报了也没人收');
  assert.match(src, /noteObservedTreasury/, '读了头但没落库');
  assert.match(src, /isValidTronAddress\(tronAddr\)/, 'Tron 地址没校验格式,坏值会进 config');
});

test('接线:签名器真的在轮询里带自报头(另一半 —— 收侧在而发侧没发,同样是零)', () => {
  const src = readFileSync('scripts/payout-signer.mjs', 'utf8');
  assert.match(src, /x-signer-addr-evm/, '签名器没带自报头');
  assert.match(src, /base58check\(tronOwnerHex/, 'Tron 地址没有从私钥推导');
});

// ── 2026-09-01 盘点 F4 / F6 / F5 ────────────────────────────────────────────
test('资产口径含「真入过账」的充值地址 —— 不归集就永远红的形态被堵掉了', () => {
  const src = readFileSync('src/lib/solvency.ts', 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  // 2026-09-02 归集盘点 #6:「真入过账的地址」谓词收进共用件 `fundedAddresses.ts`
  // (与归集清单同源,distinct 补上 network 维)。守卫跟着搬:钉共用件里的判据 + 这里的接线。
  const lib = readFileSync('src/lib/fundedAddresses.ts', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  // 判据必须是「入过账」,不是「地址存在」—— 后者是注册用户量级,会打爆节点配额。
  assert.match(lib, /status: 'CREDITED'/, '共用件筛的不是已入账的订单 —— 扫描面会退回注册用户量级');
  assert.match(code, /fundedDepositTargets\(tenant\.id\)/, '算资产时没有调用「真入过账的地址」共用件');
  // 2026-09-02 #4:失败**按链隔离**。一条链内部只要有一个地址失败,这条链整条不计入 ——
  // 半条链的和比"没有"更危险:它看起来是个具体金额,而少算了多少没人知道。
  assert.match(code, /if \(chainFailures > 0\) \{[\s\S]*?failedNetworks\.push\(cfg\.label\);[\s\S]*?\} else \{[\s\S]*?assets \+= chainAssets;/,
    '失败没有按链隔离 —— 要么半条链的钱进了合计,要么一条链的失败拖垮整个租户');
  assert.match(code, /facts\.assetsCents = assets;\s*\n\s*facts\.unsweptCents = unswept;/,
    '两个数没有同口径地写出去');
});

test('未归集额是资产的一部分,但单独带出来给运营看', () => {
  const spec = readFileSync('src/lib/solvencySpec.ts', 'utf8');
  assert.match(spec, /unsweptCents: bigint \| null/, '事实里没有未归集额');
  const sv = readFileSync('src/lib/solvency.ts', 'utf8');
  assert.match(sv, /unsweptCents: r\.unsweptCents\?\.toString\(\) \?\? null/, '没写进状态行,对账页读不到');
  // 2026-09-29 T28:租户侧显示点随偿付块搬到资金安全页。
  const ui = readFileSync('src/app/admin/reconciliation/safety/SafetyClient.tsx', 'utf8');
  assert.match(ui, /unsweptUsd/, '页面没有显示未归集额');
  assert.match(ui, /待归集/, '没有把它说成运营看得懂的话');
});

test('偿付能力改成每天一轮 —— 逐地址打链不该每小时烧一次配额', () => {
  const sch = readFileSync('src/lib/scheduler.ts', 'utf8');
  const i = sch.indexOf("key: 'solvency-check'");
  assert.ok(i > 0, '找不到 solvency-check —— 这条守卫的目标没了');
  const block = sch.slice(i, i + 400);
  assert.match(block, /intervalMs: 24 \* HOUR/, '又改回每小时了');
});

test('平台侧能看到每个租户的偿付能力 —— 而且不夹带玩家数据', () => {
  // 补的缺口:核对是全平台跑的,结果却只有租户自己的对账页看得到
  // (那一页按隔离原则拒绝平台身份),唯一跨租户出口是**可选**的告警 webhook。
  const api = readFileSync('src/app/api/platform/solvency/route.ts', 'utf8');
  const code = api.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.match(code, /if \(!isPlatform\) return jsonError/, '没挡住租户身份 —— 这一页天生跨租户');
  assert.match(code, /solvency:\$\{t\.id\}/, '没读偿付能力状态行');
  assert.match(code, /ledger-audit:\$\{t\.id\}/, '没读账本自洽状态行');
  // 反向:**不许出现任何玩家级取数** —— 那会真的破隔离。
  for (const forbidden of ['prisma.user', 'prisma.account', 'prisma.depositOrder', 'prisma.transaction']) {
    assert.ok(!code.includes(forbidden), `平台偿付能力接口取了玩家级数据(${forbidden})—— 破隔离`);
  }
  // 菜单入口:接口放行了平台但菜单没有入口 = 能力存在却谁也点不到(本仓库栽过)。
  const perms = readFileSync('src/lib/permissions.ts', 'utf8');
  assert.match(perms, /path: '\/platform\/solvency'/, '平台菜单里没有这一页的入口');
});

test('「还没核对过」与「核过了没问题」必须分得开', () => {
  // 显示成绿的会让平台以为已经核过 —— 那正是这一页要消灭的那种假绿。
  const ui = readFileSync('src/app/platform/solvency/SolvencyOverviewClient.tsx', 'utf8');
  assert.match(ui, /还没核对过/, '没有「还没核对过」这一档');
  assert.match(ui, /if \(!r\.solvency\) return <Tag>还没核对过<\/Tag>/, '没跑过时没有单独分支');
  // antd 的 <Text> 不认 markdown,星号会原样显示(本仓库栽过三次,今天占两次)。
  const rendered = ui.replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.doesNotMatch(rendered, /\*\*[^*\n]+\*\*/, '后台 JSX 里出现了会被原样显示的 markdown 星号');
});

test('两个页面都能说清「这个资产数只是下界」(2026-09-02 #4)', () => {
  // 判定层分得清完整值与下界,而页面上如果都渲染成一个光秃秃的金额,
  // 运营会把"少算了两条链"读成"就这么多钱" —— 那比不显示更糟。
  // 2026-09-29 T28:租户侧从旧对账页搬到资金安全页。
  const recon = readFileSync('src/app/admin/reconciliation/safety/SafetyClient.tsx', 'utf8');
  assert.match(recon, /const partial = s\.failedNetworks\.length > 0;/, '资金安全页没按「有链没查到」判下界');
  assert.match(recon, /\$\{partial \? '≥ ' : ''\}\$\{formatUsd\(s\.assetsUsd\)\}/, '资金安全页没有把下界标出来');
  assert.match(recon, /本轮没查到,这个数少算了它们/, '资金安全页没说是哪几条链没查到');
  const plat = readFileSync('src/app/platform/solvency/SolvencyOverviewClient.tsx', 'utf8');
  assert.match(plat, /failedNetworks\?\.length \?\? 0\) > 0 \? '≥ ' : ''/, '平台偿付能力页没有把下界标出来');
  // 接口不下发的话上面两处永远是空的(而且不会红)——两端都要钉
  for (const api of ['src/lib/reconSafetyViewSpec.ts', 'src/app/api/platform/solvency/route.ts']) {
    assert.match(readFileSync(api, 'utf8'), /failedNetworks: Array\.isArray/, `${api} 没有下发 failedNetworks`);
  }
});

// ══════════════════════════════════════════════════════════════════════════
// T13b(2026-09-28,台账 D-577 / D-579):结论变化才给租户对账运营发站内信
// ══════════════════════════════════════════════════════════════════════════

const OK: SolvencyConclusion = { level: 'ok', unverifiedReason: null };
const INS: SolvencyConclusion = { level: 'insolvent', unverifiedReason: null };
const UV = (r: 'partial_chains' | 'fiat_deposits' | 'no_known_addresses'): SolvencyConclusion => ({ level: 'unverified', unverifiedReason: r });
const snapOf = (c: SolvencyConclusion) => ({ level: c.level, unverifiedReason: c.unverifiedReason });

test('发信判定全表:覆盖 → 资不抵债 / 核不了三原因 各发一条「变为」', () => {
  for (const cur of [INS, UV('partial_chains'), UV('fiat_deposits'), UV('no_known_addresses')]) {
    const d = solvencyNoticeDecision(snapOf(OK), cur);
    assert.deepEqual(d, { kind: 'changed', prev: OK }, `覆盖 → ${cur.level}/${cur.unverifiedReason} 应发「变为」`);
  }
});

test('发信判定全表:核不了原因之间互换算变化;资不抵债 ↔ 核不了也算', () => {
  const all = [UV('partial_chains'), UV('fiat_deposits'), UV('no_known_addresses'), INS];
  for (const a of all) for (const b of all) {
    const d = solvencyNoticeDecision(snapOf(a), b);
    if (a.level === b.level && a.unverifiedReason === b.unverifiedReason) assert.equal(d, null, `结论不变不许发:${JSON.stringify(a)}`);
    else assert.deepEqual(d, { kind: 'changed', prev: a }, `${JSON.stringify(a)} → ${JSON.stringify(b)} 应发「变为」`);
  }
});

test('发信判定全表:结论不变不发(含覆盖 → 覆盖)', () => {
  for (const c of [OK, INS, UV('partial_chains'), UV('fiat_deposits'), UV('no_known_addresses')]) {
    assert.equal(solvencyNoticeDecision(snapOf(c), c), null, `${c.level}/${c.unverifiedReason} 不变却要发`);
  }
});

test('发信判定全表:从任一非覆盖恢复为覆盖 → 发「已恢复」', () => {
  for (const p of [INS, UV('partial_chains'), UV('fiat_deposits'), UV('no_known_addresses')]) {
    assert.deepEqual(solvencyNoticeDecision(snapOf(p), OK), { kind: 'recovered', prev: p });
  }
});

test('发信判定全表:没有上一轮快照 —— 非覆盖发一条,覆盖不发;认不出的旧快照当没有上一轮', () => {
  assert.equal(solvencyNoticeDecision(null, OK), null, '首次就覆盖,不该发');
  assert.equal(solvencyNoticeDecision(undefined, OK), null);
  for (const c of [INS, UV('partial_chains'), UV('fiat_deposits'), UV('no_known_addresses')]) {
    assert.deepEqual(solvencyNoticeDecision(null, c), { kind: 'changed', prev: null }, `首次 ${c.level}/${c.unverifiedReason} 应发`);
  }
  assert.deepEqual(solvencyNoticeDecision({ level: 'bogus' }, INS), { kind: 'changed', prev: null });
});

test('发信判定:旧快照一律经 readSolvencySnapshotLevel 读 —— 旧 skipped = 核不了 · 没有已知地址', () => {
  // 旧 `skipped` 与本轮「没有已知地址」是同一结论 → 不发(直接拿字符串比会误判成变化、天天发)。
  assert.equal(solvencyNoticeDecision({ level: 'skipped' }, UV('no_known_addresses')), null);
  // 旧 skipped → 本轮覆盖 = 恢复;旧 skipped → 资不抵债 = 变化。
  assert.deepEqual(solvencyNoticeDecision({ level: 'skipped' }, OK), { kind: 'recovered', prev: UV('no_known_addresses') });
  assert.deepEqual(solvencyNoticeDecision({ level: 'skipped' }, INS), { kind: 'changed', prev: UV('no_known_addresses') });
  // 旧的不带原因的 unverified = 部分链没查到。
  assert.equal(solvencyNoticeDecision({ level: 'unverified' }, UV('partial_chains')), null);
  assert.deepEqual(solvencyNoticeDecision({ level: 'unverified' }, UV('fiat_deposits')), { kind: 'changed', prev: UV('partial_chains') });
});

test('发信判定:同一结论下缺口扩大不另发(只比结论,不比金额)', () => {
  // 上一轮快照里的金额与本轮完全不同,结论一样 → 不发。
  const prev = { level: 'insolvent', unverifiedReason: null, assetsCents: '9000', liabilitiesCents: '10000' };
  assert.equal(solvencyNoticeDecision(prev, INS), null);
});

test('发信判定:本轮覆盖时即使带了原因字段也按覆盖算(原因只对核不了有意义)', () => {
  assert.equal(solvencyNoticeDecision(snapOf(OK), { level: 'ok', unverifiedReason: 'fiat_deposits' }), null);
});

// ── 正文 ──────────────────────────────────────────────────────────────────

const NF = {
  assetsCents: 4_000n, frozenCents: 30_000n, liabilitiesCents: 20_500n,
  playerBalanceCents: 14_500n, pendingWithdrawalCents: 2_000n, pendingReferralCents: 1_200n, pendingRebateCents: 2_800n,
  hasFiatDeposits: false, fiatNetDepositCents: 0n, failedNetworks: [] as string[],
};

test('正文:资不抵债 —— 结论 · 缺口 · 负债四项 · 可用 · 冻结 · 先做什么 · 去哪看,全部按美元、不出现「分」', () => {
  const m = solvencyNoticeMessage('changed', OK, { ...NF, ...INS });
  assert.equal(m.title, '偿付结论变为「资不抵债」');
  assert.ok(m.body.includes('结论:资不抵债(上一轮:资产覆盖负债)'), m.body);
  assert.ok(m.body.includes('可用链上资产(已扣冻结):$40.00;缺口 $165.00'), m.body);
  assert.ok(m.body.includes('欠玩家(负债):$205.00 = 玩家余额 $145.00 + 未决提现 $20.00 + 待领返佣 $12.00 + 待领返水 $28.00'), m.body);
  assert.ok(m.body.includes('冻结资产(被发行方冻结,不计入可用):$300.00'), m.body);
  assert.match(m.body, new RegExp(`先做什么:${SOLVENCY_NOTICE_ADVICE.insolvent}`));
  // 2026-09-29 T28:偿付与账本搬到「资金安全」页,信里的「去哪看」跟着改(地址与菜单的一致性在 reconSafetyViewSpec.test.ts)。
  assert.ok(m.body.includes(`去哪看:后台「资金安全」页(${SOLVENCY_NOTICE_PAGE})`));
  assert.equal(SOLVENCY_NOTICE_PAGE, '/admin/reconciliation/safety');
  assert.doesNotMatch(m.body, /\d\s*分/, '正文出现了「N 分」');
  assert.doesNotMatch(m.body, /法币累计净入金/, '没有法币入账时不该写净入金');
  assert.doesNotMatch(m.body + m.title, /solvency|insolvent|unverified|Cents|partial_chains/, '正文里出现了代码词');
});

test('正文:核不了 · 有法币入账 带法币累计净入金(仅供参考);覆盖余量;恢复的标题', () => {
  const fiat = solvencyNoticeMessage('changed', null, { ...NF, ...UV('fiat_deposits'), hasFiatDeposits: true, fiatNetDepositCents: 30_000n });
  assert.equal(fiat.title, '偿付结论变为「核不了 · 有法币入账」');
  assert.ok(fiat.body.includes('上一轮:无记录(首次核对)'), fiat.body);
  assert.ok(fiat.body.includes('法币累计净入金:$300.00(仅供参考,不参与判定)'), fiat.body);
  assert.match(fiat.body, new RegExp(`先做什么:${SOLVENCY_NOTICE_ADVICE.fiat_deposits}`));
  const rec = solvencyNoticeMessage('recovered', INS, { ...NF, ...OK, assetsCents: 35_000n, frozenCents: 0n });
  assert.equal(rec.title, '偿付已恢复:资产覆盖负债');
  assert.match(rec.body, /覆盖余量 \$145\.00/);
  assert.match(rec.body, /上一轮:资不抵债/);
});

test('正文:部分链没查到 —— 资产写成下界、点名没查到的链;没有已知地址 —— 不写 $0', () => {
  const p = solvencyNoticeMessage('changed', OK, { ...NF, ...UV('partial_chains'), failedNetworks: ['Tron (TRC20)'] });
  assert.ok(p.body.includes('可用链上资产(已扣冻结):≥ $40.00;按已查到的算差 $165.00'), p.body);
  assert.ok(p.body.includes('本轮没查到的链:Tron (TRC20)'), p.body);
  const n = solvencyNoticeMessage('changed', null, { ...NF, ...UV('no_known_addresses'), assetsCents: null, frozenCents: null });
  assert.ok(n.body.includes('无法核对(一个已知地址都没有)'), n.body);
  assert.doesNotMatch(n.body, /冻结资产/, '没有地址时不该写冻结资产');
  assert.ok(!n.body.includes('可用链上资产(已扣冻结):$0.00'), '没有地址时不许写成 $0');
});

test('一份口径:「先做什么」每一句都是判定文案里那句建议的原文(改一边另一边就红)', () => {
  const cases: Array<[keyof typeof SOLVENCY_NOTICE_ADVICE, TenantSolvencyFacts]> = [
    ['insolvent', { ...BASE, assetsCents: 10_000n }],
    ['partial_chains', { ...BASE, assetsCents: 10_000n, fetchFailures: 1, failedNetworks: ['Tron (TRC20)'] }],
    ['fiat_deposits', { ...BASE, assetsCents: 10_000n, hasFiatDeposits: true }],
    ['no_known_addresses', { ...BASE, assetsCents: null, frozenCents: null, noKnownAddresses: true }],
  ];
  for (const [k, f] of cases) {
    const v = solvencyVerdict(f);
    assert.equal(k === 'insolvent' ? v.level : v.unverifiedReason, k, `夹具没落到 ${k}`);
    assert.ok(v.detail.includes(SOLVENCY_NOTICE_ADVICE[k]), `「${k}」的建议与判定文案不一致:\n  信里:${SOLVENCY_NOTICE_ADVICE[k]}\n  判定:${v.detail}`);
  }
});

// ── 失败信号与接线 ─────────────────────────────────────────────────────────

test('降级判据:发信失败 > 0 → solvency-check 变黄,说出条数与首例;0 不黄', () => {
  const pred = DEGRADED_OF['solvency-check'];
  const zero = { tenants: 2, ok: 2, insolvent: 0, unverifiedPartialChains: 0, unverifiedFiatDeposits: 0, unverifiedNoKnownAddresses: 0,
    noticesSent: 3, noticesFailed: 0, noticeTenantsNoRecipient: 0, noticeFirstError: null };
  assert.equal(pred(zero), null, '发信全部成功却黄了');
  const y = String(pred({ ...zero, noticesFailed: 2, noticeFirstError: 'db down' }));
  assert.match(y, /偿付结论变了,但有 2 条站内信没发出去/);
  assert.match(y, /首例:db down/);
});

test('接线:runSolvencyCheck —— 先写快照取旧值再比,收件人只取 recon.manage,失败计数进 summary', () => {
  const src = readFileSync('src/lib/solvency.ts', 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const run = src.slice(src.indexOf('export async function runSolvencyCheck'));
  assert.ok(run.length > 500, '没找到 runSolvencyCheck —— 这条守卫的目标没了');
  const swapAt = run.indexOf('swapSolvencySnapshot(');
  const decideAt = run.indexOf('solvencyNoticeDecision(');
  assert.ok(swapAt > 0 && decideAt > swapAt, '要先写本轮快照(同事务取回旧值)再比较');
  assert.match(run, /if \(snap\.written\)/, '快照没写进去时不许发信(下一轮会用同一个旧值再发一遍)');
  assert.match(run, /notices\.noticesFailed \+= n\.failed/, '发信失败没计进 summary');
  assert.match(run, /\.\.\.notices \}/, 'summary 没带发信计数');
  const notify = src.slice(src.indexOf('async function notifySolvencyChange'), src.indexOf('export async function runSolvencyCheck'));
  assert.match(notify, /listPermissionHolders\(tenantId, 'recon\.manage'\)/, '收件人不是本租户持 recon.manage 的运营');
  const swap = src.slice(src.indexOf('async function swapSolvencySnapshot'), src.indexOf('export type SolvencyNoticeSender'));
  assert.match(swap, /FOR UPDATE/, '读旧值没加行锁 —— 两轮并发会各发一遍');
});
