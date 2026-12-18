import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import {
  FUNDS_ROWS, GAP_COUNT, GATES, GATE_MARKERS, PRD_ENTRANCE_NAMES, countGaps,
  type Entrance, type FundsRow, type Gate, type Layer, type Stance,
} from './fundsEntrances';
import {
  deriveEntrances, gateInBody, layerBody, layersOf, parseTs, registryProblems, splitLayerRef, topUnits, unitBody,
} from './fundsEntranceCheck';
import { CREDIT_STEPS } from './providerCreditSteps';
import { PROVIDER_LANDINGS, betFnsOf } from './providerLandings';

// 资金入口登记表的守卫(战役「风控与审计整改」批 1 · T12,PRD §3.2)。
//
// 三块,各自独立:
//   A. 检查器自己(喂**构造的**源码文本 / 构造的登记,不依赖仓库现状)—— 纪律 ②ˣ:口径要能真跑;
//   B. 登记表本身合法 + 正向(每个 needs 都被真的查到,一个 (入口, 闸, 层) 一条断言 —— 纪律 ②⁷)+ 引用先例表;
//   C. 反向(src/ 里直接调 postJournal( 的导出函数集合 == 登记表的集合,与登记无关 —— 新加一个没登记即红)。
//
// **验证方式的接受口子**:正向断言只证明「那一层的函数体里有那道闸的标记」,证明不了「标记此刻指的东西对」
// (那是 ②ˣ 的另一半)—— 行为一半由 `scripts/e2e-approval-wiring-http.ts`(审批闸)与既有各闸的专属 E2E 钉。

const ROOT = join(__dirname, '..');
const cache = new Map<string, string>();
const read = (file: string): string => {
  let t = cache.get(file);
  if (t === undefined) { t = readFileSync(join(ROOT, file), 'utf8'); cache.set(file, t); }
  return t;
};
const unitExistsReal = (file: string, name: string): boolean => {
  if (!existsSync(join(ROOT, file))) return false;
  return topUnits(parseTs(file, read(file))).some((u) => u.name === name);
};

// ═══ A. 检查器(构造的输入)═══════════════════════════════════════════════════

const sf = (path: string, text: string) => ({ path, text });

test('A1 派生:直接写在导出函数里的 postJournal( 是一行', () => {
  const r = deriveEntrances([sf('src/lib/a.ts', `
    import { postJournal } from './ledger';
    export async function pay() { await postJournal(tx, {}); }
    export const arrow = async () => { await postJournal(tx, {}); };
  `)]);
  assert.deepEqual(r.entries.map((e) => e.fn).sort(), ['arrow', 'pay']);
  assert.equal(r.calls, 2);
});

test('A2 派生:写在不导出的辅助函数里,登记到引用它的每一个导出符号,并写明 helpers(可逐层)', () => {
  const r = deriveEntrances([sf('src/lib/a.ts', `
    import { postJournal } from './ledger';
    async function inner() { await postJournal(tx, {}); }
    async function mid() { await inner(); }
    export async function one() { await mid(); }
    export async function two() { await inner(); }
    export async function unrelated() { return 1; }
  `)]);
  const by = Object.fromEntries(r.entries.map((e) => [e.fn, e.helpers]));
  assert.deepEqual(Object.keys(by).sort(), ['one', 'two']);
  assert.deepEqual(by.one, ['inner', 'mid']);
  assert.deepEqual(by.two, ['inner']);
});

test('A3 派生:导出符号之间互相调用不算(调用方不是记账函数);不导出且没人引用的不算', () => {
  const r = deriveEntrances([sf('src/lib/a.ts', `
    import { postJournal } from './ledger';
    export async function poster() { await postJournal(tx, {}); }
    export async function caller() { await poster(); }
    async function orphan() { await postJournal(tx, {}); }
  `)]);
  assert.deepEqual(r.entries.map((e) => e.fn), ['poster']);
});

test('A4 派生:注释 / 字符串里的 postJournal( 不算;ledger.ts 自身(定义处)不算;别名导入与命名空间调用算', () => {
  const r = deriveEntrances([
    sf('src/lib/note.ts', `
      import { postJournal } from './ledger';
      // await postJournal(tx, {}) 只是注释
      export const s = 'postJournal(x)';
      export function nothing() { return \`postJournal(\${1})\`; }
    `),
    sf('src/lib/ledger.ts', `export async function postJournal() { await postJournal(); }`),
    sf('src/lib/alias.ts', `
      import { postJournal as pj } from './ledger';
      export async function viaAlias() { await pj(tx, {}); }
    `),
    sf('src/lib/ns.ts', `
      import * as ledger from './ledger';
      export async function viaNs() { await ledger.postJournal(tx, {}); }
    `),
  ]);
  assert.deepEqual(r.entries.map((e) => e.fn).sort(), ['viaAlias', 'viaNs']);
  assert.equal(r.calls, 2);
});

test('A5 切片:取不到顶层符号直接炸(不返回空串继续跑);剥注释后注释里的闸不算', () => {
  const text = `
    // requireApproval( 只是注释里解释「为什么不走审批」
    export async function POST() { /* requireApproval( */ return await doThing(); }
    const SCHEMA = { reason: 'x' };
  `;
  assert.throws(() => unitBody(text, 'src/x.ts', 'GONE'), /找不到顶层符号 GONE/);
  const body = unitBody(text, 'src/x.ts', 'POST');
  assert.equal(gateInBody('审批闸', body), false, '注释里的 requireApproval( 不该算');
  assert.match(unitBody(text, 'src/x.ts', 'SCHEMA'), /reason/);
});

test('A6 闸标记:每道闸正反各一例(用真实代码的写法)', () => {
  const yes: Record<Gate, string> = {
    下注风控: `await evaluateBetRisk({ tenant, userId });`,
    大额中奖: `await evaluateBigWin({ tenant, userId });`,
    充值风控: `await evaluateDepositRisk({ tenantId });`,
    提现风控: `if (meta.riskReview === true && !args.ackRisk) throw new E('x');`,
    单笔上限: `if (overAdjustLimit(minor, cap)) throw new E('x');`,
    原因必填: `throw new ManualDepositError('请填写确认到账的原因 —— 事后追责只能靠它');`,
    审批闸: `const pending = await requireApproval({ actionKey: 'user.adjust' });`,
    审计同事务: `await tx.auditLog.create({ data: {} });`,
  };
  for (const g of GATES) {
    assert.equal(gateInBody(g, yes[g]), true, `${g} 的正例没被认出来`);
    assert.equal(gateInBody(g, 'const nothing = 1;'), false, `${g} 在无关代码上误命中`);
  }
  // 审计三种写法都认;没带事务句柄的 writeAudit 不认
  assert.equal(gateInBody('审计同事务', `await writeAudit({ ...args.audit, tx });`), true);
  assert.equal(gateInBody('审计同事务', `await writeAudit({ tenantId, action: 'x', metadata: { a: 1 }, tx,\n});`), true);
  assert.equal(gateInBody('审计同事务', `await writeAudit({ tenantId, action: 'x' });`), false, '没带 tx 的审计在事务外,不算同事务');
});

test('A7 登记合法性(构造的登记):合法的过;漏填闸 / 空话理由 / 不存在的调用方 / 重复行 / 空 gap 各自被点名', () => {
  const exists = (file: string, name: string) => file === 'src/a.ts' && ['f', 'g', 'h'].includes(name);
  const okStance = (): Record<Gate, Stance> => Object.fromEntries(
    GATES.map((g) => [g, { none: '这一类入口不需要它,因为金额来自通道而不是人' }]),
  ) as Record<Gate, Stance>;
  const good: FundsRow = { file: 'src/a.ts', fn: 'f', direction: '入', amountFrom: ['通道'], what: '一句话说明这一行', gates: okStance() };
  assert.deepEqual(registryProblems([good], exists), []);

  const missing = { ...good, gates: (({ 审批闸: _omit, ...rest }) => rest)(okStance()) } as unknown as FundsRow;
  assert.match(registryProblems([missing], exists).join('\n'), /漏填闸「审批闸」/);

  // 两条不同的拒绝分支各自走到(纪律 ②‴:太短那一支会先挡住短的空话,长句才走得到「空话词表」那一支)
  for (const bad of ['同上', '无', '不适用', '短']) {
    const r: FundsRow = { ...good, gates: { ...okStance(), 原因必填: { none: bad } } };
    assert.match(registryProblems([r], exists).join('\n'), /none 理由太短/, `理由「${bad}」应被「太短」这一支拒`);
  }
  for (const bad of ['同上,见上一行的说明文字', '同上,与上面几行的写法完全一样', '见上,与前一条相同的处理方式']) {
    const r: FundsRow = { ...good, gates: { ...okStance(), 原因必填: { none: bad } } };
    assert.match(registryProblems([r], exists).join('\n'), /none 理由写成了「/, `长句「${bad}」应被「空话词表」这一支拒`);
  }
  for (const bad of ['n/a', 'N/A   ']) {
    const r: FundsRow = { ...good, gates: { ...okStance(), 原因必填: { none: bad.padEnd(12, ' ') } } };
    assert.match(registryProblems([r], exists).join('\n'), /none 理由/, `理由「${bad}」应被拒`);
  }
  const emptyGap: FundsRow = { ...good, gates: { ...okStance(), 审批闸: { gap: '' } } };
  assert.match(registryProblems([emptyGap], exists).join('\n'), /gap/);
  const ghost: FundsRow = { ...good, gates: { ...okStance(), 审批闸: { needs: { caller: 'src/a.ts#nope' } } } };
  assert.match(registryProblems([ghost], exists).join('\n'), /调用方 src\/a\.ts#nope 不存在/);
  const badRef: FundsRow = { ...good, gates: { ...okStance(), 审批闸: { needs: { caller: 'no-hash' } } } };
  assert.match(registryProblems([badRef], exists).join('\n'), /要 <文件>#<函数>/);
  assert.match(registryProblems([good, good], exists).join('\n'), /登记重复/);
  const noFile: FundsRow = { ...good, file: 'src/none.ts' };
  assert.match(registryProblems([noFile], exists).join('\n'), /文件或导出符号不存在/);
  const badEntrance: FundsRow = { ...good, entrances: [{ name: '入口', at: 'src/a.ts#zzz' }] };
  assert.match(registryProblems([badEntrance], exists).join('\n'), /落点 src\/a\.ts#zzz 不存在/);
  const okNeeds: FundsRow = { ...good, gates: { ...okStance(), 审批闸: { needs: ['self', { caller: 'src/a.ts#g' }] } } };
  assert.deepEqual(registryProblems([okNeeds], exists), []);
});

// ═══ B. 真实登记表:合法 + 正向 + 引用先例表 ═══════════════════════════════════

const rowKey = (r: FundsRow) => `${r.file}#${r.fn}`;

test('B1 登记表本身合法:每行八道闸都表态 · 理由不是空话 · 每个 caller / 入口落点 / 辅助函数都真实存在', () => {
  assert.deepEqual(registryProblems(FUNDS_ROWS, unitExistsReal), []);
});

test('B2 PRD §3.2 点名的每个业务入口都在表里(名字子串匹配)', () => {
  const names = FUNDS_ROWS.flatMap((r) => (r.entrances ?? []).map((e) => e.name));
  for (const want of PRD_ENTRANCE_NAMES) {
    assert.ok(names.some((n) => n.includes(want)), `PRD 点名的入口「${want}」不在登记表里`);
  }
});

test('B3 gap 条数:头部注释写的 GAP_COUNT 与实际数出来的相等;每条 gap 都有说明(条数变了要同改,并在回报里列出)', () => {
  assert.equal(countGaps(), GAP_COUNT, `登记表里实际有 ${countGaps()} 条 gap,GAP_COUNT 写的是 ${GAP_COUNT}`);
  assert.ok(GAP_COUNT > 0, 'gap 条数为 0 —— 登记表存在的意义就是把缺口摆出来,全是 0 说明没逐条对着代码核');
});

interface Tuple { label: string; row: FundsRow; gate: Gate; stance: Stance }
function tuples(): Tuple[] {
  const out: Tuple[] = [];
  for (const r of FUNDS_ROWS) {
    // 漏填的闸由 B1 点名(那里报「漏填闸」);这里跳过,免得模块加载期就抛、整个文件红成一个看不出原因的 exitCode
    for (const g of GATES) if (r.gates[g] && typeof r.gates[g] === 'object') out.push({ label: `${rowKey(r)} · ${g}`, row: r, gate: g, stance: r.gates[g] });
    for (const e of r.entrances ?? []) {
      for (const g of GATES) {
        const s = e.gates?.[g];
        if (s) out.push({ label: `${rowKey(r)} · 入口「${e.name}」 · ${g}`, row: r, gate: g, stance: s });
      }
    }
  }
  return out;
}

const layerLabel = (l: Layer): string => (l === 'self' ? '本函数(含辅助函数)' : `调用方 ${l.caller}`);

// 每个 (入口 / 行, 闸, 层) 一条断言 —— 合并成「至少一处」的话,删掉其中一处照样绿(纪律 ②⁷)
for (const t of tuples()) {
  if ('needs' in t.stance) {
    for (const layer of layersOf(t.stance)) {
      test(`B4 正向 · ${t.label} · ${layerLabel(layer)}`, () => {
        const body = layerBody(read, t.row, layer);
        assert.ok(
          gateInBody(t.gate, body),
          `${t.label}:登记说闸「${t.gate}」长在「${layerLabel(layer)}」,但那一层剥注释后的函数体里找不到它的标记 ——\n`
          + `  标记 = ${GATE_MARKERS[t.gate].desc}\n`
          + `  这道闸被拆了,或者改了名 / 挪了地方?拆了 → 修回来(别改登记让它绿);挪了 → 改登记的层并写明理由。`,
        );
      });
    }
  }
}

// 引用先例表:只核「这个函数确实在那张表里」;表里的具体表态由那两张表自己的守卫(walletFundGates / betLimits)钉
for (const t of tuples()) {
  if (!('delegate' in t.stance)) continue;
  const d = t.stance.delegate;
  test(`B5 引用先例表 · ${t.label} → ${d.table}.${d.gate}`, () => {
    if (d.table === 'providerCreditSteps') {
      const steps = CREDIT_STEPS.filter((s) => s.fn === t.row.fn);
      assert.ok(steps.length > 0, `${t.row.fn} 不在 providerCreditSteps 里 —— 引用落空(该函数会让玩家余额增加,先例表要给它表态)`);
      if (d.gate === 'unanchoredGate') {
        assert.ok(steps.some((s) => s.unanchoredGate.gate === true),
          `${t.row.fn} 在 providerCreditSteps 里没有任何一步挂无锚入账阈值检查,登记表却引用它当「单笔上限」`);
      }
    } else {
      const all = Object.entries(PROVIDER_LANDINGS).flatMap(([p, l]) => betFnsOf(p, l));
      assert.ok(all.includes(t.row.fn), `${t.row.fn} 不在 providerLandings 的下注入口里(betFn / otherBetFns)—— 引用落空`);
    }
  });
}

// 接一家新供应商时,它的下注入口必须进资金入口登记表(清单第 10 条挂着这条守卫,见 test/providerOnboarding.test.ts)。
// 反向 C1 也会因为新钱包函数没登记而红,但那条只说「没登记」;这一条按**供应商动态枚举**,说得出是哪一家的哪个下注入口漏了什么。
test('B6 三方钱包下注入口登记:PROVIDER_LANDINGS 里每家的每个下注入口都在资金入口登记表里,且挂了下注风控与单笔上限', () => {
  const rows = new Map(FUNDS_ROWS.map((r) => [rowKey(r), r]));
  let checked = 0;
  for (const [provider, landing] of Object.entries(PROVIDER_LANDINGS)) {
    if (typeof landing.wallet !== 'string') continue; // 没有钱包的那家(落点表里写了 none)
    for (const fn of betFnsOf(provider, landing)) {
      const row = rows.get(`${landing.wallet}#${fn}`);
      assert.ok(row, `${provider} 的下注入口 ${landing.wallet}#${fn} 没有登记进 test/fundsEntrances.ts —— 新接的钱包下注入口要给八道闸各自表态`);
      assert.ok('needs' in row.gates['下注风控'], `${provider}/${fn}:下注入口必须表态「下注风控」为 needs(风控规则对下注的判定长在钱包函数里)`);
      const limit = row.gates['单笔上限'];
      assert.ok('delegate' in limit && limit.delegate.table === 'providerLandings',
        `${provider}/${fn}:下注入口的「单笔上限」要引用 providerLandings 的下注入口登记(不重抄),现在是 ${JSON.stringify(limit)}`);
      checked++;
    }
  }
  assert.ok(checked >= 3, `前置断言:只核到 ${checked} 个下注入口(cryptogame 1 + EliteHubz 2),枚举塌了`);
});

// ═══ C. 反向:src/ 里直接记账的导出函数集合 == 登记表 ═══════════════════════════

test('C1 反向:直接调 postJournal( 的导出函数集合 == 登记表的集合(新加一个记账函数没登记即红并点名)', () => {
  const paths = repoFiles(/^src\/.*\.tsx?$/);
  const files = paths.map((p) => ({ path: p, text: read(p) }));
  const derived = deriveEntrances(files);

  // 扫描面下限(写下限不写等号)。⚠️ 别用「文件总数 > 200」—— 那由存量撑着,扫描面塌了看不出来
  assert.ok(derived.calls >= 30, `只数到 ${derived.calls} 处 postJournal( 调用(2026-09-19 取证 37 处)—— 扫描面塌了,守卫在空转`);
  assert.ok(derived.callerFiles >= 10, `只有 ${derived.callerFiles} 个文件调 postJournal(,守卫在空转`);
  for (const must of ['src/lib/adminAdjust.ts', 'src/lib/deposits.ts', 'src/lib/withdrawals.ts', 'src/integrations/elitehubz/wallet.ts']) {
    assert.ok(paths.includes(must), `扫描面里没有 ${must} —— 守卫按错了文件集合`);
  }

  const want = new Map(FUNDS_ROWS.map((r) => [rowKey(r), r]));
  const got = new Map(derived.entries.map((e) => [`${e.file}#${e.fn}`, e]));
  const unregistered = [...got.keys()].filter((k) => !want.has(k)).sort();
  const stale = [...want.keys()].filter((k) => !got.has(k)).sort();
  assert.deepEqual(unregistered, [],
    `这些导出函数直接(或经不导出的辅助函数)调了 postJournal(,却没登记进 test/fundsEntrances.ts:\n  ${unregistered.join('\n  ')}\n`
    + `  → 给它加一行并给八道闸各自表态;它该过哪几道闸,先对着旁边同类入口逐条问「这条新路径走不走它」。`);
  assert.deepEqual(stale, [],
    `登记表里这些行已经不直接记账了(改名 / 删除 / 记账挪走了),登记成了过期通行证:\n  ${stale.join('\n  ')}`);
  for (const [k, row] of want) {
    const g = got.get(k)!;
    assert.deepEqual([...(row.helpers ?? [])].sort(), g.helpers,
      `${k} 登记的 helpers 与语法树算出来的不一致(登记 ${JSON.stringify(row.helpers ?? [])},实际 ${JSON.stringify(g.helpers)})`);
  }
});

// 2026-09-19 T19:这里原来是 **C2「死代码标记」** —— 断言标了 `unreachable` 的行在 src / scripts 里
// 确实没人引用。它守的那两行(`bonus.ts` 的 `grantBonusInTx` / `grantLockedBonusInTx`)本单已按 PO 的
// 判定连函数一起删除,`unreachable` 字段也随之删掉,**它断的那句话已经不存在** —— 按 CLAUDE.md
// 「守卫退休条款」判据①退役。它自己的失败文案原文就写着这条出路:「没有 unreachable 行 —— 这条守卫
// 在空转,或者死代码已经删掉(那就把这一条一起删)」。
// ⚠️ 这不是「为了让红变绿删守卫」:再出现死记账函数时,连同 `unreachable` 字段与这条守卫一起重写。

test('C3 登记表自检:Entrance 的 at 与 needs 的 caller 用同一种写法(<文件>#<符号>)', () => {
  for (const r of FUNDS_ROWS) {
    for (const e of r.entrances ?? []) splitLayerRef((e as Entrance).at);
  }
});
