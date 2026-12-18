import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { RiskSeverity } from '@prisma/client';
import { dedupeSwallows, SEVERITY_RANK, SUSTAINED_PLAY_DEDUPE_MS } from '../src/lib/riskDedupeSpec';
import { regionFrom } from './sliceAt';

// **事件型**风控标记去重的判定口径(战役「风控与审计整改」T01;D-311 ① · D-312)。
//
// ⚠️ 勘误(2026-09-19,批 2 案件模型 T22):本文件原来管三种类型(大额投注 / 高频投注 / 大额中奖)。
// 前两种是**行为型**,已改走「案件累加」—— 它们的判定、接线与落点在 `test/riskCaseModel.test.ts`,
// 不在这里。这份文件从此只管**事件型**那条路径(窗口去重 + 每次新开一行),`sameOrLower` 只剩大额中奖一处。
//
// 三件事分开钉:
// ① 判定行为:喂真实形状(已有标记的严重度 + 这一次的严重度)跑纯函数,两个方向都断 ——
//    同级 / 更低级被吞 · 更高级不被吞 · 窗口里没有标记时不吞 · `any` 口径照旧有就吞;
// ② 接线(纪律 ②⁗):`raiseFlag` 的**事件型分支**真的调它,且喂的是这一次的严重度与调用方给的口径;
// ③ 大额中奖用 24 小时窗口 + 只吞同级或更低级;六合彩开奖后那条大奖标记(按期锚定)仍然没有去重窗;
//    其余类型不许顺手改成「升级不吞」(那会改掉 PO 没批的口径)。
// 行为端到端(大额中奖标记数随时间不增长、超 24 小时落新的一条、升级落新的一条并通知)
// 在 `scripts/e2e-risk-detection.ts` ⑫。

const ALL: RiskSeverity[] = ['LOW', 'MEDIUM', 'HIGH'];

// ── ① 判定行为 ────────────────────────────────────────────────────────────

test('严重度顺序:LOW < MEDIUM < HIGH(三档都排了)', () => {
  assert.deepEqual(Object.keys(SEVERITY_RANK).sort(), [...ALL].sort());
  assert.ok(SEVERITY_RANK.LOW < SEVERITY_RANK.MEDIUM && SEVERITY_RANK.MEDIUM < SEVERITY_RANK.HIGH);
});

test('窗口里没有未处理标记:两种口径都不吞(第一次命中必须落标记)', () => {
  for (const s of ALL) {
    assert.equal(dedupeSwallows([], s, 'any'), false, `any · ${s}:没有已有标记却被吞了`);
    assert.equal(dedupeSwallows([], s, 'sameOrLower'), false, `sameOrLower · ${s}:没有已有标记却被吞了`);
  }
});

test('sameOrLower:同级再命中被吞(持续地玩不刷标记)', () => {
  for (const s of ALL) assert.equal(dedupeSwallows([s], s, 'sameOrLower'), true, `${s} 之后又来 ${s},没被吞 —— 标记会随时间增长`);
});

test('sameOrLower:更低级命中被吞', () => {
  assert.equal(dedupeSwallows(['HIGH'], 'MEDIUM', 'sameOrLower'), true);
  assert.equal(dedupeSwallows(['HIGH'], 'LOW', 'sameOrLower'), true);
  assert.equal(dedupeSwallows(['MEDIUM'], 'LOW', 'sameOrLower'), true);
});

test('sameOrLower:**更高级命中不许被吞**(升级要让运营知道)', () => {
  assert.equal(dedupeSwallows(['MEDIUM'], 'HIGH', 'sameOrLower'), false, '中档之后来了高危,被吞了 —— 庄家敞口预警会失声');
  assert.equal(dedupeSwallows(['LOW'], 'MEDIUM', 'sameOrLower'), false);
  assert.equal(dedupeSwallows(['LOW', 'MEDIUM'], 'HIGH', 'sameOrLower'), false, '已有标记全都低于这一次,仍被吞了');
});

test('sameOrLower:已有标记里只要有一条不低于这一次就吞(升级那条落过之后,再来高危不重复落)', () => {
  assert.equal(dedupeSwallows(['MEDIUM', 'HIGH'], 'HIGH', 'sameOrLower'), true);
  assert.equal(dedupeSwallows(['LOW', 'HIGH'], 'MEDIUM', 'sameOrLower'), true);
});

test('any:窗口里有标记就吞,不看严重度(绑在单笔充值 / 提现上的类型口径不变)', () => {
  assert.equal(dedupeSwallows(['LOW'], 'HIGH', 'any'), true, 'any 口径也开始放行升级了 —— 改掉了 PO 没批的口径');
  assert.equal(dedupeSwallows(['MEDIUM'], 'MEDIUM', 'any'), true);
});

test('大额中奖的窗口是 24 小时', () => {
  assert.equal(SUSTAINED_PLAY_DEDUPE_MS, 24 * 3_600_000);
});

// ── ② 接线 ────────────────────────────────────────────────────────────────

/** 去掉注释行,守卫不认注释里提到的名字。 */
const RISK = readFileSync('src/lib/risk.ts', 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

test('接线:raiseFlag 的事件型分支用 dedupeSwallows 判,喂这一次的严重度与调用方给的口径(不传 = any)', () => {
  const body = regionFrom(RISK, 'async function raiseFlag(', '\n}\n', 'raiseFlag 本体');
  assert.match(body, /if \(dedupeSwallows\(existing\.map\(\(f\) => f\.severity\), args\.severity, args\.dedupeMode \?\? 'any'\)\) return false;/,
    'raiseFlag 不再用 dedupeSwallows 判去重(或喂错了参数)—— 纯函数写对了、接线断了,故障形态一模一样');
  assert.match(body, /select: \{ severity: true \}/, 'raiseFlag 取已有标记时没取严重度 —— 升级判定没有数据可用');
  assert.match(body, /status: 'OPEN', createdAt: \{ gte: since \}/, 'raiseFlag 的去重不再只看窗口内未处理的标记');
});

// 2026-09-19 批 2:`large_bet` / `bet_velocity` 两条已从这张表里去掉 —— 它们是行为型,
// 改走案件累加,**不再有去重窗**。「它们不许用回 24 小时窗」那一半没有丢,换了地方钉:
// `test/riskCaseModel.test.ts`「落点 · T01 去重窗」(那条同时正反两向断,大额中奖仍须引用)。
const SITES: Array<{ type: string; start: string; end: string }> = [
  { type: 'big_win(大额中奖 · evaluateBigWin)', start: 'export async function evaluateBigWin(', end: 'export interface BigWinVerdict' },
];

for (const s of SITES) {
  test(`③ ${s.type}:去重窗 24 小时 + 只吞同级或更低级`, () => {
    const site = regionFrom(RISK, s.start, s.end, `${s.type} 的 raiseFlag 调用`);
    assert.match(site, /dedupeWindowMs: SUSTAINED_PLAY_DEDUPE_MS\b/, `${s.type}:去重窗不再是 SUSTAINED_PLAY_DEDUPE_MS(24 小时)—— 正常大户会被刷成高风险`);
    assert.match(site, /dedupeMode: 'sameOrLower'/, `${s.type}:去重不再是「只吞同级或更低级」—— 升级会被吞掉`);
  });
}

test('③ 六合彩开奖后的大奖标记(按期锚定)仍然没有去重窗', () => {
  const inTx = regionFrom(RISK, 'export async function raiseBigWinFlagInTx(', '\n}\n', 'raiseBigWinFlagInTx');
  assert.doesNotMatch(inTx, /dedupeWindowMs|dedupeMode/, '六合彩那条大奖标记被加了去重窗 —— 开奖后在别的游戏中大奖会吞掉本期的');
});

test('③ 只有大额中奖那一处用「只吞同级或更低级」,其余事件型的口径不动', () => {
  // 批 2 之前是 3 处(大额投注 / 高频投注 / 大额中奖);前两种改走案件累加后只剩 1 处。
  const n = (RISK.match(/dedupeMode: 'sameOrLower'/g) ?? []).length;
  assert.equal(n, 1, `sameOrLower 出现 ${n} 处(应恰好 1 处:大额中奖)—— 别的事件型被顺手改了去重口径,或大额中奖那处丢了`);
});
