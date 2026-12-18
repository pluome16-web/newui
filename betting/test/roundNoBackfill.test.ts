import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { lotteryAnchorKey, LOTTERY_LEGACY_ANCHOR_PREFIX } from '../src/lib/roundNo';
import { parseBackfillArgs, DEFAULT_BATCH } from '../scripts/roundno-backfill';
import { regionFrom } from './sliceAt';

// 注单号存量回填(T04)的纯层口径 + 源码守卫。行为(真的补齐、不重号、并发安全)在
// `scripts/e2e-roundno-backfill.ts`;这里钉的是两件只看形状就能判的事:
//   ① 锚单源(B11)—— 六合彩的锚只经 `lotteryAnchorKey`,三方的锚只经 `providerRoundKey`,
//      各一条会红的守卫(纪律 ②⁷:不合并成「至少有一处用了」);
//   ② 分批(B10)—— 三条线的源行查询都带 `take` + 主键游标,没有一次性全量读取。

/** 滤掉注释行:解释为什么这么写的注释里常常就写着被扫的那个名字(纪律 ②′ ③)。 */
const code = (path: string) => readFileSync(path, 'utf8')
  .split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

const SCRIPT = code('scripts/roundno-backfill.ts');
const LOTTERY_SRC = code('src/lib/lottery.ts');

// ── lotteryAnchorKey(D-107 / D-129)──────────────────────────────────────────

test('六合彩锚:有 groupId 的一组一个号,锚就是 groupId', () => {
  const g = '6f1c2a9e-3b0d-4c55-9e1a-2f7d8b6c4e10';
  assert.equal(lotteryAnchorKey({ groupId: g }), g);
  assert.equal(lotteryAnchorKey({ groupId: g, id: 'bet1' }), g, '同组各注共享一个锚,与注单 id 无关');
});

test('六合彩锚:groupId 为空的老注一注一个号(D-129),两注绝不共用一个锚', () => {
  const a = lotteryAnchorKey({ groupId: null, id: 'cmbet000a' });
  const b = lotteryAnchorKey({ groupId: null, id: 'cmbet000b' });
  assert.equal(a, `${LOTTERY_LEGACY_ANCHOR_PREFIX}cmbet000a`);
  assert.notEqual(a, b, '无组老注共用了一个锚 —— 会把不同的提交并成一个号');
  assert.equal(lotteryAnchorKey({ groupId: '', id: 'cmbet000a' }), a, '空串与空值同样按一注一号处理');
});

test('六合彩锚:无组老注的锚不可能与 UUID 形态的 groupId 相撞', () => {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  assert.ok(!uuid.test(lotteryAnchorKey({ groupId: null, id: 'x' })));
  assert.match(LOTTERY_LEGACY_ANCHOR_PREFIX, /[^0-9a-f-]/i, '前缀里必须有 UUID 里不可能出现的字符(这里是冒号)');
});

test('六合彩锚:groupId 为空又没带注单 id → 抛错,不许拼出 bet:undefined', () => {
  assert.throws(() => lotteryAnchorKey({ groupId: null, id: '' }), TypeError);
  assert.throws(() => lotteryAnchorKey({ groupId: '' } as unknown as { groupId: string }), TypeError);
});

// ── 命令行 ─────────────────────────────────────────────────────────────────

test('命令行:默认只报数 —— 不带 --write 绝不写库', () => {
  assert.deepEqual(parseBackfillArgs([]), { write: false, batch: DEFAULT_BATCH, tenantId: null, max: null },
    '默认值变了:不带任何参数的运行必须是只报数、全部租户、每批 500、不设上限');
  assert.equal(DEFAULT_BATCH, 500);
});

test('命令行:--write / --tenant / --batch / --max(两种写法)', () => {
  assert.deepEqual(parseBackfillArgs(['--write', '--tenant', 't1', '--batch', '2', '--max', '3']),
    { write: true, batch: 2, tenantId: 't1', max: 3 });
  assert.deepEqual(parseBackfillArgs(['--tenant=t2', '--batch=7']), { write: false, batch: 7, tenantId: 't2', max: null });
});

test('命令行:认不出的参数与坏值一律报错(拼错的 --tenat 不许静默跑全部租户)', () => {
  for (const argv of [['--tenat', 't1'], ['--wirte'], ['--batch', '0'], ['--batch', 'abc'], ['--max', '-1'],
    ['--tenant'], ['--tenant', '--write'], ['--write=yes'], ['--batch']]) {
    assert.throws(() => parseBackfillArgs(argv), Error, `应拒绝 ${JSON.stringify(argv)}`);
  }
});

// ── B11 锚单源(三条各钉一条)──────────────────────────────────────────────

test('B11 · placeBets 发号的锚经 lotteryAnchorKey,不再手写 groupId', () => {
  const body = regionFrom(LOTTERY_SRC, 'export async function placeBets', 'export async function cancelBet', 'placeBets 锚守卫');
  assert.match(body, /source: 'LOTTERY', anchorKey: lotteryAnchorKey\(\{ groupId \}\)/,
    'placeBets 没经 lotteryAnchorKey 算锚 —— 下注发号与回填 / 按注查号会各写一份');
  assert.doesNotMatch(body, /anchorKey:\s*groupId\b/, 'placeBets 又把 groupId 直接当锚了');
});

test('B11 · 回填六合彩的锚只经 lotteryAnchorKey,脚本里没有手拼的 bet: 前缀', () => {
  const spec = regionFrom(SCRIPT, 'const LOTTERY = defineLine(', 'const LINES', '回填六合彩锚守卫');
  assert.match(spec, /anchorOf: \(r\) => lotteryAnchorKey\(r\)/, '回填六合彩的锚没经 lotteryAnchorKey');
  assert.doesNotMatch(SCRIPT, /['"`]bet:/, '回填脚本手拼了 bet: 前缀 —— 锚规则只许在 lotteryAnchorKey 一处');
});

test('B11 · 回填三方的锚只经 providerRoundKey(按局),发号传这一行自己的局号', () => {
  const spec = regionFrom(SCRIPT, 'const PROVIDER = defineLine(', 'const LOTTERY = defineLine(', '回填三方锚守卫');
  assert.match(spec, /anchorOf: \(r\) => providerRoundKey\(r\)/, '回填三方的锚没经 providerRoundKey');
  assert.match(spec, /ensureProviderRoundNo\(prisma, \{[^}]*roundRef: r\.roundRef,/,
    '回填三方发号没传这一行自己的局号 —— 按笔补(局号置空)会让同一局多笔下注各拿一个号');
  assert.doesNotMatch(SCRIPT, /\|\$\{|\}\|/, '回填脚本里有手拼的「a|b」锚');
  assert.doesNotMatch(SCRIPT, /\$queryRaw|\$executeRaw/, '回填脚本里出现了裸 SQL —— 锚不许在 SQL 里再拼一遍');
});

// ── B10 分批(三条线各钉一条)─────────────────────────────────────────────

for (const [label, model, next] of [
  ['自研', 'gameRound', 'const PROVIDER = defineLine('],
  ['三方', 'providerTransaction', 'const LOTTERY = defineLine('],
  ['六合彩', 'lotteryBet', 'const LINES'],
] as const) {
  test(`B10 · ${label}的源行查询带 take + 主键游标,没有一次性全量读取`, () => {
    const occurrences = SCRIPT.split(`prisma.${model}.findMany(`).length - 1;
    assert.equal(occurrences, 1, `${label}:回填脚本里 ${model}.findMany 出现 ${occurrences} 次,应只有分页那一处`);
    const q = regionFrom(SCRIPT, `prisma.${model}.findMany(`, next, `${label}分页守卫`);
    assert.match(q, /\bid: \{ gt: after \}/, `${label}:查询没按主键游标(id > after)往后翻`);
    assert.match(q, /orderBy: \{ id: 'asc' \}, take,/, `${label}:查询没按主键排序并带 take —— 会一次读进全部行`);
  });
}

test('B10 · 游标不前进时直接报错,而不是永远跑下去', () => {
  const w = regionFrom(SCRIPT, 'async function* walk(', 'async function numberedAmong(', '游标自检守卫');
  assert.match(w, /b\.last === prevLast\) \{\s*throw new Error\(/, '游标自检没了:每批重取同一批时命令会永远跑下去');
  assert.match(w, /after = b\.last;/, '游标没有推进到这一批的最后一行');
});
