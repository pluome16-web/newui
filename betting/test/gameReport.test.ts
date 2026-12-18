import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import { regionFrom } from './sliceAt';
import {
  allocateByWeight, venueFeeCents, ratioBps, bpsPercent, buildGameReport, parseGameReportRange,
  GAME_REPORT_MAX_DAYS, UNALLOCATED_SUFFIX, type GameReportGroupInfo, type GameReportLine,
} from '../src/lib/gameReportSpec';
import { gameReportCsv, GAME_REPORT_CSV_HEADERS } from '../src/lib/gameReportCsv';

// 「游戏报表」(PRD 2026-10-05-game-report,客户问题 6)。钉四件事:
// ①口径(摊分、场馆费、合计、RTP / 抽佣率、日期范围)—— 在纯层上喂数据跑;
// ②每一笔成本都有落点(停用 / 删除 / 旧口径 / 当天没投注),合计不丢钱;
// ③取数的几条硬规矩(租户条件、三方净额只用一份片段、六合彩不手写状态);
// ④「场馆费率」只给这张报表用,不进任何发放代码。

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');
const code = (f: string) => read(f).replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n');

// ── ① 口径 ──────────────────────────────────────────────────────────────────

test('摊分:各份之和恰好等于原额,余数给权重最大的那一份;没有正权重 = 摊不了', () => {
  const m = allocateByWeight(100n, [{ key: 'a', weight: 1n }, { key: 'b', weight: 1n }, { key: 'c', weight: 1n }])!;
  assert.equal([...m.values()].reduce((x, y) => x + y, 0n), 100n, '摊完少了 / 多了钱');
  assert.equal(m.get('a'), 34n, '并列时余数给键排序靠前的那一份');
  const m2 = allocateByWeight(1001n, [{ key: 'x', weight: 300n }, { key: 'y', weight: 700n }])!;
  assert.equal(m2.get('x'), 300n);
  assert.equal(m2.get('y'), 701n, '余数没给权重最大的那一份');
  assert.equal(allocateByWeight(50n, [{ key: 'z', weight: 0n }, { key: 'w', weight: -5n }]), null, '没有正权重时不该硬摊');
  const neg = allocateByWeight(-7n, [{ key: 'a', weight: 1n }, { key: 'b', weight: 1n }])!;
  assert.equal([...neg.values()].reduce((x, y) => x + y, 0n), -7n, '负数(冲减)摊完对不上');
});

test('场馆费:平台输赢 × 费率,向零取整;输了钱为负;未填 = null', () => {
  assert.equal(venueFeeCents(40000n, 1500), 6000n);
  assert.equal(venueFeeCents(333n, 1500), 49n, '不是向零取整');
  assert.equal(venueFeeCents(-333n, 1500), -49n, '负数没有向零取整');
  assert.equal(venueFeeCents(1000n, null), null, '未填费率被当成了 0');
  assert.equal(ratioBps(9600n, 10000n), 9600);
  assert.equal(ratioBps(5n, 0n), null, '投注额为 0 时 RTP 应为空');
  assert.equal(bpsPercent(9634), '96.34%');
  assert.equal(bpsPercent(-260), '-2.60%');
  assert.equal(bpsPercent(null), '—');
});

const G = (id: string, kind: GameReportGroupInfo['kind'], name: string, feeRateBps: number | null = null): GameReportGroupInfo => ({ id, kind, name, feeRateBps });

function fixture() {
  const groups = new Map<string, GameReportGroupInfo>([
    ['v:a', G('v:a', 'venue', '场馆 A', 1500)],
    ['v:b', G('v:b', 'venue', '场馆 B', null)],
    ['unassigned', G('unassigned', 'unassigned', '未归属场馆')],
    ['minigame', G('minigame', 'minigame', '营销小游戏')],
    ['v:off', G('v:off', 'disabledVenue', '停用馆(已停用)')],
    ['d:gone', G('d:gone', 'deletedVenue', '旧馆(已删除)')],
    ['legacy', G('legacy', 'legacy', '旧口径(未分场馆)')],
  ]);
  const games = new Map([
    ['p:a1', { groupId: 'v:a', name: 'A1' }],
    ['p:a2', { groupId: 'v:a', name: 'A2' }],
    ['g:dice', { groupId: 'v:b', name: '骰子' }],
    ['p:x', { groupId: 'unassigned', name: 'X' }],
    ['m:chohan', { groupId: 'minigame', name: '猜单双' }],
  ]);
  const stats = [
    { day: '2026-10-01', key: 'p:a1', bets: 3, stakeCents: 30000n, payoutCents: 27000n },
    { day: '2026-10-01', key: 'p:a2', bets: 1, stakeCents: 10000n, payoutCents: 12000n },
    { day: '2026-10-02', key: 'p:a1', bets: 2, stakeCents: 5000n, payoutCents: 0n },
    { day: '2026-10-01', key: 'g:dice', bets: 4, stakeCents: 400n, payoutCents: 396n },
    { day: '2026-10-01', key: 'p:x', bets: 1, stakeCents: 700n, payoutCents: 0n },
    { day: '2026-10-02', key: 'm:chohan', bets: 2, stakeCents: 200n, payoutCents: 195n },
  ];
  const costs = [
    { groupId: 'v:a', day: '2026-10-01', rebateCents: 101n, commissionCents: 40n }, // 3:1 摊给 a1 / a2
    { groupId: 'v:a', day: '2026-10-03', rebateCents: 9n, commissionCents: 0n }, //   那天 A 没投注 → 未能摊
    { groupId: 'v:off', day: '2026-10-01', rebateCents: 5n, commissionCents: 1n },
    { groupId: 'd:gone', day: '2026-10-02', rebateCents: 7n, commissionCents: 0n },
    { groupId: 'legacy', day: '2026-10-01', rebateCents: 0n, commissionCents: 11n },
  ];
  const users = {
    byGame: new Map([['p:a1', 3], ['p:a2', 2], ['g:dice', 1], ['p:x', 1], ['m:chohan', 1]]),
    byGroup: new Map([['v:a', 4], ['v:b', 1], ['unassigned', 1], ['minigame', 1]]),
    total: 5,
  };
  return buildGameReport({ games, groups, stats, costs, users });
}
const sumOf = (ls: readonly GameReportLine[], k: 'stakeCents' | 'payoutCents' | 'rebateCents' | 'commissionCents' | 'netCents') =>
  ls.reduce((a, l) => a + l[k], 0n);

test('场馆一行 = 它下面各行之和(含「未能摊到子游戏」);全站合计 = 各组之和;人数取去重数', () => {
  const r = fixture();
  for (const g of r.groups) {
    for (const k of ['stakeCents', 'payoutCents', 'rebateCents', 'commissionCents', 'netCents'] as const) {
      assert.equal(g[k], sumOf(g.children, k), `${g.name} 的 ${k} 不等于它下面各行之和`);
    }
  }
  for (const k of ['stakeCents', 'payoutCents', 'rebateCents', 'commissionCents', 'netCents'] as const) {
    assert.equal(r.total[k], sumOf(r.groups, k), `全站合计的 ${k} 不等于各组之和`);
  }
  const a = r.groups.find((g) => g.id === 'v:a')!;
  assert.equal(a.users, 4, '场馆人数被当成了子游戏人数相加(3 + 2)');
  assert.equal(r.total.users, 5);
});

test('返水与佣金:按「组 × 天」的投注额摊;当天没投注的挂「未能摊到子游戏」;每一笔成本都有落点', () => {
  const r = fixture();
  const a = r.groups.find((g) => g.id === 'v:a')!;
  const a1 = a.children.find((c) => c.id === 'p:a1')!;
  const a2 = a.children.find((c) => c.id === 'p:a2')!;
  assert.equal(a1.rebateCents + a2.rebateCents, 101n, '10-01 的返水没摊干净');
  assert.equal(a1.rebateCents, 76n, '没按 10-01 当天的投注额 3:1 摊(余数给大的)');
  assert.equal(a1.commissionCents, 30n);
  const un = a.children.find((c) => c.id === `v:a${UNALLOCATED_SUFFIX}`)!;
  assert.ok(un, '那天 A 没投注的返水没挂到「未能摊到子游戏」');
  assert.equal(un.rebateCents, 9n);
  for (const id of ['v:off', 'd:gone', 'legacy']) {
    assert.ok(r.groups.some((g) => g.id === id), `${id} 这一组的成本丢了`);
  }
  assert.equal(r.total.rebateCents, 101n + 9n + 5n + 7n, '全站返水不等于所有计提之和 —— 有成本丢了');
  assert.equal(r.total.commissionCents, 40n + 1n + 11n, '全站佣金不等于所有日结之和 —— 有成本丢了');
});

test('场馆费:逐款算再相加;未填费率显示「未填」并向上标出;未归属 / 小游戏没有场馆费(是 0,不是未填)', () => {
  const r = fixture();
  const a = r.groups.find((g) => g.id === 'v:a')!;
  const a1 = a.children.find((c) => c.id === 'p:a1')!;
  const a2 = a.children.find((c) => c.id === 'p:a2')!;
  assert.equal(a1.feeCents, venueFeeCents(35000n - 27000n, 1500));
  assert.equal(a2.feeCents, venueFeeCents(10000n - 12000n, 1500), '输了钱的那款场馆费不是负数');
  assert.equal(a.feeCents, a1.feeCents! + a2.feeCents!, '场馆费不是逐款相加');
  const b = r.groups.find((g) => g.id === 'v:b')!;
  assert.equal(b.feeCents, null, '未填费率的场馆没显示「未填」');
  assert.equal(b.feeMissing, true);
  assert.equal(r.total.feeMissing, true, '合计行没标出「含未填费率的场馆」');
  const un = r.groups.find((g) => g.id === 'unassigned')!;
  assert.equal(un.feeCents, 0n, '未归属的场馆费应是 0 而不是「未填」');
  assert.equal(un.feeMissing, false);
  const mini = r.groups.find((g) => g.id === 'minigame')!;
  assert.equal(mini.feeCents, 0n);
  assert.equal(mini.rebateCents + mini.commissionCents, 0n, '小游戏不计返水与佣金');
  // 净收益与抽佣率由同一组数推出
  assert.equal(a1.netCents, a1.stakeCents - a1.payoutCents - a1.feeCents! - a1.rebateCents - a1.commissionCents);
  assert.equal(a1.takeRateBps, ratioBps(a1.netCents, a1.stakeCents));
  const legacy = r.groups.find((g) => g.id === 'legacy')!;
  assert.equal(legacy.rtpBps, null, '没有投注的组 RTP 应为空');
  assert.equal(r.groups[r.groups.length - 1].id, 'legacy', '旧口径应排在最后');
});

test('日期范围:不传 = 最近 7 天含今天;结束早于开始、格式错、超过上限都拒绝并说原因', () => {
  assert.deepEqual(parseGameReportRange(null, null, '2026-10-05'), { ok: true, from: '2026-09-29', to: '2026-10-05' });
  assert.equal(parseGameReportRange('2026-10-05', '2026-10-01', '2026-10-05').ok, false);
  assert.equal(parseGameReportRange('2026/10/01', '2026-10-05', '2026-10-05').ok, false);
  assert.equal(parseGameReportRange('2026-10-01', null, '2026-10-05').ok, false, '只给一端被放行了');
  const okMax = parseGameReportRange('2026-07-06', '2026-10-05', '2026-10-05');
  assert.equal(okMax.ok, true, `正好 ${GAME_REPORT_MAX_DAYS} 天被拒了`);
  const over = parseGameReportRange('2026-07-05', '2026-10-05', '2026-10-05');
  assert.equal(over.ok, false, `超过 ${GAME_REPORT_MAX_DAYS} 天没拒`);
});

test('导出 CSV:与页面同列同序,未填费率写「未填」,开头带 BOM', () => {
  const csv = gameReportCsv(fixture());
  assert.equal(csv.charCodeAt(0), 0xfeff, '没有 BOM —— Excel 打开中文会乱码');
  const lines = csv.slice(1).trim().split('\r\n');
  assert.equal(lines[0], GAME_REPORT_CSV_HEADERS.join(','));
  assert.equal(GAME_REPORT_CSV_HEADERS.length, 13);
  assert.ok(lines[1].startsWith('全站合计,'), '第一行数据不是全站合计');
  assert.ok(lines.some((l) => l.startsWith('场馆 B,') && l.includes(',未填,')), '未填费率没写成「未填」');
  // RTP 与抽佣率是**纯数字**(百分号在表头):带 `%` 的负数会被注入防护加上引号前缀,Excel 里变成文本(实机撞到 `'-131.20%`)
  assert.ok(!csv.includes("'-"), '有单元格被加了引号前缀 —— 负数没写成纯数字');
  assert.ok(lines.slice(1).every((l) => !/%/.test(l)), '数据行里还带着百分号');
});

// ── ③ 取数的硬规矩 ──────────────────────────────────────────────────────────

test('取数:每条裸 SQL 都按租户过滤;三方净额只用 sqlSignedAmount;三方按局折叠;六合彩不手写状态', () => {
  const src = code('src/lib/gameReport.ts');
  const froms = [...src.matchAll(/FROM "(GameRound|ProviderTransaction|LotteryBet|MiniGameRound)" (\w+)/g)];
  assert.ok(froms.length >= 9, `只找到 ${froms.length} 处注单表的 FROM —— 前置断言:目标没了`);
  for (const m of froms) {
    const alias = m[2];
    const after = src.slice(m.index!, m.index! + 600);
    assert.match(after, new RegExp(`${alias}\\."tenantId" = \\$\\{tenantId\\}`), `「${m[0]}」那条查询没按租户过滤`);
  }
  assert.match(src, /sqlSignedAmount\('t', 'stake'\)/, '三方投注额没走 providerTxnNet 的净额片段');
  assert.match(src, /sqlSignedAmount\('t', 'payout'\)/, '三方派彩没走 providerTxnNet 的净额片段');
  assert.match(src, /COALESCE\(t\."roundRef", t\."txRef"\)/, '三方没按局折叠(折叠键与注单页不一致)');
  assert.match(src, /FILTER \(WHERE t\."type" = 'BET'\)/, '三方一局的下注日不是按下注那一笔定的');
  assert.match(src, /LOTTERY_BET_EXCLUDED/, '六合彩没从 lotteryValidBet 取「不算有效注」的状态');
  assert.doesNotMatch(src, /'CANCELED'|'VOIDED'/, '六合彩手写了状态清单 —— 要从 lotteryValidBet 的全集表取');
  assert.match(src, /r\."status" = 'SETTLED'/, '自研把作废局也算进来了');
});

test('接线:列表接口、导出、首屏都调同一个 gameReport;导出先落审计再出文件;都只给租户侧「查看报表」', () => {
  for (const f of ['src/app/api/admin/game-report/route.ts', 'src/app/api/admin/game-report/export/route.ts']) {
    const s = code(f);
    assert.match(s, /adminScope\('reports\.view', \{ tenantOnly: true \}\)/, `${f} 权限不对`);
    assert.match(s, /parseGameReportRange\(/, `${f} 没走同一份日期校验`);
    assert.match(s, /await gameReport\(tenant, range\)/, `${f} 没调 gameReport`);
  }
  const exp = code('src/app/api/admin/game-report/export/route.ts');
  assert.ok(exp.indexOf('writeAudit({') < exp.indexOf('new Response('), '导出先出了文件、后写审计');
  assert.match(exp, /action: 'game_report\.export'/);
  const page = code('src/app/admin/game-report/page.tsx');
  assert.match(page, /pageGuard\('reports\.view', \{ tenantOnly: true \}\)/);
  assert.match(page, /await gameReport\(tenant, range\)/, '首屏没服务端直出');
  const perms = read('src/lib/permissions.ts');
  const at = perms.indexOf("{ path: '/admin/reports', label: '报表分析'");
  const gr = perms.indexOf("{ path: '/admin/game-report', label: '游戏报表', perm: 'reports.view', group: 'report' }");
  assert.ok(at >= 0 && gr > at, '菜单里没有「统计报表 → 游戏报表」,或不在「报表分析」后面');
});

// ── ④ 场馆费率只给报表用 ────────────────────────────────────────────────────

test('「场馆费率」的读写者只有场馆页、场馆读写层与游戏报表 —— 不进返水 / 打码 / 发放', () => {
  const ALLOWED = new Set([
    'src/lib/venues.ts', 'src/app/api/admin/venues/route.ts', 'src/app/admin/venues/VenuesClient.tsx',
    'src/lib/gameReport.ts', 'src/lib/gameReportSpec.ts', 'src/app/admin/game-report/GameReportClient.tsx',
  ]);
  const files = repoFiles(/^src\/.*\.(ts|tsx)$/);
  assert.ok(files.length > 300, `只扫到 ${files.length} 个文件 —— 扫描面塌了`);
  assert.ok(files.includes('src/lib/gameReport.ts'), '扫描面里没有本批的新文件');
  const users = files.filter((f) => /feeRateBps/.test(code(f)));
  for (const f of users) assert.ok(ALLOWED.has(f), `${f} 读了场馆费率 —— 它只给游戏报表估算场馆费,不许进返水 / 打码 / 发放`);
  assert.ok(users.includes('src/lib/gameReport.ts'), '游戏报表没读场馆费率');
});

test('场馆页改费率:0–100% 或清空;审计留改前的值', () => {
  const r = code('src/app/api/admin/venues/route.ts');
  const schema = regionFrom(r, 'const patchSchema = z.object({', '});', '场馆 PATCH 校验');
  assert.match(schema, /feeRateBps: z\.number\(\)\.int\(\)\.min\(0[^)]*\)\.max\(10000[^)]*\)\.nullable\(\)\.optional\(\)/, '费率范围不是 0–10000 万分比、或不能清空');
  assert.match(r, /feeRateBpsBefore: before/, '改费率的审计没留改前的值');
  const lib = code('src/lib/venues.ts');
  assert.match(lib, /\.\.\.\(patch\.feeRateBps !== undefined \? \{ feeRateBps: patch\.feeRateBps \} : \{\}\)/, '场馆读写层没写费率');
  assert.match(lib, /feeRateBps: r\.feeRateBps,/, '场馆缓存没带上费率 —— 报表会恒为「未填」');
});
