import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { windowLabel } from '../src/app/(promo)/promotions/PromotionsClient';
import { v2OfferSgDay, v2OfferWindowText } from '../src/components/v2/pages/offers/offersView';

// X15(§7 Q11 8②A · D-712):旧活动页 `/promotions` 的「截止 YYYY/MM/DD」按**新加坡时间**切日,
// 与 /v2 优惠页同一份函数 —— 新旧两页同一条活动的结束日期必须对得上(以新版口径为准)。
// 改前旧页把 ISO 串 `slice(0, 10)`,即按 UTC 切日:结束时刻落在新加坡 0–8 点时比 /v2 早一天。

const read = (p: string) => readFileSync(p, 'utf8');
const code = (src: string) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/[^\n'"`]*$/gm, '');

const LEGACY = 'src/app/(promo)/promotions/PromotionsClient.tsx';
const V2_VIEW = 'src/components/v2/pages/offers/offersView.ts';
const SHARED = '@/lib/singaporeTime';

const label = (endsAt: string | null) => windowLabel({ endsAt });

test('旧活动页截止日按新加坡时间:UTC 2026-12-22 17:30 = 新加坡 12/23 01:30 →「截止 2026/12/23」', () => {
  assert.equal(
    label('2026-12-22T17:30:00.000Z'),
    '截止 2026/12/23',
    '旧页截止日按 UTC 切日(截 ISO 串前 10 位,或共用函数的新加坡偏移没生效)—— 结束时刻落在新加坡 0–8 点时比 /v2 早一天',
  );
});

test('旧活动页截止日边界另一侧:UTC 2026-12-22 15:59 = 新加坡 12/22 23:59 →「截止 2026/12/22」(不许整体多加一天)', () => {
  assert.equal(label('2026-12-22T15:59:00.000Z'), '截止 2026/12/22', '新加坡 23:59 被切到了次日 —— 偏移加多了或按了别的时区');
  // 卡面写法不变:只到日、不带时区字样;没有结束时刻仍是「长期有效」。
  assert.equal(label(null), '长期有效');
});

// X21(PRD `2026-12-22-promo-window-tenant-days.md` §3.4):结束一侧两页都先减 1ms 再切日(`sgEndShownAt`)。
// 原期望「旧页 == v2OfferSgDay(结束时刻)」在 UTC 16:00:00.000(= 新加坡次日 00:00,新存法的结束时刻)那一刻不再成立 ——
// 那一刻要显示回前一天。所以对拍的对象换成 /v2 卡面时间行里**结束那一半**(同样经 `sgEndShownAt`)。
test('新旧两页同一时刻切出同一天(UTC 16:00 前后、跨年各一刻)', () => {
  const start = new Date('2026-12-01T00:00:00.000Z');
  for (const iso of ['2026-12-22T15:59:00.000Z', '2026-12-22T16:00:00.000Z', '2026-12-22T17:30:00.000Z', '2026-12-31T23:59:00.000Z']) {
    const v2End = v2OfferWindowText(start, new Date(iso)).split('-')[1];
    assert.equal(label(iso), `截止 ${v2End}`, `${iso}:旧页与 /v2 切出的结束日不同 —— 两页不是同一份口径`);
  }
  // 结束时刻恰为新加坡 00:00 → 两页都显示前一天(减 1ms)
  assert.equal(label('2026-12-22T16:00:00.000Z'), '截止 2026/12/22');
  assert.equal(v2OfferSgDay(new Date('2026-12-22T16:00:00.000Z')), '2026/12/23', '开始一侧(不减)仍按原时刻切日');
});

test('接线:旧页与 /v2 都从同一个共用模块取新加坡日期,旧页不再按 UTC 截 ISO 串', () => {
  const legacy = code(read(LEGACY));
  assert.doesNotMatch(legacy, /endsAt\.slice\(0,\s*10\)/, '旧页仍在按 UTC 切日(endsAt.slice(0, 10))');
  const importFrom = (src: string) => new RegExp(`import\\s*\\{[^}]*\\bsgDay\\b[^}]*\\}\\s*from\\s*'${SHARED}'`).test(src);
  assert.ok(importFrom(legacy), `旧页没有从 ${SHARED} 引 sgDay —— 不是与 /v2 同一份函数`);
  const v2 = code(read(V2_VIEW));
  assert.ok(new RegExp(`from\\s*'${SHARED}'`).test(v2), `/v2 offersView 没有从 ${SHARED} 引 —— 两边各算一份`);
  // /v2 那两个导出名留着(调用方不动),但函数体只转调共用函数,不自己再做偏移算术。
  assert.doesNotMatch(v2, /getUTC(FullYear|Month|Date|Hours|Minutes)\(/, '/v2 offersView 里还有自己的时区算术 —— 两份口径');
});
