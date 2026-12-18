import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RiskSeverity } from '@prisma/client';
import { regionFrom } from './sliceAt';
import { computeScore, type OpenFlagSignal, type Signals } from '../src/lib/riskProfile';

// ═════════════════════════════════════════════════════════════════════════════
// 风险档按「未结案件的类别」计分(2026-09-19 战役「风控与审计整改」批 2 · T23)
// PRD `docs/prd/2026-09-18-risk-case-model.md` §3.2 · §4 · §8
// ═════════════════════════════════════════════════════════════════════════════
//
// 改前:**每条**未处理标记都计分(高 20 / 中 8 / 低 2),外加「充值退单 × 20」与
// 「充提比 ≥ 80% +15」。默认阈值 60 下,一个每分钟下 $150 的**正常大户**约 8 分钟被判高风险 →
// 每笔提现强制人工 · 营销奖励被硬拦 · 群发被剔除(盘点 #3)。
//
// 改后:**看有几类未结案件,不看有几行** —— 同类多行(含 T22 之前留下的存量重复未结行)
// 只计一次、取该类里最高的严重度;「退单」「充提比」两项去掉;「新号大额充值」保留。
// **权重与阈值一个都没动**(PO 定 D-343 Q2:现在没有真实数据,不凭空校准)。
//
// 两层分开钉(少一层就会「算对了、接错地方」或者反过来):
// ① **行为**(本文件):纯函数喂真实形状跑 —— 纪律 ②ˣ,grep 证明不了判据此刻指的是什么;
// ② **接线**(`test/riskBandDualRead.test.ts`):五个读口径都经这一个 `computeScore`。
// 端到端(真下注 60 次 → 一个案件 → 低风险 → 提现与营销不被拦)在 `scripts/e2e-risk-band.ts`。

const ROOT = join(__dirname, '..');
const RISK_PROFILE_SRC = 'src/lib/riskProfile.ts';
/** 剥注释:注释里原样写着被扫的名字(「原来这里有充提比」),不剥的话负向断言恒真(纪律 ②′)。 */
const code = (rel: string) => readFileSync(join(ROOT, rel), 'utf8').split('\n')
  .filter((l) => { const t = l.trim(); return t && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*'); })
  .join('\n');
const PROFILE = code(RISK_PROFILE_SRC);

const DEFAULT_HIGH = 60; // 租户可配,平台默认(riskRulesSpec)

const flag = (type: string, severity: RiskSeverity): OpenFlagSignal => ({ type, severity });
/** 一个「干净」的信号:没有未结标记、老账号、零充值。逐项覆盖。 */
const sig = (p: Partial<Signals> = {}): Signals =>
  ({ openFlags: [], depositedCents: 0, ageDays: 400, ...p });
const scoreOf = (p: Partial<Signals>, high = DEFAULT_HIGH) => computeScore(sig(p), high).score;
const bandOf = (p: Partial<Signals>, high = DEFAULT_HIGH) => computeScore(sig(p), high).band;

// ── ① 每类只计一次 ───────────────────────────────────────────────────────────

test('①同一类型的多行未结标记只计一次(这条就是「正常大户被刷成高风险」的根治处)', () => {
  const one = scoreOf({ openFlags: [flag('large_bet', 'MEDIUM')] });
  const many = scoreOf({ openFlags: Array.from({ length: 60 }, () => flag('large_bet', 'MEDIUM')) });
  assert.equal(one, 8, '一条中档未结标记应为 8 分(中档权重没动)');
  assert.equal(many, 8,
    `同一类型 60 行算出了 ${many} 分 —— 按行数计分又回来了,大户每分钟一注几分钟就会被判高风险`);
  assert.equal(bandOf({ openFlags: Array.from({ length: 60 }, () => flag('large_bet', 'MEDIUM')) }), 'low',
    '同类刷 60 行仍必须是低风险档');
});

test('①同一类型内取**最高**严重度,不是第一条、也不是最低', () => {
  // 顺序刻意打乱:取第一条会得到 2(LOW),取最低会得到 2,取最高才是 20。
  const mixed = [flag('multi_account', 'LOW'), flag('multi_account', 'HIGH'), flag('multi_account', 'MEDIUM')];
  assert.equal(scoreOf({ openFlags: mixed }), 20,
    '同一类型里有 HIGH 时必须按 HIGH 计 20 分 —— 取到别的值说明没有取最高');
  // 反方向:高的在前、低的在后,不许被后面的覆盖成低。
  const highFirst = [flag('multi_account', 'HIGH'), flag('multi_account', 'LOW')];
  assert.equal(scoreOf({ openFlags: highFirst }), 20, '后面来一条低级的把案件算小了 —— 取的是最后一条,不是最高');
});

test('①多类叠加:高 + 中 + 低 = 30(每类各计一次)', () => {
  const three = [flag('large_bet', 'HIGH'), flag('pass_through', 'MEDIUM'), flag('chargeback', 'LOW')];
  assert.equal(scoreOf({ openFlags: three }), 20 + 8 + 2);
});

test('①事件型与行为型一视同仁(计分不看种类,只看「类型」这个分组键)', () => {
  // `chargeback` / `unanchored_credit` 是事件型,`large_bet` 是行为型 —— 三类三份分。
  const mixedKinds = [
    flag('large_bet', 'HIGH'), flag('large_bet', 'HIGH'),
    flag('chargeback', 'HIGH'),
    flag('unanchored_credit', 'HIGH'),
  ];
  assert.equal(scoreOf({ openFlags: mixedKinds }), 60,
    '三类高危 = 60;算出别的值说明事件型被当成另一套口径处理了');
});

test('①评分因子的文案按「类」说话(抽屉里那一行不许再让人去数告警行数)', () => {
  const { factors } = computeScore(sig({
    openFlags: [
      flag('large_bet', 'MEDIUM'), flag('large_bet', 'HIGH'), // 同类两行 → 一类,按 HIGH
      flag('pass_through', 'MEDIUM'),
      flag('chargeback', 'LOW'),
    ],
  }), DEFAULT_HIGH);
  const f = factors.find((x) => x.key === 'flags');
  assert.ok(f, '没有旗标因子');
  assert.equal(f!.points, 30);
  assert.equal(f!.label, '未结风险类别', '因子标题仍在说「告警条数」的口径');
  assert.equal(f!.detail, '3 类 · 高 1 · 中 1 · 低 1',
    `因子明细写成「${f!.detail}」—— 类数或分档数对不上,运营会照它去数行数`);
});

test('①没有未结标记 → 0 分、低档、无因子', () => {
  const r = computeScore(sig(), DEFAULT_HIGH);
  assert.deepEqual([r.score, r.band, r.factors.length], [0, 'low', 0]);
});

// ── ② 夹在 0–100 ─────────────────────────────────────────────────────────────

test('②分数夹在 0–100:六类高危 120 分 → 100', () => {
  const six = ['a', 'b', 'c', 'd', 'e', 'f'].map((t) => flag(t, 'HIGH'));
  assert.equal(scoreOf({ openFlags: six }), 100, '没有封顶到 100');
  assert.equal(bandOf({ openFlags: six }), 'high');
});

// ── ③ 阈值边界与租户改阈值 ───────────────────────────────────────────────────

test('③高档边界是「≥ 阈值」:恰好达阈算高,差一点算中(写成 > 会让恰好达阈的人被放行)', () => {
  const justAt = [flag('a', 'HIGH'), flag('b', 'HIGH'), flag('c', 'HIGH')]; // 60
  // 58:两类高 + 两类中 + 一类低。权重全是偶数,所以 59 这个分数取不到 ——
  // 「差一分」的等价形态就是这个 58(PRD §8 说的「59 / 60 边界」在本权重下落成 58 / 60)。
  const justUnder = [flag('a', 'HIGH'), flag('b', 'HIGH'), flag('c', 'MEDIUM'), flag('d', 'MEDIUM'), flag('e', 'LOW')];
  assert.equal(scoreOf({ openFlags: justAt }), 60);
  assert.equal(bandOf({ openFlags: justAt }), 'high', '恰好等于阈值必须是高档(判据是 >=,不是 >)');
  assert.equal(scoreOf({ openFlags: justUnder }), 58);
  assert.equal(bandOf({ openFlags: justUnder }), 'medium', '差 2 分却被判成高档');
});

test('③中档边界是「≥ 阈值的一半(四舍五入)」', () => {
  const at30 = [flag('a', 'HIGH'), flag('b', 'MEDIUM'), flag('c', 'LOW')]; // 30 = 60/2
  const at28 = [flag('a', 'HIGH'), flag('b', 'MEDIUM')]; // 28
  assert.equal(bandOf({ openFlags: at30 }), 'medium');
  assert.equal(bandOf({ openFlags: at28 }), 'low');
});

test('③租户把高风险阈值调到 40 / 80 时,中高两档跟着移动(要放宽就调这一格,不是改权重)', () => {
  const two = [flag('a', 'HIGH'), flag('b', 'HIGH')];   // 40
  const three = [flag('a', 'HIGH'), flag('b', 'HIGH'), flag('c', 'HIGH')]; // 60
  const four = [...three, flag('d', 'HIGH')];           // 80
  assert.equal(bandOf({ openFlags: two }, 40), 'high', '阈值 40 时 40 分应为高档');
  assert.equal(bandOf({ openFlags: [flag('a', 'HIGH')] }, 40), 'medium', '阈值 40 时 20 分应为中档(半阈 20)');
  assert.equal(bandOf({ openFlags: [flag('a', 'MEDIUM'), flag('b', 'MEDIUM')] }, 40), 'low', '阈值 40 时 16 分应为低档');
  assert.equal(bandOf({ openFlags: three }, 80), 'medium', '阈值 80 时 60 分只能是中档');
  assert.equal(bandOf({ openFlags: four }, 80), 'high', '阈值 80 时 80 分应为高档');
});

// ── ④ 「新号大额充值」仍在 ───────────────────────────────────────────────────

test('④「新号大额充值」保留:账户 2 天 + 已充 $1,000 → +10', () => {
  const { score, factors } = computeScore(sig({ ageDays: 2, depositedCents: 100_000 }), DEFAULT_HIGH);
  assert.equal(score, 10);
  assert.equal(factors.find((f) => f.key === 'newLargeDeposit')?.detail, '账户 2 天 · 已充 $1000');
});

test('④「新号大额充值」的两条边界各自成立(账户满 3 天不加 · 差一分钱不加)', () => {
  assert.equal(scoreOf({ ageDays: 3, depositedCents: 100_000 }), 0, '账户满 3 天仍在加分');
  assert.equal(scoreOf({ ageDays: 2, depositedCents: 99_999 }), 0, '不足 $1,000 仍在加分');
});

// ── ⑤ 去掉的那两项:结构上不可能再回来 ───────────────────────────────────────
//
// 纯函数层已经没有「退单笔数」「提现额」这两个入参,所以行为上喂不进去 ——
// 这一组钉的是**它们没有以别的形式偷偷回来**。真实数据下的回归(造 REVERSED 充值单、
// 造 90% 充提比 → 分数不变)在 `scripts/e2e-risk-band.ts` ⑧。

test('⑤权重表里不再有「充值退单」「充提比」两项', () => {
  const w = regionFrom(PROFILE, 'const W = {', '};', 'T23 权重表');
  assert.ok(!/chargeback/i.test(w), `权重表里「充值退单」又回来了:${w}`);
  assert.ok(!/passThrough/i.test(w), `权重表里「充提比」又回来了:${w}`);
  // 前置断言:三档旗标权重还在(切错范围会让上面两条恒真)
  assert.match(w, /flagHigh:\s*20/, '没切到权重表 —— 上面两条负向断言在空转');
  assert.match(w, /flagMedium:\s*8/);
  assert.match(w, /flagLow:\s*2/);
  assert.match(w, /newLargeDeposit:\s*10/);
});

test('⑤算分函数产出的因子恰为「未结风险类别」与「新号大额充值」两种', () => {
  // 只切算分函数这一段(切到下一个顶层导出为止)—— 整文件扫的话,别处出现同样的写法也会算进来。
  const body = regionFrom(PROFILE, 'export function computeScore', 'export async function scoreUsers', 'T23 算分函数');
  const keys = [...body.matchAll(/factors\.push\(\{\s*key:\s*'([a-zA-Z]+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(keys, ['flags', 'newLargeDeposit'],
    `算分因子变成了 ${keys.join(',')} —— 多一项 = 有人把去掉的那两项加回来了(或新增了没过 PO 的口径)`);
});

test('⑤批量算分不再为计分去查「退单笔数」与「提现求和」(查询也删干净,否则下一个人以为口径还在用)', () => {
  const body = regionFrom(PROFILE, 'export async function scoreUsers', 'export interface RiskProfile', 'T23 批量算分');
  assert.ok(!/REVERSED/.test(body), '批量算分里还在查 REVERSED 充值单');
  assert.ok(!/WITHDRAWAL/.test(body), '批量算分里还在求和提现');
  assert.match(body, /by: \['userId', 'type', 'severity'\]/,
    '未结标记的聚合没有按 type 分组 —— 「每类只计一次」拿不到类型就无从谈起');
  assert.match(body, /status: 'CREDITED'/, '充值总额的聚合被一起删掉了 —— 「新号大额充值」会永远不触发');
});

test('⑤抽屉的三个信息栏保留(它们是展示,不是计分):累计充值 · 累计提现 · 充值退单', () => {
  const body = regionFrom(PROFILE, 'export async function getRiskProfile', 'export async function riskBandOf', 'T23 单人画像');
  // 逐项各一条(纪律 ②⁷:合成「至少有一处」的话删掉其中一栏照样绿,而运营会少看到一格)
  assert.match(body, /depositedUsd:/, '抽屉少了「累计充值」');
  assert.match(body, /withdrawnUsd:/, '抽屉少了「累计提现」');
  assert.match(body, /chargebacks,/, '抽屉少了「充值退单」笔数');
  assert.match(body, /openFlags,/, '抽屉少了「待处理告警」(它仍是未结**行数**,口径不随计分改)');
});
