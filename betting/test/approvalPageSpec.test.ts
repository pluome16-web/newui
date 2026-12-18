import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import {
  GATE_DEFAULT_REQUIRED, actionableInboxWhereOf, defaultsOnGateToggle, inboxWhereOf, type GateActionView,
} from '../src/lib/approvalPageSpec';
import { APPROVAL_ACTIONS, DEFAULT_REQUIRED_APPROVERS, approvalGate, isAlwaysOnAction } from '../src/lib/approvalSpec';
import { describeTenantSave } from '../src/lib/tenantSaveResult';

// 审批页两条纯口径(战役「风控与审计整改」TW5,2026-09-21,PO 裁定 D-391):
//   ① 「待我审」的筛选条件只有一份(`inboxWhereOf`),自己提交的单不在里面;侧栏角标 / 顶栏 / 首页调的是在它基础上
//      再收窄两步的 `actionableInboxWhereOf`(只要待审、且我没批过)。**不变量:角标数 = 该操作员待我审页签里 canApprove 的行数**;
//   ② 打开审批闸总开关那一刻给「需要几人批准」补默认人数(`defaultsOnGateToggle`)。
// 另有提交提示不点名(`describeTenantSave`)的行为断言,与页面版面 / 接线的源码断言。
//
// 判定口径按行为钉(纪律 ②ˣ):两个 where 交出去的都是 Prisma where,单测里没有库 ——
// 用一个**只认它会用到的那几种写法、遇到不认识的写法就抛**的小解释器去真筛一遍替身行
// (不认识就抛 = 有人往 where 里加了新写法而解释器没跟上时,红的是「解释器认不得」而不是静默放过)。
// 「页签与角标真的数出同一个数」在真库上另有 `scripts/e2e-approvals.ts` ⑮ 逐个操作员钉。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const code = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

// ── 替身:按 where 真筛选 ─────────────────────────────────────────────────────
interface Row { id: string; tenantId: string; actionKey: string; status: string; requestedBy: string; approvedBy?: string[] }
type Where = Record<string, unknown>;

function matches(row: Row, where: Where): boolean {
  for (const [k, v] of Object.entries(where)) {
    if (k === 'NOT') {
      // NOT: 一个条件,或一组条件(任一命中就排除)—— 与 Prisma 的语义一致
      const conds = Array.isArray(v) ? v : [v];
      for (const c of conds) {
        if (typeof c !== 'object' || c === null) throw new Error('替身只认 NOT: 条件对象 或 条件对象数组');
        if (matches(row, c as Where)) return false;
      }
      continue;
    }
    if (k === 'approvedBy') {
      const o = v as { has?: unknown };
      if (!o || typeof o !== 'object' || typeof o.has !== 'string' || Object.keys(o).length !== 1) throw new Error(`替身不认识 approvedBy 的写法 ${JSON.stringify(v)}`);
      if (!(row.approvedBy ?? []).includes(o.has)) return false;
      continue;
    }
    if (!['tenantId', 'actionKey', 'status', 'requestedBy'].includes(k)) throw new Error(`替身不认识字段 ${k}`);
    const cell = row[k as keyof Row] as string;
    if (typeof v === 'string') { if (cell !== v) return false; continue; }
    const o = v as { in?: unknown };
    if (o && typeof o === 'object' && Array.isArray(o.in) && Object.keys(o).length === 1) {
      if (!(o.in as string[]).includes(cell)) return false;
      continue;
    }
    throw new Error(`替身不认识 ${k} 的写法 ${JSON.stringify(v)}`);
  }
  return true;
}
const filter = (rows: Row[], where: Where) => rows.filter((r) => matches(r, where));

// 夹具:A 提交、B 有审批权限、C 没有;另一个租户的单、终态的单、两类动作
const T1 = 't1';
const ALLOWED_AB = ['user.adjust', 'control.relax'];   // A / B 批得了的动作
const rows: Row[] = [
  { id: 'a-adjust', tenantId: T1, actionKey: 'user.adjust', status: 'PENDING', requestedBy: 'A' },
  { id: 'a-relax', tenantId: T1, actionKey: 'control.relax', status: 'PENDING', requestedBy: 'A' },
  { id: 'b-adjust', tenantId: T1, actionKey: 'user.adjust', status: 'PENDING', requestedBy: 'B' },
  { id: 'b-exec', tenantId: T1, actionKey: 'user.adjust', status: 'EXECUTING', requestedBy: 'B' },
  { id: 'b-done', tenantId: T1, actionKey: 'user.adjust', status: 'APPROVED', requestedBy: 'B' },
  { id: 'b-other-action', tenantId: T1, actionKey: 'lottery.void', status: 'PENDING', requestedBy: 'B' },
  { id: 'x-other-tenant', tenantId: 't2', actionKey: 'user.adjust', status: 'PENDING', requestedBy: 'X' },
];
const inboxIds = (op: string, allowed: string[]) => filter(rows, inboxWhereOf(T1, op, allowed) as unknown as Where).map((r) => r.id);

// ═════════════════════════════════════════════════════════════════════════════
// ① 待我审
// ═════════════════════════════════════════════════════════════════════════════
test('① 前置:替身会真筛(不筛选就得到全部 7 行;租户 / 状态 / 动作 / 提交人各筛一刀都能看出差异)', () => {
  assert.equal(filter(rows, {}).length, 7);
  assert.equal(filter(rows, { tenantId: T1 }).length, 6);
  assert.equal(filter(rows, { tenantId: T1, status: { in: ['PENDING'] } }).length, 4);
  assert.throws(() => matches(rows[0], { OR: [] }), /不认识字段/, '替身遇到不认识的写法必须抛,不能当作「不筛」');
});

test('① 待我审不含自己提交的:A 提交的单不在 A 的待我审里,B 的待我审里有 —— 哪怕 A 自己有权批这一类', () => {
  const a = inboxIds('A', ALLOWED_AB);
  assert.ok(!a.includes('a-adjust') && !a.includes('a-relax'), `A 的待我审里出现了自己提交的单:${a.join(',')}`);
  const b = inboxIds('B', ALLOWED_AB);
  assert.ok(b.includes('a-adjust') && b.includes('a-relax'), `B 的待我审里没有 A 提交的单:${b.join(',')}`);
  assert.ok(!b.includes('b-adjust') && !b.includes('b-exec'), 'B 自己提交的单出现在了 B 的待我审里');
});

test('① 待我审的其余口径不变:在途(待审 + 执行中)· 只含我批得了的动作 · 不串租户 · 终态不进', () => {
  const b = inboxIds('B', ALLOWED_AB);
  assert.deepEqual([...b].sort(), ['a-adjust', 'a-relax'], `B 的待我审:${b.join(',')}`);
  const a = inboxIds('A', ALLOWED_AB);
  assert.deepEqual([...a].sort(), ['b-adjust', 'b-exec'], `A 的待我审:${a.join(',')}(执行中也算在途)`);
  assert.ok(!a.includes('b-done'), '已批准的单进了待我审');
  assert.ok(!a.includes('b-other-action'), '不是 A 批得了的动作(六合彩作废)进了待我审');
  assert.ok(!a.includes('x-other-tenant') && !b.includes('x-other-tenant'), '别的租户的单进了待我审');
});

test('① 没有任何审批权限的人(C)待我审是空的 —— 不是别人的单漏给了他', () => {
  assert.deepEqual(inboxIds('C', []), []);
});

test('① 「自己有权批」的动作类型:A 提交后仍不在 A 的待我审(去掉 NOT 的形态在这一条上必红)', () => {
  const only = [{ id: 'own', tenantId: T1, actionKey: 'control.relax', status: 'PENDING', requestedBy: 'A' }];
  assert.deepEqual(filter(only, inboxWhereOf(T1, 'A', ['control.relax']) as unknown as Where), []);
  assert.equal(filter(only, inboxWhereOf(T1, 'B', ['control.relax']) as unknown as Where).length, 1);
});

// ── 角标:只数「我真能动手批的」;不变量 = 页签里 canApprove 的行数 ──────────────────────
// 场景:A 提交了三张(一张没人批、一张 B 已批过一次还差人、一张执行中)· B 自己提交了一张;
// 三个批准人 A / B / C 一类动作都批得了,D 什么都批不了。
const AB_ALLOWED = ['user.adjust'];
const badgeRows: Row[] = [
  { id: 'r1-fresh', tenantId: T1, actionKey: 'user.adjust', status: 'PENDING', requestedBy: 'A', approvedBy: [] },
  { id: 'r2-b-approved', tenantId: T1, actionKey: 'user.adjust', status: 'PENDING', requestedBy: 'A', approvedBy: ['B'] },
  { id: 'r3-executing', tenantId: T1, actionKey: 'user.adjust', status: 'EXECUTING', requestedBy: 'A', approvedBy: ['B'] },
  { id: 'r4-by-b', tenantId: T1, actionKey: 'user.adjust', status: 'PENDING', requestedBy: 'B', approvedBy: [] },
];
/** 与 `listApprovals` 里 `canApprove` 的算法逐条对应(下面接线断言钉着源码里那一行没变)。 */
const canApproveOf = (r: Row, op: string, allowed: string[]) =>
  r.status === 'PENDING' && r.requestedBy !== op && !(r.approvedBy ?? []).includes(op) && allowed.includes(r.actionKey);
const tabRows = (op: string, allowed: string[]) => filter(badgeRows, inboxWhereOf(T1, op, allowed) as unknown as Where);
const badgeOf = (op: string, allowed: string[]) => filter(badgeRows, actionableInboxWhereOf(T1, op, allowed) as unknown as Where).length;

// 期望值写死(不只对着上面那个 canApprove 算):[操作员, 允许的动作, 页签总条数, 角标]
const BADGE_CASES: [string, string[], number, number][] = [
  ['A', AB_ALLOWED, 1, 1],   // 只有 B 提交的那张;A 自己提交的三张都不在
  ['B', AB_ALLOWED, 3, 1],   // 页签 3 条(没人批的 · 我批过还差人的 · 执行中的),真能批的只有第一张
  ['C', AB_ALLOWED, 4, 3],   // 页签 4 条,执行中那张批不了
  ['D', [], 0, 0],           // 没有任何批准权限
];
for (const [op, allowed, tabTotal, badge] of BADGE_CASES) {
  test(`① 角标数 = 待我审页签里 canApprove 的行数,且不等于页签总条数(操作员 ${op}:页签 ${tabTotal} · 角标 ${badge})`, () => {
    const tab = tabRows(op, allowed);
    assert.equal(tab.length, tabTotal, `操作员 ${op} 的页签条数:${tab.map((r) => r.id).join(',')}`);
    const actionable = tab.filter((r) => canApproveOf(r, op, allowed));
    assert.equal(badgeOf(op, allowed), actionable.length,
      `操作员 ${op} 的角标 ${badgeOf(op, allowed)} ≠ 页签里能批的 ${actionable.length} 条(${actionable.map((r) => r.id).join(',')})`);
    assert.equal(actionable.length, badge, `操作员 ${op} 角标期望 ${badge}`);
  });
}

test('① 角标不多数「我已批过、还在等别人的」(B 批过 r2,角标里不该有它)', () => {
  const ids = filter(badgeRows, actionableInboxWhereOf(T1, 'B', AB_ALLOWED) as unknown as Where).map((r) => r.id);
  assert.ok(!ids.includes('r2-b-approved'), `角标数进了我批过的单:${ids.join(',')}`);
  assert.deepEqual(ids, ['r1-fresh']);
});

test('① 角标不多数「执行中」的单(批不了,数了就是噪音)', () => {
  const ids = filter(badgeRows, actionableInboxWhereOf(T1, 'C', AB_ALLOWED) as unknown as Where).map((r) => r.id);
  assert.ok(!ids.includes('r3-executing'), `角标数进了执行中的单:${ids.join(',')}`);
});

test('① 角标是页签的子集(页签总条数 ≥ 角标),且页签仍保留我批过的灰态行与执行中的行', () => {
  for (const [op, allowed] of [['A', AB_ALLOWED], ['B', AB_ALLOWED], ['C', AB_ALLOWED], ['D', []]] as const) {
    const tab = new Set(tabRows(op, [...allowed]).map((r) => r.id));
    const badge = filter(badgeRows, actionableInboxWhereOf(T1, op, [...allowed]) as unknown as Where).map((r) => r.id);
    for (const id of badge) assert.ok(tab.has(id), `操作员 ${op}:角标里的 ${id} 不在页签里`);
  }
  const b = tabRows('B', AB_ALLOWED).map((r) => r.id);
  assert.ok(b.includes('r2-b-approved') && b.includes('r3-executing'), `B 的页签丢了灰态行:${b.join(',')}`);
});

// ── 接线:页签与角标是同一个条件 ─────────────────────────────────────────────
test('① 接线:页签调 inboxWhereOf、角标只调 actionableInboxWhereOf(收窄的那一步只在叶子里有一份)', () => {
  const src = code(read('src/lib/approvals.ts'));
  const list = regionFrom(src, 'export async function listApprovals(', 'export async function sweepStale(', '列表读侧');
  assert.match(list, /tab === 'inbox' \? inboxWhereOf\(tenantId, operatorId, allowedActionKeys\)/, '待我审页签没用共用的筛选条件');
  const badge = regionFrom(src, 'export async function pendingCountFor(', 'export async function pendingTargets(', '角标读侧');
  assert.match(badge, /where: actionableInboxWhereOf\(tenantId, operatorId, allowed\)/, '角标没调收窄后的筛选条件 —— 页签里批不了的单也会挂在角标上');
  assert.doesNotMatch(badge, /requestedBy|approvedBy|status:|inboxWhereOf\(/, '角标里又手写了一份筛选条件,或直接用了页签那份宽口径');
  assert.equal((src.match(/[^a-zA-Z]inboxWhereOf\(/g) ?? []).length, 1, '页签条件的调用点应恰好是 listApprovals 一处');
  assert.equal((src.match(/actionableInboxWhereOf\(/g) ?? []).length, 1, '角标条件的调用点应恰好是 pendingCountFor 一处');
  const leaf = code(read('src/lib/approvalPageSpec.ts'));
  const actionable = regionFrom(leaf, 'export function actionableInboxWhereOf(', 'export const GATE_DEFAULT_REQUIRED', '收窄条件');
  assert.match(actionable, /inboxWhereOf\(tenantId, operatorId, allowedActionKeys\)/, '收窄条件没有基于页签条件');
});

test('① 接线:替身里的 canApprove 与 listApprovals 里那一行是同一个算法(改了一边这条会红)', () => {
  const list = code(read('src/lib/approvals.ts'));
  assert.match(list, /canApprove: r\.status === 'PENDING' && !isMine && !already && mayApproveThisAction,/, '`canApprove` 的算法变了,替身与角标不变量要跟着核');
});

test('① 接线:「历史」页签的口径不变(仍是我批得了的动作 ∪ 我自己提交的、终态)', () => {
  const src = code(read('src/lib/approvals.ts'));
  const list = regionFrom(src, 'export async function listApprovals(', 'export async function sweepStale(', '列表读侧');
  assert.match(list, /: \{ tenantId, status: \{ notIn: inFlight \}, \.\.\.mineOrAllowed \}/, '历史页签的口径被改了');
  assert.match(list, /tab === 'mine' \? \{ tenantId, requestedBy: operatorId \}/, '「我提交的」页签的口径被改了');
});

test('① 批准判定对「批准自己提交的单」的拒绝仍在(列表不列它,不等于放开自批)', () => {
  const g = approvalGate({ status: 'PENDING', requestedBy: 'A', approvedBy: [], requiredCount: 1, approverId: 'A' });
  assert.equal(g.ok, false);
  assert.match(g.ok ? '' : g.reason, /不能批准自己提交的申请/);
  const other = approvalGate({ status: 'PENDING', requestedBy: 'A', approvedBy: [], requiredCount: 1, approverId: 'B' });
  assert.equal(other.ok, true, '别人批也被拒了 —— 对照组不成立');
  const engine = code(read('src/lib/approvals.ts'));
  assert.match(engine, /NOT: \{ requestedBy: operatorId \}/, '驳回时的「不是提交人」条件没了');
});

// ═════════════════════════════════════════════════════════════════════════════
// ② 打开审批闸时补默认人数
// ═════════════════════════════════════════════════════════════════════════════
const ACTIONS: GateActionView[] = APPROVAL_ACTIONS.map((a) => ({ key: a.key, alwaysOn: isAlwaysOnAction(a.key) }));
const FIXED = ACTIONS.filter((a) => a.alwaysOn).map((a) => a.key);
const FOLLOW = ACTIONS.filter((a) => !a.alwaysOn).map((a) => a.key);
/** 接口在闸关着时给页面的形状:跟着总开关走的各类都是 0(生效值),固定开启的 ≥1。 */
const offShape = () => Object.fromEntries(ACTIONS.map((a) => [a.key, a.alwaysOn ? 1 : 0]));

test('② 前置:注册表里既有固定开启的、也有跟着总开关走的(缺一边,下面的对照走不到那一行)', () => {
  assert.ok(FIXED.length >= 1 && FOLLOW.length >= 2);
});

test('② 默认人数与服务端解析口径是同一个数(客户端叶子不能引 approvalSpec,所以落一份,这里钉相等)', () => {
  assert.equal(GATE_DEFAULT_REQUIRED, DEFAULT_REQUIRED_APPROVERS);
});

test('② 关 → 开:跟着总开关走且当前为 0 的类别补成 1;固定开启的不动;补了几类如实回报', () => {
  const r = defaultsOnGateToggle({ wasEnabled: false, nowEnabled: true, required: offShape(), actions: ACTIONS });
  assert.equal(r.filled, FOLLOW.length, `关 → 开没有把 0 补成默认人数(回报补了 ${r.filled} 类,应补 ${FOLLOW.length} 类)`);
  for (const k of FOLLOW) assert.equal(r.required[k], GATE_DEFAULT_REQUIRED, `${k} 没补成默认人数`);
  for (const k of FIXED) assert.equal(r.required[k], 1, `固定开启的 ${k} 被动了`);
});

test('② 关 → 开:已经是 1 或更大的不变(补的是「0」,不是「统一改成 1」)', () => {
  const start = { ...offShape(), [FOLLOW[0]]: 2, [FOLLOW[1]]: 1, [FIXED[0]]: 3 };
  const r = defaultsOnGateToggle({ wasEnabled: false, nowEnabled: true, required: start, actions: ACTIONS });
  assert.equal(r.required[FOLLOW[0]], 2, '原本是 2 的被改成了别的数');
  assert.equal(r.required[FOLLOW[1]], 1);
  assert.equal(r.required[FIXED[0]], 3, '固定开启且被调高到 3 的被改了');
  assert.equal(r.filled, FOLLOW.length - 2, '补了几类要如实回报(只数真的补了的)');
});

test('② 一类都不用补时:filled = 0,人数表原样返回(页面据此不显示说明)', () => {
  const all1 = Object.fromEntries(ACTIONS.map((a) => [a.key, 1]));
  const r = defaultsOnGateToggle({ wasEnabled: false, nowEnabled: true, required: all1, actions: ACTIONS });
  assert.equal(r.filled, 0, '全是 1 时不该回报补了几类');
  assert.equal(r.required, all1, '一类都不用补时应原样返回同一个人数表');
});

test('② 开 → 关不补;开 → 开、关 → 关(没拨动)也不补;不改传进来的对象', () => {
  for (const [was, now] of [[true, false], [true, true], [false, false]] as const) {
    const start = offShape();
    const snapshot = JSON.stringify(start);
    const r = defaultsOnGateToggle({ wasEnabled: was, nowEnabled: now, required: start, actions: ACTIONS });
    assert.equal(r.filled, 0, `${was} → ${now} 不该补`);
    assert.deepEqual(r.required, start);
    assert.equal(JSON.stringify(start), snapshot, '入参被改了');
  }
  const start = offShape();
  const r = defaultsOnGateToggle({ wasEnabled: false, nowEnabled: true, required: start, actions: ACTIONS });
  assert.equal(start[FOLLOW[0]], 0, '补默认时改了传进来的对象(React state 不许原地改)');
  assert.notEqual(r.required, start, '关 → 开应返回补过默认人数的新对象,而不是原对象');
});

// 2026-09-22 拆页:「审批设置」的表单逻辑(拨开关补默认 / 保存)搬进了独立页面
// `src/app/admin/approval-settings/ApprovalSettingsClient.tsx`,内容原样未改。
test('② 运营显式把某类改回 0 之后再保存,值保持 0:补默认只发生在「拨开关」那一下,不在保存 / 回填 / 渲染里', () => {
  const client = code(read('src/app/admin/approval-settings/ApprovalSettingsClient.tsx'));
  assert.equal((client.match(/defaultsOnGateToggle\(/g) ?? []).length, 1, '补默认应只在拨开关的处理函数里调一次');
  const toggle = regionFrom(client, 'const toggleGate = (on: boolean) => {', '  const dirty =', '拨开关处理函数');
  assert.match(toggle, /defaultsOnGateToggle\(\{ wasEnabled: enabled, nowEnabled: on, required, actions: cfg\.actions \}\)/,
    '补默认没有用「拨之前的开关值」与「拨之后的开关值」判「关 → 开」');
  assert.match(client, /<Switch checked=\{enabled\} disabled=\{!cfg\.canEdit\} onChange=\{toggleGate\} \/>/, '开关没接到补默认的处理函数上');
  const save = regionFrom(client, 'const save = async (confirmCancel = false) => {', '<Card title="审批设置">', '保存函数');
  assert.doesNotMatch(save, /defaultsOnGateToggle|setRequired/, '保存路径里又在改表单人数 —— 显式改回 0 的会被补回');
});

test('② 补的只是表单里的值:服务端不偷偷把 0 改成 1(那会让「这类不需要审批」无法表达)', () => {
  const route = code(read('src/app/api/admin/approvals/config/route.ts'));
  assert.doesNotMatch(route, /approvalPageSpec|defaultsOnGateToggle/, '配置接口引了补默认人数 —— 服务端不该替运营改数');
  const spec = code(read('src/lib/approvalPageSpec.ts'));
  assert.doesNotMatch(spec, /^\s*import\b/m, '这个叶子必须零依赖(客户端组件要直接引它)');
});

test('② 页面文案:补了默认之后有一句说明,而且不指方位词', () => {
  const client = read('src/app/admin/approval-settings/ApprovalSettingsClient.tsx');
  const seg = regionFrom(client, '{filled > 0 && (', '{cfg.approvers < cfg.minApprovers', '补默认说明');
  assert.match(seg, /已为 \{filled\} 类补上默认的 \{GATE_DEFAULT_REQUIRED\} 人/, '没有说补了几类');
  assert.doesNotMatch(seg, /上方|下方|上面|下面|左侧|右侧|左边|右边|右上角|左上角|右下角|左下角/, '说明里指了方位');
});

// ═════════════════════════════════════════════════════════════════════════════
// ③ 提交提示不点名
// ═════════════════════════════════════════════════════════════════════════════
const pendingOf = (approverHint?: string) => ({
  applied: [] as string[],
  pendingApproval: {
    id: 'x', requiredCount: 1,
    items: [{ path: 'withdrawal.addressCooldownHours', label: '新收款地址冷静期(小时)', from: '24', to: '0' }],
    ...(approverHint === undefined ? {} : { approverHint }),
  },
});
const HINT = '等 甲站超管二、甲站超管无2FA、甲站有限权限 等 6 人批准';

test('③ 提示只说「需要 N 人批准」,N 随入参变', () => {
  for (const n of [1, 2, 3]) {
    const d = pendingOf(); d.pendingApproval.requiredCount = n;
    assert.match(describeTenantSave(d, 'ok').text, new RegExp(`需要 ${n} 人批准`));
  }
});

test('③ 不点名:入参带着「等 甲、乙 等 6 人批准」时,提示里没有任何名字、没有「等 … 人批准」的结构', () => {
  const t = describeTenantSave(pendingOf(HINT), 'ok').text;
  assert.doesNotMatch(t, /甲站|等 .*人批准|超管|有限权限/, `提示里还有点名:${t}`);
  assert.doesNotMatch(t, /[((]等 /, '提示里还有「(等 …)」的括号段');
});

test('③ 有没有 approverHint,出的是同一句话(不因服务端给不给名单而两个样)', () => {
  assert.equal(describeTenantSave(pendingOf(HINT), 'ok').text, describeTenantSave(pendingOf(), 'ok').text);
});

test('③ 提示读起来是完整的一句:一项都没立即生效 / 有几项已生效,两种开头都通顺', () => {
  const none = describeTenantSave(pendingOf(HINT), 'ok').text;
  assert.equal(none, '这次没有可以立即生效的改动;另有 1 项放松了管控,已提交审批,需要 1 人批准:新收款地址冷静期(小时) 24 → 0。批准之前这几项仍是原来的值');
  const some = pendingOf(HINT); some.applied = ['a', 'b'];
  assert.match(describeTenantSave(some, 'ok').text, /^已生效 2 项;另有 1 项放松了管控,已提交审批,需要 1 人批准:/);
});

test('③ 接线:describeTenantSave 的成句里不再引用 approverHint(响应里仍带着字段,只是不拿来点名)', () => {
  const src = code(read('src/lib/tenantSaveResult.ts'));
  const fn = regionFrom(src, 'export function describeTenantSave(', 'export function isRelaxInFlightError(', '保存结果解读');
  assert.doesNotMatch(fn, /approverHint/, '保存提示里又把「等谁批」的名单拼回来了');
});

// ═════════════════════════════════════════════════════════════════════════════
// ④ 页面版面:待办放前、设置卡放后
// ═════════════════════════════════════════════════════════════════════════════
//
// ⚠️ 勘误(2026-09-22 拆页,PO 拍板):本节原钉的是「同一页里 页头 → 单人操作条 → 三个页签 →
// 审批设置卡」的先后顺序。审批设置现在是独立页面 `/admin/approval-settings`
// (`src/app/admin/approval-settings/ApprovalSettingsClient.tsx`),不再与待办同页,
// 「先后顺序」这个判据不再适用 —— 改判两件事:① 待办页里没有设置卡的痕迹(SettingsCard 是
// 另一个文件的私有组件,这个文件不该再定义或渲染它);② 待办页仍是「页头 → 单人操作条 → 三个页签」
// 这个顺序,且两页各有一个跳到对方的入口。
test('④ 版面:待办页是「页头 → 单人操作条 → 三个页签」,不再含设置卡;两页互有跳转入口', () => {
  const client = code(read('src/app/admin/approvals/ApprovalsClient.tsx'));
  const at = (s: string) => { const i = client.indexOf(s); assert.ok(i >= 0, `页面里找不到 ${s}`); return i; };
  const header = at('<AdminPageHeader');
  const bar = at('<SingleOperatorBar s={cfg.singleOperator} />');
  const tabs = at('<Tabs');
  assert.ok(header < bar && bar < tabs, '版面顺序不是「页头 → 单人操作条 → 页签」');
  for (const key of ["key: 'inbox'", "key: 'mine'", "key: 'history'"]) assert.ok(at(key) > tabs, `${key} 的页签不在 Tabs 之后`);
  assert.doesNotMatch(client, /SettingsCard/, '待办页里还留着设置卡的痕迹 —— 拆页应该把它整个搬走,不是留一份死代码');
  // 待办页 → 设置页(页头按钮 + 告警条链接)、设置页 → 待办页(返回按钮),两个方向都要有。
  assert.match(client, /router\.push\(SETTINGS_PATH\)/, '待办页没有跳到审批设置页的入口');
  const settingsClient = code(read('src/app/admin/approval-settings/ApprovalSettingsClient.tsx'));
  assert.match(settingsClient, /router\.push\(APPROVALS_PATH\)/, '审批设置页没有跳回审批待办的入口');
});

test('④ 页头说明不再说「两个人点头」;开关仍叫「审批闸」(开关文案现在住在审批设置页)', () => {
  const client = read('src/app/admin/approvals/ApprovalsClient.tsx');
  assert.doesNotMatch(client, /两个人点头|两人点头/, '页面里还有「点头」的旧说法');
  assert.match(client, /需要别人批准后才生效的操作都在这里,共 \$\{actionLabels\.length\} 类/);
  const settingsClient = read('src/app/admin/approval-settings/ApprovalSettingsClient.tsx');
  assert.doesNotMatch(settingsClient, /两个人点头|两人点头/, '审批设置页里还有「点头」的旧说法');
  assert.match(settingsClient, /启用审批闸/);
});
