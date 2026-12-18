import { adminScope } from '@/lib/adminScope';
import { jsonOk, handleError } from '@/lib/api';
import { writeAudit } from '@/lib/audit';
import { settlementOverview, markSettlementStatus, allocForPeriod, resolveDailyStatement, repullDay, setSettlementDispute } from '@/lib/cryptogameSettlement';
import { ehSettlementOverview } from '@/lib/elitehubzSettlement';
import { settlementProviderOf } from '@/lib/providerSettlementSpec';

// 游戏方结算报表(平台侧)。这是**平台↔游戏方**的商务数据 —— 租户管理员看不到:
// 权限 `reports.view` 只挂在 PLATFORM_MENUS,且下面再用 `isPlatform` 兜一道
// (租户超管也有 reports.view,但 tenantId 非 null,不许看公司间分成)。

export async function GET(req: Request) {
  try {
    const { isPlatform, operator } = await adminScope('reports.view');
    if (!isPlatform) return handleError(new Error('仅平台可查看游戏方结算'));

    // ── 分租户成本分摊(月单行下钻 / 导出)────────────────────────────────────
    // **导出与页面走同一条路由、同一次计算**(`export=1` 只改输出格式,不重算)——
    // 各写一遍的形态是「导出的数和页面上的数对不上」,而两边代码单看都对。
    // 作用域闸就是上面那一道:导出**不另开路由**,也就不存在"另一条路由忘了加闸"。
    const url = new URL(req.url);

    // ── 供应商切换(T14,PRD §3.7 B3)────────────────────────────────────────────
    // 两家的**读侧完全不同**:cryptogame 有对方日单存档 + 月度结算单 + 成本分摊;
    // EliteHubz 只有逐笔勾对出来的日汇总,**没有月单**(对方有没有月度接口未答)。
    // 所以这里分派到两个函数,而**不是**给一个函数加 provider 参数硬凑成一种形状 ——
    // 凑出来的形状必然要给 EliteHubz 补一堆恒 0 的月度字段,而那正是「绿灯骗人」。
    // 认不出来的键回落 cryptogame(地址栏手敲一个词不该 500),判定单源 `settlementProviderOf`。
    if (settlementProviderOf(url.searchParams.get('provider')) === 'elitehubz') {
      return jsonOk(await ehSettlementOverview());
    }

    const period = url.searchParams.get('alloc');
    if (period) {
      if (!/^\d{4}-\d{2}$/.test(period)) return handleError(new Error('结算月份格式应为 yyyy-MM'));
      // **必须走 allocForPeriod,不许直接调 tenantAllocForPeriod** —— 前者才会在
      // 已签核的月份读冻结快照。直接调实时算 = 签过字的数还会自己变(2026-08-07 修)。
      const alloc = await allocForPeriod(period);
      if (url.searchParams.get('export') !== '1') return jsonOk(alloc);

      const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
      const usd = (c: bigint) => (Number(c) / 100).toFixed(2);
      const lines = [
        ['租户', '标识', 'GGR(USD)', '分摊额(USD)'].join(','),
        ...alloc.tenants.map((t) => [esc(t.name), esc(t.slug), usd(t.ggrCents), usd(t.allocCents)].join(',')),
        // 缺口**必须进导出**:只在页面上显示的话,导出这份就成了一个看不出窟窿的凭据。
        // 成本也要写 —— 有了它,这份 CSV 的四类行相加正好等于月账单总额,拿去对账才闭得上。
        ...alloc.gapDays.map((g) =>
          ['(该日无分租户数据)', g.settleDate, usd(g.oursGgrCents), g.costCents === null ? '' : usd(g.costCents)].join(','),
        ),
        ['舍入差', '', '', alloc.roundingDiffCents === null ? '' : usd(alloc.roundingDiffCents)].join(','),
      ];
      // 导出留痕(2026-09-21,T33):这份 CSV 带**各租户的 GGR 与成本分摊**(公司间商务数据),离开系统之后我方管不着,
      // 所以谁在什么时候导了哪个月的多少行必须查得到。**只记月份 / 行数 / 供应商,不记内容**;不改导出内容与计算。
      // 先留痕后返回文件:留痕写不进去 = 500、不出文件(与审计日志导出、游戏注单导出同一口径)。
      await writeAudit({
        tenantId: null, // 平台域动作
        actorLabel: operator.email,
        action: 'provider.settlement.export',
        targetType: 'ProviderSettlement',
        targetId: period,
        metadata: {
          provider: 'cryptogame',
          period,
          rows: lines.length - 1, // 不含表头
          tenantRows: alloc.tenants.length,
          gapDayRows: alloc.gapDays.length,
        },
      });
      return new Response(`\uFEFF${lines.join('\n')}`, {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="provider-cost-alloc-${period}.csv"`,
        },
      });
    }

    return jsonOk(await settlementOverview());
  } catch (e) {
    return handleError(e);
  }
}

/** 月单状态标记(结算层唯一的写操作)。状态只能前进,每次都写审计。 */
export async function POST(req: Request) {
  try {
    const { isPlatform, operator } = await adminScope('reports.view');
    if (!isPlatform) return handleError(new Error('仅平台可标记结算状态'));

    const body = (await req.json()) as {
      action?: string; period?: string; status?: string; voucherRef?: string;
      paidAmount?: string; confirmNote?: string; settleDate?: string; note?: string; dispute?: string; reason?: string;
    };
    const action = String(body.action ?? 'mark');

    // ── 手动重拉某日 ──────────────────────────────────────────────────────────
    if (action === 'repull') {
      const r = await repullDay(String(body.settleDate ?? ''));
      await writeAudit({ tenantId: null, actorLabel: operator.email, action: 'provider.daily.repull',
        targetType: 'ProviderDailyStatement', targetId: String(body.settleDate), metadata: { ...r } });
      return jsonOk(r);
    }

    // ── 人工处置某日的差异/违约 ────────────────────────────────────────────────
    if (action === 'resolve') {
      // 备注必填:「已核实」是一个人替系统背书的动作,不写清楚核了什么等于没核
      const note = String(body.note ?? '').trim();
      if (!note) return handleError(new Error('请写明与对方核实的结果'));
      const r = await resolveDailyStatement(String(body.settleDate ?? ''), operator.email, note);
      await writeAudit({ tenantId: null, actorLabel: operator.email, action: 'provider.daily.resolve',
        targetType: 'ProviderDailyStatement', targetId: String(body.settleDate), metadata: { note } });
      return jsonOk(r);
    }

    // ── 争议标志(旁挂,不动状态机)──────────────────────────────────────────
    if (action === 'dispute') {
      const to = String(body.dispute ?? '');
      if (to !== 'OPEN' && to !== 'HOLD' && to !== 'RESOLVED') return handleError(new Error('争议标志只能是 OPEN / HOLD / RESOLVED'));
      const reason = String(body.reason ?? '').trim();
      if (!reason) return handleError(new Error('争议原因必填'));
      const r = await setSettlementDispute(String(body.period ?? ''), to, reason, operator.email);
      await writeAudit({ tenantId: null, actorLabel: operator.email, action: 'provider.settlement.dispute',
        targetType: 'ProviderSettlement', targetId: String(body.period), metadata: { ...r, reason } });
      return jsonOk(r);
    }

    const period = String(body.period ?? '');
    const next = String(body.status ?? '');
    if (!/^\d{4}-\d{2}$/.test(period)) return handleError(new Error('结算月份格式应为 yyyy-MM'));
    if (next !== 'CONFIRMED' && next !== 'PAID') return handleError(new Error('状态只能标记为 CONFIRMED 或 PAID'));
    // 打款必须留凭证号 —— 事后追责唯一能问的就是它(与「调整余额必须填原因」同一条内控)
    const voucher = String(body.voucherRef ?? '').trim();
    if (next === 'PAID' && !voucher) return handleError(new Error('标记已打款必须填写凭证号'));

    // 实付金额:**允许与应付不等**(汇款手续费/汇率/少付多付),但必须是合法金额
    let paidAmountCents: bigint | undefined;
    if (next === 'PAID' && String(body.paidAmount ?? '').trim()) {
      const raw = String(body.paidAmount).trim();
      if (!/^\d+(\.\d{1,2})?$/.test(raw)) return handleError(new Error('实付金额格式不对(最多两位小数)'));
      const [i, f = ''] = raw.split('.');
      paidAmountCents = BigInt(i) * 100n + BigInt(f.padEnd(2, '0'));
    }
    const moved = await markSettlementStatus(period, next, voucher || undefined, {
      paidAmountCents, confirmNote: String(body.confirmNote ?? '').trim() || undefined,
    });

    // 动结算凭据的写操作必须可追责:谁、何时、从什么改成什么、凭证号
    await writeAudit({
      tenantId: null, // 平台域动作
      actorLabel: operator.email,
      action: 'provider.settlement.mark',
      targetType: 'ProviderSettlement',
      targetId: period,
      metadata: {
        from: moved.from, to: moved.to, voucherRef: voucher || null,
        // 快照是签核的**实质内容**:事后要能证明「签的就是这一份」。
        // 缺口天数必须在场 —— 有窟窿仍放行是刻意的(硬拦会把月份永久锁死),但放行必须留痕。
        tenantCount: moved.tenantCount, gapDays: moved.gapDays,
        paidAmountCents: paidAmountCents?.toString() ?? null,
      },
    });

    return jsonOk(moved);
  } catch (e) {
    return handleError(e);
  }
}
