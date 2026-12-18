import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { regionFrom } from './sliceAt';
import { journalRejection, lockOrder, type JournalLeg } from '../src/lib/ledgerSpec';

// 记账前置校验的守卫(2026-09-01 资金板块盘点,批 A:L1 + L2 + L5 + L3)。
//
// 这四条闸此前只有两条(相抵、至少两条腿),另外两条是本轮加的:
// **不跨租户**和**不跨币种**。两条的共同形态是「破了也看不出来」——
// 跨租户凭证合计仍为零、审计全绿;跨币种凭证合计也是零,而那是凭空造钱。

const acc = (id: string, tenantId = 't1', currency = 'USD') => ({ id, tenantId, currency });
const legs = (...l: JournalLeg[]) => l;

test('正常的两腿凭证放行', () => {
  assert.equal(journalRejection('t1', legs(
    { account: acc('a'), amount: -100n },
    { account: acc('b'), amount: 100n },
  )), null);
});

test('借贷不相抵 —— 拦', () => {
  const r = journalRejection('t1', legs(
    { account: acc('a'), amount: -100n },
    { account: acc('b'), amount: 99n },
  ));
  assert.match(r ?? '', /not balanced/);
});

test('只有一条腿 —— 拦(没有对手方就等于单分录)', () => {
  assert.match(journalRejection('t1', legs({ account: acc('a'), amount: 0n })) ?? '', /at least two/);
});

test('账户属于别的租户 —— 拦,而且指名是哪个账户、哪个租户', () => {
  // 这正是本轮要补的洞:合计为零、条数够、币种也对,唯独账户不是自己的。
  const r = journalRejection('t1', legs(
    { account: acc('a', 't1'), amount: -100n },
    { account: acc('b', 't2'), amount: 100n },
  ));
  assert.match(r ?? '', /crosses tenants/);
  assert.match(r ?? '', /\bb\b/, '要指名是哪个账户,否则运维不知道去查什么');
  assert.match(r ?? '', /t2/, '要说出它属于谁');
});

test('跨币种 —— 拦(「合计为零」在跨币种时是假的)', () => {
  const r = journalRejection('t1', legs(
    { account: acc('a', 't1', 'USD'), amount: -100n },
    { account: acc('b', 't1', 'BTC'), amount: 100n },
  ));
  assert.match(r ?? '', /mixes currencies/);
  assert.match(r ?? '', /USD/); assert.match(r ?? '', /BTC/);
});

test('三条腿也认(平台抽成这类凭证不该被误伤)', () => {
  assert.equal(journalRejection('t1', legs(
    { account: acc('a'), amount: -100n },
    { account: acc('b'), amount: 90n },
    { account: acc('c'), amount: 10n },
  )), null);
});

test('加锁顺序按账户 id 排,与传入顺序无关', () => {
  // 死锁免疫靠的就是这个:两个事务碰同一组账户时必须按同一顺序上锁。
  const a = { account: acc('zzz'), amount: -1n };
  const b = { account: acc('aaa'), amount: 1n };
  assert.deepEqual(lockOrder([a, b]).map((x) => x.account.id), ['aaa', 'zzz']);
  assert.deepEqual(lockOrder([b, a]).map((x) => x.account.id), ['aaa', 'zzz']);
});

// ── 接线守卫:判定写对了但没接上,故障形态一模一样(纪律 ②⁗)──────────────
test('postJournal 真的调了这套判定,而不是自己另写一份', () => {
  const src = readFileSync('src/lib/ledger.ts', 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.match(code, /journalRejection\(args\.tenantId, args\.postings\)/, '没有调用共用判定');
  assert.match(code, /if \(rejection\) throw/, '调了却没有把结论变成异常');
  assert.match(code, /lockOrder\(args\.postings\)/, '加锁排序没走共用件');
});

// ── 结构守卫:入参不许退回「只给 id」──────────────────────────────────────
//
// 退回 id 的话,租户与币种这两件事就**没有便宜的办法当场核**,而这正是
// 2026-09-01 之前那个洞的成因。行为断言证明不了它:传 id 的版本功能完全正常。
test('记账入参收的是账户对象,不是账户 id', () => {
  const src = readFileSync('src/lib/ledger.ts', 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.match(code, /export interface PostingInput \{\s*account: PostingAccount;/,
    'PostingInput 不再收账户对象 —— 租户与币种就没法当场核了');
  assert.doesNotMatch(code, /accountId: string;/, '入参里又出现了裸的账户 id');
});

test('每个记账调用点都表了态:要么给锚,要么写明为什么可重复', () => {
  // 幂等锚是**必填**的(类型上是个联合),所以漏了会编译不过 ——
  // 这条守卫防的是另一件事:有人把联合改回可选,让"忘了表态"重新变成可能。
  const src = readFileSync('src/lib/ledger.ts', 'utf8');
  assert.match(src, /export type JournalIdempotency/, '幂等表态的类型没了');
  assert.match(src, /idempotencyKey: string; repeatable\?: never/, '「给锚」那一支没了');
  assert.match(src, /idempotencyKey\?: never; repeatable: string/, '「合法可重复」那一支没了');
  assert.match(src, /\} & JournalIdempotency,/, '联合没有并进 postJournal 的入参 —— 表态又变成可选的了');
});

test('凭证表上不许再有那个从来没人写的状态位', () => {
  // 删它的理由不是"没用",是**它会诱导下一个人把冲正写成改状态** ——
  // 而那会让玩家流水里的运行余额(按 postings 累加)全部算错。
  const schema = readFileSync('prisma/schema.prisma', 'utf8');
  assert.doesNotMatch(schema, /enum JournalStatus/, 'JournalStatus 回来了');
  const model = schema.slice(schema.indexOf('model JournalEntry'), schema.indexOf('enum JournalType'));
  assert.doesNotMatch(model, /\bstatus\b/, '凭证表上又长出 status 了');
  assert.match(model, /idempotencyKey String\?/, '幂等锚列没了');
  assert.match(model, /@@unique\(\[tenantId, idempotencyKey\]\)/, '幂等锚的唯一约束没了');
});

test('账本自检真的会数跨租户凭证与重复的系统账户', () => {
  // 两条都是「写入时拦得住,但别的入口拦不住」——数据修复脚本、迁移、裸 SQL。
  const spec = readFileSync('src/lib/ledgerAuditSpec.ts', 'utf8');
  assert.match(spec, /crossTenantEntries: number/, '事实里没有跨租户这一项');
  assert.match(spec, /duplicateSystemAccountGroups: number/, '事实里没有重复系统账户这一项');
  const audit = readFileSync('src/lib/ledgerAudit.ts', 'utf8');
  assert.match(audit, /a\."tenantId" <> j\."tenantId"/, '跨租户那条查询没了');
  assert.match(audit, /HAVING count\(\*\) > 1/, '重复系统账户那条查询没了');
  // 反向:判据不能复用余额漂移 —— 劈成两行之后两行各自都自洽,那条查不到。
  assert.match(audit, /"userId" IS NULL/, '重复检查没有限定在无主账户上');
});

// ── 系统账户的唯一约束(2026-09-01 盘点 L4 第 2 步)────────────────────────
//
// 原来的约束建在可空的 `userId` 上,而系统账户的 `userId` 是 NULL ——
// **Postgres 视 NULL 互不相等,于是那条约束对系统账户完全不生效**。
// 应用层用 advisory lock 补着,但绕过 `getOrCreateAccount` 的插入照样能造出两行。
test('唯一约束建在归属键上,而不是可空的 userId 上', () => {
  const schema = readFileSync('prisma/schema.prisma', 'utf8');
  const model = schema.slice(schema.indexOf('model Account'), schema.indexOf('enum AccountType'));
  assert.match(model, /ownerKey String\b/, '归属键列没了');
  assert.doesNotMatch(model, /ownerKey String\?/, '归属键变成可空了 —— 那就退回原来那个洞');
  assert.doesNotMatch(model, /ownerKey String\s+@default/, '归属键给了默认值 —— 绕过建账函数的插入又不会在编译期报错了');
  assert.match(model, /@@unique\(\[tenantId, type, currency, ownerKey\]\)/, '唯一约束没建在归属键上');
  assert.doesNotMatch(model, /@@unique\(\[tenantId, type, currency, userId\]\)/,
    '旧的那条(建在可空 userId 上、对系统账户不生效)回来了');
});

test('建账时归属键:玩家用 userId,系统用哨兵值', () => {
  const src = readFileSync('src/lib/ledger.ts', 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.match(code, /export const SYSTEM_OWNER_KEY = '@system'/, '哨兵值没了');
  // 以 `@` 开头是承重的:cuid / uuid 都不可能长这样,所以永远撞不上真实的 userId。
  assert.match(code, /SYSTEM_OWNER_KEY = '@/, '哨兵值不再以 @ 开头 —— 可能与真实 userId 撞上');
  assert.match(code, /const ownerKey = userId \?\? SYSTEM_OWNER_KEY/, '归属键的取法变了');
  // 查与建都要按归属键走,否则查不到就会重复建。
  const region = regionFrom(code, 'export async function getOrCreateAccount', '\n}\n', '建账函数');
  assert.equal((region.match(/currency, ownerKey/g) ?? []).length, 2, '查询没有全部改用归属键');
  assert.match(region, /data: \{ tenantId, type, currency, userId, ownerKey \}/, '建账时没写入归属键');
  // 反向:**「有没有主人」的判断仍然读 userId** —— 那条口径决定实时余额还是定时快照,
  // 是承重的,不许跟着挪到归属键上(挪了会把 REFERRAL/RAKEBACK 误伤成快照)。
  assert.match(code, /"userId" IS NOT NULL/, '余额更新的「有没有主人」判断被挪走了');
});

// 「交接文档必须写明:加非空列要三段式,不是两段式」已并进 test/handover.test.ts(2026-09-11 T09):
// 三段式 / SET NOT NULL 是 G1-27 / G1-28,「置非空排在发代码之后」是一条结构测试。
// 缘起(2026-09-01 实撞):照抄了 `playerNo` 那次的两步走法,而那一列是**可空**的;`ownerKey` 非空 ——
// 在「SQL 已执行、代码还没发」的窗口里,旧代码每一次建账都会被数据库拒绝。
