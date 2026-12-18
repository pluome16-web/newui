import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import { stripComments } from './riskFlagWriteScan';
import { RISK_TYPE_LABELS, RISK_CASE_KIND, isBehaviorFlagType, type RiskFlagType } from '../src/lib/riskTypeLabels';
import {
  RISK_DETAIL_FIELDS, RISK_TYPES_WITHOUT_FLAG, RISK_DETAIL_EMPTY,
  renderRiskDetail, riskCaseDurationText, riskAgoText, riskTypesMissingDetailSpec,
  type RiskDetailField,
} from '../src/lib/riskDetailSpec';
import { riskListOrder } from '../src/lib/adminRiskList';

// 风控告警页:待处理排序 · 「持续」列 · 详情展开(2026-09-19 批 2 · T24,
// PRD `docs/prd/2026-09-18-risk-case-model.md` §3.3;roadmap 两行 D-306 ② / D-310 ①)。
//
// 四件事各钉各的(纪律 ②⁷:合成一条的话,删掉其中一处照样绿):
//   ① 排序:待处理「等待最久在前」· 其余两档不变 · 翻页稳定
//   ② 「持续」列:行为型「首次 → 最近」· 空回落首次 · 事件型占位 · 一格一段文字
//   ③ 详情字段表:按类型穷举 · 空登记只许那两种 · 每条格式自洽
//   ④ 详情渲染:喂**真实写入处的 detail 形状**跑(金额单位 / 租户时区 / 对冲逐位对齐 / 没登记的键)
//   ⑤ 接线:页面真的调纯层那两个函数,读侧真的把三个新字段放进返回体(纪律 ②⁗)

const ROOT = join(__dirname, '..');
const code = (f: string) => stripComments(readFileSync(join(ROOT, f), 'utf8'));
const PAGE = 'src/app/admin/risk/RiskClient.tsx';
const LIST = 'src/lib/adminRiskList.ts';

// ── ① 排序 ────────────────────────────────────────────────────────────────────
//
// 守卫**不 grep 源码里有没有 `'asc'`** —— 那证明不了此刻按什么排(纪律 ②ˣ)。
// 这里按 Prisma / Postgres 的语义**自己实现一遍排序**,拿 `riskListOrder` 的描述真排一次。
// 解释器与被验对象不同源:一边是 orderBy 声明,一边是按数据库语义写的比较器。

type Row = { id: string; severity: 'LOW' | 'MEDIUM' | 'HIGH'; createdAt: string };
/** Postgres 的 enum 按**声明顺序**比大小(`schema.prisma`:LOW < MEDIUM < HIGH)。 */
const SEV_RANK: Record<Row['severity'], number> = { LOW: 0, MEDIUM: 1, HIGH: 2 };

function applyOrder(rows: readonly Row[], order: ReadonlyArray<Record<string, unknown>>): Row[] {
  const keyOf = (r: Row, k: string): number | string =>
    k === 'severity' ? SEV_RANK[r.severity] : k === 'createdAt' ? Date.parse(r.createdAt) : r.id;
  return [...rows].sort((a, b) => {
    for (const clause of order) {
      const [k, dir] = Object.entries(clause)[0] as [string, 'asc' | 'desc'];
      const va = keyOf(a, k); const vb = keyOf(b, k);
      if (va === vb) continue;
      const cmp = va < vb ? -1 : 1;
      return dir === 'asc' ? cmp : -cmp;
    }
    return 0;
  });
}

/** 同严重度三条、创建时间各不同;另有同严重度同时刻的一簇(关联扫描一次建一簇的形状)。 */
const ROWS: readonly Row[] = [
  { id: 'f_new_high', severity: 'HIGH', createdAt: '2026-09-19T10:00:00.000Z' },
  { id: 'f_old_high', severity: 'HIGH', createdAt: '2026-09-01T10:00:00.000Z' },
  { id: 'f_mid', severity: 'MEDIUM', createdAt: '2026-09-18T10:00:00.000Z' },
  { id: 'f_low', severity: 'LOW', createdAt: '2026-09-20T10:00:00.000Z' },
];

test('① 待处理:严重度降序,同严重度里**等待最久的在前**(老的高危不再被新的挤到后面几页)', () => {
  const sorted = applyOrder(ROWS, riskListOrder('OPEN')).map((r) => r.id);
  assert.deepEqual(sorted, ['f_old_high', 'f_new_high', 'f_mid', 'f_low'],
    `待处理排序不对,实 ${JSON.stringify(sorted)} —— 高危里老的必须排在新的前面`);
});

test('① 已处理 / 全部:保持原来的时间降序(那两档是翻历史,最近的在前才顺手)', () => {
  for (const status of ['RESOLVED', 'ALL']) {
    const sorted = applyOrder(ROWS, riskListOrder(status)).map((r) => r.id);
    assert.deepEqual(sorted, ['f_new_high', 'f_old_high', 'f_mid', 'f_low'],
      `${status} 页签的排序被改动了 —— 本单只改「待处理」那一档`);
  }
});

test('① 两档的时间方向必须相反(与解析 / 排序实现无关的一条结构事实)', () => {
  const open = riskListOrder('OPEN');
  const done = riskListOrder('RESOLVED');
  assert.deepEqual(open[1], { createdAt: 'asc' }, '待处理没有按创建时间升序 —— 等待最久的不会在前');
  assert.deepEqual(done[1], { createdAt: 'desc' }, '已处理那一档的时间方向被动过了');
});

test('① 翻页稳定:同一时刻建出的一簇也有确定次序,两页之间不重不丢', () => {
  // 关联扫描一次给一簇账户各建一条:严重度与创建时刻完全相同,只有 id 不同。
  const cluster: Row[] = ['f_c1', 'f_c2', 'f_c3', 'f_c4'].map((id) => ({
    id, severity: 'HIGH', createdAt: '2026-09-10T08:00:00.000Z',
  }));
  for (const status of ['OPEN', 'RESOLVED']) {
    const order = riskListOrder(status);
    assert.equal(Object.keys(order[order.length - 1])[0], 'id', `${status} 的排序末尾没有补 id —— 同一簇在两页之间会重复或丢失`);
    const all = applyOrder(cluster, order).map((r) => r.id);
    const page1 = applyOrder(cluster, order).slice(0, 2).map((r) => r.id);
    const page2 = applyOrder(cluster, order).slice(2, 4).map((r) => r.id);
    assert.deepEqual([...page1, ...page2], all, `${status}:两页拼起来与全序不一致`);
    assert.equal(new Set([...page1, ...page2]).size, 4, `${status}:两页之间有重复`);
  }
});

// ── ② 「持续」列 ──────────────────────────────────────────────────────────────

test('② 行为型:显示「首次 → 最近一次」', () => {
  const t = riskCaseDurationText(true, 3 * 86_400_000, 5 * 60_000);
  assert.equal(t, '3 天前 → 5 分钟前', `实 ${t}`);
});

test('② 行为型且从未累加过(`lastHitAt` 为空):最近一次**回落首次**,渲染文字相同则只显示一段(2026-09-21 #35)', () => {
  const t = riskCaseDurationText(true, 2 * 3_600_000, null);
  // 首末渲染文字相同(都是「2 小时前」)没有信息量,只显示一段 —— 与「回落 createdAt 不写成刚刚」
  // 是两件事:这里验的是回落值本身对不对(仍是 2 小时前,不是刚刚),不是要不要用箭头连。
  assert.equal(t, '2 小时前', `实 ${t} —— 空时必须回落 createdAt,不许显示成「刚刚」之类的反话`);
});

test('② 事件型:一律占位「—」(按类型的种类判,不按 `lastHitAt` 是不是空判)', () => {
  // 关键形态:事件型**也可能**有 lastHitAt(将来误写 / 人工改库),照样不许显示「持续」。
  assert.equal(riskCaseDurationText(false, 3 * 86_400_000, 5 * 60_000), RISK_DETAIL_EMPTY);
  assert.equal(riskCaseDurationText(false, 3 * 86_400_000, null), RISK_DETAIL_EMPTY);
});

test('② 相对时间四档(与服务状况页的心跳措辞刻意不同,这里不可能「从未」)', () => {
  assert.equal(riskAgoText(30_000), '刚刚');
  assert.equal(riskAgoText(59_999), '刚刚');
  assert.equal(riskAgoText(60_000), '1 分钟前');
  assert.equal(riskAgoText(3_599_999), '59 分钟前');
  assert.equal(riskAgoText(3_600_000), '1 小时前');
  assert.equal(riskAgoText(86_399_999), '23 小时前');
  assert.equal(riskAgoText(86_400_000), '1 天前');
});

test('② 页面:「持续」那一格两档都只渲染一段文字(元素数量不许随数据变)', () => {
  const s = code(PAGE);
  // 起点锚点用 `key: 'duration'`,不用 `title: '持续'`(2026-09-21 #35 加了表头图例之后,
  // 那一列的 title 是 JSX 不再是字符串字面量)。
  const col = regionFrom(s, "key: 'duration',", "},\n    {", '「持续」列');
  assert.match(col, /width: COL\.datetime/, '「持续」列没写宽度 —— 没写 width 的列会吞掉大屏上多出来的全部宽度');
  assert.match(col, /riskCaseDurationText\(behavior, f\.createdAgoMs, f\.lastHitAgoMs\)/,
    '「持续」列没调纯层那个函数 —— 页面又自己算了一遍口径');
  assert.match(col, /isBehaviorFlagType\(f\.type\)/,
    '「持续」列不是按类型的种类判的 —— 按 `lastHitAt` 是不是空判的话,存量行为型行会被当成事件型');
  // 两档都落在同一个 `<span>` 里:分成两支各画各的,下一次改动很容易让其中一支多出个元素。
  assert.equal((col.match(/<span style=/g) ?? []).length, 1,
    '「持续」那一格有不止一处 span —— 一格里的元素数量必须恒定,没值时占位而不是换一种画法');
});

// ── ③ 详情字段表:按类型穷举 ──────────────────────────────────────────────────

test('③ 每种登记过的告警类型都有一条详情登记(集合相等,漏一种编译不过 + 这里再钉一次)', () => {
  assert.deepEqual(riskTypesMissingDetailSpec(), [], '有告警类型没登记详情字段');
  const labels = Object.keys(RISK_TYPE_LABELS).sort();
  const fields = Object.keys(RISK_DETAIL_FIELDS).sort();
  assert.ok(labels.length >= 19, `只解析出 ${labels.length} 种类型 —— 守卫多半在空转`);
  assert.deepEqual(fields, labels, '详情字段表与中文名登记表的类型集合不相等');
});

test('③ 空登记只许出现在「只作复核原因、不建标记」那两种上,且它们必须真的没有写入处', () => {
  const empty = (Object.keys(RISK_DETAIL_FIELDS) as RiskFlagType[]).filter((t) => RISK_DETAIL_FIELDS[t].length === 0);
  assert.deepEqual(empty.sort(), [...RISK_TYPES_WITHOUT_FLAG].sort(),
    '有类型的详情登记是空的却不在「不建标记」名单里 —— 那一类的告警在页面上会什么都看不到');
  // 反方向:名单里的两种若哪天真的开始建标记(出现 raiseFlag 调用),这条会红,提示把登记补上。
  const risk = code('src/lib/risk.ts');
  for (const t of RISK_TYPES_WITHOUT_FLAG) {
    assert.doesNotMatch(risk, new RegExp(`type: '${t}'`),
      `${t} 现在有 raiseFlag 写入处了 —— 它不再是「只作复核原因」,详情字段表要补上真实的键`);
  }
});

test('③ 每条登记自洽:minorUnits 带币种键 · enum 带值映射 · hedgePair 只给对冲告警 · 键与中文名都不空', () => {
  const seen = new Set<string>();
  let count = 0;
  for (const [type, fields] of Object.entries(RISK_DETAIL_FIELDS) as Array<[RiskFlagType, readonly RiskDetailField[]]>) {
    const keys = new Set<string>();
    for (const f of fields) {
      count++;
      assert.ok(f.key && f.label, `${type} 有登记项缺键名或中文名`);
      assert.ok(!keys.has(f.key), `${type} 的 ${f.key} 登记了两次 —— 展开区会出现两行一样的`);
      keys.add(f.key);
      assert.doesNotMatch(f.label, /[a-zA-Z_]{4,}/, `${type}.${f.key} 的「中文名」还是英文(${f.label})`);
      if (f.format === 'minorUnits') assert.ok(f.currencyKey, `${type}.${f.key} 用了 minorUnits 却没说币种在哪个键里`);
      if (f.format === 'enum') assert.ok(f.values && Object.keys(f.values).length > 0, `${type}.${f.key} 用了 enum 却没给值映射`);
      if (f.leadNoLabel) {
        assert.ok(f.lead, `${type}.${f.key} 写了 leadNoLabel 却不是 lead 字段 —— 那个选项只对格子里那一行有意义`);
        assert.equal(f.format, 'hedgePair', '只有对冲告警那一条允许在格子里省掉中文名(宽度是量出来的,见 riskDetailSpec 注释)');
      }
      if (f.format === 'hedgePair') {
        assert.equal(type, 'hedge_betting', 'hedgePair 是对冲告警专用的格式');
        assert.deepEqual([...(f.consumes ?? [])].sort(), ['amounts', 'sides'], 'hedgePair 没声明它吃掉 sides / amounts —— 两组数会在展开区再出现一次原始 JSON');
      }
      seen.add(f.format);
    }
  }
  assert.ok(count >= 50, `只遍历到 ${count} 个登记项 —— 守卫多半在空转`);
  // 每种格式都至少被用上一次:定义了没人用的格式说明登记漏了(或格式该删)。
  for (const fmt of ['usdCents', 'usdAmount', 'usdSuffixed', 'minorUnits', 'int', 'percent', 'time', 'bool', 'text', 'list', 'enum', 'hedgePair', 'ruleNames']) {
    assert.ok(seen.has(fmt), `格式 ${fmt} 没有任何登记项在用`);
  }
});

test('③ 行为型九种的详情登记都有「一眼要看的」字段(否则那一格是空的)', () => {
  for (const [type, kind] of Object.entries(RISK_CASE_KIND) as Array<[RiskFlagType, string]>) {
    if (kind !== 'behavior') continue;
    assert.ok(isBehaviorFlagType(type));
    assert.ok(RISK_DETAIL_FIELDS[type].some((f) => f.lead), `${type} 没有任何 lead 字段 —— 详情格会是「—」`);
  }
});

// ── ④ 详情渲染:喂真实写入处的 detail 形状 ────────────────────────────────────
//
// 每个 detail 都是照着写入处抄下来的形状(注释写明出处),不是编的。

/** 两个不同的时区格式化器:用来证明时间是**调用方给的口径**,不是渲染层自己取的。 */
const tz = (offsetMin: number) => ({
  dateTime: (v: string) => new Date(Date.parse(v) + offsetMin * 60_000).toISOString().slice(0, 16).replace('T', ' '),
});

test('④ 金额「分」→ 美元:过账套现的 depositedCents / wageredCents(`risk.ts` 的 pass_through 形状)', () => {
  const v = renderRiskDetail('pass_through', {
    depositedCents: '25000', wageredCents: '0', selfVoidedCents: '0', providerRefundedCents: '0',
    lotteryCanceledOrVoidedCents: '0', minWagerRatioPct: 80, windowHours: 24, withdrawalId: 'tx_1',
  }, tz(0));
  assert.match(v.lead, /窗口内充值 \$250\.00/, `实 ${v.lead} —— 分被当成美元直接显示了`);
  assert.match(v.lead, /其中已投注 \$0\.00/);
  assert.match(v.lead, /要求投注比例 80%/);
  assert.ok(v.rows.some((r) => r.label === '提现单号' && r.value === 'tx_1'), '提现单号没进展开区');
});

test('④ 金额「美元数」→ 美元:大额投注的 usd(`evaluateBetRisk` 的形状,注意它不是分)', () => {
  const v = renderRiskDetail('large_bet', { usd: 150.5, currency: 'USD', amount: '15050' }, tz(0));
  assert.match(v.lead, /^投注额 \$150\.50$/, `实 ${v.lead} —— 美元数被当成分了(会显示成 $1.50)`);
  assert.ok(v.rows.some((r) => r.label === '原始金额' && r.value === '150.50 USD'), `原始金额那一行不对:${JSON.stringify(v.rows)}`);
});

test('④ 非美元币种按币种显示,不硬拼美元(最小单位 + 该币种的小数位)', () => {
  const v = renderRiskDetail('large_deposit', { usd: 1000, currency: 'USDT', amount: '100000000000' }, tz(0));
  assert.ok(v.rows.some((r) => r.label === '原始金额' && r.value === '1000.00 USDT'),
    `USDT 那一行不对:${JSON.stringify(v.rows)} —— 加密币是 8 位最小单位,按分算会差一亿倍`);
  assert.doesNotMatch(v.rows.find((r) => r.label === '原始金额')!.value, /\$/, '非美元币种被拼上了美元符号');
});

test('④ 人工入账的旧写法 `"250.00 USD"` 也走同一个金额外壳', () => {
  const v = renderRiskDetail('manual_credit', {
    source: 'fiat_confirm', by: 'ops@t1', reason: '玩家补单', amountUsd: '250.00 USD', orderId: 'do_1', method: 'sgpay',
  }, tz(0));
  assert.match(v.lead, /入账金额 \$250\.00/, `实 ${v.lead}`);
  assert.ok(v.rows.some((r) => r.label === '来源' && r.value === '确认到账(法币)'), '来源代码没翻译成中文');
});

test('④ 时间按**调用方给的时区**渲染,不是渲染层自己算(两个时区给出不同结果)', () => {
  const detail = {
    provider: 'elitehubz', gameCode: 'g1', roundRef: 'r1', verb: 'win', cents: '12345',
    voidedAt: '2026-09-19T00:30:00.000Z', cause: 'manual_void',
  };
  const utc = renderRiskDetail('voided_round_credit', detail, tz(0)).rows.find((r) => r.label === '作废时间')!.value;
  const plus8 = renderRiskDetail('voided_round_credit', detail, tz(480)).rows.find((r) => r.label === '作废时间')!.value;
  assert.notEqual(utc, plus8, '两个时区渲染出同一个时刻 —— 时间没走调用方给的格式化器');
  assert.equal(utc, '2026-09-19 00:30');
  assert.equal(plus8, '2026-09-19 08:30');
  assert.ok(renderRiskDetail('voided_round_credit', detail, tz(0)).rows.some((r) => r.value === '我方人工作废'),
    'cause 的英文代码没翻译');
});

test('④ 对冲告警:A / B 是谁、押哪两面、各多少钱**直接展开在格子里**且逐位对齐', () => {
  // `buildHedgeAlert` 的真实形状:accounts / sides / amounts 三组按 A、B 逐位对应。
  const v = renderRiskDetail('hedge_betting', {
    drawId: 'd_1', play: 'BIG_SMALL', sides: ['BIG', 'SMALL'], accounts: ['alice_big', 'bob_small'],
    amounts: ['10000', '12000'], sharedWithdrawalAddress: true, why: '两个已关联的账户…',
  }, tz(0));
  // 格子里**不带「两边」这个前缀**(`leadNoLabel`):320px 的详情列上那三个字正好吃掉 B 的金额。
  assert.equal(v.lead, 'alice_big 押 BIG $100.00 / bob_small 押 SMALL $120.00',
    `实 ${v.lead} —— 名字 / 两面 / 金额必须直接在格子里,不能只留下「为什么是问题」`);
  // 展开区里仍然带中文名(那里不缺宽度)。
  assert.ok(v.rows.some((r) => r.label === '两边' && r.value.includes('alice_big 押 BIG')),
    `展开区里那一行丢了中文名:${JSON.stringify(v.rows)}`);
  // sides / amounts 被 hedgePair 吃掉,不许在展开区再以原始 JSON 出现一次。
  assert.ok(!v.rows.some((r) => r.label === 'sides' || r.label === 'amounts'),
    `sides / amounts 又在展开区原样出现了:${JSON.stringify(v.rows)}`);
  assert.ok(v.rows.some((r) => r.label === '为什么是问题'), '原因进了展开区才对');
});

test('④ 没登记的键:进展开区、按键名原样,**不进格子也不消失**', () => {
  const v = renderRiskDetail('chargeback', { chargebacks: 3, futureKey: 'abc', nested: { a: 1 } }, tz(0));
  assert.equal(v.lead, '退单 / 冲正笔数 3', `没登记的键挤进格子了:${v.lead}`);
  assert.ok(v.rows.some((r) => r.label === 'futureKey' && r.value === 'abc'), '没登记的键消失了');
  assert.ok(v.rows.some((r) => r.label === 'nested' && r.value === '{"a":1}'), '对象值的没登记键消失了');
});

test('④ 空 detail → 「—」;登记表里没有的类型 → 全部键原样兜底(不给空格子)', () => {
  assert.equal(renderRiskDetail('chargeback', {}, tz(0)).lead, RISK_DETAIL_EMPTY);
  assert.equal(renderRiskDetail('chargeback', null, tz(0)).lead, RISK_DETAIL_EMPTY);
  const legacy = renderRiskDetail('some_retired_type', { a: 1, b: 'x' }, tz(0));
  assert.equal(legacy.lead, 'a: 1 · b: x', `历史类型的兜底不对:${legacy.lead}`);
  assert.equal(legacy.rows.length, 2);
});

test('④ 多账户:关联账户名单展开在格子里,ip 为空时那一行不出现(不编一个值出来)', () => {
  const v = renderRiskDetail('multi_account', {
    count: 3, accounts: ['a', 'b', 'c'], ip: null, matchUa: false, sharedWithdrawalAddress: true, selfReferral: false,
  }, tz(0));
  assert.equal(v.lead, '关联账户数 3 · 关联账户 a、b、c', `实 ${v.lead}`);
  assert.ok(!v.rows.some((r) => r.label === '共用 IP'), 'ip 是 null 还渲染了一行');
  assert.ok(v.rows.some((r) => r.label === '共用提现地址' && r.value === '是'), 'true 没渲染成「是」');
  assert.ok(v.rows.some((r) => r.label === '互为推广关系' && r.value === '否'), 'false 被当成「没值」跳过了 —— 那是两回事');
});

test('④ 活动稽核:规则名展开,不把 `[{ruleId,ruleName}]` 原始 JSON 摆给运营看', () => {
  const v = renderRiskDetail('promo_review', {
    withdrawalId: 'tx_9', note: '首充活动要求人工过一遍', rules: [{ ruleId: 'r1', ruleName: '首充送 100%' }],
  }, tz(0));
  assert.match(v.lead, /活动规则 首充送 100%/, `实 ${v.lead}`);
  assert.doesNotMatch(v.lead, /ruleId/, '规则的原始 JSON 进了格子');
});

test('④ 欠款:负余额与阈值都按美元显示(负号在 $ 外面)', () => {
  const v = renderRiskDetail('negative_balance', {
    balanceCents: '-5000', debtCents: '5000', thresholdCents: '-1000', source: 'refund', refKey: 'tx_2',
  }, tz(0));
  assert.equal(v.lead, '欠款 $50.00', `实 ${v.lead}`);
  assert.ok(v.rows.some((r) => r.label === '当前余额' && r.value === '-$50.00'), `负余额显示不对:${JSON.stringify(v.rows)}`);
});

// ── ⑤ 接线(纪律 ②⁗:函数写对、接错地方,故障形态一模一样)────────────────────

test('⑤ 页面的详情格调纯层渲染,不再自己拼「键: 值」', () => {
  const s = code(PAGE);
  assert.match(s, /renderRiskDetail\(f\.type, detail, \{ dateTime: \(v\) => T\.dateTime\(v\) \}\)/,
    '详情格没调 renderRiskDetail,或没把**租户时区**的格式化器传进去');
  assert.doesNotMatch(s, /function renderDetail\(/, '页面里又有一份自己拼详情的函数了');
  assert.doesNotMatch(s, /\$\{k\}: \$\{val\}/, '页面又在拼「英文键: 值」了');
  // 悬停里要有全部事实(含没登记的键),否则「不许消失」那一条只在纯层成立、页面上看不到。
  // 终点锚点用 `title: '操作'`(2026-09-21 #34 把「详情」挪到了「时间」之后,原来的
  // `title: '时间'` 不再出现在「详情」列之后)。
  const col = regionFrom(s, "title: '详情'", "title: '操作'", '「详情」列');
  assert.match(col, /view\.rows\.map/, '悬停没有列出全部详情行 —— 没登记的键在页面上仍然看不见');
  assert.match(col, /width: COL_NOTE/, '详情列没写宽度或没取档位常量');
});

test('⑤ 读侧把三个新字段放进**返回体**(不是「文件里出现过这个字段名」)', () => {
  const s = code(LIST);
  const ret = regionFrom(s, 'flags: flags.map((f) => {', '\n  };\n}', '读侧返回体');
  for (const [field, src] of [
    ['lastHitAt', 'f.lastHitAt ? f.lastHitAt.toISOString() : null'],
    ['createdAgoMs', 'now - f.createdAt.getTime()'],
    ['lastHitAgoMs', 'f.lastHitAt ? now - f.lastHitAt.getTime() : null'],
  ]) {
    assert.ok(ret.includes(`${field}: ${src},`), `读侧返回体里没有 ${field} —— 页面拿不到,「持续」列就是空的`);
  }
  // 两个 ago 必须用**同一个** now:各取一次的话「首次」与「最近」会差出几毫秒。
  assert.equal((s.match(/const now = Date\.now\(\);/g) ?? []).length, 1, '读侧不止一处取「此刻」');
});

test('⑤ 列表查询真的用 riskListOrder,页面不再自带一份排序', () => {
  const s = code(LIST);
  assert.match(s, /orderBy: riskListOrder\(status\),/, 'findMany 没用 riskListOrder —— 排序口径又落回查询里那一行');
  assert.equal((s.match(/severity: 'desc'/g) ?? []).length, 2, 'severity 排序出现的次数不对 —— 口径只许在 riskListOrder 里写');
});

test('⑤ 页面首渲染不自己取「此刻」(服务端直出与浏览器算出不同值 = 水合失败)', () => {
  const s = code(PAGE);
  assert.doesNotMatch(s, /Date\.now\(\)/, '页面里出现了 Date.now() —— 相对时间的基准必须由服务端给(读侧的 ago 毫秒)');
  assert.doesNotMatch(s, /new Date\(\)/, '页面里出现了 new Date() —— 同上');
});
