import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Tenant } from '@prisma/client';
import { regionFrom } from './sliceAt';
import { stripComments } from './providerLandings';
import { isUniqueViolation, uniqueConflictOn, VIP_REWARD_UNIQUE } from '../src/lib/uniqueConflictSpec';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import { settleStipend, type StipendDeps } from '../src/lib/vipRewards';
import { failureNoter } from '../src/lib/sweepFailures';

/**
 * C3 · 「撞了唯一约束就跳过」的常驻守卫(2026-09-09 T06)。
 *
 * ── 这一整个文件在守什么 ───────────────────────────────────────────────────
 * P2002 只说「撞了唯一约束」,**不说撞的是哪张表的哪一维**。而 `catch` 的作用域是
 * 「一段事务」——于是 catch 一旦罩住多于一条写入,它的语义就自动变宽,
 * 而**变宽这件事在改动处看不见**:往事务里加一条写入的人,不会去看外层 catch
 * 怎么翻译 P2002。2026-09-07 全仓分诊(`docs/inventory/audit-2026-09-07-C3并发-分诊.md`)
 * 查出两处已经变宽了:注释写着「只吞幂等冲突」,实际吞的是那段事务里任何一张表的冲突,
 * 而吞掉之后**不发钱、不报错、也不计数**(玩家该拿的没拿到 + 服务状况页恒绿)。
 *
 * ── 为什么不只钉源码形状 ───────────────────────────────────────────────────
 * 源码守卫分不出「字符串还在,但它指的东西变了」(纪律 ②ˣ)。这两处的病根正是
 * 「看起来正常但不发钱」,所以判定口径抽进无 IO 的纯模块(`uniqueConflictSpec`),
 * 这里**喂真实数据形状跑一遍**;再补一条钉**接线**的断言(纪律 ②⁗:
 * 纯函数写对、接错地方,故障形态一模一样)。
 *
 * 五组:
 *   ① 纯层判维度 —— 三种 `meta.target` 形状 × 正反两向
 *   ② VIP 礼金的接线 —— 假件注入,「别的约束失败」必须变成看得见的失败计数
 *   ③ 孤儿退款的判据 —— 失败计数必须有消费方,且正常的一轮不许黄
 *   ④ 两处修复的接线 —— 收窄后的写法不许退回去
 *   ⑤ 全仓登记表 —— 新增的「吞 P2002」必须登记,登记过的消失了也要红
 */

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');

// ── ① 纯层:判的是哪一维 ──────────────────────────────────────────────────
//
// 三种形状都要盖。Prisma 在不同版本/驱动下给的 `meta.target` 不一样,而**判错的方向
// 是静默的**:判过宽 → 当成「已经发过了」→ 静默漏发;判不出来 → 抛出去 → 有信号。
// 所以「认不出来」必须与「不是」同向,这一条单独有用例。

const p2002 = (target: unknown) => ({ code: 'P2002', meta: { target } });
const VIP_CONSTRAINT = 'VipReward_tenantId_userId_type_periodKey_key';

test('① P2002 判维度 · 三种 target 形状,VipReward 那一维都要认出来', () => {
  // ① 字段名数组(Prisma 对 Postgres 的常见形状)
  assert.equal(uniqueConflictOn(p2002(['tenantId', 'userId', 'type', 'periodKey']), VIP_REWARD_UNIQUE), true);
  // 顺序无关 —— 索引的字段顺序不该影响判定
  assert.equal(uniqueConflictOn(p2002(['periodKey', 'type', 'userId', 'tenantId']), VIP_REWARD_UNIQUE), true);
  // ② 约束名字符串
  assert.equal(uniqueConflictOn(p2002(VIP_CONSTRAINT), VIP_REWARD_UNIQUE), true);
  // ③ 单元素数组包着约束名
  assert.equal(uniqueConflictOn(p2002([VIP_CONSTRAINT]), VIP_REWARD_UNIQUE), true);
});

test('① P2002 判维度 · 别的表的约束一律不许认成「已发放」(三种形状各一条)', () => {
  // 这三条正是 `grantVipReward` 那段事务里真实存在的**别人**:
  // 发放原语的 RewardGrant、记账的 JournalEntry、锁定奖金的 BonusGrant。
  // 收窄之前,它们全被翻译成「已发放」→ 一分钱没发而函数返回 false。
  for (const other of [
    ['tenantId', 'idempotencyKey'],                       // RewardGrant / JournalEntry(字段名形状)
    ['campaignId', 'sourceRef'],                          // BonusGrant
  ]) {
    assert.equal(uniqueConflictOn(p2002(other), VIP_REWARD_UNIQUE), false,
      `${other.join('+')} 被认成了 VipReward 那一维 —— 这笔礼金会被静默判成「已发放」`);
  }
  for (const name of [
    'RewardGrant_tenantId_idempotencyKey_key',
    'JournalEntry_tenantId_idempotencyKey_key',
    'BonusGrant_campaignId_sourceRef_key',
  ]) {
    assert.equal(uniqueConflictOn(p2002(name), VIP_REWARD_UNIQUE), false, `约束名形状:${name} 被误认`);
    assert.equal(uniqueConflictOn(p2002([name]), VIP_REWARD_UNIQUE), false, `单元素数组形状:${name} 被误认`);
  }
});

test('① P2002 判维度 · 「认不出来」必须与「不是」同向 —— 否则一次驱动升级就静默漏发', () => {
  // 非 P2002
  assert.equal(uniqueConflictOn({ code: 'P2025' }, VIP_REWARD_UNIQUE), false);
  assert.equal(uniqueConflictOn(new Error('boom'), VIP_REWARD_UNIQUE), false);
  // 是 P2002 但 target 认不出来(缺失 / 类型没见过)—— **不许当成幂等**
  assert.equal(uniqueConflictOn({ code: 'P2002' }, VIP_REWARD_UNIQUE), false, 'target 缺失时不许当成「已发放」');
  assert.equal(uniqueConflictOn(p2002(undefined), VIP_REWARD_UNIQUE), false);
  assert.equal(uniqueConflictOn(p2002(''), VIP_REWARD_UNIQUE), false);
  assert.equal(uniqueConflictOn(p2002([]), VIP_REWARD_UNIQUE), false);
  assert.equal(uniqueConflictOn(p2002({ some: 'shape' }), VIP_REWARD_UNIQUE), false);
  // `isUniqueViolation` 自己两个方向
  assert.equal(isUniqueViolation({ code: 'P2002' }), true);
  assert.equal(isUniqueViolation({ code: 'P2003' }), false);
  assert.equal(isUniqueViolation(null), false);
});

test('① P2002 判维度 · 更宽的索引不许蒙混过关(字段集要完全相等)', () => {
  // 假想:有人给 VipReward 加了第五维。那条**不是**幂等锚,撞它不等于「已发放」。
  assert.equal(uniqueConflictOn(p2002(['tenantId', 'userId', 'type', 'periodKey', 'tierLevel']), VIP_REWARD_UNIQUE), false,
    '多一维的索引被认成了幂等锚 —— 只要求「包含」的写法就会这样');
  // 少一维同理
  assert.equal(uniqueConflictOn(p2002(['tenantId', 'userId', 'type']), VIP_REWARD_UNIQUE), false);
  // 约束名形状:表名前缀不对时,共有字段名不许让它蒙过去
  assert.equal(uniqueConflictOn(p2002('OtherTable_tenantId_userId_type_periodKey_key'), VIP_REWARD_UNIQUE), false,
    '别的表的约束靠共有字段名蒙混过关了 —— 表名前缀那一半没起作用');
});

// ── ② VIP 礼金的接线:别的约束失败 → 看得见的失败计数 ──────────────────────
//
// 纯层判对了还不够(纪律 ②⁗)。这一组走 `settleStipend` 的假件注入,把
// 「grant 抛了别的表的 P2002」跑成**行为**用例,并把结果喂给真正的降级判据。

const T = (config: unknown): Tenant => ({ id: 'T', config } as unknown as Tenant);
const tierRow = () => ({
  name: 'V0', xpThresholdCents: 0, levelUpCents: 0, weeklyCents: 1000, monthlyCents: 0, birthdayCents: 0,
  weeklyXpThresholdCents: 100, weeklyDepositCents: 0, monthlyXpThresholdCents: 0, monthlyDepositCents: 0,
  dailyRebateCapCents: 0,
});
const weeklyTenant = () => T({ vip: { enabled: true, weeklyEnabled: true, tiers: [tierRow()] } });
const MON = new Date('2026-07-13T06:00:00Z'); // 周一 = 默认结算日;租户 tz 默认 0

function depsWith(grant: StipendDeps['grant']): StipendDeps {
  const wm = new Map<string, string>();
  return {
    readWatermark: async (k) => wm.get(k) ?? null,
    writeWatermark: async (k, v) => { wm.set(k, v); },
    periodXpByUser: async () => new Map([['u1', 100_000n]]),
    periodDepositByUser: async () => new Map(),
    listUsers: async (_t, _min, cursor) => (cursor ? [] : [{ id: 'u1', vipLevel: 0 }]),
    grant,
  };
}

test('② VIP 礼金 · 「别的约束失败」必须计进失败数,并让服务状况页开口', async () => {
  const fail = failureNoter();
  const boom = Object.assign(new Error('Unique constraint failed'), p2002(['tenantId', 'idempotencyKey']));
  const res = await settleStipend(weeklyTenant(), 'weekly', MON, fail, depsWith(async () => { throw boom; }));

  assert.equal(res.granted, 0, '没发出去却算成发了');
  assert.equal(fail.itemErrors, 1,
    '「别的表撞了唯一约束」被静默跳过了 —— 这个玩家的礼金没到账,而没有任何计数记下这件事');
  assert.ok(fail.firstItemError, '失败首例是运维的下手线索,不能是空的');

  // **计数有了还不够,判据要读得到它**(否则又是一个没人读的计数)。
  for (const key of ['vip-weekly', 'vip-monthly', 'vip-birthday', 'vip-levelup-backfill']) {
    const msg = DEGRADED_OF[key]({ tenantErrors: 0, firstError: null, itemErrors: fail.itemErrors, firstItemError: fail.firstItemError });
    assert.ok(msg && /没/.test(msg), `${key}:一个玩家的礼金没发出去,而这条判据一声不吭`);
  }
});

test('② VIP 礼金 · 反方向:真·已发放(幂等重投)不许算失败 —— 否则这一行永远黄着', async () => {
  const fail = failureNoter();
  // `grantVipReward` 对「真·已发放」的返回是 `false`,不是抛异常。
  const res = await settleStipend(weeklyTenant(), 'weekly', MON, fail, depsWith(async () => false));
  assert.equal(res.granted, 0);
  assert.equal(fail.itemErrors, 0, '幂等竞态落败被记成了失败 —— 正常的一轮会被判成降级,整页就没人看了');
  assert.equal(
    DEGRADED_OF['vip-weekly']({ tenantErrors: 0, firstError: null, itemErrors: 0, firstItemError: null }),
    null, '干净的一轮不许黄');
});

// ── ③ 孤儿退款:失败计数必须有消费方 ───────────────────────────────────────

test('③ 孤儿退款 · `failed` 非 0 时判据必须开口,并带上首例', () => {
  const msg = DEGRADED_OF['cryptogame-orphan-sweep']({
    epochAlert: null, blockedNoEpoch: 0, failed: 2, firstError: 'orphan:tx-1:Unique constraint failed',
  });
  assert.ok(msg, '2 笔孤儿注没退成,而服务状况页一声不吭 —— 玩家被扣的钱还挂着');
  assert.match(msg!, /2 笔/);
  assert.match(msg!, /orphan:tx-1/, '首例没带上,「2 笔没退成」这句话无法开始排查');
});

test('③ 孤儿退款 · 反方向:干净的一轮不许黄(含开关没开那一档)', () => {
  assert.equal(DEGRADED_OF['cryptogame-orphan-sweep']({
    scanned: 12, refunded: [], confirmedTheirs: 12, skippedFlagOff: false,
    blockedNoEpoch: 0, epochAlert: null, failed: 0, firstError: null,
  }), null, '正常的一轮被判成降级 —— 这一行会永远黄着,把真信号埋掉');
  assert.equal(DEGRADED_OF['cryptogame-orphan-sweep']({
    scanned: 0, refunded: [], confirmedTheirs: 0, skippedFlagOff: true,
    blockedNoEpoch: 0, epochAlert: null, failed: 0, firstError: null,
  }), null, '开关没开是部署的正常状态,不是降级');
});

test('③ 孤儿退款 · 三条降级各自独立(合并成一条的话,删掉任一条照样绿)', () => {
  const base = { epochAlert: null, blockedNoEpoch: 0, failed: 0, firstError: null };
  assert.match(DEGRADED_OF['cryptogame-orphan-sweep']({ ...base, epochAlert: 'a -> b @ t' })!, /纪元/);
  assert.match(DEGRADED_OF['cryptogame-orphan-sweep']({ ...base, blockedNoEpoch: 3 })!, /3 笔/);
  assert.match(DEGRADED_OF['cryptogame-orphan-sweep']({ ...base, failed: 1 })!, /1 笔/);
});

// ── ④ 两处修复的接线:收窄后的写法不许退回去 ───────────────────────────────

test('④ 接线 · `grantVipReward` 的兜底 catch 只认 VipReward 那一维', () => {
  // **先挖掉注释再判**(纪律 ②ʸ):这一处的勘误留痕里原样引用着被推翻的旧写法
  // `code === 'P2002'`,不挖的话下面那条负向断言会被留痕本身触发 ——
  // 而删掉留痕又会让下一个人只看到新写法、不知道旧的错在哪。
  const body = stripComments(regionFrom(read('src/lib/vipRewards.ts'),
    'export async function grantVipReward(', 'export async function grantLevelUpRewards(',
    'C3-25 · grantVipReward 的兜底 catch'));
  assert.match(body, /uniqueConflictOn\(e, VIP_REWARD_UNIQUE\)/,
    'catch 不再按维度判 —— 事务里任何一张表的唯一冲突都会被翻译成「已发放」');
  // 退回去的两种写法都要挡:裸 code 判定 / instanceof + code 判定。
  assert.doesNotMatch(body, /code\s*===\s*'P2002'/,
    '裸的错误码判定回来了 —— 它分不出撞的是哪一维(分诊 C3-25 的原样)');
  assert.match(body, /throw e;/, '不认识的冲突必须抛出去,否则调用方的 noteItem 数不到它');
  // 前置断言:挖完注释还得剩下真代码,否则上面三条是在空串上跑(纪律 ②ᵃ 的同族)。
  assert.ok(body.includes('createMany'), '挖注释挖过头了 —— 函数体没剩下代码,断言会恒真');
});

test('④ 接线 · 孤儿退款的 catch 先回查归属,回查说没退到才计数', () => {
  const body = regionFrom(read('src/lib/cryptogameRecon.ts'),
    'export async function sweepOrphanBets(', null,
    'C3-13 · sweepOrphanBets 的退款 catch');
  assert.match(body, /if \(!isUniqueViolation\(e\)\) throw e;/, '非唯一冲突必须原样抛');
  // **顺序承重**:回查在计数之前。反过来的话,幂等竞态落败也会被计成失败,这一行永远黄着。
  const iCheck = body.indexOf('await refundLandedFor(bet)');
  const iCount = body.indexOf('result.failed++');
  assert.ok(iCheck > 0, '回查归属没了 —— 又回到「撞了就当已退过」');
  assert.ok(iCount > 0, '失败没有计数 —— 被吞掉的那笔既不进 refunded 也不进任何计数');
  assert.ok(iCheck < iCount, '先计数后回查 —— 幂等竞态落败会被记成失败,这一行会永远黄着');
  assert.match(body, /if \(covered\) continue;/, '回查说「已退到」时要干净跳过,不许记成失败');
});

test('④ 接线 · `refundLandedFor` 回查失败时倒向「没退到」(fail-visible)', () => {
  const fn = regionFrom(read('src/lib/cryptogameRecon.ts'),
    'async function refundLandedFor(', '/** 孤儿扣款自愈(文件头)',
    'C3-13 · refundLandedFor');
  // 回查本身炸了 = 「不知道」。不知道必须与「没退成」同向 —— 那一侧可见,
  // 而当成「已退」的那一侧是静默漏发。
  assert.match(fn, /catch\s*\{\s*return false;\s*\}/,
    '回查失败倒向了「已退到」—— 那会把一次数据库抖动变成一笔永远退不出去的钱');
  assert.match(fn, /tenantId: bet\.tenantId/, '回查必须带租户作用域');
});

// ── ⑤ 全仓登记表:新增的「吞 P2002」必须登记 ───────────────────────────────
//
// 判定复用 T03 的扫描器(`scripts/scan-concurrency.mjs`,它自己带 6 项前置断言 +
// 9 次证伪记录)。**登记表按文件计数**,不按行号 —— 行号会随无关改动漂,
// 而「这个文件里有几处吞」是稳定的事实。
//
// 三个方向(缺一条这张表就会静默扩大):
//   · 没登记的文件出现「吞」→ 红(新增的静默口子)
//   · 登记过的文件里数目变了 → 红(同一个文件里又加了一处)
//   · 登记项对应的「吞」没了 → 红(**自清洁**:陈旧豁免会扩大成「这个文件随便吞」)
//
// ⚠️ **明写一个接受的口子,别当它是全覆盖**:扫描器按分支体判形状,而
// `if (code === 'P2002') return true; throw e;` **写在同一行**时,分支体里连着后面那个
// `throw` 一起被切进来 → 判成 `reject` 而不是 `swallow`,这条登记表就看不见它。
// (证伪时实撞:同一段代码写成一行不红、写成块状才红。)块状是本仓库的既有写法,
// 所以覆盖到了今天全部 9 处;真要绕过它是要专门写成一行的。

/** 分诊结论见 `docs/inventory/audit-2026-09-07-C3并发-分诊.md` §3,逐条编号可对上。 */
const ACCEPTED_SWALLOWS: Record<string, { count: number; why: string }> = {
  'src/app/api/auth/register/route.ts': { count: 2, why: 'C3-01 玩家编号撞号换一个 + 2026-09-11 推广码撞码换一个(User.referralCode 全局 @unique 单列,码随机生成,撞的只可能是别人的码)。**两处都按 meta.target 判维度**,撞别的约束(用户名)原样抛给 409' },
  'src/lib/referralCode.ts': { count: 1, why: '与 C3-01 同形态(2026-09-11 返佣批):存量推广码换新格式时撞码换一个 —— User.referralCode 全局 @unique 单列、码随机生成;按 meta.target 判维度,撞别的原样抛;条件更新保证并发只换一次;连撞 4 次抛错(有确定的失败点,不静默)' },
  'src/integrations/cryptogame/signing.ts': { count: 1, why: 'C3-03 ProviderNonce @@id([provider,nonce]) 两维齐全;吞的方向是 fail-closed(判为重放 → 拒回调)' },
  'src/lib/deposits.ts': { count: 2, why: 'C3-14 计数器建行竞态 → 改走 increment(不是当成功);C3-16 DepositOrder(channel,externalId),租户维度由 DepositAddress(family,address) 补' },
  'src/lib/elitehubzOrders.ts': { count: 1, why: 'C3-17 ProviderBetOrder(provider,orderId);EliteHubz 是平台级单账号接入,orderId 对方全局唯一。不动钱' },
  'src/lib/notifications.ts': { count: 1, why: 'C3-19 NotificationBatch(tenantId,opRef) 两维齐全;语义就是「同一次提交别重发」' },
  'src/lib/rebateAccrual.ts': { count: 1, why: 'C3-22 RebateSettlement(tenantId,userId,dateKey,groupKey) 四维齐全;注释写明 P2002 不计失败,否则正常的也黄' },
  'src/lib/referrals.ts': { count: 1, why: 'C3-23 ReferralMilestoneAward(tenantId,userId,threshold);主闸已是 skipDuplicates,这里是兜底,事务回滚后下次充值重算' },
  'src/lib/withdrawals.ts': { count: 1, why: "C3-28 Transaction(payoutLogRef) 全局单列;返回 'taken' 等价于「判归属为他人」,不是当成功" },
};

test('⑤ 全仓 · 「吞 P2002」必须在登记表里,登记项消失了也要红', () => {
  const out = execFileSync('node', ['scripts/scan-concurrency.mjs', '--json'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 32 << 20 });
  const scan = JSON.parse(out) as { files: number; c3: { file: string; line: number; verdict: string; text: string }[] };

  // 前置断言:扫描面没塌(写成下限,不写等号 —— 等号会在无关改动上红,教训 L-39)。
  assert.ok(scan.files >= 500, `只扫到 ${scan.files} 个 src 文件 —— 扫描面多半塌了,下面的结论不可信`);
  assert.ok(scan.c3.length >= 20, `只找到 ${scan.c3.length} 处 P2002 —— 同上`);
  // 已知正确实现必须还在被识别(否则「零 swallow」可能是判定坏了,不是代码干净)。
  const ownership = scan.c3.filter((h) => h.verdict === 'ownership').map((h) => h.file);
  for (const f of ['src/integrations/cryptogame/wallet.ts', 'src/integrations/elitehubz/wallet.ts']) {
    assert.ok(ownership.includes(f), `${f} 的「先查归属」没被识别出来 —— 判定坏了,本条结论作废`);
  }

  const byFile = new Map<string, number>();
  for (const h of scan.c3.filter((x) => x.verdict === 'swallow')) {
    byFile.set(h.file, (byFile.get(h.file) ?? 0) + 1);
  }

  const bad: string[] = [];
  for (const [file, n] of byFile) {
    const reg = ACCEPTED_SWALLOWS[file];
    if (!reg) {
      bad.push(`${file}:新出现 ${n} 处「撞了唯一约束就跳过」而没有登记 —— `
        + '先回答「撞的是哪一维、维度够不够、吞掉之后有没有人知道」,再把结论写进 ACCEPTED_SWALLOWS');
    } else if (reg.count !== n) {
      bad.push(`${file}:登记 ${reg.count} 处,实际 ${n} 处 —— 同一个文件里又加了一处吞,或者删掉了一处`);
    }
  }
  // 自清洁:登记了却不存在的条目要删掉,否则它会静默扩大成「这个文件随便吞」。
  for (const file of Object.keys(ACCEPTED_SWALLOWS)) {
    if (!byFile.has(file)) bad.push(`${file}:登记表里有它,实际一处都没有 —— 把这条登记删掉`);
  }
  assert.deepEqual(bad, [], `\n${bad.join('\n')}\n`);
});

test('⑤ 全仓 · 每条登记都要写清理由(「同上」那种理由挡不住下一个人)', () => {
  for (const [file, reg] of Object.entries(ACCEPTED_SWALLOWS)) {
    assert.ok(reg.why.length >= 20 && !/^同上/.test(reg.why), `${file} 的登记理由太短或写的是「同上」`);
    assert.match(reg.why, /C3-\d+/, `${file} 的登记要能对回分诊快照的编号`);
  }
});
