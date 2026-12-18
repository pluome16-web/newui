import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { keys } from '../src/lib/rewards';

/**
 * T06 · 三方整局结算事件必须走唯一出口(PRD §3.1,修盘点 #1 的根)。
 *
 * 两条守卫:
 * ① 全仓除 `providerRoundSettled.ts` 自己之外,不许再手拼 `round.settled` 的 payload
 *    (`AnalyticsEvents.roundSettled(` 直接调用 / `type: 'round.settled'` 字面量手写)。
 * ② `providerRoundGapSpec.ts` 里已删除的两个符号(`PROVIDER_GAP_STRUCTURAL` /
 *    `GAP_GRACE_HOURS`)不许再回来——它们是「结构性 · 已知,本面板只度量」旧口径的载体,
 *    T06 起本面板已经接上补计,不再是纯度量。
 */

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');

// 扫描面 = git 跟踪 + 未跟踪未忽略(纪律 ②ᶻ″:按 git ls-files 取集合会漏掉本批新文件)。
function trackedTsFiles(): string[] {
  const { execSync } = require('node:child_process') as typeof import('node:child_process');
  const tracked = execSync('git ls-files -- "src/*.ts" "src/*.tsx"', { cwd: ROOT, encoding: 'utf8' });
  const untracked = execSync('git ls-files --others --exclude-standard -- "src/*.ts" "src/*.tsx"', { cwd: ROOT, encoding: 'utf8' });
  return [...new Set([...tracked.split('\n'), ...untracked.split('\n')].map((s) => s.trim()).filter(Boolean))];
}

function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

test('①正向:统一出口自己确实调用了 AnalyticsEvents 的写入路径(emitForBackfill)', () => {
  const src = read('src/lib/providerRoundSettled.ts');
  assert.match(src, /emitForBackfill\(/, '前置断言:统一出口本身要真的发事件,否则下面「别处不许调用」的断言毫无意义');
  assert.match(src, /'round\.settled'/);
});

test('①反向:全仓(除统一出口外)不许出现 AnalyticsEvents.roundSettled( 直接调用', () => {
  const files = trackedTsFiles().filter((f) => f !== 'src/lib/providerRoundSettled.ts' && f !== 'src/lib/analyticsEvents.ts');
  assert.ok(files.length > 50, `前置断言:扫描面塌了(只有 ${files.length} 个文件)`);
  const offenders: string[] = [];
  for (const f of files) {
    const src = stripComments(read(f));
    if (/AnalyticsEvents\.roundSettled\(/.test(src)) offenders.push(f);
  }
  assert.deepEqual(offenders, [], `以下文件手拼了 round.settled(应改调 providerRoundSettled.emitProviderRoundSettled):${offenders.join(', ')}`);
});

test('①反向:全仓(除统一出口 / 事件类型注册表外)不许直接 create 一条 round.settled 事件行', () => {
  // 真正要防的是「绕过 insert()/emitForBackfill() 直接 prisma.analyticsEvent.create(...)
  // 手拼一条 round.settled 行」——那才是彻底绕开统一出口。查询侧的
  // `where: { type: 'round.settled', ... }`(缺口面板 / 重复完结闸 / 订阅者用 ev.type 判断)
  // 是**消费**,不是手拼,不该被这条守卫命中(否则会红在一大片正确代码上,change-discipline ②ᵃ）。
  // 判据收窄成:同一段代码里 `analyticsEvent.create(`(或 `.createMany(`)与
  // `type: 'round.settled'` 相邻(300 字符窗口内)才算数。
  const exempt = new Set([
    'src/lib/providerRoundSettled.ts', // 统一出口本身
    'src/lib/analyticsEvents.ts', // insert()/emitForBackfill() 的实现,唯一允许调用 analyticsEvent.create 的地方
    'src/lib/eventTypes.ts', // 类型注册表(声明这个类型存在,不是在发它)
  ]);
  const files = trackedTsFiles().filter((f) => !exempt.has(f));
  const offenders: string[] = [];
  const directCreate = /analyticsEvent\.create(?:Many)?\([\s\S]{0,300}?type:\s*'round\.settled'/;
  for (const f of files) {
    const src = stripComments(read(f));
    if (directCreate.test(src)) offenders.push(f);
  }
  assert.deepEqual(offenders, [], `以下文件绕开统一出口直接 create 了 round.settled 事件行:${offenders.join(', ')}`);
});

test('①反向 · 证伪:窄化后的判据仍然抓得到「直接 create」这种手拼', () => {
  const forged = "await tx.analyticsEvent.create({ data: { tenantId, userId, type: 'round.settled', payload: {} } });";
  assert.match(forged, /analyticsEvent\.create(?:Many)?\([\s\S]{0,300}?type:\s*'round\.settled'/);
});

test('②:PROVIDER_GAP_STRUCTURAL、GAP_GRACE_HOURS 不许回来', () => {
  const files = trackedTsFiles().filter((f) => f !== 'test/providerRoundSettledSingleSource.test.ts');
  for (const f of files) {
    const src = read(f);
    assert.doesNotMatch(src, /\bPROVIDER_GAP_STRUCTURAL\b/, `${f}:PROVIDER_GAP_STRUCTURAL 已随 T06 删除,不许回来`);
    assert.doesNotMatch(src, /\bGAP_GRACE_HOURS\b/, `${f}:GAP_GRACE_HOURS 已随 T06 删除(宽限期改读 providerLimitsFor),不许回来`);
  }
});

test('证伪②:改回手拼会被①反向抓到(自证守卫不是摆设)', () => {
  // 不真的去改源码——用同一条正则跑一遍「手拼的样子」,确认正则本身会命中。
  const forged = "await AnalyticsEvents.roundSettled(tx, { tenantId, userId, game: 'x', roundRef: 'y', txRef: 'z', betTotalCents: 1n, winTotalCents: 0n, currency: 'USD', provider: 'cryptogame' });";
  assert.match(forged, /AnalyticsEvents\.roundSettled\(/);
});

// ── 代次键:格式本身不能有前缀歧义(level 1 与 level 10 不能互相误判)────────

test('代次键格式:gen=0 是存量键,逐字不变', () => {
  assert.equal(keys.referral('round-1', 2), 'ref:round-1:2');
  assert.equal(keys.referral('round-1', 2, 0), 'ref:round-1:2');
});

test('代次键格式:gen>0 追加代次段', () => {
  assert.equal(keys.referral('round-1', 2, 1), 'ref:round-1:2:1');
  assert.equal(keys.referral('round-1', 2, 2), 'ref:round-1:2:2');
});

test('代次键前缀不歧义:level=1 的存量键不是 level=10 存量键的前缀匹配陷阱', () => {
  const base1 = keys.referral('r', 1);
  const base10 = keys.referral('r', 10);
  assert.notEqual(base1, base10);
  // 模拟 referrals.ts 里 referralGrantGeneration 的精确匹配逻辑:
  // 必须恰好等于 base,或者紧跟一个「:」——不能是数字前缀命中。
  const matches = (candidate: string, base: string) => candidate === base || candidate.startsWith(`${base}:`);
  assert.equal(matches(base10, base1), false, 'level=10 的键不该被 level=1 的前缀匹配命中');
  assert.equal(matches(keys.referral('r', 1, 1), base1), true, 'level=1 的代次 1 应该匹配 level=1 的 base');
  assert.equal(matches(keys.referral('r', 10, 1), base1), false, 'level=10 的代次 1 不该匹配 level=1 的 base');
});
