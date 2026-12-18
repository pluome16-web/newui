// 余额调节页展示纯层单测(T15 第③段,战役「对账优化」)。
// HTTP 那一端(隔离 / 权限 / 深链 / 逐字段 = 库)在 `scripts/e2e-recon-close-page.ts`;这里钉纯函数的每个分支。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  parseCloseQuery, closeDeepLinkQuery, closeHref, resolveRange, shiftDay, sheetAmountText, parseStoredItems, sheetRefLink,
  buildSheetView, outcomeCounts, channelLabel, CLOSE_MAX_SPAN_DAYS, CLOSE_PAGE_PATH, WITHDRAWAL_LINK_NOTE,
  type SheetRowInput, type SheetViewContext,
} from '../src/lib/reconBalanceSheetViewSpec';
import { SheetItemsBuilder, judgeSheet, itemsToJson } from '../src/lib/reconBalanceSheetSpec';
import { exceptionsDeepLinkFilters } from '../src/lib/reconExceptionDeepLinkSpec';
import { traceDeepLinkQuery } from '../src/lib/fundsTraceSpec';

const CK = 'crypto:ARBITRUM:0xabc';
const FK = 'fiat:sgpay';
const ALL = new Set(['recon.manage', 'withdrawals.view', 'deposits.view']);
const sp = (href: string) => Object.fromEntries(new URL(href, 'http://x').searchParams);

function ctx(over: Partial<SheetViewContext> = {}): SheetViewContext {
  return { granted: ALL, sweepHashes: new Map(), anchor: null, unbalancedExceptionId: null, versions: 1, ...over };
}
function row(over: Partial<SheetRowInput> = {}): SheetRowInput {
  return {
    id: 'sheet1', channelKey: CK, windowDate: '2026-09-20', cutoffAt: '2026-09-21T01:00:00.000Z', blockNumber: '123456',
    unit: 'USDT', decimals: 6, oursMinor: '1000000', theirsMinor: '1000000', openingMinor: null, itemsJson: [],
    outcome: 'BALANCED', unresolvedReason: null, coverageJson: null, createdAt: '2026-09-21T02:00:00.000Z', ...over,
  };
}

// ── 查询参数 ────────────────────────────────────────────────────────────────────
test('查询参数:合法的原样收;日期要成对、不倒挂、不超 31 天;通道与结论只收认得出的', () => {
  assert.deepEqual(parseCloseQuery({ from: '2026-09-01', to: '2026-09-07', channel: CK, outcome: 'UNBALANCED' }),
    { ok: true, query: { from: '2026-09-01', to: '2026-09-07', channelKey: CK, outcome: 'UNBALANCED' } });
  assert.deepEqual(parseCloseQuery({}), { ok: true, query: { from: null, to: null, channelKey: null, outcome: null } });
  const bad = (q: Record<string, string>) => { const r = parseCloseQuery(q); assert.equal(r.ok, false, JSON.stringify(q)); return r.ok ? '' : r.reason; };
  assert.match(bad({ from: '2026-9-1', to: '2026-09-07' }), /YYYY-MM-DD/);
  assert.match(bad({ from: '2026-02-30', to: '2026-03-01' }), /YYYY-MM-DD/, '不存在的日子也拒');
  assert.match(bad({ from: '2026-09-01' }), /一起给/);
  assert.match(bad({ from: '2026-09-08', to: '2026-09-07' }), /不能晚于/);
  assert.match(bad({ from: '2026-09-01', to: shiftDay('2026-09-01', CLOSE_MAX_SPAN_DAYS) }), /最多看 31 天/);
  assert.equal(parseCloseQuery({ from: '2026-09-01', to: shiftDay('2026-09-01', CLOSE_MAX_SPAN_DAYS - 1) }).ok, true, '恰好 31 天可以');
  assert.match(bad({ channel: 'sgpay' }), /认不出的通道/);
  assert.match(bad({ outcome: 'OK' }), /结论只能是/);
});

test('页面深链:参数不合法照常按默认范围打开(不报错);拼出来的地址读得回来', () => {
  assert.deepEqual(closeDeepLinkQuery({ from: 'x', to: 'y' }), { from: null, to: null, channelKey: null, outcome: null });
  assert.equal(closeHref({}), CLOSE_PAGE_PATH);
  const q = { from: '2026-09-01', to: '2026-09-02', channelKey: FK, outcome: 'UNRESOLVABLE' as const };
  assert.deepEqual(closeDeepLinkQuery(sp(closeHref(q))), q);
});

test('默认范围:以本租户最新一张表的日期为止往前 7 天;一张都没有用今天', () => {
  const q = { from: null, to: null, channelKey: null, outcome: null };
  assert.deepEqual(resolveRange(q, '2026-09-20', '2026-09-29'), { from: '2026-09-14', to: '2026-09-20' });
  assert.deepEqual(resolveRange(q, null, '2026-09-29'), { from: '2026-09-23', to: '2026-09-29' });
  assert.deepEqual(resolveRange({ ...q, from: '2026-01-01', to: '2026-01-02' }, '2026-09-20', '2026-09-29'), { from: '2026-01-01', to: '2026-01-02' });
  assert.equal(shiftDay('2026-03-01', -1), '2026-02-28');
});

// ── 金额与通道 ──────────────────────────────────────────────────────────────────
test('金额:加密按落表 decimals、千分位、负数带号;法币按币种;认不出的币种写最小单位不猜;null 仍是 null(调用方写「取不到」)', () => {
  assert.equal(sheetAmountText(1234567890n, 'USDT', 6), '1,234.56789 USDT');
  assert.equal(sheetAmountText('-1500000', 'USDT', 6), '-1.5 USDT');
  assert.equal(sheetAmountText(0n, 'USDT', 6), '0 USDT');
  assert.equal(sheetAmountText(123456n, 'CNY', null), '1,234.56 CNY');
  assert.equal(sheetAmountText(-5n, 'XYZ', null), '-5 XYZ(最小单位)');
  assert.equal(sheetAmountText(null, 'USDT', 6), null);
});

test('通道名:加密 = 链显示名 · 代币;法币 = 法币 · 通道', () => {
  assert.equal(channelLabel(CK, 'USDT'), 'Arbitrum One · USDT');
  assert.equal(channelLabel(FK, 'CNY'), '法币 · sgpay');
  assert.equal(channelLabel('weird', 'X'), 'weird');
});

// ── 调节项 JSON ─────────────────────────────────────────────────────────────────
test('itemsJson:第②段 itemsToJson 的产出原样读回;形状认不出 → null(不当成没有调节项)', () => {
  const b = new SheetItemsBuilder();
  b.add('in_transit_out', 30n, { type: 'withdrawal', id: 'w1' });
  b.add('exc:D04:token_frozen', null, { type: 'exception', id: 'e1' });
  const json = JSON.parse(JSON.stringify(itemsToJson(b.build())));
  const back = parseStoredItems(json)!;
  assert.equal(back.length, 2);
  assert.deepEqual(back.find((i) => i.kind === 'in_transit_out'), { kind: 'in_transit_out', label: '在途出 · 已扣款未上链', direction: '+', amountMinor: '30', count: 1, unknownAmountCount: 0, refs: [{ type: 'withdrawal', id: 'w1' }] });
  assert.equal(parseStoredItems({}), null);
  assert.equal(parseStoredItems([{ ...json[0], amountMinor: 30 }]), null, '金额必须是十进制字符串');
  assert.equal(parseStoredItems([{ ...json[0], direction: 'x' }]), null);
  assert.equal(parseStoredItems([{ ...json[0], refs: [{ type: 'address', id: '0x1' }] }]), null, '引用类型只收登记过的');
});

// ── 链接 ────────────────────────────────────────────────────────────────────────
test('链接:差错单 → 差错台 ?id=(读回就是那张单);提现 → 提现页 ?id= 带「切到全部」提示;充值单 / 归集 → 资金追踪深链;出金登记 → 余额粗核页签', () => {
  const c = ctx({ sweepHashes: new Map([['s1', '0xhash1']]) });
  const e = sheetRefLink({ type: 'exception', id: 'cmexc0000000001' }, c);
  assert.deepEqual(exceptionsDeepLinkFilters(sp(e.href!)), { id: 'cmexc0000000001' });
  assert.equal(new URL(e.href!, 'http://x').pathname, '/admin/reconciliation/exceptions');
  const w = sheetRefLink({ type: 'withdrawal', id: 'w1' }, c);
  assert.equal(w.href, '/admin/withdrawals?id=w1');
  assert.equal(w.note, WITHDRAWAL_LINK_NOTE);
  assert.match(w.note!, /全部/);
  assert.deepEqual(traceDeepLinkQuery(sp(sheetRefLink({ type: 'order', id: 'o1' }, c).href!)), { type: 'order', q: 'o1' });
  assert.deepEqual(traceDeepLinkQuery(sp(sheetRefLink({ type: 'sweep', id: 's1' }, c).href!)), { type: 'hash', q: '0xhash1' });
  const s2 = sheetRefLink({ type: 'sweep', id: 's2' }, c);
  assert.equal(s2.href, '/admin/sweep', '查不到哈希的归集退回资金归集页并写明单号');
  assert.match(s2.note!, /s2/);
  const m = sheetRefLink({ type: 'merchant_withdrawal', id: 'mw1' }, c);
  assert.equal(m.href, '/admin/reconciliation/fiat?tab=balance');
  assert.equal(m.short, 'mw1');
});

test('链接:没有提现 / 充值查看权限 → 不给链接,写明缺哪个权限;差错台与出金登记同页权限(recon.manage)照给', () => {
  const c = ctx({ granted: new Set(['recon.manage']) });
  const w = sheetRefLink({ type: 'withdrawal', id: 'w1' }, c);
  assert.equal(w.href, null);
  assert.match(w.note!, /需要「.+」权限/);
  assert.equal(sheetRefLink({ type: 'order', id: 'o1' }, c).href, null);
  assert.equal(sheetRefLink({ type: 'sweep', id: 's1' }, c).href, null);
  assert.ok(sheetRefLink({ type: 'exception', id: 'cmexc0000000001' }, c).href);
  assert.ok(sheetRefLink({ type: 'merchant_withdrawal', id: 'm1' }, c).href);
});

// ── 一张表 ──────────────────────────────────────────────────────────────────────
test('平:结论取落库 outcome;页面加总出的「对方 − 调节后我方」与判定纯层同一个值', () => {
  const b = new SheetItemsBuilder();
  b.add('in_transit_out', 30n, { type: 'withdrawal', id: 'w1' });
  b.add('sweep_in_transit', 10n, { type: 'sweep', id: 's1' });
  const j = judgeSheet({ channelKey: CK, oursMinor: 100n, theirsMinor: 125n, items: b.build(), anchorOpening: 5n });
  assert.equal(j.outcome, 'BALANCED');
  const v = buildSheetView(row({ oursMinor: 100n, theirsMinor: 125n, itemsJson: JSON.parse(JSON.stringify(itemsToJson(j.items))), decimals: 0 }),
    ctx({ anchor: { sheetId: 'a', windowDate: '2026-09-10' } }));
  assert.equal(v.outcome, 'BALANCED');
  assert.equal(v.outcomeText, '平');
  assert.equal(v.diffText, `${j.diffMinor} USDT`);
  assert.equal(v.adjustedText, `${j.adjustedMinor} USDT`);
  assert.equal(v.outcomeDetail, '调节后与对方相符');
});

test('期初口径 C:常驻项排最前、标签带起算日;起算日当天与之后说法不同;查不到起算日也要说出来', () => {
  const items = [{ kind: 'opening', label: '期初未解释差额', direction: '+', amountMinor: '7', count: 1, unknownAmountCount: 0, refs: [] },
    { kind: 'in_transit_out', label: 'x', direction: '+', amountMinor: '1', count: 1, unknownAmountCount: 0, refs: [] }];
  const later = buildSheetView(row({ itemsJson: [...items].reverse() }), ctx({ anchor: { sheetId: 'a', windowDate: '2026-09-10' } }));
  assert.equal(later.items[0].kind, 'opening');
  assert.equal(later.items[0].standing, true);
  assert.equal(later.items[0].label, '期初未解释差额(起算日 2026-09-10)');
  assert.match(later.items[0].why, /常驻项.*每天读回同一个值/);
  const onAnchor = buildSheetView(row({ windowDate: '2026-09-10', itemsJson: items }), ctx({ anchor: { sheetId: 'sheet1', windowDate: '2026-09-10' } }));
  assert.match(onAnchor.items[0].why, /本日就是起算日/);
  const lost = buildSheetView(row({ itemsJson: items }), ctx());
  assert.match(lost.items[0].label, /起算日那一行查不到/);
});

test('不平:结论格写差额,并给出 recon_unbalanced 差错单的直达链接', () => {
  const v = buildSheetView(row({ outcome: 'UNBALANCED', oursMinor: '1000000', theirsMinor: '3000000' }), ctx({ unbalancedExceptionId: 'cmexc0000000009' }));
  assert.equal(v.outcomeText, '不平');
  assert.equal(v.outcomeDetail, '对方 − 调节后我方 = 2 USDT');
  assert.deepEqual(exceptionsDeepLinkFilters(sp(v.unbalancedExceptionLink!.href!)), { id: 'cmexc0000000009' });
});

test('核不了:不显示成 0 或空白 —— 我方 / 对方写「取不到」、结论格写原因;落库没写原因也要说出来;不给调节后与差额', () => {
  const v = buildSheetView(row({ outcome: 'UNRESOLVABLE', oursMinor: null, theirsMinor: null, cutoffAt: null, blockNumber: null, unresolvedReason: '国库地址余额读取失败' }), ctx());
  assert.equal(v.outcomeText, '核不了');
  assert.equal(v.oursText, '取不到');
  assert.equal(v.theirsText, '取不到');
  assert.equal(v.outcomeDetail, '国库地址余额读取失败');
  assert.equal(v.cutoffAt, null);
  assert.match(v.cutoffNote!, /对方余额没取到/);
  assert.equal(v.adjustedText, null);
  assert.equal(v.diffText, null);
  const blank = buildSheetView(row({ outcome: 'UNRESOLVABLE', unresolvedReason: '  ' }), ctx());
  assert.match(blank.outcomeDetail, /没有写原因/);
  assert.equal(buildSheetView(row({ outcome: 'SOMETHING' }), ctx()).outcome, 'UNRESOLVABLE', '认不出的结论按核不了,不当平');
});

test('调节项:金额取不到的写「取不到」不写 0;部分取不到写明张数;附注项方向写「附注(不入式)」;超出引用上限的张数单列', () => {
  const v = buildSheetView(row({ outcome: 'UNRESOLVABLE', itemsJson: [
    { kind: 'in_transit_out', label: '在途出', direction: '+', amountMinor: '0', count: 2, unknownAmountCount: 2, refs: [{ type: 'withdrawal', id: 'w1' }] },
    { kind: 'exc:D02:amount_diff', label: '出款 · 金额不符', direction: '+', amountMinor: '5', count: 3, unknownAmountCount: 1, refs: [] },
    { kind: 'exc:D04:token_frozen', label: '被发行方冻结', direction: 'note', amountMinor: '0', count: 1, unknownAmountCount: 0, refs: [{ type: 'exception', id: 'cmexc0000000001' }] },
  ] }), ctx());
  const by = (k: string) => v.items.find((i) => i.kind === k)!;
  assert.match(by('in_transit_out').amountText, /^取不到/);
  assert.equal(by('in_transit_out').moreRefs, 1);
  assert.match(by('exc:D02:amount_diff').amountText, /\+ 1 张金额取不到/);
  assert.equal(by('exc:D04:token_frozen').directionText, '附注(不入式)');
  assert.equal(v.items[v.items.length - 1].kind, 'exc:D04:token_frozen', '附注排在入式项之后');
});

test('itemsJson 读不出 → 明写读不出,不当成没有调节项', () => {
  const v = buildSheetView(row({ itemsJson: { bad: true } }), ctx());
  assert.match(v.itemsError!, /读不出/);
  assert.equal(v.items.length, 0);
  assert.equal(v.adjustedText, null, '明细读不出就不加总');
});

test('覆盖说明:加密表列出国库实读 / 充值地址段 / D04 覆盖;缺键写「未记录」,不当 0 或全覆盖;法币没有这一块', () => {
  const full = buildSheetView(row({ coverageJson: { treasuryMinor: '2000000', depositSegmentMinor: '500000', d04RunId: 'r1', d04WindowDate: '2026-09-20', scannedCount: 8, expectedCount: 10, coverageDoubtCount: 1 } }), ctx());
  assert.deepEqual(full.coverage, { treasuryText: '2 USDT', depositSegmentText: '0.5 USDT', d04Text: '取自 2026-09-20 那一轮地址余额核对(D04)', coverageText: '8 / 10 个地址', doubtText: '1 个' });
  const empty = buildSheetView(row({ coverageJson: null }), ctx());
  assert.ok(Object.values(empty.coverage!).every((t) => t.includes('未记录')), JSON.stringify(empty.coverage));
  assert.equal(buildSheetView(row({ channelKey: FK, unit: 'CNY', decimals: null, blockNumber: null }), ctx()).coverage, null);
});

test('计数:平 / 不平 / 核不了各几张', () => {
  assert.deepEqual(outcomeCounts([{ outcome: 'BALANCED' }, { outcome: 'UNRESOLVABLE' }, { outcome: 'UNRESOLVABLE' }]), { BALANCED: 1, UNBALANCED: 0, UNRESOLVABLE: 2 });
});

// ── 接线 ────────────────────────────────────────────────────────────────────────
test('接线:页面与接口读同一个 loadClosePage、权限 recon.manage、租户只取会话;读层不现算(不 import 算表执行层)', () => {
  const page = readFileSync('src/app/admin/reconciliation/close/page.tsx', 'utf8');
  const route = readFileSync('src/app/api/admin/reconciliation/close/route.ts', 'utf8');
  assert.match(page, /pageGuard\('recon\.manage', \{ tenantOnly: true \}\)/);
  assert.match(page, /loadClosePage\(op\.tenantId!/);
  assert.match(route, /adminScope\('recon\.manage', \{ tenantOnly: true \}\)/);
  assert.match(route, /loadClosePage\(operator\.tenantId!/);
  const lib = readFileSync('src/lib/reconBalanceSheetPage.ts', 'utf8');
  assert.doesNotMatch(lib, /from '\.\/reconBalanceSheet'/, '调节页读层不许拖进算表执行层(读链 / 读订单 / 建单)');
  assert.match(lib, /findAnchorSheet\(prisma, tenantId, ck\)/, '起算日与算表同一个判据函数');
  assert.match(lib, /orderBy: CURRENT_SHEET_ORDER,/, '当前结论与自愈同一个排序');
  assert.match(readFileSync('src/lib/reconBalanceSheetRead.ts', 'utf8'), /where: \{ tenantId, channelKey, windowDate \},\s*orderBy: CURRENT_SHEET_ORDER,/);
  assert.match(readFileSync('src/lib/reconBalanceSheet.ts', 'utf8'), /const anchor = await findAnchorSheet\(tx, input\.tenantId, input\.channelKey\);/);
});
