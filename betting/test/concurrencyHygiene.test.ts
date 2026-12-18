import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Prisma } from '@prisma/client';
import { isRetryableTxError, withTxRetry } from '../src/lib/txRetry';
import { DomainError, isDomainError } from '../src/lib/domainError';
import { repoFiles } from './scanFiles';
import { regionFrom } from './sliceAt';

// 批六第一段(2026-08-25 架构复评)的守卫。
// 这批改的全是**并发与可观测**:失败形态要么是高峰期偶发 500(最难归因的那种),
// 要么是"监控恒绿而故障已经发生"。所以每条都要有会红的东西钉住。

// ── ① advisory 锁必须用 64 位哈希 ─────────────────────────────────────────

test('advisory 锁一律 64 位:全仓不许再出现 32 位的 hashtext(', () => {
  // 32 位空间里 10 万个键约有七成概率存在碰撞对 —— 两个**无关玩家**的提现会被
  // 莫名串行(假竞争)。这不是资损,但它会在高峰期表现为"提现变慢"且查无实据。
  // 扫描面 = 已跟踪 ∪ 未跟踪未忽略(纪律 ②ᶻ″:按 git ls-files 取集合对新代码是瞎的)。
  const files = repoFiles(/^src\/.*\.ts$/);
  assert.ok(files.length > 100, `只扫到 ${files.length} 个文件 —— 扫描面可能塌了,先确认再说通过`);
  const bad: string[] = [];
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const [i, line] of src.split('\n').entries()) {
      if (line.includes('//')) continue; // 注释里提到它是允许的(勘误/说明)
      if (/hashtext\(/.test(line) && !/hashtextextended\(/.test(line)) bad.push(`${f}:${i + 1}`);
    }
  }
  assert.deepEqual(bad, [], '这些地方还在用 32 位 hashtext,换成 hashtextextended(key, 0)');
});

// ── ② postJournal 按 accountId 排序(死锁的结构性免疫)────────────────────

test('账本更新按 accountId 排序 —— 混序加锁是 ABBA 死锁的唯一来源', () => {
  // 全仓凭证的 postings 顺序是混的(实测 [house,user] 9 处、[user,house] 4 处…)。
  // 批三让无主账户不再上锁,当时最大的那个面消失了;这条排序是**结构性免疫**:
  // 将来新增双有主凭证(如玩家间转账)不会把死锁带回来。
  // 2026-09-01 起排序落在共用件 `lockOrder`(与租户/币种校验一起抽进 `ledgerSpec`,
  // 那一层无 `server-only`,所以**排序本身现在有行为断言**,不再只能靠 grep)。
  // 这条守卫因此改成盯两件事:**postJournal 真的用了它**,且**遍历的是排序后的数组**。
  // 判据不许放松成「出现过 lockOrder 就算」—— 那是纪律 ②ˣ 反复栽过的形态。
  const src = readFileSync('src/lib/ledger.ts', 'utf8');
  const region = regionFrom(src, 'export async function postJournal', 'return entry;', 'postJournal 函数体');
  assert.match(region, /const ordered = lockOrder\(args\.postings\)/, '更新前没有按账户排序');
  assert.match(region, /for \(const p of ordered\)/, '排序了却仍然遍历原数组 —— 排序等于没做');
  // 共用件自己必须真的按 id 排(否则上面那两条就是在给一个恒等函数背书)。
  const spec = readFileSync('src/lib/ledgerSpec.ts', 'utf8');
  assert.match(spec, /\.sort\(\(a, b\) => \(\s*\n?\s*a\.account\.id < b\.account\.id/,
    'lockOrder 不再按账户 id 排序 —— 死锁免疫没了');
});

// ── ③ 死锁重试:只重试"重试有意义"的错 ────────────────────────────────────

test('重试判据:死锁与序列化失败要重试', () => {
  assert.equal(isRetryableTxError(new Prisma.PrismaClientKnownRequestError('x', { code: 'P2034', clientVersion: '5' })), true);
  assert.equal(isRetryableTxError(new Error('deadlock detected')), true);
  assert.equal(isRetryableTxError(new Error('could not serialize access due to concurrent update')), true);
});

test('重试判据:业务错误**绝不**重试 —— 重试多少次都一样,只会掩盖真原因', () => {
  assert.equal(isRetryableTxError(new DomainError('余额不足')), false);
  assert.equal(isRetryableTxError(new Prisma.PrismaClientKnownRequestError('dup', { code: 'P2002', clientVersion: '5' })), false);
  assert.equal(isRetryableTxError(new Error('参数错误')), false);
});

test('重试行为:死锁重跑后成功;业务错立刻抛出不重试', async () => {
  let calls = 0;
  const r = await withTxRetry(async () => {
    calls += 1;
    if (calls < 3) throw new Error('deadlock detected');
    return 'ok';
  }, { baseDelayMs: 1 });
  assert.equal(r, 'ok');
  assert.equal(calls, 3, '没有重试到成功');

  let bizCalls = 0;
  await assert.rejects(
    () => withTxRetry(async () => { bizCalls += 1; throw new DomainError('余额不足'); }, { baseDelayMs: 1 }),
    /余额不足/,
  );
  assert.equal(bizCalls, 1, '业务错被重试了 —— 一次失败被放大成 N 次相同的失败');
});

test('重试有上限:一直死锁也要放弃并把原错抛出(不能无限重试挂住请求)', async () => {
  let calls = 0;
  await assert.rejects(
    () => withTxRetry(async () => { calls += 1; throw new Error('deadlock detected'); }, { retries: 2, baseDelayMs: 1 }),
    /deadlock/,
  );
  assert.equal(calls, 3, '首次 + 2 次重试 = 3');
});

test('接线:自研下注与六合彩下注都包了重试(两条最高并发的资金路径)', () => {
  // 各钉一条,不合并 —— 漏掉一条的形态是"那条路径高峰期偶发 500",而另一条正常。
  assert.match(readFileSync('src/games/engine.ts', 'utf8'), /withTxRetry\(\(\) => prisma\.\$transaction/, '自研下注没包重试');
  assert.match(readFileSync('src/lib/lottery.ts', 'utf8'), /withTxRetry\(\(\) => prisma\.\$transaction/, '六合彩下注没包重试');
});

// ── ④ 连接池显式化 ───────────────────────────────────────────────────────

test('连接池必须显式设定 —— 不设时单核共享 CPU 只有约 3 条连接', () => {
  // 靠连接串传参的问题是"漏了不会报错":换个部署、换个人写 env,池子悄悄退回 3 条,
  // 而故障形态是高峰期偶发 P2024 裸 500。写在代码里,它跟着仓库走。
  const src = readFileSync('src/lib/prisma.ts', 'utf8');
  assert.match(src, /connection_limit/, '没有显式设连接池');
  assert.match(src, /pool_timeout/, '没有显式设连接等待超时');
  assert.match(src, /transactionOptions/, '没有设交互事务的默认超时');
});

// ── ⑤ 错误处理:类型判据 + 必须落日志 ─────────────────────────────────────

test('业务错误的判据是类型,不是类名 —— 生产构建会压缩改名', () => {
  class Sub extends DomainError {}
  assert.equal(isDomainError(new Sub('x')), true);
  assert.equal(isDomainError(new Error('x')), false);
  assert.equal(isDomainError('不是错误对象'), false);
});

test('业务错误可带自定义状态码,默认 400', () => {
  assert.equal(new DomainError('x').status, 400);
  assert.equal(new DomainError('x', 409).status, 409);
});

test('handleError:内部异常必须落日志且不外泄内部消息', () => {
  const src = readFileSync('src/lib/api.ts', 'utf8');
  const region = regionFrom(src, 'export function handleError', '\n}', 'handleError 函数体');
  assert.match(region, /console\.error/, '内部异常没有落日志 —— 出事时错误率监控恒绿');
  assert.match(region, /jsonError\('服务器错误[^']*', 500\)/, '内部异常没有返回 500 通用文案(会把驱动报错原文透给客户端)');
  assert.match(region, /isDomainError\(e\)/, '没有按类型区分业务错与内部异常');
});

test('业务错误类必须继承 DomainError —— 忘了继承会被当成内部异常(方向安全,但要红)', () => {
  const files = repoFiles(/^src\/.*\.ts$/);
  // 前置断言(T08 · S-08):下面是「零命中」断言,扫描面塌成 0 时它恒绿;文件开头那条兄弟测试
  // 同正则另扫一次,守的是它自己那一次。已知实例取一个真继承了 DomainError 的业务错误类所在文件。
  assert.ok(files.length > 200, `前置断言:扫描面为空或塌了,只扫到 ${files.length} 个 src/*.ts 文件`);
  assert.ok(files.includes('src/lib/rebateClaim.ts'), '前置断言:扫描面里没有 src/lib/rebateClaim.ts —— 扫描面塌了');
  const bad: string[] = [];
  for (const f of files) {
    if (f.endsWith('domainError.ts')) continue;
    const src = readFileSync(f, 'utf8');
    const m = src.match(/class (\w+) extends Error\b/);
    if (m) bad.push(`${f}(${m[1]})`);
  }
  assert.deepEqual(bad, [], '这些错误类还在裸继承 Error;业务错请继承 DomainError,内部异常请直接 throw new Error');
});
