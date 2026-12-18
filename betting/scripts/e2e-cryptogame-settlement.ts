// 游戏方**商业结算层** E2E(betting_test 专用,自带迷你对手盘)。
//
// 与 `e2e-cryptogame.ts` 分开是刻意的:结算层是**服务层**(日汇总/对账单存档/月结),
// 不经钱包 HTTP 回调,没必要挂在那条链路后面 —— 挂上去的话,钱包链路任何一条断言红,
// 结算层就跟着测不到。
//
// 覆盖 PRD 2026-07-28-cryptogame-v1 §4 的结算清单;六处证伪逐条见红:
//  ①归日改回落库时间 ②删冻结校验 ③删孤儿排除 ④孤儿排除挪到归日之后
//  ⑤我方快照不重算(首拉定格 → 绿灯骗人)⑥状态允许回退
//
// 对手盘地址与凭据**写 `ProviderIntegration` 那一行**(2026-09-04 task-10),不再设
// 接口地址 / 运营商账号 / 签名密钥那三个环境变量 —— 配置层不读 env 了,
// 而 PO 决定 #13 禁止给它加 env 回退。进门拍快照,`finally` 原样放回(见 providerIntegrationFixture)。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-cryptogame-settlement.ts
import assert from 'node:assert/strict';
import http from 'node:http';
import { prisma } from '../src/lib/prisma';
import * as S from '../src/lib/cryptogameSettlement';
import { CRYPTOGAME_PROVIDER } from '../src/lib/providerGames';
import { snapshotIntegrationRow, restoreIntegrationRow, configureIntegration } from './providerIntegrationFixture';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const CENTS = (d: number) => BigInt(Math.round(d * 100));
let n = 0; const ok = (m: string) => { console.log('  ✓', m); n++; };

async function main() {
  const integrationBefore = await snapshotIntegrationRow(CRYPTOGAME_PROVIDER);
  try {
    await scenarios();
  } finally {
    await restoreIntegrationRow(CRYPTOGAME_PROVIDER, integrationBefore);
  }
}

async function scenarios() {
  const stmt: Record<string, any> = {}; const month: Record<string, any> = {};
  let gameList: any[] = [];
  const srv = http.createServer((req, res) => {
    let raw = ''; req.on('data', c => { raw += c; });
    req.on('end', () => {
      const b = JSON.parse(raw || '{}'); res.setHeader('content-type', 'application/json');
      if (req.url?.endsWith('/daily-statement')) {
        const s = stmt[b.settleDate]; if (!s) return res.end(JSON.stringify({ code: 1008 }));
        // `generatedAt` **按日固定,不能用此刻**(2026-08-09 修):冻结恒定性校验
        // 把它算进「内容有没有变」,而一个每次响应都换时间戳的对手盘,等于每拉一次
        // 就违约一次 —— 于是「补推后翻红」拿到的是 UNRESOLVABLE 而不是 DIFF,
        // 排查方向一开始就指向产品代码,而真实的冻结账单本来就不会换 generatedAt。
        return res.end(JSON.stringify({ code: 0, data: { statementId: 'stmt_x_' + b.settleDate, version: s.version, frozen: s.frozen, generatedAt: Date.parse(b.settleDate + 'T02:00:00Z'), currency: 'USD', total: { turnover: s.turnover, payout: s.payout, rollback: '0', ggr: s.ggr, revShareRate: '0.15', providerShare: s.share } } }));
      }
      if (req.url?.endsWith('/game/list')) {
        return res.end(JSON.stringify({ code: 0, data: gameList }));
      }
      if (req.url?.endsWith('/settlement')) {
        const m = month[b.period]; if (!m) return res.end(JSON.stringify({ code: 1008 }));
        // v1.4 §8.6:月单带定版标记。**默认 false** —— 与对方当月实况一致(定版在次月 2 日 00:05)
        return res.end(JSON.stringify({ code: 0, data: {
          period: b.period, frozen: !!m.frozen, status: m.frozen ? 'FINAL' : 'DRAFT',
          total: { providerShare: m.share },
          adjustments: m.adjustments ?? '0', payable: m.payable ?? m.share,
          adjustmentItems: m.items ?? [],
        } }));
      }
      res.end(JSON.stringify({ code: 1008 }));
    });
  });
  await new Promise<void>(r => srv.listen(0, r));
  // 经唯一写入口写那一行;写入口同步刷新本进程快照,后面 cgReconPost 的同步取值立刻可信。
  await configureIntegration(CRYPTOGAME_PROVIDER, {
    values: { apiBase: `http://127.0.0.1:${(srv.address() as any).port}`, operatorId: 'op_v', secretKey: 'sec_v', currency: 'USD' },
    enabled: true,
  }, 'e2e-cryptogame-settlement');

  // ── 日期锚:**整个场景必须落在同一个自然月内**(2026-08-01 修)────────────────
  //
  // 原来是 `D = 今天 − 3 天`,而超窗回滚落在**今天**(即 D+3)。D 一旦落进月末三天,
  // D+3 就跨到了下个月 —— 而超窗回滚**按到达月份**归属调整项(`recomputeMonth` 的设计:
  // 对方 D 日账单早已冻结,这笔只能挂进落库当月),于是 D 那个月的复算里根本没有这笔,
  // 断言 450 ≠ 300 直接红。**这不是产品缺陷,是夹具跨了月界** —— 每月 1–3 号必红,
  // 其余日子全绿,正是「时钟 = 此刻」那一类盲区(见 .claude/rules/change-discipline.md)。
  //
  // 现在钉死在同一月的固定两天:原局 05 日、超窗回滚 08 日(D+3,仍满足"超窗")。
  // 选月规则保证两天都在**过去**:今天 ≥9 号用本月,否则退到上个月。
  const anchorMonth = (() => {
    const now = new Date();
    const back = now.getUTCDate() >= 9 ? 0 : 1;
    const m = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
    return `${m.getUTCFullYear()}-${String(m.getUTCMonth() + 1).padStart(2, '0')}`;
  })();
  const D = `${anchorMonth}-05`;
  const mid = new Date(Date.parse(D + 'T12:00:00Z') - 480 * 60000);
  /** 超窗回滚的到达时刻(D+3,同月)。**不用 `new Date()`** —— 那正是跨月的来源。 */
  const lateAt = new Date(Date.parse(`${anchorMonth}-08T12:00:00Z`) - 480 * 60000);
  // 自检:锚本身必须自洽,否则下面所有断言都在测一个不成立的前提。
  assert.equal(S.settleDateOf(mid), D, '原局归日必须落在 D');
  assert.equal(S.settleDateOf(lateAt).slice(0, 7), D.slice(0, 7), '超窗回滚必须与原局同月(跨月就不进这个月的调整项)');
  assert.ok(lateAt.getTime() < Date.now(), '锚日必须在过去,不许构造未来数据');
  const t = await prisma.tenant.create({ data: { slug: 'set-' + Date.now(), name: 'set' } });
  const u = await prisma.user.create({ data: { tenantId: t.id, username: 'set-u', passwordHash: 'x'.repeat(60) } });
  const mk = (txRef: string, type: string, c: bigint, st: Date | null, cr: Date) =>
    prisma.providerTransaction.create({ data: { provider: 'cryptogame', tenantId: t.id, userId: u.id, type, gameCode: 'cg:sanguo', roundRef: 'R', txRef, amount: c, currency: 'USD', roundSettleTime: st, createdAt: cr } });
  try {
    await mk('V-BET', 'BET', CENTS(100), mid, mid);
    await mk('V-WIN', 'WIN', CENTS(40), mid, mid);
    await mk('V-RB', 'REFUND', CENTS(10), mid, mid); // 窗口内到达 → 照旧扣本日流水
    // **超窗回滚**:原局属 D,却到 D+3 才到 —— 对方 D 日账单在 D+2 00:00 已冻结,
    // 这笔只能挂进落库当月的调整项。我方若仍算回 D,那天永久对不平且每次重算同一个差额。
    await mk('V-RB-LATE', 'REFUND', CENTS(10), mid, lateAt);
    await mk('orphan:V-X', 'REFUND', CENTS(7), null, mid);
    // **带归日的孤儿行**:让主查询里的 orphan 排除真正承重 —— 不构造这笔的话,
    // 孤儿因归日为空本就落不进日期区间,那条排除永远走不到(证伪不红)。
    // 将来若让孤儿退款继承原注归日(合理的"改进"),这笔就是真实形态。
    await mk('orphan:V-Y', 'REFUND', CENTS(3), mid, mid);
    await mk('V-NOATTR', 'BET', CENTS(5), null, mid);

    const a = await S.aggregateDay(D);
    assert.equal(a.turnoverCents, CENTS(90), '净流水 = 下注 − 回滚,孤儿不扣小');
    assert.equal(a.ggrCents, CENTS(50), 'GGR');
    assert.equal(a.orphanRefundCount, 2, '孤儿单独列示(含带归日的那笔)');
    assert.equal(a.orphanRefundCents, CENTS(10), '孤儿金额 = 7 + 3');
    assert.equal(a.unattributedCount, 1, '未归日只 1 笔 —— 孤儿没被数第二遍');
    assert.equal(a.lateRollbackCount, 1, '超窗回滚单独成桶');
    assert.equal(a.lateRollbackCents, CENTS(10), '超窗回滚金额');
    ok('日汇总:孤儿与未归日各进各桶,都不混进 GGR');
    ok('跨日回滚:超窗那笔不扣本日流水,单独计入待归月');

    stmt[D] = { turnover: '90', payout: '40', ggr: '50', share: '7.5', version: 1, frozen: true };
    assert.equal((await S.pullAndReconcileDay(D)).diffFlag, 'CLEAN', '数字一致 → 相符');
    await S.pullAndReconcileDay(D);
    assert.equal(await prisma.providerDailyStatement.count({ where: { settleDate: D } }), 1, '幂等');
    const r1 = await prisma.providerDailyStatement.findFirst({ where: { settleDate: D } });
    assert.equal(r1?.revShareBp, 1500, '分成按基点存,不用浮点');
    ok('对账单:拉取存档 + 数值比对 + 幂等');

    // 这笔的 createdAt 用「此刻」是**安全的**:日汇总按 `roundSettleTime` 归日,
    // 而月度调整项只认 REFUND —— 两处都不看 WIN 的落库时间。语义上它就是"刚补推过来"。
    await mk('V-WIN-LATE', 'WIN', CENTS(20), mid, new Date());
    assert.equal((await S.pullAndReconcileDay(D)).diffFlag, 'DIFF', '补推后翻红(我方快照重算)');
    const r2 = await prisma.providerDailyStatement.findFirst({ where: { settleDate: D } });
    assert.equal(r2?.oursGgrCents, CENTS(30), '我方 GGR 已重算');
    assert.equal(r2?.theirGgrCents, CENTS(50), '对方存档一字未动');
    ok('已存档日随账本重算:绿灯翻红,对方存档不动');

    stmt[D] = { turnover: '90', payout: '40', ggr: '999', share: '7.5', version: 1, frozen: true };
    assert.equal((await S.pullAndReconcileDay(D)).diffFlag, 'UNRESOLVABLE', '同版本内容变 = 冻结违约');
    const r3 = await prisma.providerDailyStatement.findFirst({ where: { settleDate: D } });
    assert.equal(r3?.theirGgrCents, CENTS(50), '原存档保留(证据链)');
    assert.ok(JSON.stringify(r3?.raw ?? {}).includes('conflicts'), '冲突留证');
    ok('冻结恒定性:标异常 + 原存档不覆盖 + 留证');

    const p = D.slice(0, 7);
    // 我方此刻:日 D 的 GGR = 30(100 下注 − 10 回滚 − 60 派彩),费率 15% → 分成 4.5;
    // 超窗回滚 10 × 15% → 应付影响 −1.5;应付 = 4.5 − 1.5 = 3.0。让对方口径与之一致,
    // 好断言「差额恰为 0」—— 差额算得出来但恒为 0 的实现,用非零夹具是看不出来的。
    const ITEM_OK = { type: 'LATE_ROLLBACK', transactionId: 'V-RB-LATE', referenceTransactionId: 'V-BET',
      gameCode: 'cg:sanguo', originalSettleDate: D, amount: '10.00', txTime: lateAt.getTime(), payableImpact: '-1.50' };
    month[p] = { share: '4.5', adjustments: '-1.50', payable: '3.00', items: [ITEM_OK] };

    // ── 硬规则①:日单覆盖不全 → **不出复算值**,不是出个偏小的数 ──
    // 生产上那个 $16.50 的假红灯就是拿 9 天的和去比全月。给假数字比不给更糟。
    const msShort = await S.pullMonthlySettlement(p);
    assert.equal(msShort!.payableCents, CENTS(3), '对方口径应付');
    assert.equal(msShort!.ourPayableCents, null, '覆盖不全时我方复算必须为空');
    assert.equal(msShort!.drift, null, '算不出来时差额也必须为空,不许落 0(0 会显示成绿色相符)');
    assert.match(msShort!.insufficientReason ?? '', /不足以复算/, '要说清为什么算不出来');
    ok('月结硬规则①:日单覆盖不全 → 不给数字,并说明原因');

    // 补齐当月其余日单(我方 GGR 为 0,只为把覆盖率补满)
    const allDays: string[] = [];
    for (let i = 1; i <= 31; i++) {
      const dk = `${p}-${String(i).padStart(2, '0')}`;
      if (dk.slice(0, 7) !== p || new Date(`${dk}T00:00:00Z`).getUTCDate() !== i) continue;
      allDays.push(dk);
    }
    for (const dk of allDays) {
      if (dk === D) continue;
      await prisma.providerDailyStatement.upsert({
        where: { provider_settleDate: { provider: 'cryptogame', settleDate: dk } },
        update: { revShareBp: 1500, pulledAt: new Date() },
        create: { provider: 'cryptogame', settleDate: dk, revShareBp: 1500, pulledAt: new Date(), diffFlag: 'CLEAN' },
      });
    }

    const ms = await S.pullMonthlySettlement(p);
    assert.equal(ms!.ourPayableCents, CENTS(3), '我方独立复算 = Σ(我方 GGR × 该日费率) + 超窗回滚分成影响');
    assert.equal(ms!.drift, 0n, '与对方口径零差');
    assert.equal(ms!.adjustmentMatch.matched, 1, '超窗回滚逐笔勾对上');
    assert.equal(ms!.adjustmentMatch.onlyOurs.length, 0, '没有我方有对方无的');
    assert.equal(ms!.adjustmentMatch.onlyTheirs.length, 0, '没有对方有我方无的');
    const srow = await prisma.providerSettlement.findFirst({ where: { period: p } });
    assert.equal(srow?.ourAdjustmentCents, -CENTS(1.5), '调整额**存负数**,与对方同号');
    ok('月结:我方独立复算(自己的账 × 对方费率)+ 逐笔勾对');

    // ── 口径混淆必须报出来 ──
    // 把对方的「应付影响」换成回滚金额本身(初稿正是这么理解的)。金额一栏仍然对得上,
    // 只有应付影响不对 —— 若比对只看金额,这种错会**一路绿灯**流到打款。
    month[p] = { ...month[p], items: [{ ...ITEM_OK, payableImpact: '-10.00' }] };
    const msBad = await S.pullMonthlySettlement(p);
    assert.equal(msBad!.adjustmentMatch.matched, 0, '应付影响不符 → 不算匹配');
    assert.match(msBad!.adjustmentMatch.mismatched[0]?.reason ?? '', /应付影响/, '要指出是哪一项不符');
    ok('逐笔勾对:金额对但应付影响不对,必须报不匹配');

    // ── 硬规则②:某日缺分成率 → 同样不出数字,绝不用默认 15% 静默补 ──
    month[p] = { ...month[p], items: [ITEM_OK] };
    const victim = allDays.find((d) => d !== D)!;
    await prisma.providerDailyStatement.update({ where: { provider_settleDate: { provider: 'cryptogame', settleDate: victim } }, data: { revShareBp: null } });
    const msNoRate = await S.pullMonthlySettlement(p);
    assert.equal(msNoRate!.ourPayableCents, null, '缺费率时不许编一个默认值算出来');
    assert.match(msNoRate!.insufficientReason ?? '', /分成率/, '要说清是缺费率');
    ok('月结硬规则②:缺分成率 → 不给数字,不用默认值补');
    await prisma.providerDailyStatement.update({ where: { provider_settleDate: { provider: 'cryptogame', settleDate: victim } }, data: { revShareBp: 1500 } });
    await S.pullMonthlySettlement(p);

    // **未定版不许签核**(对方 v1.4 §8.6,2026-07-30)。对方定版前每次请求都实时重算,
    // 而我方一旦标记非 DRAFT 就不再拉取该月 —— 签了等于把中间态永久定格成结论。
    await assert.rejects(() => S.markSettlementStatus(p, 'CONFIRMED', 'n0'),
      /尚未.*定版/, '对方未定版时签核必须被拒');

    // 对方定版后放行(模拟次月 2 日 00:05 之后)
    month[p] = { ...month[p], frozen: true };
    await S.pullMonthlySettlement(p);
    await S.markSettlementStatus(p, 'CONFIRMED', 'n1');
    await assert.rejects(() => S.markSettlementStatus(p, 'CONFIRMED'), /只能前进/, '回退/重标被拒');
    await S.markSettlementStatus(p, 'PAID', 'TT-001');
    assert.equal(await S.pullMonthlySettlement(p), null, '已打款不再被自动覆盖');
    ok('月结:应付 + 复算 + 状态只进不退 + 凭证号');

    // ── 上下架轮询兜底(r12-A2)──
    // 口径:只写 upstreamEnabled(对方现实),绝不碰 enabled(我方运营的决定);
    // 残缺响应(缺席行 / 空清单)不翻状态 —— 一次坏响应不该把整个游戏厅判成下架。
    const H = await import('../src/lib/cryptogameHealth');
    await prisma.providerGame.createMany({ data: [
      { provider: 'cryptogame', code: 'cg:e2e-a', externalCode: 'e2e-a', name: 'A', enabled: true },
      { provider: 'cryptogame', code: 'cg:e2e-b', externalCode: 'e2e-b', name: 'B', enabled: false }, // 运营自己关的
    ], skipDuplicates: true });

    gameList = [ { gameCode: 'e2e-a', enabled: false }, { gameCode: 'e2e-b', enabled: true }, { gameCode: 'e2e-new', enabled: true } ];
    const sync1 = await H.syncUpstreamGames();
    const ga = await prisma.providerGame.findUnique({ where: { code: 'cg:e2e-a' } });
    const gb = await prisma.providerGame.findUnique({ where: { code: 'cg:e2e-b' } });
    assert.equal(ga?.upstreamEnabled, false, '对方下架 → upstreamEnabled 翻 false');
    assert.equal(ga?.enabled, true, '我方 enabled 不许被同步碰');
    assert.equal(gb?.enabled, false, '运营关掉的开关不许因对方上架被打开');
    assert.ok(sync1!.unknownToUs.includes('e2e-new'), '对方新增游戏只计数不自动引入');
    ok('上下架同步:只写对方状态位,不覆盖运营决定');

    // 缺席行不翻状态:清单里没有 e2e-a 了,它的 upstreamEnabled 必须保持原样
    gameList = [ { gameCode: 'e2e-b', enabled: true } ];
    const sync2 = await H.syncUpstreamGames();
    assert.equal((await prisma.providerGame.findUnique({ where: { code: 'cg:e2e-a' } }))?.upstreamEnabled, false,
      '清单缺席的行不许翻状态(残缺响应会把全厅判下架)');
    assert.ok(sync2!.missingFromTheirs.includes('cg:e2e-a'), '缺席要进告警清单,不许静默');

    // 空清单整体不信
    gameList = [];
    const sync3 = await H.syncUpstreamGames();
    assert.equal(sync3!.checked, 0, '空清单必须整体拒绝,不逐行处理');
    ok('上下架同步:残缺/空响应不翻状态,只告警');

    assert.equal(await prisma.journalEntry.count({ where: { tenantId: t.id } }), 0, '结算层零账本分录');
    ok('结算层只读:零资金动作');
    console.log(`\n✅ 结算层验证通过(${n} 组)\n`);
  } finally {
    srv.close();
    await prisma.providerDailyStatement.deleteMany({ where: { settleDate: { startsWith: D.slice(0,7) } } });
    await prisma.providerSettlement.deleteMany({ where: { period: D.slice(0,7) } });
    await prisma.providerTransaction.deleteMany({ where: { tenantId: t.id } });
    await prisma.providerGame.deleteMany({ where: { code: { in: ['cg:e2e-a', 'cg:e2e-b'] } } });
    await prisma.systemState.deleteMany({ where: { key: { startsWith: 'cryptogame:gamesync' } } });
    await prisma.user.deleteMany({ where: { tenantId: t.id } });
    await prisma.tenant.delete({ where: { id: t.id } });
  }
}
main().then(() => process.exit(0)).catch(e => { console.error('❌', e); process.exit(1); });
