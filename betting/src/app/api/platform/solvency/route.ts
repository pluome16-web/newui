import { adminScope } from '@/lib/adminScope';
import { prisma } from '@/lib/prisma';
import { fromMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { parseChainSnapshot, snapshotTotalCents } from '@/lib/sweepByChainSpec';
import { readSolvencySnapshotLevel } from '@/lib/solvencySpec';
import { NETWORK_SPECS } from '@/lib/networkSpec';
import type { DepositNetwork } from '@prisma/client';
import { jsonOk, jsonError, handleError } from '@/lib/api';

/**
 * **平台侧的跨租户偿付能力总览**(2026-09-01 资金板块盘点 F3)。
 *
 * ── 补的是什么缺口 ────────────────────────────────────────────────────────
 * 偿付能力核对是**全平台逐租户跑**的,结果却**只有租户自己的对账页能看到** ——
 * 那一页按隔离原则 `tenantOnly`,直接拒绝平台身份。于是唯一的跨租户出口是
 * `OPS_ALERT_WEBHOOK`,而它是**可选配置**:没配就等于这个信号不存在,
 * 某个租户资不抵债时平台**零感知**。
 *
 * ── 为什么这不破隔离 ──────────────────────────────────────────────────────
 * 它**不展示任何玩家级数据**,只回答「这个租户付不付得出钱」——
 * 而在平台托管形态下,那是**平台自己的风险**,不是租户的业务数据。
 * 口径与租户对账页**同源**(都读 `solvency:<tenantId>` / `ledger-audit:<tenantId>`
 * 这两条由调度器写的状态行),所以两边不会各说一套。
 */
export async function GET() {
  try {
    const { isPlatform } = await adminScope('tenants.manage');
    // 租户身份不该看别的租户 —— 这一页天生是跨租户的,所以直接挡在门口。
    if (!isPlatform) return jsonError('仅平台身份可用', 403);

    const tenants = await prisma.tenant.findMany({
      where: { status: 'ACTIVE' },
      select: { id: true, slug: true, name: true },
      orderBy: { slug: 'asc' },
    });
    const keys = tenants.flatMap((t) => [`solvency:${t.id}`, `ledger-audit:${t.id}`, `sweep-bychain:${t.id}`]);
    const rows = await prisma.systemState.findMany({ where: { key: { in: keys } } });
    const byKey = new Map(rows.map((r) => [r.key, r.value]));

    const parse = (v: string | undefined) => {
      // 记录坏了当**没跑过**,而不是当正常 —— 解析不出来时报「还没核对过」
      // 比报一个编出来的结论有用得多。
      try { return v ? JSON.parse(v) as Record<string, unknown> : null; } catch { return null; }
    };
    const usd = (c: unknown) => {
      if (typeof c !== 'string') return null;
      try { return fromMinorUnits(BigInt(c), ACCOUNT_CURRENCY); } catch { return null; }
    };
    // 冻结明细(2026-09-28 T13b):链名用业务标签、地址只给缩写 —— 这一页不展示玩家级数据,
    // 充值地址也是某个玩家的地址,平台看「哪条链哪个币冻了多少」就够,完整地址去租户的地址余额页签查。
    const frozenLinesOf = (v: unknown) => (Array.isArray(v) ? v : []).flatMap((x) => {
      if (!x || typeof x !== 'object') return [];
      const l = x as Record<string, unknown>;
      if (typeof l.network !== 'string' || typeof l.address !== 'string') return [];
      const a = l.address;
      return [{
        network: l.network,
        networkLabel: NETWORK_SPECS[l.network as DepositNetwork]?.label ?? l.network,
        addressShort: a.length > 16 ? `${a.slice(0, 8)}…${a.slice(-6)}` : a,
        symbol: typeof l.symbol === 'string' ? l.symbol : '',
        usd: usd(l.cents),
      }];
    });

    return jsonOk({
      tenants: tenants.map((t) => {
        const s = parse(byKey.get(`solvency:${t.id}`));
        const a = parse(byKey.get(`ledger-audit:${t.id}`));
        // 「待归集」读 sweep-bychain 快照(2026-09-02 sweep-ops-page S1,全站唯一展示源)——
        // 租户点了「重查这条链」后,这里和租户自己看到的才是同一个数。
        const sweepSnap = parseChainSnapshot(byKey.get(`sweep-bychain:${t.id}`));
        // 级别走读侧唯一兼容口径(2026-09-28):旧快照 `skipped` → 核不了 · 没有已知地址;认不出 → 还没核对过。
        const lv = readSolvencySnapshotLevel(s);
        return {
          tenantId: t.id, slug: t.slug, name: t.name,
          solvency: s && lv ? {
            level: lv.level, unverifiedReason: lv.unverifiedReason,
            detail: String(s.detail ?? ''), at: (s.at as string) ?? null,
            // `assetsCents` 自 2026-09-28 起是**可用资产**(已扣冻结)。
            assetsUsd: usd(s.assetsCents), liabilitiesUsd: usd(s.liabilitiesCents),
            unsweptUsd: sweepSnap ? fromMinorUnits(snapshotTotalCents(sweepSnap), ACCOUNT_CURRENCY) : null,
            // 哪几条链本轮没查到(2026-09-02 #4)—— 页面拿它把「这个数是下界」说出来。
            failedNetworks: Array.isArray(s.failedNetworks) ? (s.failedNetworks as string[]) : [],
            // 分项(2026-09-28 T13b,PRD §3.15 / 平台页 P2):负债四项 · 或有负债 · 冻结资产与明细 · 法币累计净入金。
            // 旧快照(T13a 之前)没有这些字段 → null,页面显示「—」,不编 0。
            playerBalanceUsd: usd(s.playerBalanceCents),
            pendingWithdrawalUsd: usd(s.pendingWithdrawalCents),
            pendingReferralUsd: usd(s.pendingReferralCents),
            pendingRebateUsd: usd(s.pendingRebateCents),
            lockedBonusUsd: usd(s.lockedBonusCents),
            frozenUsd: usd(s.frozenCents),
            frozenLines: frozenLinesOf(s.frozenLines),
            hasFiatDeposits: typeof s.hasFiatDeposits === 'boolean' ? s.hasFiatDeposits : null,
            fiatNetDepositUsd: usd(s.fiatNetDepositCents),
          } : null,
          ledger: a?.level ? {
            level: String(a.level), detail: String(a.detail ?? ''), at: (a.at as string) ?? null,
            // T17 #10:「对象数为 0」判三态标签用,与租户对账页同一个字段来源(ledger-audit:<tenantId>)。
            accountsChecked: typeof a.accountsChecked === 'number' ? a.accountsChecked : null,
          } : null,
        };
      }),
    });
  } catch (e) {
    return handleError(e);
  }
}
