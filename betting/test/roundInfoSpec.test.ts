import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  parseRoundInfo, readStoredRoundInfo, betTypeLine, oddsLine, linesLine, matchKind, effectiveStakeCents,
  type RoundInfoLeg,
} from '../src/lib/roundInfoSpec';

// 供应商局内明细与有效投注额的口径守卫。PRD `2026-09-13-rounds-richer-fields.md`。
//
// 这一层**同时被写侧与读侧调**(钱包落 BET 行前解析一次、后台三处展示各读一次),
// 所以断言写在**行为**上而不是 grep 源码(纪律 ②ˣ:grep 证明得了符号出现过,
// 证明不了它此刻返回什么)。

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const leg = (o: Partial<RoundInfoLeg> = {}): RoundInfoLeg => ({
  match: null, betType: null, selection: null, oddsType: null, odds: null,
  betPerLine: null, lines: null, ...o,
});

// ── 解析:对方文档附录里的三个真实示例 ──────────────────────────────────────

test('解析:体育示例(对方文档 Sportsbook 那条)', () => {
  const got = parseRoundInfo([{
    Match: 'Spain vs Germany', BetType: '1X2', Selection: 'Germany',
    OddsType: 'Decimal', Odds: 2.10, BetPerLine: null, Lines: null,
  }]);
  assert.equal(got?.length, 1);
  assert.equal(got![0].match, 'Spain vs Germany');
  assert.equal(got![0].betType, '1X2');
  // ⚠️ 对方示例里 Odds 是**裸数字** 2.10,不是字符串 —— 只按 string 接的话这一格恒为空
  assert.equal(got![0].odds, '2.1');
});

test('解析:老虎机示例 —— 每线注额与线数', () => {
  const got = parseRoundInfo([{
    Match: 'https://cdn.example/r.png', BetType: null, Selection: null,
    OddsType: null, Odds: null, BetPerLine: 0.5, Lines: 20,
  }]);
  assert.equal(got![0].betPerLine, '0.5');
  assert.equal(got![0].lines, '20');
  assert.equal(linesLine(got![0]), '0.5 × 20 线');
});

test('解析:真人示例 —— 只有 Selection 与 Odds', () => {
  const got = parseRoundInfo([{ Match: 'https://v.example/x.m3u8', Selection: 'Banker', Odds: 1.95 }]);
  assert.equal(got![0].selection, 'Banker');
  assert.equal(oddsLine(got![0]), '1.95');
});

test('解析:**单个对象也要接住** —— 对方字段表把它标成 object,只按数组写会永远为空', () => {
  const got = parseRoundInfo({ BetType: '1X2', Selection: 'Germany' });
  assert.equal(got?.length, 1);
  assert.equal(got![0].betType, '1X2');
});

test('解析:认不出一律 null,**不是空数组** —— 两者在页面上是不同的话', () => {
  for (const bad of [null, undefined, '', 'abc', 0, [], [null], [{}], [{ Match: null, Odds: null }], true]) {
    assert.equal(parseRoundInfo(bad), null, `${JSON.stringify(bad)} 应当解析成 null`);
  }
});

test('解析:七格全空的占位条目要丢掉,不许留一行什么都没有的「注」', () => {
  const got = parseRoundInfo([{ BetType: null }, { Selection: 'Player' }]);
  assert.equal(got?.length, 1);
  assert.equal(got![0].selection, 'Player');
});

// ── 硬约束:对任意输入都不许抛 ──────────────────────────────────────────────

test('**任意畸形输入都不许抛** —— 写侧在事务外调它,抛了就是一笔正常下注失败', () => {
  const evil: unknown[] = [
    undefined, null, NaN, Infinity, -0, '', '[]', '{}', [[]], [[[]]],
    { Match: {} }, { Odds: {} }, { Lines: [] }, [{ Match: Symbol('x') }],
    [{ BetType: () => 1 }], new Date(), new Map(), new Set(), Object.create(null),
    { Odds: NaN }, { Odds: Infinity }, [{ Selection: 12345 }],
  ];
  // ⚠️ 错误文案自己不许抛:`Object.create(null)` 没有 toString,`String(它)` 会炸,
  // 而那一抛会被算成「被测函数抛了」—— 本条第一版就栽在这里(纪律 ②ᵉ:红得对不对也要核)。
  const label = (v: unknown, i: number) => { try { return String(v); } catch { return `evil[${i}]`; } };
  evil.forEach((v, i) => {
    assert.doesNotThrow(() => parseRoundInfo(v), `parseRoundInfo(${label(v, i)}) 抛了`);
  });
  // 下游展示函数同样不许抛
  assert.doesNotThrow(() => betTypeLine(null));
  assert.doesNotThrow(() => betTypeLine([]));
  assert.doesNotThrow(() => oddsLine(leg()));
  assert.doesNotThrow(() => linesLine(leg()));
  assert.doesNotThrow(() => matchKind(leg()));
});

// ── 展示口径 ────────────────────────────────────────────────────────────────

test('列表那一行:单注显示玩法·选项;多注只显示首注 + 还有几注', () => {
  assert.equal(betTypeLine([leg({ betType: '1X2', selection: 'Germany' })]), '1X2 · Germany');
  assert.equal(betTypeLine([leg({ selection: 'Banker' })]), 'Banker');
  assert.equal(
    betTypeLine([leg({ betType: '1X2', selection: 'Germany' }), leg({ selection: 'Player' })]),
    '1X2 · Germany 等 2 注');
  // 有明细但没玩法(纯老虎机)→ 单注给 null 让调用方画「—」,多注至少说得出有几注
  assert.equal(betTypeLine([leg({ lines: '20' })]), null);
  assert.equal(betTypeLine([leg({ lines: '20' }), leg({ lines: '10' })]), '2 注');
  assert.equal(betTypeLine(null), null);
});

test('`Match` 一格装两种东西:对阵文字 vs 图片/视频链接 —— 必须分得开', () => {
  assert.equal(matchKind(leg({ match: 'Spain vs Germany' })), 'text');
  assert.equal(matchKind(leg({ match: 'https://cdn.example/r.png' })), 'link');
  assert.equal(matchKind(leg({ match: 'HTTP://V.EXAMPLE/X' })), 'link');
  assert.equal(matchKind(leg()), 'none');
});

test('赔率:带制式给制式,不带只给数字(制式是对方选填的)', () => {
  assert.equal(oddsLine(leg({ odds: '2.10', oddsType: 'Decimal' })), '2.10(Decimal)');
  assert.equal(oddsLine(leg({ odds: '1.95' })), '1.95');
  assert.equal(oddsLine(leg({ oddsType: 'Malay' })), null, '只有制式没有数字 = 说明不了任何事');
});

test('线数:两格缺任一就不显示 —— 只有一半说明不了任何事', () => {
  assert.equal(linesLine(leg({ betPerLine: '0.5', lines: '20' })), '0.5 × 20 线');
  assert.equal(linesLine(leg({ betPerLine: '0.5' })), null);
  assert.equal(linesLine(leg({ lines: '20' })), null);
});

// ── 有效投注额(PO 2026-09-13 选 A:= |净输赢|)──────────────────────────────

test('有效投注额 = |净输赢|,三个口径里 PO 选的 A', () => {
  // 输光:投注 100 / 派彩 0 → 100
  assert.equal(effectiveStakeCents(10000n, 0n, true), 10000n);
  // 庄赢 0.95:投注 20000 / 派彩 39000 → 净 +19000 → 19000(对照件实测值)
  assert.equal(effectiveStakeCents(2000000n, 3900000n, true), 1900000n);
  // 赢一点点
  assert.equal(effectiveStakeCents(2100n, 2145n, true), 45n);
});

test('**和局退回 → 有效投注额是 0**(对照件实测:投注 1000 / 派彩 1000 / 有效 0)', () => {
  assert.equal(effectiveStakeCents(100000n, 100000n, true), 0n);
});

test('**待结算 → null,不是 0** —— 0 与「还没结算」是两件事,页面要分得开', () => {
  assert.equal(effectiveStakeCents(10000n, 0n, false), null);
  // 反向:同样的数字,结算了就是 10000 而不是 null —— 少了 settled 这一维两者会混成一个
  assert.equal(effectiveStakeCents(10000n, 0n, true), 10000n);
});

test('有效投注额恒非负(它是绝对值,不是净额)', () => {
  for (const [b, p] of [[100n, 0n], [0n, 100n], [50n, 50n], [1n, 999999n]] as const) {
    const v = effectiveStakeCents(b, p, true);
    assert.ok(v !== null && v >= 0n, `bet=${b} payout=${p} 得到 ${v}`);
  }
});

// ── 红线:这一层不许被发放 / 返水 / 打码 / 风控读 ────────────────────────────

test('**红线:局内明细不许进任何发钱路径**(PRD §3.1 的 schema 注释钉的那条)', () => {
  const forbidden = [
    'src/lib/rewards.ts', 'src/lib/bonus.ts', 'src/lib/cashback.ts',
    'src/lib/rebateAccrual.ts', 'src/lib/referrals.ts', 'src/lib/risk.ts',
    'src/lib/vipRewards.ts', 'src/lib/promoExecutor.ts',
  ];
  // ⚠️ 2026-09-15(收口关卡验收发现,盘点 #26 五处之一):这里原写 `referral.ts`(不带 s),
  // 而真实文件叫 `referrals.ts` —— `read()` 抛错、下面的 `catch { continue }` 悄悄跳过,
  // 这条红线**从未真正扫描过返佣文件**,而 `referrals.ts` 正是本战役 T06 大幅改动过的
  // 核心文件(代次键 / 冲回重算)。已改回真实文件名;下面新增一条前置断言,防止同一种
  // 拼写错误再次静默漏扫(`catch { continue }` 本身留着 —— 它的正当用途是"文件确实
  // 改名/删除时不要红在无关的地方",但不能靠肉眼保证名单里的路径当下都是对的)。
  for (const f of forbidden) {
    let src: string;
    try { src = read(f); } catch { continue; } // 文件改名了就跳过,别让守卫红在无关的地方
    assert.doesNotMatch(src, /roundInfoSpec|roundInfo\b/,
      `${f} 读了局内明细 —— 那是对方给的展示信息(对方文档原话 "mainly for display purposes"),不许拿它发钱`);
  }
});

test('前置断言:上一条真的扫到了文件,不是空转(名单里每一个路径都要存在,不止两个)', () => {
  const forbidden = [
    'src/lib/rewards.ts', 'src/lib/bonus.ts', 'src/lib/cashback.ts',
    'src/lib/rebateAccrual.ts', 'src/lib/referrals.ts', 'src/lib/risk.ts',
    'src/lib/vipRewards.ts', 'src/lib/promoExecutor.ts',
  ];
  for (const f of forbidden) {
    assert.ok(read(f).length > 500, `没读到 ${f} —— 上一条的 catch{continue} 正在静默跳过它,红线没扫到这个文件`);
  }
});

// ── 接线:纯层写对了不等于接对了(纪律 ②⁗)──────────────────────────────────
//
// 上面全是喂数据跑的行为断言,它们**看不见调用点**。把 `parseRoundInfo` 接错地方、
// 或者某个回调漏接,上面 17 条照样全绿而那条通道的注单永远没有明细。
// 所以这里再钉一层「接线」,并且**三个落点各钉一条**(纪律 ②⁷):
// 合并成「至少有一处接了」的话,删掉其中一个回调照样绿,而那个回调的玩家全体丢明细。

const EH_WALLET = 'src/integrations/elitehubz/wallet.ts';

test('接线:EliteHubz 钱包三个建行点**各自**都把局内明细落进去了', () => {
  const src = read(EH_WALLET);
  // 按函数切段,逐段判 —— 全文件 grep 的话,一处接了就掩盖另外两处没接
  const seg = (name: string) => {
    const i = src.indexOf(`export async function ${name}(`);
    assert.ok(i >= 0, `${EH_WALLET} 里找不到 ${name} —— 改名了就回来改这条守卫`);
    const rest = src.slice(i + 1);
    const j = rest.indexOf('\nexport async function ');
    return rest.slice(0, j < 0 ? undefined : j);
  };
  for (const fn of ['ehDeduct', 'ehWin', 'ehComplete']) {
    const body = seg(fn);
    assert.match(body, /parseRoundInfo\(body\.GameRoundInfo\)/,
      `${fn} 没有解析对方的 GameRoundInfo —— 这条通道的注单会永远没有玩法/赔率`);
    assert.match(body, /roundInfo: \(roundInfo \?\? undefined\)/,
      `${fn} 解析了却没落库 —— 解析结果被丢掉,与没接一模一样`);
  }
});

test('接线:**解析必须在事务之外**(事务内报错会 ABORT 整个事务,catch 救不回来)', () => {
  const src = read(EH_WALLET);
  for (const fn of ['ehDeduct', 'ehWin', 'ehComplete']) {
    const i = src.indexOf(`export async function ${fn}(`);
    const rest = src.slice(i + 1);
    const j = rest.indexOf('\nexport async function ');
    const body = rest.slice(0, j < 0 ? undefined : j);
    const parseAt = body.indexOf('parseRoundInfo(body.GameRoundInfo)');
    const txAt = body.indexOf('prisma.$transaction');
    assert.ok(parseAt >= 0 && txAt >= 0, `${fn}:锚点丢了(parse=${parseAt} tx=${txAt})`);
    assert.ok(parseAt < txAt,
      `${fn}:parseRoundInfo 跑在 prisma.$transaction 里面了 —— ` +
      'ADR-21 约束 1:事务内报错会被 Postgres ABORT,catch 救不回来,结果是一笔正常下注失败');
  }
});

// ── 读库:读侧读的是写侧**已归一化**的形状(2026-09-18,T08 · D-286)──────────────
//
// 写侧收到对方 `GameRoundInfo` 先 `parseRoundInfo` 归一化再存;读侧原来对存下来的值**再**调一次
// `parseRoundInfo` —— 大写字段一个都找不到,恒为 null。藏了三天,因为夹具直写对方原始大写格式、
// 绕过了写侧那次归一化(L-139)。所以这里的 fixture **一律用写侧真实产出**,
// 不拿手写的对方原始格式当唯一样本(守卫先证明测量工具是对的)。

/** 写侧真实产出过一遍 JSON 往返 —— 与进 jsonb 列再读出来同形。 */
const stored = (raw: unknown): unknown => JSON.parse(JSON.stringify(parseRoundInfo(raw)));
const RAW_SPORTS = [{
  Match: 'Spain vs Germany', BetType: '1X2', Selection: 'Germany', OddsType: 'Decimal', Odds: 2.1,
  BetPerLine: '0.5', Lines: '20',
}];

test('T08 读库 ①:写侧真实产出(进库出库)→ readStoredRoundInfo 原样读回', () => {
  const written = parseRoundInfo(RAW_SPORTS);
  assert.ok(written, '前置:写侧解析不出对方的示例');
  assert.deepEqual(readStoredRoundInfo(stored(RAW_SPORTS)), written,
    '读侧读不回写侧存下的东西 —— 注单列表「玩法」恒为「—」、抽屉说「供应商未提供」');
  const multi = [{ Selection: 'Banker', Odds: 1.95 }, { BetType: 'OU', Selection: 'Over' }];
  assert.deepEqual(readStoredRoundInfo(stored(multi)), parseRoundInfo(multi), '多注的局读不回来');
});

test('T08 读库 ②:这就是走查撞到的那个缺陷 —— 对存下来的值再调 parseRoundInfo 恒为 null', () => {
  // 反向钉住「为什么要有 readStoredRoundInfo」:哪天有人觉得两个函数重复、把读侧改回 parseRoundInfo,
  // 这条会先告诉他那样读出来是空的。
  assert.equal(parseRoundInfo(stored(RAW_SPORTS)), null);
});

test('T08 读库 ③:不兼容对方原始大写形状(有意 —— 兼容就是给「夹具直写原始格式」留一条永远绿的路)', () => {
  assert.equal(readStoredRoundInfo(RAW_SPORTS), null);
});

test('T08 读库 ④:没有 / 认不出 → null(抽屉据此说「供应商未提供」);七格全空的条目丢掉;任意输入不抛', () => {
  for (const v of [undefined, null, {}, [], [{}], [null], 'x', 1, [{ match: 1, odds: {} }], [{ betType: '  ' }]]) {
    assert.equal(readStoredRoundInfo(v), null, `${JSON.stringify(v)} 应当读成 null`);
  }
  const evil: unknown[] = [NaN, Object.create(null), [Object.create(null)], [[]], [new Date()], new Map()];
  evil.forEach((v, i) => assert.doesNotThrow(() => readStoredRoundInfo(v), `readStoredRoundInfo(evil[${i}]) 抛了`));
});

test('T08 读库 ⑤ 接线:列表与抽屉**各自**读库都走 readStoredRoundInfo,都不再对库里的值调 parseRoundInfo', () => {
  // 逐处一条(纪律 ②⁷):列表那一处同时喂着导出五列,抽屉是另一处,漏改任何一处那一面恒空。
  const code = (f: string) => read(f).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
  const list = code('src/lib/adminRoundList.ts');
  assert.match(list, /readStoredRoundInfo\(r\.roundInfo\)/, '注单列表(与导出)读库没走 readStoredRoundInfo');
  assert.doesNotMatch(list, /parseRoundInfo\(/, '注单列表又对库里的值调 parseRoundInfo 了 —— 读出来恒为 null');
  const detail = code('src/lib/adminRoundDetail.ts');
  assert.match(detail, /readStoredRoundInfo\(txns\.find/, '注单抽屉读库没走 readStoredRoundInfo');
  assert.doesNotMatch(detail, /parseRoundInfo\(/, '注单抽屉又对库里的值调 parseRoundInfo 了 —— 会说「供应商未提供本局明细」');
});
