import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  LOTTERY_CONFIG_PREFIX, LOTTERY_DIRECTION_PLAYS, LOTTERY_DRAW_PREFIX, LOTTERY_PLAYS,
  capEff, diffLotteryPlays, fmtCap, fmtOdds, lotteryPathLabel, lotteryPathOf, lotteryPlaysWeakenings,
  oddsEff, oddsKeyLabel, playDirections, playsLeafLabel, scopeLabel, type LotteryRelaxScope,
} from '../src/lib/lotteryRelaxSpec';
import {
  PLAYS_LEAF_IO, applyRelaxItems, groupRelaxItemsByDraw, pathMismatches, relaxStoresOf,
  relaxSummaryText, relaxTargetOf, splitWeakenedSave, submitPermissionOfRelax, weakenedPathLabel,
  type RelaxItem,
} from '../src/lib/controlRelaxSpec';
import { relaxItemText } from '../src/lib/tenantSaveResult';
import { weakenedControls } from '../src/lib/controlWeakening';
import { MONEY_GATE_PATHS, diffTenantConfig, moneyGateOf } from '../src/lib/configAudit';
import { defaultLotteryConfig, type PlayConfig } from '../src/lib/lotteryConfig';
import { coveredActionsOf, missingFrom, scenarioKeysOf } from './approvalWiringCoverage';
import { regionFrom } from './sliceAt';

// 六合彩赔率 / 限额 + 托管国库与出款密钥并入「放松管控」(战役「风控与审计整改」T13c,
// PRD `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.3)。
//
// 判定是纯函数 —— **喂真实的 `plays` / `tenant.config` 形状跑一遍**,不 grep 源码(纪律 ②ˣ);
// 接线另有源码断言钉调用点(纯函数写对、接错地方,故障形态一模一样,纪律 ②⁗)。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 剥注释:负向断言命中注释就是永远为真的空转(本项目踩过三次)。 */
const code = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

const CONFIG_SCOPE: LotteryRelaxScope = { kind: 'config' };
const DRAW_SCOPE: LotteryRelaxScope = { kind: 'draw', drawId: 'cldraw000123', issue: '20260919001' };

/** 一个最小的玩法配置(只带要比的那几格)。 */
const play = (p: Partial<PlayConfig> = {}): PlayConfig => ({
  enabled: true, odds: { '01': 48995 }, minCents: 100, maxCents: 100_000, maxOptionCents: 0, ...p,
});
const plays = (p: Partial<PlayConfig> = {}) => ({ tema: play(p) });
const paths = (items: { path: string }[]) => items.map((i) => i.path).sort();

// ══ ① 六合彩放松判定 ══════════════════════════════════════════════════════════

test('① 赔率调高算放松、调低不算;展示串是人话不是毫值', () => {
  const up = lotteryPlaysWeakenings(plays(), plays({ odds: { '01': 98000 } }), CONFIG_SCOPE);
  assert.deepEqual(paths(up), ['lottery.config.tema.odds.01']);
  assert.equal(up[0].from, '1:48.995', `改前赔率没渲染成人话:${up[0].from}`);
  assert.equal(up[0].to, '1:98', `改后赔率没渲染成人话:${up[0].to}`);
  assert.ok(!/48995|98000/.test(`${up[0].from}${up[0].to}`), '毫值直接摆给运营看了');
  assert.deepEqual(lotteryPlaysWeakenings(plays(), plays({ odds: { '01': 20000 } }), CONFIG_SCOPE), [], '调低赔率不该算放松');
});

test('① 新增一个赔率键 = 从「不赔」变成「赔 N 倍」,算放松(只遍历改前的键会整个漏掉)', () => {
  const after = { tema: play({ odds: { '01': 48995, '02': 48995 } }) };
  assert.deepEqual(paths(lotteryPlaysWeakenings(plays(), after, CONFIG_SCOPE)), ['lottery.config.tema.odds.02']);
  // 反向:删掉一个赔率键 = 那一项不再赔 = 收紧,不算放松
  assert.deepEqual(lotteryPlaysWeakenings(after, plays(), CONFIG_SCOPE), []);
});

test('① 单注上限:调高算松、改成 0(不限)算松、调低不算', () => {
  assert.deepEqual(paths(lotteryPlaysWeakenings(plays(), plays({ maxCents: 900_000 }), CONFIG_SCOPE)), ['lottery.config.tema.maxCents']);
  const uncapped = lotteryPlaysWeakenings(plays(), plays({ maxCents: 0 }), CONFIG_SCOPE);
  assert.deepEqual(paths(uncapped), ['lottery.config.tema.maxCents']);
  assert.equal(uncapped[0].to, '不限', '`0` 没被渲染成「不限」—— 运营会看到「$0.00」,读成最严的一档');
  assert.match(uncapped[0].why, /上限被取消/);
  assert.deepEqual(lotteryPlaysWeakenings(plays(), plays({ maxCents: 1_000 }), CONFIG_SCOPE), [], '调低上限不该算放松');
  // 反方向:从「不限」收到一个具体值,是收紧
  assert.deepEqual(lotteryPlaysWeakenings(plays({ maxCents: 0 }), plays({ maxCents: 1_000 }), CONFIG_SCOPE), []);
});

test('① 单选项接单上限走同一套 0 语义(本期每选项的庄家单边敞口封顶)', () => {
  // 改前 0 = 不限,改成 50_000 是**收紧**
  assert.deepEqual(lotteryPlaysWeakenings(plays({ maxOptionCents: 0 }), plays({ maxOptionCents: 50_000 }), CONFIG_SCOPE), []);
  const up = lotteryPlaysWeakenings(plays({ maxOptionCents: 50_000 }), plays({ maxOptionCents: 0 }), CONFIG_SCOPE);
  assert.deepEqual(paths(up), ['lottery.config.tema.maxOptionCents']);
  // 缺这个键(存量期次的快照里可能没有)= 不限,与写 0 同值 —— 不算变化
  assert.deepEqual(lotteryPlaysWeakenings({ tema: play({ maxOptionCents: undefined as unknown as number }) }, plays({ maxOptionCents: 0 }), CONFIG_SCOPE), []);
});

test('① `0` 的含义与下注闸一致:0 / 缺失 / 负数 = 不限;赔率的 0 / 缺失 = 不赔', () => {
  for (const v of [0, undefined, null, -1, 'x']) assert.equal(capEff(v), Infinity, `上限 ${String(v)} 应当成「不限」`);
  assert.equal(capEff(100), 100);
  for (const v of [0, undefined, null, -1, 'x']) assert.equal(oddsEff(v), 0, `赔率 ${String(v)} 应当成「不赔」`);
  assert.equal(oddsEff(8000), 8000);
  assert.equal(fmtCap(0, 'lottery.config.tema.maxCents'), '不限');
  assert.equal(fmtCap(100_000, 'lottery.config.tema.maxCents'), '$1,000.00');
  assert.equal(fmtOdds(0), '不赔');
});

test('① `enabled` 打开与 `minCents` 调低**不算**放松(PRD 没写,不自己加)', () => {
  assert.deepEqual(lotteryPlaysWeakenings(plays({ enabled: false }), plays({ enabled: true }), CONFIG_SCOPE), []);
  assert.deepEqual(lotteryPlaysWeakenings(plays(), plays({ minCents: 1 }), CONFIG_SCOPE), []);
  // 而方向表里这两维确实登记成「不算」(而不是漏登记)
  const d = playDirections('tema');
  assert.equal(d.enabled, null);
  assert.equal(d.minCents, null);
  assert.equal(d.odds, 'up');
  assert.equal(d.maxCents, 'up');
  assert.equal(d.maxOptionCents, 'up');
});

test('① 本期那一档:路径带 drawId、名字带期号(审批人看到的必须是他认得的那个号)', () => {
  const w = lotteryPlaysWeakenings(plays(), plays({ odds: { '01': 98000 } }), DRAW_SCOPE);
  assert.deepEqual(paths(w), ['lottery.draw.cldraw000123.tema.odds.01']);
  assert.match(w[0].label, /第 20260919001 期/, '摘要里没有期号 —— 审批人看到的是一串 drawId');
  assert.ok(!w[0].label.includes('cldraw000123'), '把 drawId 摆给审批人看了');
  assert.equal(scopeLabel(CONFIG_SCOPE), '六合彩模板');
  assert.equal(lotteryPathOf(DRAW_SCOPE, 'tema.maxCents'), 'lottery.draw.cldraw000123.tema.maxCents');
});

test('① 方向表逐个玩法登记:玩法清单里新增一个而这里没登记 → 红(两个方向都钉)', () => {
  assert.ok(LOTTERY_PLAYS.length >= 12, `前置:玩法清单只剩 ${LOTTERY_PLAYS.length} 个 —— 是不是被清空了`);
  for (const p of LOTTERY_PLAYS) {
    assert.ok(LOTTERY_DIRECTION_PLAYS.includes(p), `玩法 ${p} 没有登记放松方向 —— 新玩法要有人看一眼「哪边算放松」`);
  }
  for (const p of LOTTERY_DIRECTION_PLAYS) {
    assert.ok((LOTTERY_PLAYS as readonly string[]).includes(p), `方向表里的 ${p} 已经不是玩法了 —— 陈旧登记会静默扩大成「这个名字随便用」`);
  }
});

test('① 每个默认赔率键都说得出人话名(新玩法 / 新选项没有名字就红)', () => {
  const cfg = defaultLotteryConfig();
  let checked = 0;
  for (const p of LOTTERY_PLAYS) {
    for (const key of Object.keys(cfg.plays[p].odds)) {
      const label = oddsKeyLabel(p, key);
      assert.ok(label && label !== key, `玩法 ${p} 的赔率键 ${key} 没有人话名(渲染成 ${label})`);
      assert.ok(!label.includes('undefined'), `玩法 ${p} 的赔率键 ${key} 渲染成了「${label}」`);
      checked++;
    }
  }
  assert.ok(checked >= 500, `前置:只核了 ${checked} 个赔率键 —— 扫描面塌了`);
});

// ══ ② 托管判定(走统一的 `weakenedControls`,口径单源 `configAudit.GATES`)═══════════

const ctx = { platformMinDepositUsd: 1 };
const custody = (t: Record<string, unknown>) => ({ custody: { treasury: t } });

test('② 国库地址:增、删、清空、换一个,都算放松', () => {
  const a = custody({ evm: ['0x1111111111111111111111111111111111111111'] });
  const b = custody({ evm: ['0x1111111111111111111111111111111111111111', '0x2222222222222222222222222222222222222222'] });
  assert.deepEqual(paths(weakenedControls(a, b, ctx)), ['custody.treasury.evm'], '增一个地址没算放松');
  assert.deepEqual(paths(weakenedControls(b, a, ctx)), ['custody.treasury.evm'], '删一个地址没算放松');
  assert.deepEqual(paths(weakenedControls(a, custody({ evm: [] }), ctx)), ['custody.treasury.evm'], '清空没算放松');
  assert.deepEqual(paths(weakenedControls(a, custody({ tron: ['TXYZ'] }), ctx)).sort(), ['custody.treasury.evm', 'custody.treasury.tron']);
  assert.deepEqual(weakenedControls(a, a, ctx), [], '没改也报了放松');
});

test('② 国库地址给审批人看的是「几个地址」,不是一串 42 位地址(而审计仍留着地址本身)', () => {
  const a = custody({ evm: ['0x1111111111111111111111111111111111111111'] });
  const b = custody({ evm: ['0x1111111111111111111111111111111111111111', '0x2222222222222222222222222222222222222222'] });
  const w = weakenedControls(a, b, ctx)[0];
  assert.equal(w.from, '1 个地址');
  assert.equal(w.to, '2 个地址');
  assert.ok(!`${w.from}${w.to}`.includes('0x'), `审批摘要里塞了地址原文:${w.from} → ${w.to}`);
  assert.equal(weakenedControls(a, custody({ evm: [] }), ctx)[0].to, '未登记', '清空国库没说清是「一个都没有」');
  assert.equal(weakenedControls({}, a, ctx)[0].from, '未设', '「从来没登记过」与「登记了 0 个」要分得开');
  // 审计那一侧**仍然留着地址**(公开信息;事后要查「换成了哪一组」)
  const changes = diffTenantConfig(a, b, []);
  const row = changes.find((c) => c.path === 'custody.treasury.evm')!;
  assert.ok(row.to.includes('0x2222'), `审计没留下地址本身:${row.to}`);
});

test('② 出款密钥在摘要里是一句完整的话「出款密钥将被更换」,不是「A → B」', () => {
  const w = weakenedControls({}, { custody: { payoutSecret: 'enc:v1:AAAA' } }, ctx)[0];
  assert.equal(w.from, '', '出款密钥的改前值必须是空串(给 relaxItemText 的哨兵)');
  assert.equal(w.to, '将被更换');
  assert.equal(relaxItemText(w), '出款密钥将被更换', `审批页那一句不是 PRD 要的写法:${relaxItemText(w)}`);
});

test('② 签名器自报的 `observed*` **不算**(10 秒一次的轮询,不是人改的)', () => {
  const a = custody({ evm: ['0x1111111111111111111111111111111111111111'] });
  const b = custody({
    evm: ['0x1111111111111111111111111111111111111111'],
    observedEvm: '0x3333333333333333333333333333333333333333',
    observedTron: 'TAAA', observedAt: new Date().toISOString(),
  });
  assert.deepEqual(weakenedControls(a, b, ctx), [], '签名器自报的国库地址被算成了「放松管控」—— 每次轮询都会开一张审批单');
  // 反向:它们确实不在资金闸登记表里(不是靠判定里一个 if 兜着)
  for (const p of ['custody.treasury.observedEvm', 'custody.treasury.observedTron', 'custody.treasury.observedAt']) {
    assert.equal(moneyGateOf(p), undefined, `${p} 被登记成了资金闸`);
  }
});

test('② 出款密钥:新设 / 更换 / 清除都算放松;比的是密文,不解密', () => {
  const none = {};
  const one = { custody: { payoutSecret: 'enc:v1:AAAA' } };
  const two = { custody: { payoutSecret: 'enc:v1:BBBB' } };
  assert.deepEqual(paths(weakenedControls(none, one, ctx)), ['custody.payoutSecret'], '新设密钥没算放松');
  assert.deepEqual(paths(weakenedControls(one, two, ctx)), ['custody.payoutSecret'], '更换密钥没算放松');
  assert.deepEqual(paths(weakenedControls(one, none, ctx)), ['custody.payoutSecret'], '清除密钥没算放松');
  assert.deepEqual(weakenedControls(one, one, ctx), [], '同一串密文被判成变了');
  // 展示串脱敏:`fmtValue` 按词形判,密文一个字都不许出现在给人看的串里
  const w = weakenedControls(one, two, ctx)[0];
  assert.ok(!`${w.from}${w.to}`.includes('BBBB'), `密文进了展示串:${w.from} → ${w.to}`);
});

test('② 这三项确实进了资金闸登记表(方向 any),`deposit.minUsd` / `withdrawal.payoutMode` 本来就在', () => {
  for (const p of ['custody.treasury.evm', 'custody.treasury.tron', 'custody.payoutSecret']) {
    assert.equal(moneyGateOf(p)?.dir, 'any', `${p} 不在登记表里或方向不是 any`);
    assert.ok(MONEY_GATE_PATHS.includes(p), `${p} 不在 MONEY_GATE_PATHS 里`);
  }
  assert.equal(moneyGateOf('deposit.minUsd')?.dir, 'down');
  assert.equal(moneyGateOf('withdrawal.payoutMode')?.dir, 'any');
});

// ══ ③ 按前缀分派 + 逐路径比对 ═════════════════════════════════════════════════

test('③ 前缀分派:三个存放位置各自认得出来,相对路径剥得干净', () => {
  assert.deepEqual(relaxTargetOf('adjustLimits.maxPerTxCents'), { store: 'tenant', rel: 'adjustLimits.maxPerTxCents' });
  assert.deepEqual(relaxTargetOf('custody.payoutSecret'), { store: 'tenant', rel: 'custody.payoutSecret' });
  assert.deepEqual(relaxTargetOf(`${LOTTERY_CONFIG_PREFIX}tema.odds.01`), { store: 'lotteryConfig', rel: 'tema.odds.01' });
  assert.deepEqual(relaxTargetOf(`${LOTTERY_DRAW_PREFIX}abc.tema.maxCents`), { store: 'lotteryDraw', rel: 'tema.maxCents', drawId: 'abc' });
  assert.deepEqual(relaxStoresOf([{ path: 'lottery.config.tema.odds.01' }, { path: 'lottery.config.tema.maxCents' }]), ['lotteryConfig']);
  assert.deepEqual(relaxStoresOf([{ path: 'deposit.minUsd' }, { path: 'lottery.config.tema.maxCents' }]), ['lotteryConfig', 'tenant']);
});

test('③ 本期那一档按 drawId 分组(一张单里两期,各锁各的行)', () => {
  const g = groupRelaxItemsByDraw([
    { path: 'lottery.draw.A.tema.odds.01' }, { path: 'lottery.draw.B.tema.maxCents' }, { path: 'lottery.draw.A.tema.maxCents' },
    { path: 'deposit.minUsd' },
  ]);
  assert.deepEqual(g.map((x) => x.drawId).sort(), ['A', 'B']);
  assert.equal(g.find((x) => x.drawId === 'A')!.items.length, 2);
});

test('③ 拆分:放松的赔率被还原成改前值,同一次保存里的收紧照常落库', () => {
  const before = { tema: play({ odds: { '01': 48995 }, maxCents: 100_000 }) };
  const next = { tema: play({ odds: { '01': 98000 }, maxCents: 1_000 }) }; // 赔率调高(松)+ 上限调低(紧)
  const weakened = lotteryPlaysWeakenings(before, next, CONFIG_SCOPE);
  const r = splitWeakenedSave({
    before: before as unknown as Record<string, unknown>,
    next: next as unknown as Record<string, unknown>,
    weakened, gateOpen: true, approverCounts: {}, io: PLAYS_LEAF_IO,
  });
  const out = r.config as unknown as Record<string, PlayConfig>;
  assert.equal(out.tema.odds['01'], 48995, '放松的赔率没有被还原成改前值');
  assert.equal(out.tema.maxCents, 1_000, '收紧的那一项被押到了批准之后');
  assert.deepEqual(paths(r.pending), ['lottery.config.tema.odds.01']);
  assert.equal(r.pending[0].before, 48995);
  assert.equal(r.pending[0].after, 98000);
});

test('③ 闸关时全部直接生效,不产生要转审批的项', () => {
  const before = plays();
  const next = plays({ odds: { '01': 98000 } });
  const r = splitWeakenedSave({
    before: before as unknown as Record<string, unknown>,
    next: next as unknown as Record<string, unknown>,
    weakened: lotteryPlaysWeakenings(before, next, CONFIG_SCOPE),
    gateOpen: false, approverCounts: {}, io: PLAYS_LEAF_IO,
  });
  assert.equal(r.pending.length, 0);
  assert.equal(r.applied.length, 1);
  assert.equal((r.config as unknown as Record<string, PlayConfig>).tema.odds['01'], 98000);
});

test('③ 逐路径比对:一致 → 放行;被别人改过 → 点名那一项与它现在的值', () => {
  const item: RelaxItem = {
    path: 'lottery.config.tema.odds.01', label: '六合彩模板 · 特码 · 赔率 01', from: '1:48.995', to: '1:98',
    beforeSet: true, before: 48995, afterSet: true, after: 98000,
  };
  assert.deepEqual(pathMismatches(plays() as unknown as Record<string, unknown>, [item], PLAYS_LEAF_IO), []);
  const bad = pathMismatches(plays({ odds: { '01': 77_000 } }) as unknown as Record<string, unknown>, [item], PLAYS_LEAF_IO);
  assert.equal(bad.length, 1);
  assert.match(bad[0].label, /特码 · 赔率 01/);
  assert.equal(bad[0].actual, '77000');
  // 批准执行:改后值写回
  const cfg = plays() as unknown as Record<string, unknown>;
  applyRelaxItems(cfg, [item], PLAYS_LEAF_IO);
  assert.equal((cfg as unknown as Record<string, PlayConfig>).tema.odds['01'], 98000);
});

test('③ 审计改前改后:赔率 / 限额的差异逐条落成人话(原来只记 { enabled })', () => {
  const before = { tema: play({ odds: { '01': 48995 }, maxCents: 100_000 }) };
  const after = { tema: play({ odds: { '01': 98000 }, maxCents: 0 }) };
  const w = lotteryPlaysWeakenings(before, after, CONFIG_SCOPE);
  const changes = diffLotteryPlays(before, after, CONFIG_SCOPE, w);
  const byPath = new Map(changes.map((c) => [c.path, c]));
  assert.ok(byPath.has('lottery.config.tema.odds.01'), '赔率改动没进审计');
  assert.equal(byPath.get('lottery.config.tema.odds.01')!.from, '1:48.995');
  assert.equal(byPath.get('lottery.config.tema.maxCents')!.to, '不限');
  assert.ok(changes.every((c) => c.gate), '赔率与上限没被标成资金闸 —— 截断时会先被丢掉');
  assert.ok(byPath.get('lottery.config.tema.odds.01')!.weakened, '放松项没被标出来');
  // 只改了不算放松的那一维 → 仍然进审计(留痕),但不标 weakened
  const c2 = diffLotteryPlays(plays(), plays({ minCents: 1 }), CONFIG_SCOPE, []);
  assert.equal(c2.length, 1);
  assert.equal(c2[0].weakened, false);
});

test('③ 告警条拿得到名字:六合彩两类路径都翻得成人话(别处不许另建一张名字表)', () => {
  assert.match(weakenedPathLabel('lottery.config.tema.odds.01'), /六合彩模板 · 特码 · 赔率/);
  assert.match(weakenedPathLabel('lottery.draw.cldraw000123.tema.maxCents'), /六合彩本期.*特码 · 单注上限/);
  assert.equal(weakenedPathLabel('custody.treasury.evm'), '国库地址(EVM)');
  assert.equal(weakenedPathLabel('custody.payoutSecret'), '出款密钥');
  assert.equal(lotteryPathLabel('lottery.config.tema.maxOptionCents'), '六合彩模板 · 特码 · 单选项接单上限');
  assert.equal(playsLeafLabel('tema.maxCents'), '特码 · 单注上限');
  // 玩法名只出现一次:`describeBet` 自带玩法名,前面又写了一次 —— 实机 2026-09-19 照到过
  // 「特码 · 赔率 特码 01」。两处各一条,别合并(连码走的是另一张名字表,不经这条去重)。
  assert.equal(playsLeafLabel('tema.odds.01'), '特码 · 赔率 01', `玩法名重复了:${playsLeafLabel('tema.odds.01')}`);
  assert.equal(playsLeafLabel('lianma.odds.2ALL'), '连码 · 赔率 二全中');
});

// ══ ④ 出款密钥:明文一个字都不许落地 ═════════════════════════════════════════

test('④ 出款密钥:审批 payload / 审批页摘要 / 保存提示三处各钉一条,全都见不到明文', () => {
  const PLAIN = 'super-secret-signer-key-1234567890';
  const CIPHER = 'enc:v1:ZZZZ';
  const before = {};
  const next = { custody: { payoutSecret: CIPHER } };
  const w = weakenedControls(before, next, ctx);
  const r = splitWeakenedSave({ before, next, weakened: w, gateOpen: true, approverCounts: {} });
  assert.equal(r.pending.length, 1, '换出款密钥没有转审批');
  const item = r.pending[0];
  // ① payload:存的是密文,不是明文
  assert.equal(item.after, CIPHER, '审批单里存的不是密文');
  assert.ok(!JSON.stringify(item).includes(PLAIN), '审批单 payload 里出现了密钥明文');
  // ② 审批页摘要:连密文都不显示
  const summary = relaxSummaryText([item]);
  assert.ok(!summary.includes(PLAIN), '审批页摘要里出现了密钥明文');
  assert.ok(!summary.includes(CIPHER), `审批页摘要里出现了密文:${summary}`);
  // ③ 保存提示(与摘要共用 `relaxItemText`)
  const text = relaxItemText(item);
  assert.ok(!text.includes(PLAIN) && !text.includes(CIPHER), `保存提示里出现了密钥:${text}`);
});

test('④ 执行时复用 `setPayoutSecret` 的长度闸,不抄一份;明文不进返回值也不进日志', () => {
  const custodySrc = code(read('src/lib/custody.ts'));
  // 长度闸只有一份:`assertPayoutSecretLength`;`setPayoutSecret` 与密文版都调它
  assert.equal((custodySrc.match(/secret\.length < 24/g) ?? []).length, 1, '「至少 24 位」这句判定出现了不止一份');
  const enc = regionFrom(custodySrc, 'export function assertEncryptedPayoutSecretOk(', '\n}\n', '密文版长度闸');
  assert.match(enc, /assertPayoutSecretLength\(decryptSecret\(enc\)\)/, '审批执行时没有复用长度闸');
  const exec = code(read('src/lib/approvalActions.ts'));
  assert.match(exec, /assertEncryptedPayoutSecretOk\(it\.after\)/, '审批执行器没在写之前核一次密钥长度');
  // 执行器不许自己解密(明文只在 custody.ts 那一行里存在)
  assert.ok(!/decryptSecret\(/.test(exec), '审批执行器自己解密了出款密钥 —— 明文不该离开 custody.ts');
});

// ══ ⑤ 接线:四条保存路径 + 执行器(纪律 ②⁗,逐条钉不合并)══════════════════════

test('⑤ 六合彩模板保存路由:锁内判放松、锁内建单、审计带改前改后', () => {
  const s = code(read('src/app/api/admin/lottery/route.ts'));
  const put = regionFrom(s, 'export async function PUT', '\n}\n', '六合彩配置保存');
  assert.match(put, /updateLotteryConfigLocked\(tid, async \(cur\)/, '没走带行锁的唯一写入口');
  assert.match(put, /gateLotteryPlaysRelax\(\{/, '没有按叶子路径拆开、没接放松管控闸');
  assert.match(put, /relaxGateOpen\(\(await tenantById\(tid\)\)\?\.config\)/, '闸开不开没有读租户配置里的审批开关');
  assert.match(put, /diffLotteryPlays\(beforePlays, merged\.plays/, '审计没带改前改后');
  assert.match(put, /action: 'lottery\.saveConfig'/, '审计动作名变了 —— 告警条与审计筛选都认这个名字');
  assert.match(put, /writePendingApprovalAudit\(\{/, '转审批没留痕');
});

test('⑤ 本期赔率:`setOdds` 与 `publish` 共用同一个带闸的保存(各写一遍必然漂)', () => {
  const s = code(read('src/app/api/admin/lottery/draws/[id]/route.ts'));
  const fn = regionFrom(s, 'async function saveDrawPlaysGated(', '\n}\n', '本期赔率保存壳');
  assert.match(fn, /setDrawPlaysLocked\(tid, drawId, plays, async \(ctx\)/, '没在期次行的锁内做');
  assert.match(fn, /gateLotteryPlaysRelax\(\{/, '没接放松管控闸');
  assert.match(fn, /diffLotteryPlays\(before, after, scope, weakened\)/, '审计没带改前改后');
  // 两个动作各钉一条:合成「至少有一处调了」的话,删掉 publish 那一处照样绿 ——
  // 而 publish 才是赔率真正生效的那一刻(纪律 ②⁷)。
  const post = regionFrom(s, 'export async function POST(', '\n}\n', '单期动作路由');
  assert.match(post, /saveDrawPlaysGated\(tid, operator, params\.id, plays, 'lottery\.setDrawOdds'\)/, 'setOdds 没走带闸的保存');
  assert.match(post, /saveDrawPlaysGated\(tid, operator, params\.id, plays, 'lottery\.publish', true\)/, 'publish 没走带闸的保存(第三个参数 true = 改前改后并进 publish 那一条审计,别再写一条同名的)');
});

test('⑤ `publish` 同时带「发布」与「调高赔率」:发布立即生效,赔率进审批(顺序承重)', () => {
  const s = code(read('src/app/api/admin/lottery/draws/[id]/route.ts'));
  const branch = regionFrom(s, "if (action === 'publish') {", 'return jsonOk({ ...r,', 'publish 分支');
  const iSave = branch.indexOf('saveDrawPlaysGated(');
  const iPub = branch.indexOf('publishDraw(tid, params.id, operator.id)');
  assert.ok(iSave > 0 && iPub > 0, '前置断言:publish 分支里的两步锚点丢了');
  assert.ok(iSave < iPub, '赔率保存必须排在开盘之前 —— 反过来的话本期按「还没落库」的赔率开售');
  // 反向:不许把开盘本身也押去审批
  assert.ok(!/if \(g\?\.submitted\) return/.test(branch), '有赔率进审批时把「发布」也押走了 —— 该开的盘开不了');
});

test('⑤ 托管四个动作都走带闸的保存壳(逐条钉:少一条那个入口就绕过审批)', () => {
  const s = code(read('src/app/api/admin/custody/route.ts'));
  const CASES: [string, string][] = [
    ["d.action === 'setTreasury'", '国库地址'],
    ["d.action === 'setPayoutSecret'", '出款密钥'],
    ["d.action === 'setMinDeposit'", '最小充值金额'],
    ["d.action === 'setPayoutMode'", '出款模式'],
  ];
  for (const [anchor, label] of CASES) {
    const i = s.indexOf(anchor);
    assert.ok(i > 0, `前置断言:找不到 ${label} 那个分支`);
    // **切到下一个分支为止,不许按固定长度切**:固定窗口会伸进隔壁那个 `if` 里,
    // 而隔壁如果接了闸,这一条就被邻居满足、拆掉本分支也照样绿(F10 证伪当场撞到)。
    const rest = s.slice(i + anchor.length);
    const next = rest.indexOf("if (d.action === '");
    const seg = next > 0 ? rest.slice(0, next) : rest;
    assert.match(seg, /await gated\(/, `${label}没走带放松管控闸的保存 —— 这个入口仍然一个人说了算`);
  }
  // 保存壳自己:走共用函数 + 审计带改前改后 + 被拒留痕
  const gatedFn = regionFrom(s, 'const gated = async (', '\n    };\n', '托管保存壳');
  assert.match(gatedFn, /saveTenantConfigWithRelaxGate\(\{/, '保存壳没走共用的租户配置保存');
  assert.match(gatedFn, /changes: r\.changes/, '审计没带改前改后');
  assert.match(gatedFn, /writeRejectionAudit\(\{/, '撞在途单被拒没有留痕');
  assert.match(gatedFn, /writePendingApprovalAudit\(\{/, '转审批没留痕');
});

test('⑤ 反向:后台路由不许绕过闸直调底层写入口(绕过去的那条路径一个人就说了算)', () => {
  // 与 T11「路由直调守卫」同一形状。`setTreasuryAddresses` / `setPayoutSecret` / `setMinDepositUsd`
  // 现在只剩 E2E 夹具在用(它们本来就在闸外造数据);后台路由一旦直调,那个入口就重新绕过审批,
  // 而页面、审批列表、审计**看起来全都正常**。
  const { readdirSync, statSync } = require('node:fs') as typeof import('node:fs');
  const walk = (dir: string): string[] => readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : [];
  });
  const files = walk(join(ROOT, 'src', 'app', 'api', 'admin'));
  assert.ok(files.length >= 50, `后台接口只扫到 ${files.length} 个 —— 扫描面塌了`);
  assert.ok(files.some((f) => f.endsWith(join('custody', 'route.ts'))), '前置断言:托管路由不在扫描面里');
  for (const f of files) {
    const s = code(readFileSync(f, 'utf8'));
    for (const fn of ['setTreasuryAddresses(', 'setPayoutSecret(', 'setMinDepositUsd(']) {
      assert.ok(!s.includes(fn), `${f.slice(ROOT.length + 1)} 直调了 ${fn} —— 绕过「放松管控」闸,这个入口又变成一个人说了算`);
    }
  }
});

test('⑤ 审批执行器:按前缀分派,六合彩两类各自在自己那一行的锁内比对', () => {
  const s = code(read('src/lib/approvalActions.ts'));
  const exec = regionFrom(s, "...meta('control.relax')", 'return { paths,', '放松管控执行器');
  assert.match(exec, /relaxStoresOf\(items\)/, '执行器没按存放位置分派');
  assert.match(exec, /stores\.length !== 1/, '一张单混了多个存放位置时没有拒绝 —— 「整单作废」就不再成立');
  assert.match(exec, /executeLotteryConfigRelax\(ctx, items\)/, '模板那一档没有分派出去');
  assert.match(exec, /executeLotteryDrawRelax\(ctx, items\)/, '本期那一档没有分派出去');
  const store = code(read('src/lib/lotteryConfigStore.ts'));
  // 模板:行锁 + 逐路径比对 + 不过就抛(整单作废)
  const cfgFn = regionFrom(store, 'export async function applyLotteryConfigRelax(', '\n}\n', '模板执行');
  assert.match(cfgFn, /pathMismatches\(cur\.plays as unknown as Record<string, unknown>, items, PLAYS_LEAF_IO\)/, '模板没在锁内逐路径比对');
  assert.match(cfgFn, /throw new ControlRelaxError\(mismatchMessage\(bad\)\)/, '模板比对不过没整单作废');
  const locked = regionFrom(store, 'export async function updateLotteryConfigLocked(', '\n}\n', '模板写入口');
  assert.match(locked, /FOR UPDATE/, '模板写入口没有取行锁');
  assert.match(locked, /pg_advisory_xact_lock/, '模板行可能还不存在,只有行锁挡不住两个并发的第一次保存');
  // 本期:行锁 + 封盘该项作废 + 比对不过整单作废
  const drawFn = regionFrom(store, 'export async function applyDrawRelax(', '\n}\n', '本期执行');
  assert.match(drawFn, /FOR UPDATE/, '本期没有取行锁');
  assert.match(drawFn, /ODDS_EDITABLE_STATUSES as readonly string\[\]\)\.includes\(draw\.status\)/, '批准时没有复查期次状态');
  assert.match(drawFn, /已封盘,赔率不能再改,这一项作废/, '封盘那一档没有「这一项作废并写明」');
  assert.match(drawFn, /throw new ControlRelaxError\(mismatchMessage\(bad\)\)/, '本期比对不过没整单作废');
  // 反向:封盘不许被写成整单失败(那会让同一张单里别的期次连坐)
  assert.ok(!/throw new ControlRelaxError\(`第 \$\{draw\.issue\} 期已封盘/.test(drawFn), '封盘被写成了整单失败');
});

test('⑤ 告警条读得到这几类:新动作名在扫描面里(漏一个 = 那一类放松整类不可见)', () => {
  const feed = code(read('src/lib/controlWeakeningFeed.ts'));
  const region = regionFrom(feed, 'const WEAKENED_ACTIONS = [', '];', '告警条扫描面');
  for (const a of ['lottery.saveConfig', 'lottery.setDrawOdds', 'lottery.publish',
    'custody.setTreasury', 'custody.setPayoutSecret', 'custody.setMinDeposit', 'custody.setPayoutMode']) {
    assert.ok(region.includes(`'${a}'`), `告警条的扫描面里没有 ${a} —— 那一类放松在页面上整类看不见`);
  }
  assert.match(feed, /metadata: \{ path: \['weakened'\], equals: true \}/, '判据不是 metadata 里的 weakened');
});

// ══ ⑥ 提交权限映射(T14 会消费它)══════════════════════════════════════════════

test('⑥ `submitPermissionOfRelax`:六合彩两类要 `lottery.manage`,其余要 `settings.manage`', () => {
  assert.equal(submitPermissionOfRelax([{ path: 'lottery.config.tema.odds.01' }]), 'lottery.manage');
  assert.equal(submitPermissionOfRelax([{ path: 'lottery.draw.abc.tema.maxCents' }]), 'lottery.manage');
  assert.equal(submitPermissionOfRelax([{ path: 'deposit.minUsd' }]), 'settings.manage');
  assert.equal(submitPermissionOfRelax([{ path: 'custody.payoutSecret' }]), 'settings.manage');
  assert.equal(submitPermissionOfRelax([{ path: 'approvals.enabled' }]), 'settings.manage');
  // 混合(理论上不会有,执行器也拒)按更严的那一侧:只要有一条不是六合彩就要 settings.manage
  assert.equal(submitPermissionOfRelax([{ path: 'lottery.config.tema.odds.01' }, { path: 'deposit.minUsd' }]), 'settings.manage');
  assert.equal(submitPermissionOfRelax([]), 'settings.manage', '空清单必须倒向更严的那一侧');
  // 接线:提交时真的按它自检了(不是只定义了一个没人调的函数)
  assert.match(code(read('src/lib/relaxGate.ts')), /hasPermission\(operator, need\)/, '提交时没有按路径前缀核一次提交权限');
});

// ══ ⑦ T12 覆盖清单:新增六合彩来源与托管来源两组三态 ═══════════════════════════

test('⑦ 审批接线行为用例里,「放松管控」的两个新来源各有一组三态', () => {
  const text = read('scripts/e2e-approval-wiring-http.ts');
  const covered = coveredActionsOf(text, 'COVERED_RELAX_SOURCES');
  const scenarios = scenarioKeysOf(text, 'RELAX_SOURCES');
  assert.deepEqual(missingFrom(covered, scenarios), [], '声明覆盖了却没写场景的来源 —— 「写在清单里的覆盖」不是覆盖');
  assert.deepEqual(missingFrom(scenarios, covered), [], '写了场景却没进覆盖清单的来源');
  for (const s of ['lottery', 'custody']) {
    assert.ok(covered.includes(s), `「${s}」来源没进覆盖清单 —— 那条入口的三态没人验`);
  }
});
