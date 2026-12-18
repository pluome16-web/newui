import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  roundsCsv, roundsCsvColumns, exportRefusal, ROUNDS_EXPORT_MAX,
} from '../src/lib/adminRoundExport';
import type { AdminRoundRow } from '../src/lib/adminRoundList';
import {
  ROUND_TAG_TEXT, roundTagKey, roundTagText, PROVIDER_SETTLED_LABEL,
  pendingOverdue, pendingOverdueCutoff, type RoundTagKey,
} from '../src/lib/adminRoundSpec';
import {
  foldPendingRounds, pendingTableRounds, isRetiredProvider, retiredProviderVoidRefusal,
  stakeTxnTypes, fillMissingRoundGameCodes, type PendingTxnLike,
} from '../src/lib/pendingRoundsSpec';
import { PROVIDER_CAPS } from '../src/lib/providerCapabilities';
import { roundInfoAbsentNote, launchSourceAbsentNote, parseRoundInfo, readStoredRoundInfo } from '../src/lib/roundInfoSpec';
import { STATUS_TAGS } from '../src/components/admin';
import { regionFrom } from './sliceAt';
import { repoFiles } from './scanFiles';

// 战役「三方游戏修复」T04(盘点 #4 #9 #23 #15 #22 #33)的守卫。
// 每一组都有行为断言(喂数据跑)+ 接线断言(钉调用点);证伪留档见
// `docs/campaigns/2026-09-15-三方游戏修复/verify/t04/证伪摘要.md`。

const HERE = 'test/roundsExportPendingT04.test.ts';
const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
/** 去掉整行注释与块注释里的行(守卫只看代码与文案,不看解释)。 */
const codeLines = (src: string) => src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));

const row = (o: Partial<AdminRoundRow> = {}): AdminRoundRow => ({
  key: 'provider:x', id: 'R1', roundNo: '2609131234567890',
  source: 'provider', provider: 'elitehubz', userId: 'u1',
  username: 'alice', playerNo: '96201', gameCode: 'eh:JILI_591', game: '100 Blazing Clover',
  categoryLabel: '电子', vendorKey: 'JILI', currency: 'USD',
  bet: '3.00', payout: '0.00', net: '-3.00',
  betTypeLabel: '1X2 · Germany', effectiveStake: '3.00',
  roundInfo: null, betIp: null, betDevice: null,
  statusKey: 'ROUND_LOSE', pendingOverdue: false,
  result: {}, nonce: null, createdAt: new Date('2026-09-13T00:00:00Z'),
  ...o,
});

// ── #4 导出不截断:超限拒绝 ─────────────────────────────────────────────────

test('#4 导出超限:命中数 ≤ 上限放行;超了拒绝,且话里说得出上限与命中数', () => {
  assert.equal(exportRefusal(0, 10), null);
  assert.equal(exportRefusal(10, 10), null, '刚好等于上限要放行 —— 上限是「最多导这么多」');
  const msg = exportRefusal(25, 10);
  assert.ok(msg, '命中 25 局、上限 10 局没有被拒 —— 那就是静默截断');
  assert.match(msg!, /25/, `拒绝文案没说命中数:${msg}`);
  assert.match(msg!, /10/, `拒绝文案没说上限:${msg}`);
  assert.match(msg!, /收窄/, `拒绝文案没告诉运营该怎么做:${msg}`);
});

test('#4 接线:导出接口走「导出全集」入参,不再经列表分页解析', () => {
  const route = read('src/app/api/admin/rounds/export/route.ts');
  assert.match(route, /exportMax:\s*ROUNDS_EXPORT_MAX/, '导出接口没用导出入参 —— 又会经分页解析回落成 20 行');
  assert.doesNotMatch(codeLines(route).join('\n'), /pageSize:/, '导出接口又传了 pageSize —— 分页解析超过 100 就回落成 20');
  const list = read('src/lib/adminRoundList.ts');
  const body = regionFrom(list, 'export async function listAdminRounds', '// ── 自研', 'listAdminRounds 开头的分页段');
  assert.match(body, /args\.exportMax\s*!==\s*undefined/, '列表取数没有分出「导出全集」那一支');
  assert.match(list, /exportRefusal\(total, args\.exportMax\)/, '列表取数没有在导出那一支判超限');
  assert.match(list, /throw new RoundsExportTooLargeError\(/, '超限没有抛业务拒绝(DomainError 子类)');
  assert.ok(ROUNDS_EXPORT_MAX > 100, '导出上限不比分页上限大 —— 那等于没有「导出全集」');
});

test('#4 页面:命中数超过导出上限时按钮置灰并说清原因,不是点了才弹一页报错', () => {
  const src = read('src/app/admin/rounds/RoundsTable.tsx');
  const header = regionFrom(src, '<AdminPageHeader', '<Card>', 'RoundsTable 页头');
  // 钉**判据构成那个分支**,不只是「这个名字在页头出现过」:证伪时把条件换成 `true ?`,
  // 光扫名字照样绿(Tooltip 的 title 里还留着它),而按钮永远不会置灰。
  assert.match(header, /exportRefusal\(pg\.total, ROUNDS_EXPORT_MAX\) === null \? \(/,
    '页头导出按钮没把「超限」判据接成分支 —— 超限时仍然可点,运营点进去看到的是一页原始报错');
  assert.match(header, /<Tooltip title=\{exportRefusal\(pg\.total, ROUNDS_EXPORT_MAX\)\}>/,
    '置灰的导出按钮没有悬停说明(或说明不是那句拒绝原话)');
  assert.match(header, /disabled>导出 CSV/, '超限那一支的按钮没有真的置灰');
  assert.match(header, /rounds\/export/, '导出入口不在页头了');
});

// ── #9 导出六列有值 + 状态中文 ──────────────────────────────────────────────

test('#9 带局内明细与启动来源的行:选项 / 赔率 / 每线注额×线数 / 对局 / IP / 设备 六列都有值', () => {
  // 行上的明细按**真实链路**产出:写侧 `parseRoundInfo` → 进库出库(JSON 往返)→ 读侧 `readStoredRoundInfo`
  // (T08:原来这里直接用写侧产出,绕过了读侧那一步 —— 读侧恒为 null 的缺陷因此在这条用例上看不见)。
  const legs = readStoredRoundInfo(JSON.parse(JSON.stringify(parseRoundInfo([{
    Match: 'Spain vs Germany', BetType: '1X2', Selection: 'Germany', OddsType: 'Decimal', Odds: 2.1,
    BetPerLine: '0.5', Lines: '20',
  }]))));
  assert.ok(legs, '前置:写 → 存 → 读 这条链读不回明细');
  const r = row({ roundInfo: legs, betIp: '203.0.113.7', betDevice: 'mobile' });
  const cols = roundsCsvColumns(480);
  for (const h of ['选项', '赔率', '每线注额×线数', '对局', '启动本局时的IP', '启动本局时的设备']) {
    const c = cols.find((x) => x.header === h);
    assert.ok(c, `导出没有「${h}」这一列`);
    const v = c!.pick(r);
    assert.ok(v !== null && v !== '', `「${h}」这一列是空的 —— 行上明明有值`);
  }
});

test('#9 导出不许再用 as 强转取行上不存在的字段(漏传就该编译不过)', () => {
  const src = codeLines(read('src/lib/adminRoundExport.ts')).join('\n');
  assert.doesNotMatch(src, /\bas \{/, '导出里又出现了 `as { … }` 强转 —— 缺字段会再次被掩盖');
});

test('#9 CSV「状态」列是中文,且与注单页状态列画出来的标签逐字相同(逐档,按来源分流)', () => {
  const stateCol = roundsCsvColumns(480).find((c) => c.header === '状态');
  assert.ok(stateCol, '导出没有「状态」列');
  // D-272(2026-09-15):ROUND_DRAW 按来源分流,所以这里**分开列**三方与自研两个 source,
  // 期望值也从 roundTagText 算(不再直接读 STATUS_TAGS[tag].text —— 那是不分来源的基础注册表)。
  const keys: Array<[RoundTagKey, Partial<AdminRoundRow>]> = [
    ['ROUND_WIN', { statusKey: 'ROUND_WIN' }],
    ['ROUND_DRAW', { statusKey: 'ROUND_DRAW' }], // source 默认 'provider'
    ['ROUND_DRAW', { statusKey: 'ROUND_DRAW', source: 'inhouse' }],
    ['ROUND_LOSE', { statusKey: 'ROUND_LOSE' }],
    ['ROUND_VOID', { statusKey: 'ROUND_VOID', source: 'inhouse' }],
    ['ROUND_REFUNDED', { statusKey: 'ROUND_REFUNDED' }],
    ['ROUND_PENDING', { statusKey: 'ROUND_PENDING', pendingOverdue: false }],
    ['ROUND_PENDING_OVERDUE', { statusKey: 'ROUND_PENDING', pendingOverdue: true }],
  ];
  for (const [tag, o] of keys) {
    const r = row(o);
    const v = stateCol!.pick(r);
    assert.equal(roundTagKey(r.statusKey, r.pendingOverdue), tag);
    const want = roundTagText(r.source, tag);
    assert.equal(v, want, `${tag}(source=${r.source}):CSV 写「${v}」而应为「${want}」`);
    assert.doesNotMatch(v ?? '', /ROUND_/, `${tag}(source=${r.source}):CSV 状态列输出了英文键`);
  }
});

test('D-272 接线:注单页状态列与详情抽屉都把来源传给了 roundTagText(逐处钉,不合并)', () => {
  const src = read('src/app/admin/rounds/RoundsTable.tsx');
  assert.match(src, /<StatusTag status=\{key\} text=\{roundTagText\(r\.source, key\)\} \/>/,
    '状态列没有按来源覆盖文案 —— 三方局会重新显示「已结算 · 平局」');
  assert.match(src, /<StatusTag status=\{detail\.statusKey\} text=\{roundTagText\(detail\.source, detail\.statusKey\)\} \/>/,
    '详情抽屉没有按来源覆盖文案');
});

test('D-272 导出:三方局的 ROUND_DRAW 说「已结算」,自研局仍说「已结算 · 平局」(正反两条)', () => {
  const stateCol = roundsCsvColumns(480).find((c) => c.header === '状态');
  assert.ok(stateCol, '导出没有「状态」列');
  const providerDraw = stateCol!.pick(row({ statusKey: 'ROUND_DRAW', source: 'provider' }));
  const inhouseDraw = stateCol!.pick(row({ statusKey: 'ROUND_DRAW', source: 'inhouse' }));
  assert.equal(providerDraw, PROVIDER_SETTLED_LABEL, '三方局导出的和局状态没有改成「已结算」');
  assert.doesNotMatch(providerDraw ?? '', /平局/, '三方局的导出状态还说「平局」');
  assert.equal(inhouseDraw, '已结算 · 平局', '自研局的和局状态被误改了');
});

test('#9 状态文案只有一份:STATUS_TAGS 的 ROUND_* 各项文案直接读纯层(逐档)', () => {
  const src = read('src/components/admin/index.tsx');
  for (const k of Object.keys(ROUND_TAG_TEXT) as RoundTagKey[]) {
    assert.match(src, new RegExp(`\\b${k}: \\{ color: '[a-z]+', text: ROUND_TAG_TEXT\\.${k} \\}`),
      `STATUS_TAGS.${k} 的文案不是读 ROUND_TAG_TEXT —— 页面与导出又变成两份`);
    assert.equal(STATUS_TAGS[k].text, ROUND_TAG_TEXT[k]);
  }
});

// ── #23 「有效投注」改名「输赢额」(D-247)——三个落点逐处钉 ─────────────────

test('#23 注单页列头叫「输赢额」', () => {
  const src = read('src/app/admin/rounds/RoundsTable.tsx');
  const cols = regionFrom(src, 'const columns:', 'const scrollX', 'RoundsTable 列定义');
  assert.match(cols, /title: '输赢额', dataIndex: 'effectiveStake'/, '列头没改成「输赢额」');
  assert.doesNotMatch(codeLines(cols).join('\n'), /有效投注/, '列定义里还叫「有效投注」');
});

test('#23 详情抽屉那一格叫「输赢额」', () => {
  const src = read('src/app/admin/rounds/RoundsTable.tsx');
  const drawer = regionFrom(src, '<Drawer', '</Drawer>', 'RoundsTable 详情抽屉');
  assert.match(drawer, /key: 'eff', label: '输赢额\(= \|净输赢\|\)'/, '抽屉那一格没改成「输赢额」');
  assert.doesNotMatch(codeLines(drawer).join('\n'), /有效投注/, '抽屉里还叫「有效投注」');
});

test('#23 CSV 表头叫「输赢额」', () => {
  const headers = roundsCsvColumns(480).map((c) => c.header);
  assert.ok(headers.includes('输赢额(=|净输赢|)'), `CSV 表头没有「输赢额」:${headers.join(' / ')}`);
  assert.ok(!headers.some((h) => h.includes('有效投注')), 'CSV 表头还叫「有效投注」');
});

/** 一行代码里既说「有效投注」又说「净输赢」—— 把 |净输赢| 叫有效投注的形状。 */
export function namesNetAsTurnover(line: string): boolean {
  return /有效投注/.test(line) && /净输赢/.test(line);
}

test('#23 扫描器自检:构造含旧说法的样本必须判中,正常说法不许误判', () => {
  assert.equal(namesNetAsTurnover("{ header: '有效投注(=|净输赢|)', pick: (r) => r.x },"), true);
  assert.equal(namesNetAsTurnover("label: '有效投注(= |净输赢|)',"), true);
  assert.equal(namesNetAsTurnover("label: '输赢额(= |净输赢|)',"), false);
  assert.equal(namesNetAsTurnover("sub='有效投注自动计提返水'"), false);
});

test('#23 全仓代码与文案里不再把 |净输赢| 叫「有效投注」', () => {
  const files = repoFiles(/^src\/.+\.tsx?$/);
  // 下限不写等号:扫描面塌了要红,长了不红
  assert.ok(files.length >= 300, `只扫到 ${files.length} 个源文件 —— 扫描面塌了`);
  assert.ok(files.includes('src/app/admin/rounds/RoundsTable.tsx'), '扫描面里没有注单页 —— 取集合的方式坏了');
  const bad: string[] = [];
  for (const f of files) {
    codeLines(read(f)).forEach((l) => { if (namesNetAsTurnover(l)) bad.push(`${f}: ${l.trim().slice(0, 80)}`); });
  }
  assert.deepEqual(bad, [], `还有地方把 |净输赢| 叫「有效投注」:\n${bad.join('\n')}`);
  void HERE;
});

// ── #15 SQL 版「待结算」要求局内有下注 ──────────────────────────────────────

test('#15 「算下注」的类型从悬单判定表派生,SQL 与纯层同一份', () => {
  assert.deepEqual(stakeTxnTypes(), ['BET']);
  const sql = read('src/lib/providerRoundsSql.ts');
  assert.match(sql, /stakeTxnTypes\(\)/, 'SQL 侧的「有下注」名单不是从 stakeTxnTypes 派生的');
  const pend = regionFrom(sql, 'function pendingExpr', '\n}', 'providerRoundsSql 的 pendingExpr');
  assert.match(pend, /return Prisma\.sql`\(a\.has_stake AND NOT a\.has_closing/,
    'pendingExpr 没要求局内有下注 —— 纯钱包动作会永久显示待结算');
});

// ── #22 抽屉两处文案 ────────────────────────────────────────────────────────

test('#22 cryptogame 局没有局内明细:说「我方暂未接入」,不许再说对方文档写明 optional', () => {
  const cg = roundInfoAbsentNote('cryptogame');
  assert.doesNotMatch(cg, /optional/i, `cryptogame 那句又把原因推给对方:${cg}`);
  assert.match(cg, /暂未接入/, `cryptogame 那句没说是我方没接:${cg}`);
  const eh = roundInfoAbsentNote('elitehubz');
  assert.notEqual(eh, cg, 'EliteHubz 与 cryptogame 用了同一句 —— 两家原因不同');
  for (const s of [cg, eh]) assert.doesNotMatch(s, /\*\*|`|右下角|左上角/, `文案带了 markdown 记号或方位词:${s}`);
});

test('#22 cryptogame 局没有启动来源:说「该供应商启动时未记录」,不是空白', () => {
  assert.match(launchSourceAbsentNote('cryptogame') ?? '', /启动时未记录/);
  assert.equal(launchSourceAbsentNote('elitehubz'), null, 'EliteHubz 启动时是记录的,缺值就画「—」');
});

test('#22 「我方接入了哪几家的明细 / 来源」与钱包写侧对得上', () => {
  const eh = read('src/integrations/elitehubz/wallet.ts');
  const cg = read('src/integrations/cryptogame/wallet.ts');
  assert.match(eh, /roundInfo: \(roundInfo/, 'EliteHubz 钱包不写局内明细了 —— 抽屉那句「对方选填」要跟着改');
  assert.match(eh, /betIp: launchRow/, 'EliteHubz 钱包不写启动来源了');
  assert.doesNotMatch(cg, /roundInfo:/, 'cryptogame 钱包开始写局内明细了 —— 抽屉那句「暂未接入」要跟着改');
  assert.doesNotMatch(cg, /betIp:/, 'cryptogame 钱包开始写启动来源了 —— 抽屉那句「启动时未记录」要跟着改');
});

test('#22 接线:抽屉两处空态都调纯层那两句', () => {
  const src = read('src/app/admin/rounds/RoundsTable.tsx');
  const drawer = regionFrom(src, '<Drawer', '</Drawer>', 'RoundsTable 详情抽屉');
  assert.match(drawer, /roundInfoAbsentNote\(detail\.provider\)/, '局内明细空态没调 roundInfoAbsentNote');
  assert.match(drawer, /launchSourceAbsentNote\(detail\.provider\)/, '启动来源空态没调 launchSourceAbsentNote');
  assert.doesNotMatch(codeLines(drawer).join('\n'), /optional/, '抽屉里还写着 optional');
});

// ── #33 悬单折叠补游戏码 + 排除已退役供应商 + 超时判据一份 ─────────────────

const T0 = new Date('2026-09-10T00:00:00Z');
const NOW = new Date('2026-09-15T00:00:00Z');
const txn = (o: Partial<PendingTxnLike>): PendingTxnLike => ({
  provider: 'pragmatic', tenantId: 't1', userId: 'u1', gameCode: 'pp:vs20',
  roundRef: 'R1', txRef: 'b1', type: 'BET', amount: 1000n, currency: 'USD', createdAt: T0, roundSettleTime: null,
  ...o,
});
const FAR = new Date(8.64e15);

test('#33 补游戏码:已退役 PP 的派彩行没写游戏码,补上之后与下注折成一局、判已结清', () => {
  const rows = [txn({}), txn({ type: 'WIN', txRef: 'w1', gameCode: null, createdAt: new Date(T0.getTime() + 60_000) })];
  const out = foldPendingRounds(rows, { cutoff: FAR, now: NOW });
  assert.deepEqual(out, [], '派彩行游戏码为空时没补码 —— 已结清的局又被判成悬单(运营点作废 = 再退一遍本金)');
});

test('#33 补游戏码只在「同供应商 + 同租户 + 同玩家 + 同局号」里补,跨玩家不补', () => {
  const rows = [txn({}), txn({ type: 'WIN', txRef: 'w1', gameCode: null, userId: 'u2' })];
  const filled = fillMissingRoundGameCodes(rows);
  assert.equal(filled[1].gameCode, null, '别的玩家的派彩被补上了这个玩家的游戏码');
  assert.equal(filled[0].gameCode, 'pp:vs20');
});

test('#33 补游戏码:同局号下两款游戏都有下注(对不上是哪一款)→ 不补,那条下文对两局都算', () => {
  const rows = [
    txn({}), txn({ txRef: 'b2', gameCode: 'pp:other' }),
    txn({ type: 'WIN', txRef: 'w1', gameCode: null }),
  ];
  assert.deepEqual(fillMissingRoundGameCodes(rows).map((r) => r.gameCode), ['pp:vs20', 'pp:other', null]);
  assert.deepEqual(foldPendingRounds(rows, { cutoff: FAR, now: NOW }), [],
    '认不出归属的下文没算进任何一局 —— 两局都会被报成悬单(方向是「不知道就别说它悬着」)');
});

test('#33 已退役供应商 = 不在能力表里(逐家从能力表派生)', () => {
  for (const p of Object.keys(PROVIDER_CAPS)) assert.equal(isRetiredProvider(p), false, `${p} 在册却被判成退役`);
  assert.equal(isRetiredProvider('pragmatic'), true);
  assert.equal(isRetiredProvider(''), true, '缺供应商名的行不许被当成在册供应商');
});

test('#33 悬单表:已退役供应商的局不列;在册供应商的真悬单照常列出', () => {
  const rows = [
    txn({ provider: 'pragmatic', txRef: 'p1', roundRef: 'RP' }),
    txn({ provider: 'elitehubz', gameCode: 'eh:PRGM_x', txRef: 'e1', roundRef: 'RE' }),
  ];
  const cutoff = pendingOverdueCutoff(NOW, 24);
  const listed = pendingTableRounds(rows, { cutoff, now: NOW });
  assert.deepEqual(listed.map((r) => r.provider), ['elitehubz']);
  // 对照:同一批行不过滤时退役那一局确实会进来 —— 否则上面那条在一个本来就判不进的夹具上恒真
  assert.equal(foldPendingRounds(rows, { cutoff, now: NOW }).length, 2, '前置:对照组没把退役局折出来,夹具失效');
});

test('#33 作废出口:已退役供应商拒,且拒绝发生在任何取数 / 记账之前', () => {
  assert.match(retiredProviderVoidRefusal('pragmatic') ?? '', /已退役/);
  assert.equal(retiredProviderVoidRefusal('elitehubz'), null);
  const lib = read('src/lib/pendingRounds.ts');
  const body = regionFrom(lib, 'export async function voidPendingRound', '\n}\n', 'voidPendingRound 函数体');
  const refuse = body.indexOf('retiredProviderVoidRefusal(provider)');
  assert.ok(refuse > 0, 'voidPendingRound 没调退役判定');
  for (const later of ['providerLimitsFor(', 'prisma.$transaction(', 'postJournal(']) {
    const at = body.indexOf(later);
    assert.ok(at > refuse, `退役判定排在「${later}」之后 —— 拒绝之前已经动了库`);
  }
  assert.match(body, /throw new PendingVoidError\(retired\)/, '退役判定命中后没有抛业务拒绝');
});

test('#33 接线:悬单表取数走 pendingTableRounds(不是裸折叠)', () => {
  const lib = read('src/lib/pendingRounds.ts');
  const view = regionFrom(lib, 'export async function pendingRoundsView', 'async function labelsFor', 'pendingRoundsView');
  assert.match(view, /pendingTableRounds\(all,/, '悬单表没走「排除已退役供应商」那一层');
  assert.doesNotMatch(view, /foldPendingRounds\(/, '悬单表又直接调裸折叠了');
});

test('#33 D-121 超时判据只有一份:刚好等于阈值那一刻,悬单表与注单页结论相同', () => {
  for (const h of [1, 24, 72]) {
    const cutoff = pendingOverdueCutoff(NOW, h);
    for (const d of [-1, 0, 1]) {
      const at = new Date(cutoff.getTime() + d);
      const inTable = foldPendingRounds([txn({ provider: 'elitehubz', gameCode: 'eh:PRGM_x', createdAt: at })], { cutoff, now: NOW }).length === 1;
      assert.equal(inTable, pendingOverdue(at, NOW, h),
        `阈值 ${h} 小时、偏 ${d}ms:悬单表说 ${inTable},注单页 pendingOverdue 说 ${pendingOverdue(at, NOW, h)}`);
    }
  }
  const spec = read('src/lib/pendingRoundsSpec.ts');
  assert.match(spec, /pendingOverdueAt\(g\.firstBetAt, input\.cutoff\)/, '悬单折叠没调注单页那一个边界比较');
});

test('#33 平台悬单面板:作废确认不再说「派彩会照常入账」,按 T01 之后的事实说', () => {
  const panel = read('src/app/platform/provider-settlement/PendingRoundsPanel.tsx');
  const modal = regionFrom(panel, '<Modal', '</Modal>', '悬单面板作废确认弹窗');
  assert.doesNotMatch(modal, /派彩或退款,会照常入账/, '作废确认还写着「派彩会照常入账」—— T01 起派彩被拒收');
  assert.match(modal, /拒收/, '作废确认没说派彩 / 完结 / 重新结算会被拒收');
  assert.match(modal, /退款/, '作废确认没说退款照常');
  const touched = regionFrom(panel, '作废之后对方又动了这一局">', '<AdminTable<TouchedRow>', '悬单面板「作废之后对方又动了」说明');
  assert.doesNotMatch(touched, /这几笔已经照常入账/, '「作废之后对方又动了」那一段还说每一笔都照常入账');
});

void roundsCsv;
