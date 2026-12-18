import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import { tzDayStartUtc, tzWindowStartUtc, tzMonthStartUtc } from '../src/lib/reportWindow';

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

// ── ① 口径纯层的行为(喂真实数据跑,不 grep 源码)─────────────────────────────

test('日界:UTC+8 的凌晨 1 点属于「那一天」,不属于前一天', () => {
  // UTC 2026-08-10T17:00Z = 北京 08-11 01:00
  assert.equal(tzDayStartUtc(new Date('2026-08-10T17:00:00Z'), 480).toISOString(), '2026-08-10T16:00:00.000Z');
  assert.equal(tzDayStartUtc(new Date('2026-08-10T17:00:00Z'), 0).toISOString(), '2026-08-10T00:00:00.000Z');
  assert.equal(tzDayStartUtc(new Date('2026-08-10T17:00:00Z'), -300).toISOString(), '2026-08-10T05:00:00.000Z');
});

test('**窗口含今天** —— 「最近 1 天」= 今天 00:00 到现在,不是往回 24 小时', () => {
  const now = new Date('2026-08-11T04:00:00Z'); // 北京 12:00
  assert.equal(tzWindowStartUtc(now, 1, 480).toISOString(), '2026-08-10T16:00:00.000Z');
  assert.equal(tzWindowStartUtc(now, 2, 480).toISOString(), '2026-08-09T16:00:00.000Z');
  // 含今天共 14 天 = 07-29 ～ 08-11(北京),首日零点是 UTC 07-28T16:00 —— 差一天很容易写错,所以钉住
  assert.equal(tzWindowStartUtc(now, 14, 480).toISOString(), '2026-07-28T16:00:00.000Z');
});

test('**月界不能用固定毫秒减** —— 每月天数不同,跨 2 月尤其', () => {
  const now = new Date('2026-03-15T04:00:00Z');
  assert.equal(tzMonthStartUtc(now, 1, 480).toISOString(), '2026-02-28T16:00:00.000Z', '本月 = 3 月 1 日(北京)');
  assert.equal(tzMonthStartUtc(now, 2, 480).toISOString(), '2026-01-31T16:00:00.000Z', '含本月共 2 个月 → 2 月 1 日');
  assert.equal(tzMonthStartUtc(now, 3, 480).toISOString(), '2025-12-31T16:00:00.000Z', '→ 1 月 1 日');
  // 跨年
  assert.equal(tzMonthStartUtc(new Date('2026-01-10T00:00:00Z'), 2, 480).toISOString(), '2025-11-30T16:00:00.000Z');
});

test('窗口天数被夹取(接口是公开的,前端的下拉不是限制)', () => {
  const now = new Date('2026-08-11T04:00:00Z');
  assert.equal(tzWindowStartUtc(now, 0, 480).getTime(), tzWindowStartUtc(now, 1, 480).getTime());
  assert.equal(tzWindowStartUtc(now, 9999, 480).getTime(), tzWindowStartUtc(now, 365, 480).getTime());
});

// ── ② 这次实撞的缺陷:裸绑 Date 的时间边界(跨文件)────────────────────────────

/** 时间列(带引号的真列名,或 union 子查询里 `"createdAt" AS t` 的别名 t)。 */
// `last_at` 是聚合出来的时间别名(`MAX("createdAt") AS last_at`,注单页的三方折叠)——
// 它和真列一样是无时区 timestamp,裸绑同样偏 8 小时,而按列名匹配的守卫看不见它。
// **2026-09-07 补**:加别名不是治本(下一个人换个别名照样漏),但比不扫强;
// 真正的护栏是文件头那条口径 + 这条清单每加一个别名就写清为什么。
const BOUND = /("(?:createdAt|settledAt|occurredAt|roundSettleTime|updatedAt)"|\b(?:t|last_at))\s*(?:>=|<=|>|<)\s*\$\{[^}]+\}(::timestamptz AT TIME ZONE 'UTC')?/g;

test('**`$queryRaw` 的时间边界一律带 `::timestamptz AT TIME ZONE \'UTC\'`** —— 少了就整整偏 8 小时', () => {
  const files = repoFiles(/^src\/lib\/.*\.ts$/).filter((f) => read(f).includes('$queryRaw'));
  assert.ok(files.length >= 5, `只找到 ${files.length} 个含 $queryRaw 的 lib —— 前置断言:扫描面塌了`);

  const naked: string[] = [];
  let total = 0;
  for (const f of files) {
    for (const m of read(f).matchAll(BOUND)) {
      total++;
      if (!m[2]) naked.push(`${f}: ${m[0].trim()}`);
    }
  }
  // 前置断言:目标真的被扫到了。没有它,正则写错时这条守卫会安静地全绿。
  assert.ok(total >= 60, `只扫到 ${total} 处时间边界 —— 正则失配了,不是代码干净了`);
  assert.deepEqual(naked, [],
    `这些边界裸绑了 JS Date。Postgres 会按**会话时区**(生产是 Asia/Kuala_Lumpur = UTC+8)\n` +
    `把它渲染成本地时间再与 timestamp 列比较,边界整整偏 8 小时且零报错:\n  ${naked.join('\n  ')}`);
});

// ── ③ 两个「结算时区」不许互相顶替 ─────────────────────────────────────────

test('**商务结算时区与租户时区是两个概念** —— 报表用租户的,游戏方账单用写死的 UTC+8', () => {
  const settle = read('src/lib/cryptogameSettlement.ts');
  assert.match(settle, /SETTLE_TZ_OFFSET_MIN\s*=\s*480/, '游戏方账单的日切时区被改动了');
  assert.match(settle, /不是租户时区|与玩家属哪个租户无关/, '那条「这不是租户时区」的说明不许删');

  // 报表层不许拿商务时区当自己的尺子(今天两者都是 480,所以只有源码能钉住)。
  //
  // ⚠️ **必须滤掉注释行**:`reportWindow.ts` 的文件头正是在警告「别和这个常量搞混」,
  // 而第一版守卫扫全文,当场把那句警告本身判成违规(纪律 ②ʸ:扫描器分不出「主张」
  // 和「对主张的引用」)。判据落在**真的用了它**上 —— import 或当标识符参与运算。
  const stripComments = (src: string) => src
    .split('\n')
    .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
    .join('\n');
  for (const f of ['src/lib/tenantReports.ts', 'src/lib/platformReports.ts', 'src/lib/reportWindow.ts']) {
    assert.doesNotMatch(stripComments(read(f)), /SETTLE_TZ_OFFSET_MIN/,
      `${f} 真的用了游戏方的商务结算时区(不是注释里提了一句)—— 报表按租户时区切日,某个租户改了时区之后这两者会分叉`);
  }
});

test('**口径纯层必须能跑** —— 引了 `server-only` 的话这整个文件一条断言都不执行', () => {
  const src = read('src/lib/reportWindow.ts');
  assert.doesNotMatch(src, /^import ['"]server-only['"]/m);
  assert.doesNotMatch(src, /from ['"]\.\/prisma['"]/, '带 IO 就不是口径层了');
});

test('**「租户时区的日界」只许有一份实现** —— 概览页转发到 reportWindow,不许各写各的', () => {
  const spec = read('src/lib/dashboardSpec.ts');
  assert.match(spec, /from '\.\/reportWindow'/, '概览页的口径层没接上共用实现');
  assert.match(spec, /return tzDayStartUtc\(/, 'tenantDayStart 应该是转发,不是第二份实现');
});
