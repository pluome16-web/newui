import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import {
  applySignalCount, parseSignalCountState, windowedSignalVerdict, EMPTY_SIGNAL_COUNT,
} from '../src/lib/providerSignalSpec';
import { projectRoundRows, roundBetState, lastOffsetLeg, type RoundLedgerRow } from '../src/lib/providerRoundStateSpec';
import { refundLegOffsetSign, isOffsetLegType, bucketSignOf } from '../src/lib/providerTxnNet';
import {
  ehReopenTypeVerdict, EH_REOPEN_TYPE, EH_REOPEN_TYPE_DOC_EXAMPLE, EH_REFUND_ORIGINAL_TYPES,
  resolveOriginalTxRef, resettleUnrefundedWinCount, type EhRoundRow,
} from '../src/lib/ehRefundSpec';
import {
  CONTRACT_DEVIATION_SINKS, CONTRACT_DEVIATION_LABEL, CONTRACT_DEVIATION_HINT, CONTRACT_DEVIATION_SERVICE_KEY,
  contractDeviationVerdict, contractDeviationAlert, contractDeviationStateKey, type ContractDeviationReason,
} from '../src/lib/providerContractDeviationSpec';
import { ehSortedQuery, ehSortedQueryAltEncoding, ehSign, ehVerifySign } from '../src/integrations/elitehubz/spec';

// EliteHubz 契约对照六条(2026-09-15,战役「三方游戏修复」T01 · 裁决 D-258;
// 依据 `docs/inventory/audit-2026-09-15-EliteHubz契约对照.md` §5)。
//
// 判定一律喂数据跑(纪律 ②ˣ);源码只用来钉「接没接线」(②⁗),并且**逐处**钉(②⁷)。
// 负向断言一律经 `regionFrom` 取片段(②ᵃ:锚点丢了要炸,不许切出空串恒绿)。

const read = (rel: string) => readFileSync(rel, 'utf8');
/** 去掉块注释与整行 `//` 注释 —— 注释里写着的名字不算「接了线」。 */
const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

const WALLET = 'src/integrations/elitehubz/wallet.ts';
const ROUTE = 'src/app/api/integrations/elitehubz/wallet/[action]/route.ts';
const BATCH_ROUTE = 'src/app/api/integrations/elitehubz/wallet/batch/[action]/route.ts';
const walletSrc = () => code(read(WALLET));
/** 顶格的函数体:从声明切到第一处顶格的 `}`。 */
const fnOf = (src: string, decl: string) => regionFrom(src, decl, '\n}\n', `${WALLET} 的 ${decl}`);

const NOW = Date.UTC(2026, 8, 15, 12, 0, 0);

// ═══ ⑥ 计数出口收敛:三类共用一份 ═══════════════════════════════════════════════

test('中性计数:累加只增不减 · 读不出来 = 从来没发生过', () => {
  const a = applySignalCount(null, 'x', new Date(NOW));
  const b = applySignalCount(a, 'x', new Date(NOW + 1000));
  const c = applySignalCount(b, 'y', new Date(NOW + 2000));
  assert.deepEqual(c, { total: 3, byVerb: { x: 2, y: 1 }, lastAt: new Date(NOW + 2000).toISOString(), lastVerb: 'y' });
  assert.equal(parseSignalCountState(JSON.stringify(c))?.total, 3);
  for (const bad of [null, '', '{', '{"total":"3"}', '[]']) assert.equal(parseSignalCountState(bad), null, `「${bad}」应读成 null`);
  assert.deepEqual(applySignalCount(EMPTY_SIGNAL_COUNT, 'z', new Date(NOW)).byVerb, { z: 1 });
});

test('中性窗口判定:近窗口出现过 → 黄;从来没有 / 已经过去 → 绿,但两种绿说明列分得开', () => {
  const base = { now: NOW, windowMs: 24 * 3_600_000, labels: { none: '无', hit: '有' }, hitTail: '去处理', neverText: '从来没有' };
  const recent = applySignalCount(null, 'k', new Date(NOW - 3_600_000));
  const old = applySignalCount(null, 'k', new Date(NOW - 48 * 3_600_000));
  const hit = windowedSignalVerdict({ ...base, byProvider: { p: recent }, keyLabel: (k) => `人话${k}` });
  assert.equal(hit.status, 'warn');
  assert.match(hit.detail, /^有:近 .*p:人话k ×1.* —— 去处理$/);
  assert.deepEqual(windowedSignalVerdict({ ...base, byProvider: { p: null } }), { status: 'up', label: '无', detail: '无:从来没有' });
  const past = windowedSignalVerdict({ ...base, byProvider: { p: old } });
  assert.equal(past.status, 'up');
  assert.match(past.detail, /已经过去了,不用处理/);
});

for (const spec of ['src/lib/providerUnsupportedSpec.ts', 'src/lib/providerInboundRejectSpec.ts', 'src/lib/providerContractDeviationSpec.ts']) {
  test(`计数口径只有一份:${spec} 的窗口判定调中性模块,不自己再判一遍`, () => {
    const src = code(read(spec));
    assert.match(src, /from '\.\/providerSignalSpec'/, `${spec} 没引中性模块`);
    assert.match(src, /windowedSignalVerdict\(/, `${spec} 的窗口判定没走 windowedSignalVerdict —— 三类又分叉成三套`);
    assert.doesNotMatch(src, /Date\.parse\(/, `${spec} 自己在算窗口(Date.parse)—— 那是第二套口径`);
  });
}

for (const [file, anchor] of [
  ['src/lib/providerUnsupported.ts', 'unsupportedStateKey('],
  ['src/lib/providerInboundReject.ts', 'inboundRejectStateKey('],
  ['src/lib/providerContractDeviation.ts', 'contractDeviationStateKey('],
] as const) {
  test(`写出口只有一份:${file} 经 recordProviderSignal 记,不自己写库 / 发告警`, () => {
    const src = code(read(file));
    assert.match(src, /await recordProviderSignal\(\{|return recordProviderSignal\(\{/, `${file} 没经中性出口 recordProviderSignal`);
    assert.ok(src.includes(anchor), `${file} 的存储键不是自己那一类的(${anchor})`);
    assert.doesNotMatch(src, /fireAlert|prisma\./, `${file} 又自己写库 / 发告警 —— 第二套出口`);
  });
}

// ═══ ① K-05 重开局 Type:18 与 15 都收,15 另记;其它参数错 ════════════════════

test('K-05 判定:18 受理 · 15 受理但记偏离 · 其它一律参数错', () => {
  assert.equal(EH_REOPEN_TYPE, 18);
  assert.equal(EH_REOPEN_TYPE_DOC_EXAMPLE, 15);
  assert.equal(ehReopenTypeVerdict(18), 'ok', 'Type 18 应受理');
  assert.equal(ehReopenTypeVerdict(15), 'deviation', 'Type 15 应受理并记偏离');
  for (const t of [7, 4, 0, 16, -18, Number.NaN]) assert.equal(ehReopenTypeVerdict(t), 'reject', `Type ${t} 应参数错`);
});

test('K-05 接线:判定在幂等之前拒 · 15 的计数在幂等之后(重投不重复计)· 原「≠18 即拒」已删', () => {
  const body = fnOf(walletSrc(), 'export async function ehReopenRound(');
  const verdict = body.indexOf('ehReopenTypeVerdict(Number(body.Type))');
  const idem = body.indexOf('findOwnTx(');
  const record = body.indexOf("recordContractDeviation(ELITEHUBZ_PROVIDER, 'reopen_type_15'");
  assert.ok(verdict >= 0, 'ehReopenRound 不再调 ehReopenTypeVerdict —— Type 校验没了');
  assert.ok(idem >= 0 && record >= 0, 'ehReopenRound 里找不到幂等锚或 reopen_type_15 的记录点');
  assert.ok(verdict < idem, 'Type 判定跑到了幂等之后 —— 一条错投的取消整局请求体会先查库');
  assert.ok(idem < record, 'reopen_type_15 的计数排在幂等之前 —— 对方重投一次就多计一次');
  assert.match(body, /reopenType === 'reject'\) \{\s*throw new EhWalletError\(EhCode\.BAD_PARAMETER/, '判成 reject 之后没回参数错');
  assert.doesNotMatch(body, /!==\s*EH_REOPEN_TYPE\b/, '原来的「≠18 即拒」还在 —— 15 会被拒掉');
});

// ═══ ② K-01 对方取消过的局:入账回 403 ═══════════════════════════════════════

/** `ehLockRound` 搬走之前的原文(逐字),用来钉「搬过来而不是改」。 */
function legacyProjection(db: readonly RoundLedgerRow[]) {
  const offset = new Map<string, bigint>();
  for (const r of db) {
    if (!r.referenceTxRef) continue;
    const sign = ['REFUND', 'WINBACK'].includes(r.type) ? 1n : -1n;
    offset.set(r.referenceTxRef, (offset.get(r.referenceTxRef) ?? 0n) + sign * r.amount);
  }
  return db
    .filter((r) => !r.referenceTxRef && (r.type === 'BET' || r.type === 'WIN'))
    .map((r) => {
      const off = offset.get(r.txRef) ?? 0n;
      return { txRef: r.txRef, type: r.type, amountCents: r.amount, refundedCents: off > 0n ? off : 0n };
    });
}

const row = (txRef: string, type: string, amount: bigint, referenceTxRef: string | null = null): RoundLedgerRow =>
  ({ txRef, type, amount, referenceTxRef });

const BET = row('eh:R1:B1:1', 'BET', 4000n);
const WIN = row('eh:R1:W1:2', 'WIN', 5000n);
const CANCEL_BET = row('eh:R1:C1:4#1', 'REFUND', 4000n, BET.txRef);
const CANCEL_WIN = row('eh:R1:C1:4#2', 'WINBACK', 5000n, WIN.txRef);
const REOPEN_BET = row('eh:R1:O1:18#1', 'BET', 4000n, BET.txRef);

test('K-01 投影与搬走前的 ehLockRound 原文逐行一致(搬过来而不是改)', () => {
  const sequences: RoundLedgerRow[][] = [
    [],
    [BET],
    [BET, WIN],
    [BET, WIN, CANCEL_BET, CANCEL_WIN],
    [BET, WIN, CANCEL_BET, CANCEL_WIN, REOPEN_BET],
    [BET, row('eh:R1:A1:10', 'ADJUST', 300n, WIN.txRef), WIN],
    [BET, row('eh:R1:X:9', 'REFUND', 99999n, BET.txRef)],
  ];
  for (const s of sequences) assert.deepEqual(projectRoundRows(s), legacyProjection(s));
});

test('K-01 判定:取消整局 → 已取消;取消 → 重开局 → 不再算已取消;零下注 / 部分退款 → 不算', () => {
  assert.deepEqual(roundBetState([]), { betRows: 0, netBetCents: 0n, cancelled: false });
  assert.equal(roundBetState([WIN]).betRows, 0, '只有派彩行 = 局内零下注');
  assert.equal(roundBetState([WIN]).cancelled, false, '零下注不是「被取消」—— 那是 K-10 照常入账的形态');
  assert.equal(roundBetState([BET, WIN]).cancelled, false);
  assert.equal(roundBetState([BET, WIN, CANCEL_BET, CANCEL_WIN]).cancelled, true, '取消整局之后没判成已取消');
  const reopened = roundBetState([BET, WIN, CANCEL_BET, CANCEL_WIN, REOPEN_BET]);
  assert.equal(reopened.cancelled, false, '重开局之后仍判成已取消 —— 重开局之后的正常派彩会被 403 挡死');
  assert.equal(reopened.netBetCents, 4000n);
  assert.equal(roundBetState([BET, row('p', 'REFUND', 1000n, BET.txRef)]).cancelled, false, '部分退款不是取消');
  const twoBets = [BET, row('eh:R1:B2:1', 'BET', 1000n), CANCEL_BET];
  assert.equal(roundBetState(twoBets).cancelled, false, '两注只退了一注,不是取消');
});

test('K-01 冲抵腿方向与净额桶刻意不同(ADJUST 腿是反冲),不许合并成「净额取反」', () => {
  assert.equal(refundLegOffsetSign('REFUND'), 1n);
  assert.equal(refundLegOffsetSign('WINBACK'), 1n);
  for (const t of ['BET', 'WIN', 'ADJUST', 'CREDIT', 'COMPLETE', '']) assert.equal(refundLegOffsetSign(t), -1n, `${t} 腿应为反冲`);
  assert.notEqual(-bucketSignOf('ADJUST').sign, refundLegOffsetSign('ADJUST'),
    '「净额取反」与腿方向在 ADJUST 上相同了 —— 若有人把腿方向改成净额取反,退款族判定会漂而这条应当红');
  assert.equal(isOffsetLegType('REFUND') && isOffsetLegType('WINBACK') && !isOffsetLegType('BET'), true);
  assert.equal(lastOffsetLeg([BET, WIN, CANCEL_BET, CANCEL_WIN, REOPEN_BET]), CANCEL_WIN);
  assert.equal(lastOffsetLeg([BET, row('r', 'REFUND', 1n)]), null, '没有回指的 REFUND 不是冲抵腿');
});

test('K-01 码:EliteHubz 403 Game Round Refunded 已登记', () => {
  assert.match(walletSrc(), /ROUND_REFUNDED = 403,/);
});

for (const fn of ['ehWin', 'ehComplete', 'ehResettle']) {
  test(`K-01 接线:${fn} 的作废检查同时判「对方取消过」,拒绝码走 403 那一档`, () => {
    const body = fnOf(walletSrc(), `export async function ${fn}(`);
    const idem = body.indexOf('findOwnTx(');
    const gate = body.indexOf('refuseIfRoundVoided(');
    assert.ok(idem >= 0 && gate > idem, `${fn}:作废检查不在幂等之后(或找不到)`);
    const call = regionFrom(body, 'refuseIfRoundVoided(', '});', `${fn} 的作废检查调用`);
    assert.match(call, /rejectRefunded: \(jid\) => ehRefundedRoundError\(/, `${fn} 没传 rejectRefunded —— 对方取消过的局在这一步照常入账`);
  });
}

test('K-01 cryptogame 不挂「对方取消过」那一档(它的派彩行也回指原注,冲抵口径会误读)', () => {
  const src = code(read('src/integrations/cryptogame/wallet.ts'));
  assert.ok(src.includes('refuseIfRoundVoided('), '前置断言:cryptogame 连人工作废检查都不挂了');
  assert.doesNotMatch(src, /rejectRefunded/, 'cryptogame 传了 rejectRefunded —— 正常派彩会被误判成「已取消」');
});

test('K-01 共用件:人工作废先判(保留 401 / 1006)· 取消判定走同一份投影 · 两种都落风控标记且分得开', () => {
  const src = code(read('src/lib/providerRoundVoid.ts'));
  const fn = regionFrom(src, 'export async function refuseIfRoundVoided(', null, 'refuseIfRoundVoided');
  const manual = fn.indexOf('voidedRoundAt(p)');
  const manualThrow = fn.indexOf('throw reject(voidedAt)');
  const scan = fn.indexOf('findMany(');
  assert.ok(manual >= 0 && manualThrow > manual && scan > manualThrow, '人工作废不再排在「对方取消过」之前 —— 作废过的局会改回 403');
  assert.match(fn, /flag\(voidedAt, 'manual_void'\)/);
  assert.match(fn, /roundBetState\(rows\)/, '取消判定没走共用投影');
  assert.match(fn, /await flag\([\s\S]*?'provider_cancelled'\);\s*throw await opts\.rejectRefunded\(/, '对方取消过的拒绝没留风控标记');
  assert.match(fn, /tenantId: p\.tenantId, userId: p\.userId/, '取消判定的查询没带租户 + 玩家作用域');
  assert.match(code(read('src/lib/risk.ts')), /cause: args\.cause \?\? 'manual_void'/, '风控标记详情里分不开是哪一种');
});

// ═══ ③ K-03 批量两段地址兜底 ═══════════════════════════════════════════════════

test('K-03 批量两段地址有兜底入口,且整请求交给单段入口(鉴权 / 验签 / 拒绝计数只有一份)', () => {
  assert.ok(existsSync(BATCH_ROUTE), `${BATCH_ROUTE} 不存在 —— /batch/deduct 等五个地址回的是 404 网页、零计数`);
  const src = code(read(BATCH_ROUTE));
  assert.match(src, /import \{ POST as singleActionPOST \} from '@\/app\/api\/integrations\/elitehubz\/wallet\/\[action\]\/route'/);
  assert.match(src, /return singleActionPOST\(req, \{ params: \{ action: `batch\/\$\{params\.action\}` \} \}\)/, '没按 batch/<动词> 交给单段入口');
  assert.doesNotMatch(src, /prisma|record|ehVerifySign|ehSign|NextResponse/, '兜底入口自己又写了一份闸 / 计数 —— 两套鉴权必然分叉');
});

test('K-03 单段入口的默认分支确实接得住 batch/<动词>(不在已实现的动词里)', () => {
  const src = code(read(ROUTE));
  const sw = regionFrom(src, 'switch (action)', 'default:', 'EliteHubz 单段入口的动词分派');
  assert.doesNotMatch(sw, /case 'batch\//, '有人给 batch/ 开了 case —— 批量回调在没有实现的情况下被受理了');
});

// ═══ ⑤ K-04 入站验签两种编码口径 ═════════════════════════════════════════════

const KEY = 'eh-k04-key';
const OTHER = 'eh-k04-other';
const TS = '1757937600000';
const lowerHex = (s: string) => s.replace(/%[0-9A-F]{2}/g, (m) => m.toLowerCase());
const pct = (c: string) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`;
/**
 * 对方文档附录四种语言的查询串编码(十六进制按文档样例一律转小写)。
 * Go 本机实跑过;PHP / C# 按标准库既有行为模拟(未实跑,回报 ③ 已写)。
 */
const LANG: Record<string, (s: string) => string> = {
  js: (s) => lowerHex(encodeURIComponent(s)),
  go: (s) => lowerHex(encodeURIComponent(s).replace(/[!'()*]/g, pct).replace(/%20/g, '+')),
  php: (s) => lowerHex(encodeURIComponent(s).replace(/[!'()*~]/g, pct).replace(/%20/g, '+')),
  csharp: (s) => lowerHex(encodeURIComponent(s).replace(/['~]/g, pct).replace(/%20/g, '+')),
};
const signAs = (lang: string, body: Record<string, string>, secret = KEY) => ehSign(
  Object.keys(body).sort().map((k) => `${LANG[lang](k)}=${LANG[lang](body[k])}`).join('&'), TS, secret,
);
/** 与路由同形:先现口径,不中再第二口径。返回命中的是哪一种。 */
const routeVerify = (body: Record<string, string>, sign: string) => {
  const keys = { primary: KEY, secondary: '' };
  if (ehVerifySign(ehSortedQuery(body), TS, sign, keys)) return 'primary';
  if (ehVerifySign(ehSortedQueryAltEncoding(body), TS, sign, keys)) return 'alt';
  return null;
};

test('K-04 四种语言各签一份(值里带空格):都能过 · JS 走现口径,其余走第二口径 · 错签仍拒', () => {
  const body = { PlayerCode: 'P-1', GameName: 'Lucky Tiger Free Spin', Amount: '12.50', Reason: 'bonus round 2' };
  assert.equal(routeVerify(body, signAs('js', body)), 'primary');
  for (const lang of ['go', 'php', 'csharp']) assert.equal(routeVerify(body, signAs(lang, body)), 'alt', `${lang} 样例的签名过不了`);
  for (const lang of Object.keys(LANG)) assert.equal(routeVerify(body, signAs(lang, body, OTHER)), null, `${lang} 用错密钥签的也过了`);
  const plain = { PlayerCode: 'P-1', Amount: '1.00' };
  assert.equal(routeVerify(plain, signAs('go', plain)), 'primary', '不含特殊字符时两种口径同串,应在现口径就命中(不计偏离)');
});

test('K-04 已知缺口(回报 ③):PHP 编 ~、C# 不编 ! ( ) * —— 第二口径与它们不一致,这些字符出现时仍 907', () => {
  const cases: Array<[Record<string, string>, Record<string, 'primary' | 'alt' | null>]> = [
    [{ Reason: 'a!b' }, { js: 'primary', go: 'alt', php: 'alt', csharp: 'primary' }],
    [{ Reason: 'x~y z' }, { js: 'primary', go: 'alt', php: null, csharp: null }],
    [{ Reason: 'Spin (x) *2' }, { js: 'primary', go: 'alt', php: 'alt', csharp: null }],
    [{ Reason: "it's" }, { js: 'primary', go: 'alt', php: 'alt', csharp: 'alt' }],
  ];
  for (const [body, expect] of cases) {
    for (const [lang, want] of Object.entries(expect)) {
      assert.equal(routeVerify(body, signAs(lang, body)), want, `${JSON.stringify(body)} 按 ${lang} 签:期望 ${want}`);
    }
  }
});

test('K-04 接线:第二口径只在现口径不中时算 · 命中记偏离且排在验签通过之后 · 出站不动', () => {
  const src = code(read(ROUTE));
  assert.match(src, /const primaryEncodingHit = ehVerifySign\(ehSortedQuery\(body\)/);
  assert.match(src, /const altEncodingHit = primaryEncodingHit === null\s*\? ehVerifySign\(ehSortedQueryAltEncoding\(body\)/, '第二口径不是「现口径不中才算」');
  assert.match(src, /const keyHit = primaryEncodingHit \?\? altEncodingHit;/);
  const reject = src.indexOf('if (keyHit === null) {');
  const ipNote = src.indexOf('await noteCallbackSourceIp(ip);');
  const record = src.indexOf("recordContractDeviation(ELITEHUBZ_PROVIDER, 'sign_alt_encoding'");
  assert.ok(reject >= 0 && ipNote > reject && record > ipNote, '第二口径的计数排在验签通过之前 —— 任何人发个错签就能刷这一行');
  assert.match(src, /if \(altEncodingHit !== null\) \{/, '计数不是只在第二口径命中时记(主口径每笔都计会在热路径上多两次写库)');
  const altUsers = [ROUTE, WALLET, 'src/integrations/elitehubz/client.ts']
    .filter((f) => existsSync(f) && code(read(f)).includes('ehSortedQueryAltEncoding'));
  assert.deepEqual(altUsers, [ROUTE], '第二口径被用在了入站验签之外(出站签名必须仍是现口径)');
});

// ═══ ④ K-10 / K-11 / K-12 ═══════════════════════════════════════════════════════

const eh = (txRef: string, type: EhRoundRow['type'], amountCents: bigint, refundedCents = 0n): EhRoundRow =>
  ({ txRef, type, amountCents, refundedCents });

test('K-11 判定:只数还有未收回余额的派彩行', () => {
  assert.equal(resettleUnrefundedWinCount([]), 0);
  assert.equal(resettleUnrefundedWinCount([eh('b', 'BET', 100n), eh('w', 'WIN', 50n)]), 1);
  assert.equal(resettleUnrefundedWinCount([eh('w1', 'WIN', 50n), eh('w2', 'WIN', 30n)]), 2);
  assert.equal(resettleUnrefundedWinCount([eh('w1', 'WIN', 50n, 50n), eh('w2', 'WIN', 30n)]), 1, '已全额收回的派彩不算');
});

test('K-12 判定:原交易按子类型要求的行类型精确匹配;同类型多行说不清 → 原串交回判定层', () => {
  const rows = [eh('eh:R:T1:1', 'BET', 100n), eh('eh:R:T1:2', 'WIN', 50n), eh('eh:R:T2:2', 'WIN', 20n)];
  assert.equal(resolveOriginalTxRef(rows, 'T1', EH_REFUND_ORIGINAL_TYPES[17] ?? []), 'eh:R:T1:2', '收回派彩(17)被解析到了同号的下注行');
  assert.equal(resolveOriginalTxRef(rows, 'T1', ['BET']), 'eh:R:T1:1');
  assert.equal(resolveOriginalTxRef(rows, 'T1', EH_REFUND_ORIGINAL_TYPES[9] ?? []), 'T1', '9 允许 BET/WIN,同号两行说不清是哪一笔 —— 不许替判定层猜');
  assert.equal(resolveOriginalTxRef(rows, 'NOPE', ['WIN']), 'NOPE');
  assert.equal(resolveOriginalTxRef(rows, null, ['WIN']), null);
  assert.equal(resolveOriginalTxRef([eh('eh:R:1:2:T1:2', 'WIN', 1n)], 'T1', ['WIN']), 'eh:R:1:2:T1:2', '局号带冒号时应从尾部数');
  assert.deepEqual(EH_REFUND_ORIGINAL_TYPES[17], ['WIN']);
});

test('K-10 接线:派彩 / 完结局内零下注照常入账,只记偏离(判定用作废检查顺带算出的下注行数)', () => {
  for (const [fn, reason] of [['ehWin', 'win_without_bet'], ['ehComplete', 'complete_without_bet']] as const) {
    const body = fnOf(walletSrc(), `export async function ${fn}(`);
    assert.match(body, new RegExp(`if \\(roundCheck\\.betRows === 0\\) \\{\\s*await recordContractDeviation\\(ELITEHUBZ_PROVIDER, '${reason}'`),
      `${fn} 零下注时没记 ${reason}`);
    const gate = body.indexOf('const roundCheck = await refuseIfRoundVoided(');
    const rec = body.indexOf(`'${reason}'`);
    assert.ok(gate >= 0 && rec > gate, `${fn}:偏离计数排在作废检查之前 —— 被拒的请求也会计成「照常入账」`);
    assert.doesNotMatch(regionFrom(body, `'${reason}'`, null, `${fn} 记偏离之后`).slice(0, 200), /throw /, `${fn} 零下注时拒了 —— PO 定的是照常入账`);
  }
});

test('K-11 接线:锁内数派彩行 · 事务后、收回前次派彩且 ≥ 2 笔时才记', () => {
  const body = fnOf(walletSrc(), 'export async function ehResettle(');
  const tx = regionFrom(body, 'prisma.$transaction(', 'await noteReversalAnomaly(', 'ehResettle 事务体');
  assert.match(tx, /const priorWins = resettleUnrefundedWinCount\(rows\);/, '派彩行不是在锁内数的');
  assert.match(body, /if \(refundPreviousWin && out\.priorWins >= 2\) \{\s*await recordContractDeviation\(ELITEHUBZ_PROVIDER, 'resettle_multiple_prior_wins'/,
    'K-11 记偏离的条件不是「收回前次派彩且 ≥ 2 笔」');
});

test('K-12 接线:ehRefund 的原交易解析带子类型的行类型;按交易号取第一条的私有函数已删', () => {
  const src = walletSrc();
  const body = fnOf(src, 'export async function ehRefund(');
  assert.match(body, /resolveOriginalTxRef\(rows, originalTxId, EH_REFUND_ORIGINAL_TYPES\[type\] \?\? \[\]\)/);
  assert.doesNotMatch(src, /ehResolveOriginal/, '旧的「按交易号取第一条」还在');
});

// ═══ 契约偏离:登记表 ↔ 代码两个方向 · 文案 · 服务状况页 ═══════════════════════

const REASONS = CONTRACT_DEVIATION_SINKS.elitehubz.reasons;

test('契约偏离登记表的前置断言:EliteHubz 五种原因都登记了', () => {
  assert.deepEqual([...REASONS].sort(), ['complete_without_bet', 'reopen_type_15', 'resettle_multiple_prior_wins', 'sign_alt_encoding', 'win_without_bet']);
});

for (const reason of REASONS) {
  test(`契约偏离 ${reason}:代码里真的会记这一种(登记了却没人记 = 这一行永远绿)`, () => {
    const hay = `${walletSrc()}\n${code(read(ROUTE))}`;
    assert.ok(hay.includes(`recordContractDeviation(ELITEHUBZ_PROVIDER, '${reason}'`), `没有任何地方记 ${reason}`);
    assert.ok(CONTRACT_DEVIATION_LABEL[reason].length > 4 && CONTRACT_DEVIATION_HINT[reason].length > 10, `${reason} 缺人话标签或处置`);
    assert.doesNotMatch(`${CONTRACT_DEVIATION_LABEL[reason]}${CONTRACT_DEVIATION_HINT[reason]}`, /\*\*|`/, `${reason} 的文案写了 markdown`);
  });
}

test('契约偏离反方向:代码里记的每一种都已登记(未登记的原因页面上没有人话)', () => {
  const hay = `${walletSrc()}\n${code(read(ROUTE))}`;
  const used = [...hay.matchAll(/recordContractDeviation\(ELITEHUBZ_PROVIDER, '([a-z0-9_]+)'/g)].map((m) => m[1]);
  assert.ok(used.length >= 5, `只扫到 ${used.length} 个记录点 —— 扫描面塌了`);
  for (const u of used) assert.ok((REASONS as readonly string[]).includes(u), `记了未登记的原因 ${u}`);
});

test('契约偏离一行:两态 · 说明列以标签词开头 · 告警只带平台级事实', () => {
  const none = contractDeviationVerdict({ byProvider: { elitehubz: null }, now: NOW });
  assert.equal(none.status, 'up');
  assert.match(none.detail, /^无偏离:/);
  const st = applySignalCount(null, 'reopen_type_15' satisfies ContractDeviationReason, new Date(NOW - 60_000));
  const hit = contractDeviationVerdict({ byProvider: { elitehubz: st }, now: NOW });
  assert.equal(hit.status, 'warn');
  assert.equal(hit.label, '契约偏离');
  assert.ok(hit.detail.startsWith('契约偏离:') && hit.detail.includes(CONTRACT_DEVIATION_LABEL.reopen_type_15), hit.detail);
  const a = contractDeviationAlert('elitehubz', 'reopen_type_15', st, { action: 'reopenround', roundRef: 'R9', txId: 'T9' });
  assert.equal(a.key, 'provider.contract_deviation.elitehubz.reopen_type_15');
  assert.notEqual(a.key, contractDeviationAlert('elitehubz', 'sign_alt_encoding', st, { action: 'win' }).key, '不同原因共用一把节流锚会互相吃掉');
  assert.equal(a.href, '/platform/services');
  assert.match(a.detail, /局号 R9 交易号 T9/);
  assert.doesNotMatch(`${a.title}${a.detail}`, /\*\*|`/);
  assert.equal(contractDeviationStateKey('elitehubz'), 'elitehubz:contract-deviation');
});

test('服务状况页:契约偏离一行只在平台视图,且放进了返回数组', () => {
  const src = code(read('src/lib/serviceHealth.ts'));
  const platform = regionFrom(src, 'export async function platformServiceHealth', 'async function runtimeNoticesAll', '平台视图');
  assert.match(platform, /providerContractDeviationService\(\)/, '平台视图没取契约偏离行');
  assert.match(platform, /unsupportedRow, deviationRow\]/, '取了但没放进 platform 数组');
  const tenant = regionFrom(src, 'export async function tenantServiceHealth', 'export interface CronRow', '租户视图');
  assert.doesNotMatch(tenant, /providerContractDeviationService/, '契约偏离进了租户视图 —— 那是平台与游戏方之间的事,租户处置不了');
  const fn = regionFrom(src, 'export async function providerContractDeviationService', '\n}\n', 'providerContractDeviationService');
  assert.match(fn, /key: CONTRACT_DEVIATION_SERVICE_KEY/);
  assert.match(fn, /statusLabel: v\.label/, '没带自己的标签 —— warn 会显示成「延迟」');
  assert.match(fn, /command: ''/);
  assert.equal(CONTRACT_DEVIATION_SERVICE_KEY, 'providerContractDeviation');
});
