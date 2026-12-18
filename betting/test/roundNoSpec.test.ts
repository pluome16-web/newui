import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  roundNoFrom, isValidRoundNo, formatRoundNo, parseRoundNo, looksLikeRoundNo,
  ROUND_NO_LEN, ROUND_NO_RAND_LEN,
} from '../src/lib/roundNoSpec';

// ── 注单号(2026-09-08 PO 拍板:`YYMMDD` + 10 位随机 = 16 位,三条业务线共用一个号池)──
//
// 存在的理由:一笔注单今天有三套互相对不上的号(后台 25 位 cuid / 玩家流水
// `<游戏码>:<内部用户id>:<第几注>` / 三方的局号或交易号),没有一套是给人用的,
// 而玩家端连局号都不显示 —— 于是「请提供单号」这条客服路径对玩家是断的。

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
// ⚠️ 源码守卫一律先剥注释再扫:本单两个文件的注释里正写着「不许用 `Math.random`」
// 「无 `server-only`」这些字样,连注释一起扫会把「说明它没有」当成「它有」而恒红
// (本仓第九次同类,纪律 ②ʸ)。
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');

const HALF = () => 0.5;

test('B1/B2/B12 形态与确定性:16 位、前 6 位是 YYMMDD、同输入同输出', () => {
  const no = roundNoFrom('2026-09-08', HALF);
  // 位数用常量算,不写字面量 —— 位数改了这条要跟着动,而手抄的 16 不会动。
  assert.equal(no.length, ROUND_NO_LEN, '总位数不等于 ROUND_NO_LEN');
  assert.equal(no.slice(0, ROUND_NO_LEN - ROUND_NO_RAND_LEN), '260908', '日期段不是 YYMMDD');
  assert.ok(isValidRoundNo(no), '自己生成的号过不了自己的形态校验');
  // 纯函数:同一个 siteDay + 同一个固定 rand,两次结果必须完全相同。
  assert.equal(roundNoFrom('2026-09-08', HALF), no, '同输入两次结果不同 —— 它不是纯函数');
  // 位数是本模块的单一事实源(B12)。
  assert.equal(ROUND_NO_LEN, 16);
  assert.equal(ROUND_NO_RAND_LEN, 10);
});

test('B3 随机段允许前导零 —— 号的首位是 YY 的 `2`,整串不存在前导零', () => {
  const no = roundNoFrom('2026-09-08', () => 0);
  assert.equal(no, '2609080000000000');
  assert.equal(no.slice(ROUND_NO_LEN - ROUND_NO_RAND_LEN), '0000000000', '随机段被吃掉了前导零');
  assert.equal(no.length, ROUND_NO_LEN);
  assert.ok(isValidRoundNo(no), '全零随机段被判成非法 —— 那 1/10¹⁰ 的号会发不出去');
});

test('B4 rand() 返回 1(违反 [0,1) 契约)要夹紧 —— 否则静默产出 17 位号', () => {
  // 越界的号比报错更糟:它长得很像一个号,存得进去、查不出来。
  const no = roundNoFrom('2026-09-08', () => 1);
  assert.equal(no.length, ROUND_NO_LEN, `夹紧失效,产出了 ${no.length} 位:${no}`);
  assert.ok(isValidRoundNo(no));
  // 负数同理(rand 实现写错时会出现)。
  assert.equal(roundNoFrom('2026-09-08', () => -0.5).length, ROUND_NO_LEN);
});

test('B5 siteDay 形态不对必须抛错,不许兜底成某个默认日期', () => {
  // ⚠️ `'—'` 单独一条:它是 `siteTime.siteDate()` 对**非法时间**的返回值(`const BAD = '—'`,
  // 它不抛错)。照 `'—'` 拼出来的号是畸形的,而且**不会报错** —— 库里会静默混进一批
  // 查不到的号。这一条就是整个校验存在的理由。
  assert.throws(() => roundNoFrom('—', HALF), /siteDay/, "siteDate() 的 '—' 被当成合法日期收下了");
  assert.throws(() => roundNoFrom('2026-9-8', HALF), /siteDay/, '月日没补零也收下了');
  assert.throws(() => roundNoFrom('20260908', HALF), /siteDay/, '没有分隔符也收下了');
  assert.throws(() => roundNoFrom('', HALF), /siteDay/, '空串也收下了');
  assert.throws(() => roundNoFrom('2026-13-08', HALF), /siteDay/, '13 月也收下了');
  assert.throws(() => roundNoFrom(null as unknown as string, HALF), /siteDay/, 'null 也收下了');
  // ⚠️ 抛的必须是 `TypeError`,不是裸 `Error` —— 钉住的是一个**决定**,不是风格偏好:
  // 这条路径没有哪个运营点得出来(`siteDate()` 只对非法时间返回 '—'),真触发了就是
  // 调用方传错参数,即一个 bug,就该当未预期异常响。裸 `Error` 那道基线锁
  // (`test/bareThrowBaseline.test.ts`,战役 D-60)守的是「业务拒绝被吞成 500」,不是这个。
  // 而口径层不许有任何 import(S4),所以继承 domainError 这条路在本模块不可用。
  // 改回裸 Error 的话这条会红 —— 那时请连同基线锁一起做,别只改一边。
  assert.throws(() => roundNoFrom('—', HALF), TypeError, '抛的不是 TypeError');
});

test('B6 月日范围:13 月、32 日都不是合法注单号', () => {
  assert.equal(isValidRoundNo('2613081234567890'), false, '月份 13 被判成合法');
  assert.equal(isValidRoundNo('2609321234567890'), false, '日期 32 被判成合法');
  assert.equal(isValidRoundNo('2600081234567890'), false, '月份 00 被判成合法');
  assert.equal(isValidRoundNo('2609001234567890'), false, '日期 00 被判成合法');
  assert.equal(isValidRoundNo('2609081234567890'), true, '正常的号被判成非法');
});

test('B7/B8 展示形态:插一个 `-`,往返得回原值;坏数据原样返回不抛', () => {
  assert.equal(formatRoundNo('2609081234567890'), '260908-1234567890');
  const x = roundNoFrom('2026-09-08', HALF);
  assert.equal(parseRoundNo(formatRoundNo(x)), x, '展示 → 解析没回到原值');
  // 展示层不许因为一条坏数据整页炸。
  assert.equal(formatRoundNo('abc'), 'abc');
  assert.equal(formatRoundNo(''), '');
  assert.doesNotThrow(() => formatRoundNo('26090812345678'));
});

test('B9 输入宽容:带横杠、带空格、两头空白都认得', () => {
  // 客服从工单里复制粘贴过来的东西很少是干净的,而「格式差一个横杠就查不到」
  // 正是这套编号要消灭的东西。
  const want = '2609081234567890';
  assert.equal(parseRoundNo('2609081234567890'), want);
  assert.equal(parseRoundNo('260908-1234567890'), want);
  assert.equal(parseRoundNo(' 260908 1234567890 '), want);
});

test('B10/B11 输入严格:位数不对、月日越界、空、null 一律 null;不与玩家编号撞', () => {
  assert.equal(parseRoundNo('260908123456789'), null, '15 位被收下了');
  assert.equal(parseRoundNo('26090812345678901'), null, '17 位被收下了');
  // ⚠️ 「含字母」是按**剥掉非数字之后剩下几位**判的(剥离是 B9 要的),
  // 所以这里给的是一个剥完凑不满 16 位的串。
  assert.equal(parseRoundNo('2609081234abcdef'), null, '字母被剥掉后只剩 10 位,仍被收下了');
  assert.equal(parseRoundNo('abcdef'), null);
  assert.equal(parseRoundNo(''), null);
  assert.equal(parseRoundNo(null), null);
  assert.equal(parseRoundNo(undefined), null);
  assert.equal(parseRoundNo('2613081234567890'), null, '13 月被收下了');
  // 玩家编号是 10 位,注单号是 16 位 —— 搜索框拿 10 位来问时不许当成注单号。
  assert.equal(looksLikeRoundNo('1234567890'), false, '10 位玩家编号被认成注单号');
  assert.equal(looksLikeRoundNo('260908-1234567890'), true);
});

test('S1–S5 源码守卫:随机源、依赖边界、生成规则只有一处', () => {
  const gen = strip(read('src/lib/roundNoGen.ts'));
  const spec = strip(read('src/lib/roundNoSpec.ts'));

  // S1/S2 加密级随机:可预测的号意味着「按号查单」变成「按号枚举别人的单」。
  assert.match(gen, /crypto\.randomBytes/, 'S1 没用加密级随机源');
  assert.ok(!/Math\.random/.test(gen), 'S2 用了 Math.random —— 号可预测,别人的注单能被枚举');

  // S3 生成器不许带 server-only:`prisma/seed.ts` 与存量回填脚本要在普通 Node 下用它。
  assert.ok(!/server-only/.test(gen),
    'S3 roundNoGen 带上了 server-only —— seed 与回填脚本就用不了它,只能自己再写一份规则');

  // S4 口径层零依赖:自己取随机数它就不再可单测;带 server-only 就等于零覆盖且不报错。
  for (const bad of [/crypto/, /Math\.random/, /server-only/, /prisma/, /import/]) {
    assert.ok(!bad.test(spec), `S4 口径层出现了 ${bad} —— 它必须是无 IO、零 import 的纯层`);
  }

  // S5 生成规则只有一处:生成器不许除 cryptoRandom 外再写第二个随机源,
  // 也不许自己拼「日期 + 随机」绕开口径层(那样库里会混着两种形态的号)。
  assert.equal((gen.match(/randomBytes/g) ?? []).length, 1, 'S5 生成器里有不止一个随机源');
  assert.ok(!/randomUUID|randomInt|randomFillSync|getRandomValues/.test(gen),
    'S5 生成器里出现了第二种随机 API');
  assert.match(gen, /import\s*\{[^}]*\broundNoFrom\b[^}]*\}\s*from\s*'\.\/roundNoSpec'/,
    'S5 生成器没有从口径层引 roundNoFrom');
  assert.match(gen, /roundNoFrom\(/, 'S5 生成器引了 roundNoFrom 却没调它');
  assert.ok(!/padStart|slice\(/.test(gen), 'S5 生成器自己拼日期/随机段了 —— 生成规则不再只有一处');
});
