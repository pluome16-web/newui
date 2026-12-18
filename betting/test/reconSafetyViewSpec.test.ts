import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  solvencySnapshotView, solvencyLevelTagColor, ledgerAuditView, crossTenantRowsForTenant, assetMatchView,
  ledgerKindDeepLink, LEDGER_SAFETY_KINDS, SAFETY_PAGE_PATH, SOLVENCY_ASSET_NOTE, D20_DEEP_LINK,
  type CrossTenantFactLike,
} from '../src/lib/reconSafetyViewSpec';
import { SOLVENCY_NOTICE_PAGE } from '../src/lib/solvencySpec';
import { KIND_REGISTRY } from '../src/lib/reconExceptionSpec';
import { TENANT_MENUS } from '../src/lib/permissions';

// 资金安全页(T28,战役「对账优化」)· 展示纯层 + 接线守卫。
// 行为的主证明在 E2E `scripts/e2e-recon-safety-page.ts`(真发 HTTP、与平台偿付接口逐字段比对);
// 这里钉纯层的每个分支与几条「搬家后不许回来」的反向断言。

const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const read = (p: string) => readFileSync(p, 'utf8');

// ── ① 偿付快照 → 偿付块 ─────────────────────────────────────────────────────

const SNAP = {
  at: '2026-09-29T01:00:00.000Z', level: 'unverified', unverifiedReason: 'fiat_deposits', detail: '核不了 · 有法币入账 …',
  assetsCents: '2000', liabilitiesCents: '15000', playerBalanceCents: '12000', pendingWithdrawalCents: '1000',
  pendingReferralCents: '1200', pendingRebateCents: '800', lockedBonusCents: '500', frozenCents: '3000',
  frozenLines: [{ network: 'ETHEREUM', address: '0x00000000000000000000000000000000005b0b0b', symbol: 'USDT', cents: '3000' }],
  hasFiatDeposits: true, fiatNetDepositCents: '5000', failedNetworks: [],
};

test('偿付块:快照的每个分项按美元小数串原样带出(与平台偿付接口同名同值)', () => {
  const v = solvencySnapshotView(JSON.stringify(SNAP), 700n);
  assert.ok(v);
  assert.equal(v.level, 'unverified');
  assert.equal(v.unverifiedReason, 'fiat_deposits');
  assert.equal(v.at, SNAP.at);
  assert.equal(v.assetsUsd, '20.00');
  assert.equal(v.liabilitiesUsd, '150.00');
  assert.equal(v.playerBalanceUsd, '120.00');
  assert.equal(v.pendingWithdrawalUsd, '10.00');
  assert.equal(v.pendingReferralUsd, '12.00');
  assert.equal(v.pendingRebateUsd, '8.00');
  assert.equal(v.lockedBonusUsd, '5.00');
  assert.equal(v.frozenUsd, '30.00');
  assert.equal(v.hasFiatDeposits, true);
  assert.equal(v.fiatNetDepositUsd, '50.00');
  assert.equal(v.unsweptUsd, '7.00');
  assert.deepEqual(v.failedNetworks, []);
});

test('偿付块:冻结资产单列,不并进可用资产(可用 = 快照里的 assetsCents,原样,不加回冻结)', () => {
  const v = solvencySnapshotView(JSON.stringify(SNAP), null)!;
  assert.equal(v.assetsUsd, '20.00', '可用资产被改动了 —— 它在快照里已扣冻结,展示层不许再加减');
  assert.notEqual(v.assetsUsd, '50.00', '冻结被加回了可用');
  assert.equal(v.frozenUsd, '30.00');
});

test('偿付块:冻结明细只给地址缩写,不带完整地址', () => {
  const v = solvencySnapshotView(JSON.stringify(SNAP), null)!;
  assert.equal(v.frozenLines.length, 1);
  assert.equal(v.frozenLines[0].addressShort, '0x000000…5b0b0b');
  assert.equal(v.frozenLines[0].networkLabel, 'Ethereum (ERC20)');
  assert.equal(v.frozenLines[0].usd, '30.00');
  assert.ok(!JSON.stringify(v).includes(SNAP.frozenLines[0].address), '完整地址漏出来了');
});

test('偿付块:没有快照 / 坏快照 / 认不出的级别 → null(页面写「还没核对过」),不编 0', () => {
  assert.equal(solvencySnapshotView(null, null), null);
  assert.equal(solvencySnapshotView(undefined, 500n), null);
  assert.equal(solvencySnapshotView('{not json', null), null);
  assert.equal(solvencySnapshotView(JSON.stringify({ level: 'bogus', assetsCents: '0' }), null), null);
});

test('偿付块:旧快照 skipped 读成「核不了 · 没有已知地址」;旧快照没有分项 → 分项 null(不是 0)', () => {
  const v = solvencySnapshotView(JSON.stringify({ level: 'skipped', detail: '没有已知地址', liabilitiesCents: '100' }), null)!;
  assert.equal(v.level, 'unverified');
  assert.equal(v.unverifiedReason, 'no_known_addresses');
  assert.equal(v.assetsUsd, null);
  assert.equal(v.playerBalanceUsd, null);
  assert.equal(v.frozenUsd, null);
  assert.equal(v.unsweptUsd, null, '没有 sweep 快照时待归集是 null,不是 0.00');
  assert.equal(v.liabilitiesUsd, '1.00');
});

test('级别颜色:只有「覆盖」是绿,核不了三种原因都不许绿', () => {
  assert.equal(solvencyLevelTagColor('ok', null), 'green');
  assert.equal(solvencyLevelTagColor('insolvent', null), 'red');
  for (const r of ['partial_chains', 'fiat_deposits', 'no_known_addresses'] as const) {
    assert.notEqual(solvencyLevelTagColor('unverified', r), 'green', r);
  }
});

test('资产口径说明:写明冻结按当轮实读值只扣一次;不再有「待归集是其中」', () => {
  assert.match(SOLVENCY_ASSET_NOTE, /冻结/);
  assert.match(SOLVENCY_ASSET_NOTE, /按当轮链上实读值扣掉/);
  assert.match(SOLVENCY_ASSET_NOTE, /只扣一次/);
  assert.doesNotMatch(SOLVENCY_ASSET_NOTE, /待归集/, '「待归集是其中」与 D-576 矛盾(待归集含冻结币,可能大于可用资产)');
});

// ── ② 账本整体标签 ─────────────────────────────────────────────────────────

test('账本整体:快照 → 级别 / 时刻 / 对象数;差额为 0 → null(跨租户 / 重复系统账户的严重没有差额)', () => {
  const v = ledgerAuditView(JSON.stringify({ at: '2026-09-29T00:00:00Z', level: 'critical', detail: 'x', driftAbsMinor: '0', accountsChecked: 3 }))!;
  assert.equal(v.level, 'critical');
  assert.equal(v.accountsChecked, 3);
  assert.equal(v.driftUsd, null);
  assert.equal(ledgerAuditView(JSON.stringify({ level: 'critical', driftAbsMinor: '12345' }))!.driftUsd, '123.45');
  assert.equal(ledgerAuditView(null), null);
  assert.equal(ledgerAuditView('{bad'), null);
});

// ── ③ 跨租户两侧投影 ────────────────────────────────────────────────────────

const ME = 'tenant-me-aaaaaaaa';
const OTHER = 'tenant-other-bbbbbbbb';
const THIRD = 'tenant-third-cccccccc';
const FACTS: CrossTenantFactLike[] = [
  // 我是凭证方:两条腿落在两个外部租户
  { entryId: 'e-own', entryTenantId: ME, foreignTenantId: OTHER, foreignAccountId: 'acct-other-1', foreignAccountType: 'RAKEBACK', foreignAccountCurrency: 'USD', amountMinor: 500n },
  { entryId: 'e-own', entryTenantId: ME, foreignTenantId: THIRD, foreignAccountId: 'acct-third-1', foreignAccountType: 'USER', foreignAccountCurrency: 'USD', amountMinor: 1n },
  // 我是被牵连方:别人的凭证落在我的账户上
  { entryId: 'e-victim', entryTenantId: OTHER, foreignTenantId: ME, foreignAccountId: 'acct-me-1', foreignAccountType: 'REFERRAL', foreignAccountCurrency: 'USD', amountMinor: -500n },
  // 与我无关(按租户收窄后不该出现,出现了也要丢)
  { entryId: 'e-none', entryTenantId: OTHER, foreignTenantId: THIRD, foreignAccountId: 'acct-third-2', foreignAccountType: 'USER', foreignAccountCurrency: 'USD', amountMinor: 9n },
];

test('跨租户:凭证方只看到「牵连了几个外部租户」,被牵连方只看到自己的账户腿;每张凭证一行', () => {
  const rows = crossTenantRowsForTenant(FACTS, ME);
  assert.equal(rows.length, 2);
  const own = rows.find((r) => r.entryId === 'e-own')!;
  assert.equal(own.side, 'own_entry');
  assert.equal(own.foreignTenantCount, 2);
  assert.deepEqual(own.legs, [], '凭证方不许看到外部租户的账户腿');
  const victim = rows.find((r) => r.entryId === 'e-victim')!;
  assert.equal(victim.side, 'own_account');
  assert.equal(victim.foreignTenantCount, null);
  assert.deepEqual(victim.legs, [{ accountId: 'acct-me-1', accountType: 'REFERRAL', accountCurrency: 'USD', amountMinor: '-500' }]);
});

test('跨租户:输出里一个别的租户的 id / 账户都没有(两侧隔离)', () => {
  const s = JSON.stringify(crossTenantRowsForTenant(FACTS, ME));
  for (const leak of [OTHER, THIRD, 'acct-other-1', 'acct-third-1', 'acct-third-2', 'e-none']) {
    assert.ok(!s.includes(leak), `漏出了 ${leak}`);
  }
});

test('跨租户:承重入参是 tenantId —— 喂一个无关的租户,一行都不出', () => {
  assert.deepEqual(crossTenantRowsForTenant(FACTS, 'tenant-nobody'), []);
  // 换成对方视角,看到的是对方那一侧(同一批事实,两边各看各的)
  const theirs = crossTenantRowsForTenant(FACTS, OTHER);
  assert.equal(theirs.find((r) => r.entryId === 'e-own')?.side, 'own_account');
  assert.ok(!JSON.stringify(theirs).includes('acct-me-1'), '对方视角看到了我的账户');
});

// ── ④ 细类清单与深链 ────────────────────────────────────────────────────────

test('四类清单 = 细类登记表里维度含 D15 的全部细类(新增一类要同批进这一页)', () => {
  const d15 = Object.entries(KIND_REGISTRY)
    .filter(([, e]) => (e.dimensions as readonly string[]).includes('D15')).map(([k]) => k).sort();
  assert.deepEqual([...LEDGER_SAFETY_KINDS].sort(), d15);
  const src = strip(read('src/lib/ledgerAuditExceptions.ts'));
  for (const k of LEDGER_SAFETY_KINDS) assert.match(src, new RegExp(`reconExceptionKind\\('${k}'\\)`), `T14 建单清单里没有 ${k}`);
});

test('深链:每类带维度 D15 + 细类;D20 带维度 D20 + 断链细类;D22 带那一天 + 结论', () => {
  assert.equal(ledgerKindDeepLink('ledger_drifted_account'), '/admin/reconciliation/exceptions?dimension=D15&kind=ledger_drifted_account');
  assert.equal(D20_DEEP_LINK, '/admin/reconciliation/exceptions?dimension=D20&kind=ledger_link_missing');
  const a = assetMatchView('2026-09-28', { BALANCED: 2, UNBALANCED: 1, UNRESOLVABLE: 0 });
  assert.equal(a.deepLink, '/admin/reconciliation/close?from=2026-09-28&to=2026-09-28');
  assert.equal(a.outcomeLinks.UNBALANCED, '/admin/reconciliation/close?from=2026-09-28&to=2026-09-28&outcome=UNBALANCED');
  const none = assetMatchView(null, { BALANCED: 0, UNBALANCED: 0, UNRESOLVABLE: 0 });
  assert.equal(none.deepLink, '/admin/reconciliation/close');
});

// ── ⑤ 接线:站内信地址 = 页面地址 = 菜单项 ──────────────────────────────────

test('偿付站内信「去哪看」指向资金安全页,且菜单里真有这一页(recon.manage)', () => {
  assert.equal(SOLVENCY_NOTICE_PAGE, SAFETY_PAGE_PATH);
  const m = TENANT_MENUS.find((x) => x.path === SAFETY_PAGE_PATH);
  assert.ok(m, '菜单里没有资金安全页 —— 信里指过去的是一个运营找不到入口的地址');
  assert.equal(m.perm, 'recon.manage');
});

test('托管页两处旧措辞改掉:可用资产扣冻结、负债含未决提现与待领返佣返水、法币判核不了;链接指资金安全页', () => {
  const src = read('src/app/admin/config/CustodyForm.tsx');
  assert.doesNotMatch(src, /链上可见资产 ≥ 欠玩家的钱/, '旧口径措辞还在(D-589)');
  assert.match(src, /可用链上资产 ≥ 欠玩家的钱/);
  assert.match(src, /扣掉被发行方冻结的那部分/);
  assert.match(src, /未决提现 \+ 待领返佣 \/ 返水/);
  assert.match(src, /核不了/);
  assert.doesNotMatch(src, /对账页会写明「当前不生效」/, '还指着旧对账页');
  assert.match(src, /<a href="\/admin\/reconciliation\/safety">资金安全<\/a>页会写明「当前不生效」/);
  // 资金安全页真的会写「当前不生效」(否则托管页承诺了一个不会出现的提示)
  assert.match(read('src/app/admin/reconciliation/safety/SafetyClient.tsx'), /偿付能力核对当前<b>不生效<\/b>/);
});

// ── ⑥ 取数:负债与资产读同一份快照;旧页 / 旧接口的偿付账本块不许回来 ────────────

test('资金安全取数:负债与资产一律读偿付快照,不实时算负债;账本读本租户那一行;每条差错单查询带租户', () => {
  const src = strip(read('src/lib/reconSafetyPage.ts'));
  assert.match(src, /key: `solvency:\$\{tenantId\}`/);
  assert.match(src, /key: `ledger-audit:\$\{tenantId\}`/);
  assert.doesNotMatch(src, /tenantLiabilityParts/, '负债又改回实时算了 —— 与资产不再是同一时刻,与平台偿付页也不是同一份');
  assert.doesNotMatch(src, /'cron:ledger-audit'/);
  // 每一个 reconException 查询的 where 都以 tenantId 开头(逐处数,不合并)
  const excQueries = [...src.matchAll(/prisma\.reconException\.(groupBy|count)\(\{[\s\S]*?where: \{ tenantId,/g)];
  assert.equal(excQueries.length, 2, `差错单查询不是两处都带租户:${excQueries.length}`);
  assert.match(src, /prisma\.reconBalanceSheet\.aggregate\(\{ where: \{ tenantId \}/);
  // 账本四类计数来自差错单,不来自快照(快照缺两类计数,不补字段)
  assert.doesNotMatch(src, /driftedAccounts|unbalancedEntries|duplicateSystemAccountGroups/, '账本计数改取快照了');
});

// T18(2026-09-29):旧接口 `funds/route.ts` 删除,充提按状态三栏由对账总览接走(读层 `reconOverview.ts`,
// 接口 `overview/route.ts`);同一路径的页面改放对账总览。下面两条跟着换落点:偿付 / 账本那两块仍然不许回来。
test('对账总览取数:偿付 / 账本两块不许回来,充提按状态三栏的数据在(PO 定 C,T18 接走)', () => {
  assert.ok(!existsSync('src/app/api/admin/reconciliation/funds/route.ts'), '旧接口 funds/route.ts 又回来了 —— T18 已删,数据改由总览接口下发');
  for (const f of ['src/lib/reconOverview.ts', 'src/app/api/admin/reconciliation/overview/route.ts']) {
    const src = strip(read(f));
    for (const gone of ['solvency:', 'ledger-audit:', 'tenantLiabilityParts', 'driftedAccountDetails', 'readChainSnapshot', 'solvencyNote', 'ledger:', 'sweep:']) {
      assert.ok(!src.includes(gone), `${f} 留着「${gone}」—— 偿付 / 账本在资金安全页,总览不许另算一份`);
    }
  }
  const lib = strip(read('src/lib/reconOverview.ts'));
  for (const kept of ['deposits:', 'withdrawalsByStatus:', 'withdrawalsByPayout:']) {
    assert.ok(lib.includes(kept), `总览读层没有「${kept}」—— 充提按状态三栏没接住`);
  }
});

test('对账总览页:不再有偿付 / 账本卡,三条跳转提示已删;充提按状态三栏还在', () => {
  const src = strip(read('src/app/admin/reconciliation/ReconciliationClient.tsx'));
  // 总览自己用 SnapshotAt(卡片「最近一轮」)是对的;这里只钉偿付 / 账本卡的**构件**不许回来。
  assert.doesNotMatch(src, /FundsReconPanel|title="偿付与账本"|driftDetails|solvency|<Statistic/, '总览页出现了偿付 / 账本卡的内容');
  // 三条「已搬到 X 页」跳转提示删掉(菜单已覆盖,T18 卡第 1 节第 6 条)。
  assert.doesNotMatch(src, /已搬到「资金安全」|已搬到「资金监控」|已移到「法币渠道对账」/, '旧页的跳转提示还在');
  for (const col of ['充值(按状态)', '提现(按出款态)', '提现(按单据态)']) assert.ok(src.includes(col), `三栏少了「${col}」`);
});
