import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  APPROVAL_ACTIONS, APPROVAL_ACTION_KEYS, DEFAULT_REQUIRED_APPROVERS,
  isRequirementUnreachable, maxFeasibleRequired, parseApprovalConfig, soloRelaxExit,
} from '../src/lib/approvalSpec';
import {
  applyRelaxItems, configPathSegments, leafOf, mismatchMessage, pathMismatches,
  relaxInFlightMessage, relaxSummaryText, sameLeaf, soloExitNotice, splitWeakenedSave, weakenedPathLabel, writeLeaf,
  type RelaxItem,
} from '../src/lib/controlRelaxSpec';
import { describeTenantSave, isRelaxInFlightError } from '../src/lib/tenantSaveResult';
import type { WeakenedItem } from '../src/lib/controlWeakening';
import { regionFrom } from './sliceAt';

// 「放松管控」审批接线(战役「风控与审计整改」T13b,PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.3)。
//
// 判定层(锁死出口 / 拆分 / 逐路径比对)是纯函数 —— **喂真实配置形状跑一遍**,不 grep 源码(纪律 ②ˣ);
// 接线另有源码断言钉调用点(纯函数写对、接错地方,故障形态一模一样,纪律 ②⁗)。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 剥注释:负向断言命中注释就是永远为真的空转(本项目踩过三次)。 */
const code = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

const cfgOf = (enabled: boolean, required: Record<string, number> = {}) =>
  parseApprovalConfig({ enabled, required });

const W = (path: string, label = path, from = 'a', to = 'b'): WeakenedItem => ({
  path, label, dir: 'up', before: undefined, after: undefined, from, to, why: 'test',
});

// ══ ① 锁死出口:什么时候允许单人直接改审批设置 ═══════════════════════════════════════
test('① 凑得齐的上限 = 在职审批人 − 1,下限 0(提交人不能批自己的)', () => {
  assert.equal(maxFeasibleRequired(0), 0);
  assert.equal(maxFeasibleRequired(1), 0, '只剩一名审批人时,任何 >0 的要求都凑不齐');
  assert.equal(maxFeasibleRequired(3), 2);
  assert.equal(isRequirementUnreachable(0, 0), false, 'required = 0(该类不需要审批)永远凑得齐');
  assert.equal(isRequirementUnreachable(1, 1), true);
  assert.equal(isRequirementUnreachable(2, 3), false, '3 人里提交人不能批自己,最多凑 2 —— 要 2 人正好凑得齐');
  assert.equal(isRequirementUnreachable(3, 3), true, '要 3 人而只有 3 名审批人(提交人在其中)—— 凑不齐');
});

/** 「每一类各有 n 个人批得了」。T14 起批准权限按动作配,所以凑不凑得齐是**逐类**判的;
 *  这里的测试都只关心「人数够不够」,所以给一张各类相同的表。 */
const C = (n: number): Record<string, number> => Object.fromEntries(APPROVAL_ACTION_KEYS.map((k) => [k, n]));

test('① 凑得齐时调低人数**必须走审批**(这是出口最容易被放宽的地方)', () => {
  const prev = cfgOf(true, { 'user.adjust': 2 });
  const next = cfgOf(true, { 'user.adjust': 1 });
  // 4 名审批人 → 最多凑 3 → 现在要 2 人,凑得齐 → 没有锁死,不给出口
  assert.equal(soloRelaxExit('approvals.required.user.adjust', prev, next, C(4)), false);
});

test('① 凑不齐时可以单人调低到凑得齐的数;调到仍然凑不齐的中间值不给出口', () => {
  const prev = cfgOf(true, { 'user.adjust': 8 });
  // 4 名审批人 → 最多凑 3
  assert.equal(soloRelaxExit('approvals.required.user.adjust', prev, cfgOf(true, { 'user.adjust': 3 }), C(4)), true);
  assert.equal(soloRelaxExit('approvals.required.user.adjust', prev, cfgOf(true, { 'user.adjust': 5 }), C(4)), false,
    '调到 5 仍然凑不齐 —— 锁没解开,不算自救');
});

test('① 凑得齐的数是 0(只剩一名 / 没有审批人)时,可以单人把这一类关掉', () => {
  const prev = cfgOf(true, { 'user.adjust': 1 });
  assert.equal(soloRelaxExit('approvals.required.user.adjust', prev, cfgOf(true, { 'user.adjust': 0 }), C(1)), true,
    '只剩一名审批人:把这一类调到 0(关掉该类)是 PRD 明写允许的唯一自救');
  assert.equal(soloRelaxExit('approvals.required.user.adjust', prev, cfgOf(true, { 'user.adjust': 1 }), C(1)), false,
    '没调低就不是放松,更谈不上出口');
});

// ⚠️ **口径 2026-09-20 由 A 改成 B**(台账 D-341,PO 拍板;T14 落地)。
// 原来是字面的「所有类都凑不齐才许单人关」,现在只看**「放松管控」这一类本身凑不齐** ——
// 关总开关这件事自己就要经它批,它凑不齐 = 这条自救路径被堵死了,而别的类配成什么与它无关。
test('① 关总开关(Q8 = B):看的是「放松管控」这一类凑不凑得齐', () => {
  const allOne = Object.fromEntries(APPROVAL_ACTION_KEYS.map((k) => [k, 1]));
  // 0 名审批人 → 「放松管控」凑不齐 → 单人可关总开关
  assert.equal(soloRelaxExit('approvals.enabled', cfgOf(true, allOne), cfgOf(false, allOne), C(0)), true);
  // 5 名审批人 → 「放松管控」凑得齐 → 关总开关仍要审批
  assert.equal(soloRelaxExit('approvals.enabled', cfgOf(true, allOne), cfgOf(false, allOne), C(5)), false,
    '凑得齐时关总开关仍要审批 —— 否则一个人先关闸、再调松别的,整套放松管控当场失效');
});

test('① 关总开关(Q8 = B):别的类凑不凑得齐**不影响**这条自救路径', () => {
  const allOne = Object.fromEntries(APPROVAL_ACTION_KEYS.map((k) => [k, 1]));
  // 「调整用户余额」配了一个永远凑不齐的数,而「放松管控」凑得齐 → 仍要审批(A 与 B 在这里同值,
  // 钉住的是「别人凑不齐不该变成关总开关的理由」)
  const otherStuck = { ...allOne, 'user.adjust': 9 };
  assert.equal(soloRelaxExit('approvals.enabled', cfgOf(true, otherStuck), cfgOf(false, otherStuck), C(5)), false);

  // **这一条是 A 与 B 的分水岭**:PRD 里的极端组合 —— 没有审批人 + 某一类被配成 0。
  // 「提现放行」配 0(required = 0 永远凑得齐)于是 A 判「不是所有类都凑不齐」→ 不给出口,
  // 而「放松管控」那一类根本没人批得动,总开关从此关不掉、整个租户锁死。B 放行。
  const someZero = { ...allOne, 'withdrawal.approve': 0 };
  assert.equal(soloRelaxExit('approvals.enabled', cfgOf(true, someZero), cfgOf(false, someZero), C(0)), true,
    '没有审批人 + 某类配成 0:B 必须放行,否则这个租户再也关不掉审批闸');
});

test('① 关总开关(Q8 = B):「放松管控」自己配成 0 时凑得齐 —— 不给单人出口', () => {
  // required = 0 = 这一类不需要审批,`isRequirementUnreachable` 恒 false;
  // 而这时关总开关本来就不经审批,不需要出口。
  const relaxOff = { ...Object.fromEntries(APPROVAL_ACTION_KEYS.map((k) => [k, 3])), 'control.relax': 0 };
  assert.equal(soloRelaxExit('approvals.enabled', cfgOf(true, relaxOff), cfgOf(false, relaxOff), C(0)), false);
});

test('① 别的路径一律没有单人出口(资金闸 / 风控规则不会把租户锁死)', () => {
  const prev = cfgOf(true, {});
  for (const p of ['adjustLimits.maxPerTxCents', 'risk.largeBet.enabled', 'withdrawal.autoApprove', 'approvals.required.不存在的动作']) {
    assert.equal(soloRelaxExit(p, prev, prev, C(0)), false, `${p} 不该有单人出口`);
  }
});

// ══ ② 路径分段:`approvals.required.<动作key>` 的 key 自己带点 ═══════════════════════
test('② 审批人数的路径只切三段(动作 key 里的点不是层级),其余路径按点切', () => {
  assert.deepEqual(configPathSegments('approvals.required.withdrawal.approve'), ['approvals', 'required', 'withdrawal.approve']);
  assert.deepEqual(configPathSegments('approvals.required.deposit.manualCredit'), ['approvals', 'required', 'deposit.manualCredit']);
  assert.deepEqual(configPathSegments('approvals.enabled'), ['approvals', 'enabled']);
  assert.deepEqual(configPathSegments('risk.largeBet.thresholdUsd'), ['risk', 'largeBet', 'thresholdUsd']);
});

test('② 读写一条带点的审批人数路径,真的落在 `approvals.required` 里(切错会写进一个不存在的嵌套层且不报错)', () => {
  const cfg: Record<string, unknown> = { approvals: { enabled: true, required: { 'withdrawal.approve': 2 } } };
  assert.deepEqual(leafOf(cfg, 'approvals.required.withdrawal.approve'), { set: true, value: 2 });
  writeLeaf(cfg, 'approvals.required.withdrawal.approve', { set: true, value: 3 });
  assert.equal((((cfg.approvals as Record<string, unknown>).required) as Record<string, number>)['withdrawal.approve'], 3);
  assert.equal(Object.keys(cfg).length, 1, '写到了别的顶层键上');
});

test('② 审批人数按**有效值**比,不按原始 JSON 值比(缺这个键 = 平台默认,生效完全一样)', () => {
  const missing: Record<string, unknown> = { approvals: { enabled: true, required: {} } };
  const explicit: Record<string, unknown> = { approvals: { enabled: true, required: { 'user.adjust': DEFAULT_REQUIRED_APPROVERS } } };
  assert.ok(sameLeaf(leafOf(missing, 'approvals.required.user.adjust'), leafOf(explicit, 'approvals.required.user.adjust')),
    '按原始值比会把一张没人动过的单判成「被改过」而作废');
});

// ══ ③ 拆分:收紧立即生效、放松还原成改前值 ══════════════════════════════════════════
test('③ 闸关时全部直接生效,不产生要转审批的项', () => {
  const before = { adjustLimits: { maxPerTxCents: 1000 } };
  const next = { adjustLimits: { maxPerTxCents: 9999 } };
  const r = splitWeakenedSave({ before, next, weakened: [W('adjustLimits.maxPerTxCents')], gateOpen: false, approverCounts: C(5) });
  assert.equal(r.pending.length, 0);
  assert.equal(r.applied.length, 1);
  assert.deepEqual(r.config, next, '闸关时写库的就是请求想写的那一份');
});

test('③ 闸开 · 收紧与放松混在一次保存里:收紧照常落库,放松被还原成改前值', () => {
  const before = { adjustLimits: { maxPerTxCents: 1000 }, gameLimits: { maxBetCents: 500 } };
  const next = { adjustLimits: { maxPerTxCents: 9999 }, gameLimits: { maxBetCents: 100 } };
  const r = splitWeakenedSave({
    before, next, weakened: [W('adjustLimits.maxPerTxCents', '单笔调整余额上限', '$10.00', '$99.99')],
    gateOpen: true, approverCounts: C(5),
  });
  assert.deepEqual(r.config.gameLimits, { maxBetCents: 100 }, '收紧的那一项没有立即生效 —— 加固被押到了批准之后');
  assert.deepEqual(r.config.adjustLimits, { maxPerTxCents: 1000 }, '放松的那一项没有被还原成改前值');
  assert.equal(r.pending.length, 1);
  assert.equal(r.pending[0].path, 'adjustLimits.maxPerTxCents');
  assert.equal(r.pending[0].beforeSet, true);
  assert.equal(r.pending[0].before, 1000);
  assert.equal(r.pending[0].after, 9999);
  assert.deepEqual(r.soloPaths, []);
});

test('③ 改前是「未设」的,还原成**删掉那个键**,不是写 null(留空 = 回退平台默认,null 是非法值)', () => {
  const before: Record<string, unknown> = {};
  const next = { adjustLimits: { maxPerTxCents: 9999 } };
  const r = splitWeakenedSave({ before, next, weakened: [W('adjustLimits.maxPerTxCents')], gateOpen: true, approverCounts: C(5) });
  assert.equal('adjustLimits' in r.config, false, '中间层空了要一并删掉,「没配过」与「配成默认值」必须可区分');
  assert.equal(r.pending[0].beforeSet, false);
  assert.equal('before' in r.pending[0], false, '「未设」不许写成 before: null —— JSON 里两者含义不同');
});

test('③ 同一叶子在判定里出现两次,只处理一次', () => {
  const before = { adjustLimits: { maxPerTxCents: 1000 } };
  const next = { adjustLimits: { maxPerTxCents: 9999 } };
  const dup = [W('adjustLimits.maxPerTxCents'), W('adjustLimits.maxPerTxCents')];
  const r = splitWeakenedSave({ before, next, weakened: dup, gateOpen: true, approverCounts: C(5) });
  assert.equal(r.pending.length, 1);
});

test('③ 走了单人锁死出口的那几项直接生效、不进审批单,并被点名登记', () => {
  const allOne = Object.fromEntries(APPROVAL_ACTION_KEYS.map((k) => [k, 1]));
  const before = { approvals: { enabled: true, required: allOne } };
  const next = { approvals: { enabled: true, required: { ...allOne, 'user.adjust': 0 } } };
  const r = splitWeakenedSave({
    before, next, weakened: [W('approvals.required.user.adjust')], gateOpen: true, approverCounts: C(1),
  });
  assert.equal(r.pending.length, 0, '凑不齐时调到凑得齐的数应当单人放行');
  assert.deepEqual(r.soloPaths, ['approvals.required.user.adjust']);
  assert.equal((((r.config.approvals as Record<string, unknown>).required) as Record<string, number>)['user.adjust'], 0);
});

// ══ ④ 逐路径比对:批的是内容 ════════════════════════════════════════════════════════
const item = (path: string, label: string, before: unknown, after: unknown): RelaxItem => ({
  path, label, from: String(before), to: String(after),
  beforeSet: before !== undefined, ...(before !== undefined ? { before } : {}),
  afterSet: after !== undefined, ...(after !== undefined ? { after } : {}),
});

test('④ 全部一致 → 没有不匹配项', () => {
  const cfg = { adjustLimits: { maxPerTxCents: 1000 }, gameLimits: { maxBetCents: 500 } };
  const items = [item('adjustLimits.maxPerTxCents', '单笔调整余额上限', 1000, 9999), item('gameLimits.maxBetCents', '单笔最高投注', 500, 800)];
  assert.deepEqual(pathMismatches(cfg, items), []);
});

test('④ 某一条被别人改过 → 点名那一条,并说出现在是什么', () => {
  const cfg = { adjustLimits: { maxPerTxCents: 2222 }, gameLimits: { maxBetCents: 500 } };
  const items = [item('adjustLimits.maxPerTxCents', '单笔调整余额上限', 1000, 9999), item('gameLimits.maxBetCents', '单笔最高投注', 500, 800)];
  const bad = pathMismatches(cfg, items);
  assert.equal(bad.length, 1);
  assert.equal(bad[0].path, 'adjustLimits.maxPerTxCents');
  const msg = mismatchMessage(bad);
  assert.match(msg, /单笔调整余额上限/, '作废文案没点名是哪一项');
  assert.match(msg, /2222/, '作废文案没说现在是什么值 —— 运营只能猜');
  assert.ok(!msg.includes('**') && !msg.includes('`'), '运营可见文案不写 markdown');
});

test('④ **每一条都要比**(不是比到第一条就返回)—— 只比第一条时第二项被改了也会照样执行', () => {
  const cfg = { adjustLimits: { maxPerTxCents: 2222 }, gameLimits: { maxBetCents: 7777 } };
  const items = [item('adjustLimits.maxPerTxCents', '单笔调整余额上限', 1000, 9999), item('gameLimits.maxBetCents', '单笔最高投注', 500, 800)];
  const bad = pathMismatches(cfg, items);
  assert.equal(bad.length, 2, '两项都被改过,只报一项 = 另一项被静默放行');
  assert.match(mismatchMessage(bad), /单笔最高投注/);
});

test('④ 「未设」与「值是 0」分得开:改前未设、现在被人写成 0,算被改过', () => {
  const items = [item('adjustLimits.maxPerTxCents', '单笔调整余额上限', undefined, 9999)];
  assert.deepEqual(pathMismatches({}, items), [], '还是未设 → 一致');
  const bad = pathMismatches({ adjustLimits: { maxPerTxCents: 0 } }, items);
  assert.equal(bad.length, 1, '0 在上限类里是「不限」—— 与「未设(回退平台默认)」完全不是一回事');
});

test('④ 批准时写回:改后是「未设」的删键,其余写值', () => {
  const cfg: Record<string, unknown> = { adjustLimits: { maxPerTxCents: 1000 }, gameLimits: { maxBetCents: 500 } };
  applyRelaxItems(cfg, [item('adjustLimits.maxPerTxCents', 'x', 1000, 9999), item('gameLimits.maxBetCents', 'y', 500, undefined)]);
  assert.deepEqual(cfg.adjustLimits, { maxPerTxCents: 9999 });
  assert.equal('gameLimits' in cfg, false, '改后未设的没有被删掉');
});

// ══ ⑤ 文案 ════════════════════════════════════════════════════════════════════════
test('⑤ 审批页摘要说清「谁要把哪几项从多少改到多少」,且不写 markdown', () => {
  const text = relaxSummaryText([item('adjustLimits.maxPerTxCents', '单笔调整余额上限', 1000, 9999)]);
  assert.match(text, /单笔调整余额上限/);
  assert.match(text, /1000 → 9999/);
  assert.ok(!text.includes('**') && !text.includes('`'));
});

test('⑤ 单人出口的说明必须说出「凑不齐」这件事(那是这个出口存在的唯一理由)', () => {
  const notice = soloExitNotice([W('approvals.required.user.adjust', '调整用户余额所需审批人数', '2 人', '0 人')], 1);
  assert.match(notice, /凑不齐/);
  assert.match(notice, /审批人 1 名/);
  assert.ok(!notice.includes('**'));
});

test('⑤ 「已有一张在等批」说「多久以前」,不说绝对时刻(服务端不知道运营的时区)', () => {
  const now = new Date('2026-09-19T10:00:00Z');
  const mk = (min: number) => relaxInFlightMessage({
    by: 'a@b.local', requiredCount: 2, createdAt: new Date(now.getTime() - min * 60_000), now,
  });
  assert.match(mk(0), /刚刚提交/);
  assert.match(mk(30), /30 分钟前提交/);
  assert.match(mk(200), /3 小时前提交/);
  assert.match(mk(3000), /2 天前提交/);
  assert.match(mk(30), /在等 2 人批准/);
  assert.match(mk(30), /a@b\.local/);
  assert.match(mk(30), /只收紧的保存不受影响/, '不说这句的话,运营以为整个页面都锁住了');
  // 绝对时刻(UTC 串)在实机第一版真的出现过:运营看到 `2026-09-19T08:23:09.823Z`,与页面上别处的时间对不上。
  for (const m of [mk(0), mk(30), mk(3000)]) {
    assert.ok(!/\dT\d\d:\d\d/.test(m), `拒绝文案里出现了 ISO 时刻:${m}`);
    assert.ok(!m.includes('**') && !m.includes('`'));
  }
});

test('⑤ 路径的中文名取自同一份登记表(告警条与审计说的是同一件事)', () => {
  assert.equal(weakenedPathLabel('approvals.enabled'), '审批闸总开关');
  assert.equal(weakenedPathLabel('approvals.required.user.adjust'), `${APPROVAL_ACTIONS.find((a) => a.key === 'user.adjust')!.label}所需审批人数`);
  assert.equal(weakenedPathLabel('adjustLimits.maxPerTxCents'), '单笔调整余额上限');
  assert.equal(weakenedPathLabel('某个没登记的路径'), '某个没登记的路径', '没登记的路径原样显示,不许显示成空');
});

// ══ ⑥ 前端:保存结果的解读 ══════════════════════════════════════════════════════════
test('⑥ 什么都没转审批 → 用这一页原来的成功文案', () => {
  const fb = describeTenantSave({ applied: ['a', 'b'], pendingApproval: null }, '提现规则已保存');
  assert.equal(fb.level, 'success');
  assert.equal(fb.pending, false);
  assert.equal(fb.text, '提现规则已保存');
});

test('⑥ 有东西转审批 → 说清「已生效几项 / 哪几项在等谁批 / 批准前仍是旧值」', () => {
  const fb = describeTenantSave({
    applied: ['gameLimits.maxBetCents'],
    pendingApproval: { id: 'x', requiredCount: 2, items: [{ path: 'p', label: '单笔调整余额上限', from: '$10.00', to: '$99.99' }] },
  }, '已保存');
  assert.equal(fb.level, 'warning');
  assert.equal(fb.pending, true, '页面要据此回读服务端的值');
  assert.match(fb.text, /已生效 1 项/);
  assert.match(fb.text, /需要 2 人批准/);
  assert.match(fb.text, /单笔调整余额上限 \$10\.00 → \$99\.99/);
  assert.match(fb.text, /仍是原来的值/, '不说这句的话,运营以为已经改了');
});

test('⑥ 一项都没立即生效时不许说「已生效 0 项」那种话', () => {
  const fb = describeTenantSave({
    applied: [], pendingApproval: { id: 'x', requiredCount: 1, items: [{ path: 'p', label: 'L', from: 'a', to: 'b' }] },
  }, '已保存');
  assert.match(fb.text, /这次没有可以立即生效的改动/);
});

test('⑥ 走了单人出口 → 黄色提示,原样说出服务端给的那句话', () => {
  const fb = describeTenantSave({ applied: ['approvals.enabled'], soloExitNotice: '审批设置已被单人直接修改(…)' }, '已保存');
  assert.equal(fb.level, 'warning');
  assert.equal(fb.pending, false);
  assert.match(fb.text, /单人直接修改/);
});

test('⑥ 「已有一张在等批」认得出来 —— 它不是报错,是一件可以等的事', () => {
  assert.equal(isRelaxInFlightError('已有一张放松管控申请在等 2 人批准(a@b 于 … 提交),等它结了再提'), true);
  assert.equal(isRelaxInFlightError('参数错误'), false);
});

// ══ ⑦ 接线:纯函数写对、接错地方,故障形态一模一样 ═══════════════════════════════════
test('⑦ 新动作已进注册表,提交权限与配置保存一致、目标是租户(去重键因此是「一租户一张」)', () => {
  const a = APPROVAL_ACTIONS.find((x) => x.key === 'control.relax');
  assert.ok(a, '「放松管控」不在动作清单里 —— 提交时没有权限闸、审批页也渲染不出它');
  assert.equal(a!.submitPermission, 'settings.manage', '提交权限必须与两个配置保存路由一致');
  assert.equal(a!.targetType, 'Tenant');
  const reg = code(read('src/lib/approvalActions.ts'));
  assert.match(reg, /'control\.relax': controlRelax as AnyApprovalActionDef/, '执行器没进注册表 —— 批准时会抛「未注册的审批动作」');
});

test('⑦ 两个配置保存路由都:按**改前**配置判闸、按叶子拆分、先判在途再写库', () => {
  for (const p of ['src/app/api/admin/tenant/route.ts', 'src/app/api/admin/approvals/config/route.ts']) {
    const s = code(read(p));
    assert.match(s, /needsApproval\(parseApprovalConfig\(before\.approvals\), 'control\.relax'\)/,
      `${p}:闸开不开没有按改前的配置判 —— 同一次保存里先关总开关,别的放松项就跟着直接生效了`);
    assert.match(s, /splitWeakenedSave\(\{/, `${p}:没有按叶子路径拆开`);
    // T13c:建单那一步收进了 `relaxGate.submitRelaxOrThrow`(六条保存路径共用一份),锚点跟着换,判据没变。
    assert.match(s, /submitRelaxOrThrow\(\{/, `${p}:没有提交「放松管控」审批单`);
  }
});

test('⑦ 「一租户一张在途」:查在途 + 建单**只有一份实现**,六条保存路径都调它', () => {
  // T13c 把这十来行从两条路由里收口:T13b 只有两条路由时是各自内联写的,T13c 又接四条
  // (六合彩模板 / 本期赔率 ×2 / 托管四个动作),六份副本里只要有一份漏了「先查在途」,
  // 那条路径就能在已有单在等批时再提一张 —— 而「一租户一张在途」正是靠它成立的。
  const gate = code(read('src/lib/relaxGate.ts'));
  const region = regionFrom(gate, 'export async function submitRelaxOrThrow(', 'return submitApproval({', '在途单检查');
  assert.match(region, /approvalRequest\.findFirst\(/, '没有查在途的放松管控单');
  assert.match(region, /status: \{ in: \['PENDING', 'EXECUTING'\] \}/, '在途的判据不对(EXECUTING 也占着那张单)');
  assert.match(region, /throw new ControlRelaxError\(/, '撞上在途单没有整次拒绝');
  assert.match(region, /relaxInFlightMessage\(\{/, '拒绝文案没走共用的话术(自己拼的话时间会是一串 UTC)');
  assert.ok(!/toISOString\(\)/.test(region), '拒绝文案里又拼了绝对时刻 —— 服务端不知道运营的时区');
  // **每条保存路径逐条钉**(纪律 ②⁷):合成「至少有一处调了」的话,删掉其中一条照样绿,
  // 而那条路径的运营就能在别人等批时再提一张。
  // 两条老路由直接调它;四条新路径经 `relaxGate` 的两个保存壳(壳自己再调它,下面一并钉)。
  const CALLERS: [string, string, RegExp][] = [
    ['src/app/api/admin/tenant/route.ts', '租户配置保存', /submitRelaxOrThrow\(\{/],
    ['src/app/api/admin/approvals/config/route.ts', '审批配置保存', /submitRelaxOrThrow\(\{/],
    ['src/app/api/admin/lottery/route.ts', '六合彩模板赔率与限额', /gateLotteryPlaysRelax\(\{/],
    ['src/app/api/admin/lottery/draws/[id]/route.ts', '六合彩本期赔率(setOdds / publish)', /gateLotteryPlaysRelax\(\{/],
    ['src/app/api/admin/custody/route.ts', '托管(国库 / 出款密钥 / 最小充值 / 出款模式)', /saveTenantConfigWithRelaxGate\(\{/],
  ];
  for (const [p, label, re] of CALLERS) {
    assert.match(code(read(p)), re, `${label}(${p})没走共用的「查在途 + 建单」`);
  }
  // 两个保存壳自己必须落到那一份上 —— 少这两条的话,壳里偷偷换成直接 `submitApproval` 也照样绿。
  for (const fn of ['saveTenantConfigWithRelaxGate', 'gateLotteryPlaysRelax']) {
    const body = regionFrom(gate, `export async function ${fn}(`, '\n}\n', `保存壳 ${fn}`);
    assert.match(body, /submitRelaxOrThrow\(\{/, `${fn} 没走共用的「查在途 + 建单」`);
  }
  // 反向:别处不许再自己查一遍在途单(那就是又长出了第二份实现)。
  for (const [p, label] of CALLERS) {
    assert.ok(!/actionKey: 'control\.relax', status:/.test(code(read(p))),
      `${label}(${p})又自己查了一遍在途单 —— 两份实现,漏改一份就是「一租户两张在途」`);
  }
});

test('⑦ 落库后的副作用是**同一个函数**,两条路径各调一次(另抄一份 = 走审批的放松缓存不失效)', () => {
  const sites = [
    ['src/app/api/admin/tenant/route.ts', '租户配置直接保存'],
    ['src/app/api/admin/approvals/config/route.ts', '审批配置直接保存'],
    ['src/lib/approvalActions.ts', '「放松管控」审批批准后的执行器'],
  ] as const;
  // 逐处各钉一条:合成「至少有一处调了」的话,删掉执行器那一处照样绿 —— 而那正是最该覆盖的一条(纪律 ②⁷)。
  for (const [p, label] of sites) {
    assert.match(code(read(p)), /applyTenantConfigEffects\(/, `${label}(${p})没调共用的落库副作用函数`);
  }
  const eff = code(read('src/lib/tenantConfigEffects.ts'));
  for (const fn of ['invalidateGameLimits(', 'invalidateAdjustLimits(', 'refreshRiskBands(', 'cancelScopedRequests(']) {
    assert.ok(eff.includes(fn), `共用副作用函数里少了 ${fn} —— 两条路径会一起失去它`);
  }
});

test('⑦ 审批执行器:逐路径比对在**配置行锁内**,比对不过就抛(整单作废)', () => {
  const s = code(read('src/lib/approvalActions.ts'));
  const exec = regionFrom(s, "...meta('control.relax')", 'return { paths,', '放松管控执行器');
  const lock = regionFrom(exec, 'updateTenantConfig(ctx.tenantId, (cfg) => {', '});', '执行器的锁内回调');
  assert.match(lock, /pathMismatches\(cfg, items\)/, '比对不在锁内做 —— 比完到写进去之间别人插得进来');
  assert.match(lock, /throw new ControlRelaxError\(mismatchMessage\(bad\)\)/, '比对不过没有抛错,这张单会照旧执行');
  assert.match(lock, /applyRelaxItems\(cfg, items\)/, '批准后没把改后值写进配置');
  // 反向:执行器不许自己重写判定(与别的动作同一条铁律)
  assert.ok(!/weakenedControls\(/.test(exec), '执行器自己又判了一次放松 —— 批的是提交时那份内容,不该重判');
});

test('⑦ 九个配置表单页 + 审批设置卡都用共用的结果提示(少一处 = 那一页的运营看到「已保存」而值没变)', () => {
  const pages = [
    'src/app/admin/limits/LimitsForm.tsx',
    'src/app/admin/withdrawals/WithdrawalRulesForm.tsx',
    'src/app/admin/risk/RiskRulesForm.tsx',
    'src/app/admin/referrals/ReferralSettingsForm.tsx',
    'src/app/admin/checkin/CheckinForm.tsx',
    'src/app/admin/settings/SettingsForm.tsx',
    'src/app/admin/vip/VipForm.tsx',
    'src/app/admin/config/LoginAlertForm.tsx',
    'src/app/admin/rebate-rules/RebateRulesClient.tsx',
    // 2026-09-22 拆页:审批设置卡搬进了独立页面 `/admin/approval-settings`,保存逻辑随它一起搬走。
    'src/app/admin/approval-settings/ApprovalSettingsClient.tsx',
  ];
  // 逐页各钉一条(纪律 ②⁷):合成 `some` 的话删掉其中一页照样绿。
  for (const p of pages) {
    const s = code(read(p));
    assert.match(s, /notifyTenantSave\(/, `${p} 没用共用的保存结果提示 —— 放松项被转审批时这一页会说「已保存」`);
    assert.match(s, /notifyTenantSaveError\(/, `${p} 没用共用的失败提示 —— 「已有一张在等批」会被显示成红色报错`);
  }
});

test('⑦ 反向:调了那两个保存接口的页面,一个都不许漏(新加一页忘了接 = 静默复现同一个缺陷)', () => {
  // 判据与上面那张清单**用不同的原理算**:上面数的是「登记的那几页都接了」,
  // 这一条数的是「凡是发那两个 PUT 的文件都接了」—— 守卫与被验对象同源时错误会对称抵消(纪律「守卫与被验对象同源」)。
  const { readdirSync, statSync } = require('node:fs') as typeof import('node:fs');
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.tsx') ? [p] : [];
  });
  const files = walk(join(ROOT, 'src', 'app', 'admin'));
  assert.ok(files.length >= 50, `后台页面只扫到 ${files.length} 个 —— 守卫可能扫错目录`);
  const savers = files.filter((f) => {
    const s = code(readFileSync(f, 'utf8'));
    return /'\/api\/admin\/tenant'/.test(s) && /method: 'PUT'/.test(s)
      || /'\/api\/admin\/approvals\/config'/.test(s) && /method: 'PUT'/.test(s);
  });
  assert.ok(savers.length >= 9, `只扫到 ${savers.length} 个保存点 —— 扫描面塌了`);
  for (const f of savers) {
    assert.match(code(readFileSync(f, 'utf8')), /notifyTenantSave\(/,
      `${f.slice(ROOT.length + 1)} 会保存租户配置却没接共用的结果提示`);
  }
});

test('⑦ 告警条读的是**近 7 天所有**放松过的配置保存,不是最近一条(下一次正常保存就把它盖掉)', () => {
  const feed = code(read('src/lib/controlWeakeningFeed.ts'));
  assert.match(feed, /WEAKENING_WINDOW_DAYS = 7/, '告警条的窗口不是 7 天(PRD §3.3 定的口径)');
  assert.match(feed, /metadata: \{ path: \['weakened'\], equals: true \}/,
    '判据不是 metadata 里的 weakened —— 按动作名筛会把经审批生效的那些漏掉');
  const route = code(read('src/app/api/admin/approvals/config/route.ts'));
  assert.match(route, /recentWeakenings\(tenantId\)/, '接口没取近 7 天的放松记录');
  assert.match(route, /recentSoloExits\(tenantId\)/, '接口没取单人出口那一档 —— 绕过审批的那几条反而看不见');
  // 2026-09-22 拆页:告警条随审批设置卡一起搬进了独立页面 `/admin/approval-settings`。
  const client = code(read('src/app/admin/approval-settings/ApprovalSettingsClient.tsx'));
  assert.match(client, /cfg\.weakenings\.length > 0/, '页面没渲染告警条');
  assert.ok(!/lastChange\?\.meta\?\.weakened/.test(client),
    '页面还在读「最近一条」的 weakened —— 下一次正常保存就把告警盖掉了');
});

test('⑦ 判定层不许长在带 server-only 的文件里(那等于零单测且不报错,纪律 ②ᶜ)', () => {
  for (const p of ['src/lib/controlRelaxSpec.ts', 'src/lib/tenantSaveResult.ts']) {
    assert.ok(!read(p).includes("import 'server-only'"), `${p} 带了 server-only —— 判定就没法喂真实形状跑`);
  }
});
