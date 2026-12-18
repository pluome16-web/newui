import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SESSION_RETENTION_DAYS, TOKEN_RETENTION_DAYS } from '../src/lib/sessionCleanup';

// ── 会话与令牌的保留期清理(2026-08-29,用户/登录模块盘点)────────────────────
//
// 三张表(Session / EmailVerifyToken / PasswordResetToken)此前**只增不减** ——
// 上线后每个玩家每次登录一行,而 data-model §3.4 的保留策略不含它们。
//
// ⚠️ 这里最容易犯的错**不是忘了清理,是清得太狠**:过期的会话行不是垃圾。

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');

test('① 保留期按「谁还在用这些行」动态算,不是拍一个固定数', () => {
  // 多账号风控(`linkedAccounts`)按 `lastSeenAt >= 今天-windowDays` 查会话的 IP/UA
  // 找关联账户 —— 它**不筛 expiresAt**,过期行照样是证据。
  // 而 windowDays 是**租户可配、且没有上限**的(默认 7)。
  // 硬编码 90 天的话,配了 120 天的租户会被悄悄削掉一个月的证据面,而**不报错**。
  const src = strip(read('src/lib/sessionCleanup.ts'));
  assert.match(src, /export async function keepDaysFor/, '保留期不是算出来的 —— 拍死的数会跟风控窗口脱节');
  assert.match(src, /multiAccount\.windowDays/, '保留期没有考虑风控窗口 —— 删早了会静默削弱多账号检测');
  assert.match(src, /Math\.max\(SESSION_RETENTION_DAYS, maxWindow \+ 1\)/,
    '保留期没取「基础值与实际风控窗口的较大值」');
  // 基础保留期要比风控默认窗口(7 天)宽一个数量级,也够客服回看一个季度。
  assert.ok(SESSION_RETENTION_DAYS >= 90, `会话保留期 ${SESSION_RETENTION_DAYS} 天太短`);
  assert.ok(TOKEN_RETENTION_DAYS >= 30, `令牌保留期 ${TOKEN_RETENTION_DAYS} 天太短`);
});

test('② 删的判据是「已失效**且**失效够久」—— 只判后者会误删有效会话', () => {
  // 只写 `expiresAt < now - keepDays` 看起来对,但一个 TTL 极长的**有效**会话
  // 也可能满足它吗?不会 —— 但反过来只写 `expiresAt < now` 就会把刚过期的证据删掉。
  // 真正要钉的是:cutoff 是「现在往前推 keepDays」,而不是「现在」。
  const src = strip(read('src/lib/sessionCleanup.ts'));
  assert.match(src, /const cutoff = new Date\(now\.getTime\(\) - keepDays \* 86_400_000\)/,
    'cutoff 不是按保留期往前推的');
  assert.match(src, /prisma\.session\.deleteMany\(\{ where: \{ expiresAt: \{ lt: cutoff \} \} \}\)/,
    '会话删除条件不对 —— 可能删到还有效的行(玩家会被集中登出)');
  // 三张表都要清,逐张钉(纪律 ②⁷:合成一条的话漏一张照样绿)。
  for (const t of ['session', 'emailVerifyToken', 'passwordResetToken']) {
    assert.ok(src.includes(`prisma.${t}.deleteMany`), `${t} 没有被清理 —— 它会一直涨`);
  }
});

test('③ 展示滤过期,但不代表可以删 —— 两件事分开', () => {
  // 玩家的「登录与设备」列出已失效会话时,他看到一台自己不认识、而且早就下线的设备,
  // 第一反应是账号被盗;而那一行的「下线」按钮对它没有任何意义。
  const sess = strip(read('src/lib/session.ts'));
  assert.match(sess, /where: \{ userId, expiresAt: \{ gt: new Date\(\) \} \}/,
    'listSessions 又不筛过期了 —— 玩家会看到早已失效的「在线设备」');
  // 反向:风控与客服核身仍要读到过期行,所以它们**不许**跟着加这个筛选。
  const risk = strip(read('src/lib/risk.ts'));
  assert.ok(!/session\.findMany\([^)]*expiresAt/.test(risk),
    '多账号风控开始筛 expiresAt 了 —— 它的证据面会缩到只剩当前在线的设备');
});

test('④ 挂进调度器,且「清完一行不剩」要报警', () => {
  const sch = strip(read('src/lib/scheduler.ts'));
  assert.match(sch, /key: 'session-cleanup',/, '清理没挂进调度器 —— 写了不跑等于没写');
  assert.match(sch, /cleanupSessions\(now\)/, '任务没真的调清理');
  // 判据:**只报「删了东西之后一行不剩」**。删 0 行是常态(没有够老的行),
  // 按它标黄会让这一行长期亮着,而一页里只要有一行永远亮的整页就没人看了。
  const cd = strip(read('src/lib/cronDegraded.ts'));
  assert.match(cd, /'session-cleanup': \(s\) => \{/, '降级表没登记这条任务');
  assert.match(cd, /deleted > 0 && remaining === 0/,
    '降级判据不对 —— 要么漏报「把有效会话删光了」,要么把「没东西可删」误报成异常');
  // summary 里必须带 keepDays:它是动态的,不写出来没人知道当轮按几天删的。
  assert.match(strip(read('src/lib/sessionCleanup.ts')), /keepDays,/, 'summary 里没有 keepDays');
});
