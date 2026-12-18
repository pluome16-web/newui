import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  usdAmount, isoUtc, clampLimit, MAX_ROWS,
  depositStatusLabel, DEPOSIT_STATUS_LABEL,
  withdrawalStatusLabel,
  roundStatusLabel, providerRoundStatusLabel, settledOutcomeLabel, lotteryStatusLabel, LOTTERY_STATUS_LABEL,
  lotterySupportPayoutCents,
  PROVIDER_REFUNDED_LABEL, PROVIDER_SETTLED_LABEL,
  buildBalance, mergeByTimeDesc, SUPPORT_DATA_KEYS,
  bonusStatusLabel, BONUS_STATUS_LABEL, rebateStatusLabel,
  campaignStatusLabel, CAMPAIGN_STATUS_LABEL, checkinTodayClaimed,
  REFERRAL_PERIOD, isSupportPeriod, PROVIDER_PENDING_LABEL,
} from '../src/lib/supportDataShape';
import { rewardStatusText } from '../src/lib/playerRewardsSpec';
import { regionFrom } from './sliceAt';

// AI 客服业务数据接口的形状层守卫(PRD 2026-08-10-support-data-api §8)。
//
// 这一层唯一的失败形态是**把话说错** —— 不报错、不崩、typecheck 全绿,
// 只是 AI 对玩家说了一句与事实相反的话。所以这里逐档钉,尤其是提现那六档。

// ── 金额 ────────────────────────────────────────────────────────────────────
test('金额:USD 分 → 恒两位小数的字符串(协议要字符串,不是数字)', () => {
  assert.equal(usdAmount(12_345n), '123.45');
  assert.equal(usdAmount(0n), '0.00');
  assert.equal(usdAmount(5n), '0.05');
  assert.equal(usdAmount(100n), '1.00');
  assert.equal(usdAmount(-12_345n), '-123.45', '负余额(冲正欠款)要如实报,不许夹成 0');
  // 大额不走浮点:2^53 分以上仍精确。用 number 实现的话这条必红。
  assert.equal(usdAmount(9_007_199_254_740_993_00n), '9007199254740993.00');
});

test('时间:ISO 8601 UTC(协议冻结口径)', () => {
  assert.equal(isoUtc(new Date(Date.UTC(2026, 7, 9, 18, 30, 0))), '2026-08-09T18:30:00.000Z');
});

test('limit:我方再钳一次,不信任对方的钳制', () => {
  assert.equal(clampLimit(999), MAX_ROWS);

  // 上限**就是 10**(2026-08-10 用户拍板)。对方会请求 11 条来判断"还有没有更早的",
  // 我方按协议原文的「≤10」钳掉那一条 —— 理由与接受的后果写在 supportDataShape.ts 的
  // MAX_ROWS 注释里。看到对方文档说「请求 11 条」时**不要**顺手把这里改成 11。
  assert.equal(clampLimit(11), MAX_ROWS, '协议是 ≤10;要放宽得先走协议版本,不是改这里');
  assert.equal(clampLimit(3), 3);
  assert.equal(clampLimit(0), 1);
  assert.equal(clampLimit(-5), 1);
  assert.equal(clampLimit(undefined), 5, '不传时给默认值');
  assert.equal(clampLimit('abc'), 5, '非数字不许炸,回落默认');
  assert.equal(clampLimit(2.9), 2, '小数向下取整');
});

// ── 提现状态:本功能最容易制造客诉的一格 ─────────────────────────────────────
test('提现状态六档逐行钉死(SENT 那行说错就是客诉)', () => {
  assert.equal(withdrawalStatusLabel('PENDING', 'NONE'), '审核中');
  assert.equal(withdrawalStatusLabel('PROCESSING', 'NONE'), '已通过，等待打款');
  assert.equal(withdrawalStatusLabel('PROCESSING', 'QUEUED'), '已通过，等待打款');
  assert.equal(withdrawalStatusLabel('COMPLETED', 'CONFIRMED'), '已到账');
  assert.equal(withdrawalStatusLabel('COMPLETED', 'NONE'), '已到账', '法币/账本-only 提现无链上环节');
  assert.equal(withdrawalStatusLabel('CANCELLED', 'NONE'), '已拒绝，金额已退回');
});

test('提现:钱还在链上确认时,绝不能说「已到账」', () => {
  // 这两行是整份 PRD 里最要紧的断言:status 已是 COMPLETED,但钱没进玩家钱包。
  for (const s of ['PROCESSING', 'COMPLETED']) {
    const label = withdrawalStatusLabel(s, 'SENT');
    assert.equal(label, '已打款，链上确认中');
    assert.ok(!label.includes('已到账'), `${s}+SENT 说成「已到账」= 玩家打开钱包发现没钱`);
  }
});

test('提现:打款失败盖过其他状态(钱没出去且要人工介入)', () => {
  assert.equal(withdrawalStatusLabel('PROCESSING', 'FAILED'), '打款失败，请联系客服');
  assert.equal(withdrawalStatusLabel('COMPLETED', 'FAILED'), '打款失败，请联系客服');
});

test('提现:未知组合说「状态未知」,不许编一句像样的话', () => {
  assert.equal(withdrawalStatusLabel('BRAND_NEW_STATE', 'NONE'), '状态未知');
});

// ── 枚举全覆盖(钉住 schema 真实源)───────────────────────────────────────────
// 从 schema.prisma 直接读枚举,不手抄 —— 手抄的清单会随 schema 漂移而静默失真,
// 那正是这条守卫要防的东西。
function enumValues(name: string): string[] {
  const src = readFileSync(new URL('../prisma/schema.prisma', import.meta.url), 'utf8');
  const m = src.match(new RegExp(`enum ${name} \\{([^}]*)\\}`));
  assert.ok(m, `schema 里找不到 enum ${name} —— 目标没了不是通过`);
  return m![1]
    .split('\n')
    .map((l) => l.replace(/\/\/.*$/, '').trim())
    .filter((l) => /^[A-Z_]+$/.test(l));
}

test('充值状态:DepositOrderStatus 每一个取值都有中文标签', () => {
  const vals = enumValues('DepositOrderStatus');
  assert.ok(vals.length >= 6, `只解析出 ${vals.length} 个枚举值,解析器坏了`);
  for (const v of vals) {
    assert.ok(DEPOSIT_STATUS_LABEL[v], `DepositOrderStatus.${v} 没有标签 → AI 会说「状态未知」`);
    assert.notEqual(depositStatusLabel(v), '状态未知');
  }
});

test('充值:CONFIRMING 必须说得出「链上确认中」(玩家最常问的那一种)', () => {
  // 初稿从 Transaction 查,而 Transaction 行在 CREDITED 才创建 —— 这种单根本查不到,
  // AI 会回答"你没有充值记录"。数据源选错的后果就钉在这条上。
  assert.equal(depositStatusLabel('CONFIRMING'), '链上确认中');
});

test('彩票状态:LotteryBetStatus 每一个取值都有中文标签', () => {
  const vals = enumValues('LotteryBetStatus');
  assert.ok(vals.length >= 6, `只解析出 ${vals.length} 个枚举值,解析器坏了`);
  for (const v of vals) {
    assert.ok(LOTTERY_STATUS_LABEL[v], `LotteryBetStatus.${v} 没有标签`);
    assert.notEqual(lotteryStatusLabel(v, null), '状态未知');
  }
});

// ── 六合彩派彩:作废 / 冲正给 0,其余原样(T29 · D-233 O-1)────────────────────
// 两个方向各自成条,且其余状态**逐个**断言(纪律 ②⁷):合成一条「至少有一个原样」的话,
// 把正常中奖也置 0 照样绿 —— 那就是 AI 对真中了奖的玩家说「派彩 0」。
test('T29 六合彩派彩:整期冲正 / 期次作废退款(VOIDED)给 0', () => {
  // 冲正把 WON 注单只改状态为 VOIDED,行上还留着原派彩 —— 这里就是那一行的样子。
  assert.equal(lotterySupportPayoutCents('VOIDED', 8_000n), 0n,
    '冲正 / 作废那一类(VOIDED)派彩没置 0:AI 会拿着被收回的原派彩告诉玩家「你赢了」');
});

test('T29 六合彩派彩:其余状态原样', () => {
  const cases: Array<[string, string, bigint]> = [
    ['WON', '正常中奖', 8_000n],
    ['DRAWN', '和局退款', 200n],
    ['LOST', '未中奖', 0n],
    ['PENDING', '待开奖', 0n],
    ['CANCELED', '已撤单', 0n],
  ];
  for (const [status, name, cents] of cases) {
    assert.equal(lotterySupportPayoutCents(status, cents), cents, `${name}(${status})的派彩被改掉了 —— 只有冲正 / 作废该给 0`);
  }
  // 前置断言:上面逐个断言的状态 + VOIDED 恰好覆盖全部注单状态(枚举加一档而这里没跟上 → 红)。
  const covered = new Set([...cases.map(([s]) => s), 'VOIDED']);
  for (const v of enumValues('LotteryBetStatus')) assert.ok(covered.has(v), `LotteryBetStatus.${v} 没有派彩口径断言`);
});

test('T29 知识库 §8.3:作废 / 冲正 / 撤单不按派彩比下注判输赢', () => {
  // 取数把派彩置 0 与这句例外是一对:只置 0 不改知识库,AI 按「派彩 < 下注 → 输」把它们说成输了。
  const kb = readFileSync(new URL('../docs/knowledge-base-player.md', import.meta.url), 'utf8');
  const s83 = regionFrom(kb, '### 8.3 「赢了还是输了」怎么判断', '### 8.4', '知识库 §8.3');
  assert.ok(s83.includes('不按派彩比下注判输赢'), '知识库 §8.3 缺例外句「……不按派彩比下注判输赢」');
  for (const key of ['VOIDED', 'REVERSED', 'CANCELED'] as const) {
    assert.ok(s83.includes(`「${LOTTERY_STATUS_LABEL[key]}」`), `知识库 §8.3 例外句没点名「${LOTTERY_STATUS_LABEL[key]}」`);
  }
  assert.ok(s83.includes('不要说成「输了」'), '知识库 §8.3 例外句缺「不要说成「输了」」');
  // §8.4 两段逐段钉:一处说「相当于从未发生」、另一处让 AI 读成输了,就是这条要防的形态。
  const voidPara = regionFrom(kb, '**「期次作废退款」是什么**', '**作废会收到站内信**', '知识库 §8.4 作废段');
  assert.ok(voidPara.includes('不按派彩比下注判输赢'), '知识库 §8.4 作废段没写明不按派彩比下注判输赢');
  const revPara = regionFrom(kb, '**冲正的注单显示「整期冲正 · 已撤销」,这不是退款**', '**冲正后余额变成负数怎么办**', '知识库 §8.4 冲正段');
  assert.ok(revPara.includes('不按派彩比下注判输赢'), '知识库 §8.4 冲正段没写明不按派彩比下注判输赢');
});

// ── 投注三来源:三套判法 ────────────────────────────────────────────────────
test('自研游戏:只有 SETTLED / VOID 两态,赢输按派彩与下注比大小', () => {
  assert.equal(roundStatusLabel('SETTLED', 1_000n, 2_000n), '已结算 · 赢');
  assert.equal(roundStatusLabel('SETTLED', 1_000n, 0n), '已结算 · 输');
  assert.equal(roundStatusLabel('VOID', 1_000n, 0n), '已作废');
  // RoundStatus 只有两个值 —— 断言我们没有凭空发明第三态。
  assert.deepEqual(enumValues('RoundStatus').sort(), ['SETTLED', 'VOID']);
});

/**
 * 这一格是 2026-08-10 生产实机撞出来的,而**旧用例一条都走不到它**:
 * 原来只测了派彩 500 与派彩 0 两种,两种在「派彩 > 0」和「派彩 > 下注」下同值,
 * 所以那个错误的判据一直是绿的。区分度只在 **0 < 派彩 < 下注** 这一段里。
 *
 * 数字取自 admin1 的真实注单:Plinko 下注 10.00 派彩 3.00(0.3 倍)。
 */
test('派彩大于 0 但小于下注 = 输,不是赢(生产实撞)', () => {
  assert.equal(settledOutcomeLabel(1_000n, 300n), '已结算 · 输');
  assert.equal(roundStatusLabel('SETTLED', 1_000n, 300n), '已结算 · 输');
  // 边界:恰好 1 倍是平局,不能归进输(玩家本金原样退回)。
  assert.equal(settledOutcomeLabel(1_000n, 1_000n), '已结算 · 平局');
  // 比下注多一分就是赢 —— 三个分支各自被走到。
  assert.equal(settledOutcomeLabel(1_000n, 1_001n), '已结算 · 赢');
});

test('三方注单:状态词由后台的状态键翻出来,每一档一个词', () => {
  // 2026-09-10 T09 随改(D-111,需求变更,不是为了让守卫变绿):原来这条钉的是「按对方拉单表的
  // 结算时间判结没结」那个函数;换源到我方账本后,判定交给后台那组纯函数(见
  // `test/supportProviderRounds.test.ts`),这里只剩「状态键 → 词」这一层。
  // 「待结算」2026-09-08(D-110 ①)起与后台 `STATUS_TAGS.ROUND_PENDING` 逐字相同;
  // **断言引常量不写字面值**:写死的话下次改词又要两处各改一遍。
  assert.equal(providerRoundStatusLabel('ROUND_PENDING'), PROVIDER_PENDING_LABEL);
  assert.equal(PROVIDER_PENDING_LABEL, '待结算');
  assert.equal(providerRoundStatusLabel('ROUND_REFUNDED'), PROVIDER_REFUNDED_LABEL);
  assert.equal(providerRoundStatusLabel('ROUND_WIN'), settledOutcomeLabel(1_000n, 8_000n));
  // D-272(2026-09-15):三方没有和局标记,派彩=投注只说「已结算」,**不**逐字等于自研的
  // `settledOutcomeLabel(1000n,1000n)`(= 「已结算 · 平局」)—— 两者从这里起刻意分道。
  assert.equal(providerRoundStatusLabel('ROUND_DRAW'), PROVIDER_SETTLED_LABEL);
  assert.notEqual(providerRoundStatusLabel('ROUND_DRAW'), settledOutcomeLabel(1_000n, 1_000n));
  assert.equal(providerRoundStatusLabel('ROUND_LOSE'), settledOutcomeLabel(1_000n, 0n));
  // 三方判不出「已作废」;真走到了给兜底词,不许把自研那个词安到三方头上。
  assert.notEqual(providerRoundStatusLabel('ROUND_VOID'), roundStatusLabel('VOID', 0n, 0n));
});

// ── 余额:两个数 ────────────────────────────────────────────────────────────
test('余额:可用与冻结都给,冻结为 0 也要显式给 0.00', () => {
  const b = buildBalance(30_000n, 50_000n, 'USD');
  assert.equal(b.available, '300.00');
  assert.equal(b.frozen, '500.00');
  const zero = buildBalance(30_000n, 0n, 'USD');
  assert.equal(zero.frozen, '0.00', '省略 frozen 与 frozen=0 在 AI 那边是两种语义');
});

// ── 三源合并 ────────────────────────────────────────────────────────────────
test('三源合并:按时间倒序,再截断到 limit', () => {
  const mk = (id: string, iso: string) => ({ id, createdAt: iso });
  const merged = mergeByTimeDesc([
    [mk('a1', '2026-08-09T10:00:00.000Z'), mk('a2', '2026-08-07T10:00:00.000Z')],
    [mk('b1', '2026-08-10T10:00:00.000Z')],
    [mk('c1', '2026-08-08T10:00:00.000Z')],
  ], 3);
  assert.deepEqual(merged.map((r) => r.id), ['b1', 'a1', 'c1'], '三个来源要真的交错排序,不是简单拼接');
  assert.equal(merged.length, 3);
});

test('三源合并:空来源不影响,全空返回空数组', () => {
  assert.deepEqual(mergeByTimeDesc([[], [], []], 5), []);
});

// ── 扩六类的状态口径(2026-08-13)───────────────────────────────────────────
/**
 * 奖金状态**必须与玩家自己看到的那份逐字相同**。
 *
 * 这条不是格式洁癖:玩家一边看着奖金中心写「已转可提现」,一边听 AI 说「已完成」,
 * 他会以为是两笔钱。所以断言直接读玩家端那个文件里的文案 —— 那边改了、这边没跟上就红。
 */
test('奖金状态的四档文案与玩家奖金中心同源', () => {
  // 勘误(2026-09-05,T14):原来这条是**扫 `shared.tsx` 里有没有这几个字**。
  // 那份文案当天被收进纯层 `playerRewardsSpec.rewardStatusText`(玩家页 / 后台 360 抽屉
  // / AI 客服现在三处同源),`shared.tsx` 里就不再有字面量了 —— 守卫当场红在一个
  // **文案其实完全一致**的地方。改成**喂真实状态进去跑一遍**:
  // grep 源码永远证明不了那个符号此刻输出的是什么(纪律 ②ˣ)。
  for (const [code, label] of Object.entries(BONUS_STATUS_LABEL)) {
    assert.equal(
      rewardStatusText({ status: code, progressCents: null, requiredCents: null }), label,
      `奖金状态 ${code} 我方对 AI 说「${label}」,而玩家页上写的是另一个词 —— ` +
      '同一笔钱两个说法,玩家会以为是两件事',
    );
  }
  // 上面那条只证明「纯层输出对得上」;**还要证明玩家页真的念的是它** ——
  // 少了这一条,玩家页改回自己写一份的话,上面照样绿(纪律 ②⁗:纯函数守卫不覆盖接线)。
  const shared = readFileSync(new URL('../src/app/(promo)/vip/shared.tsx', import.meta.url), 'utf8');
  assert.ok(/text: rewardStatusText\(r\)/.test(shared),
    '玩家奖金中心没有念纯层那份状态文案 —— 它又自己写了一份,两边必然漂');
  assert.equal(bonusStatusLabel('ACTIVE'), '打码中');
  assert.equal(bonusStatusLabel('NOT_A_STATUS'), '状态未知');
});

test('返水按天的三档状态:判据是钱,不是某一列', () => {
  assert.equal(rebateStatusLabel(1000n, 0n), '未领取');
  assert.equal(rebateStatusLabel(1000n, 400n), '部分已领取');
  assert.equal(rebateStatusLabel(1000n, 1000n), '已领取');
  // 领了之后当天又计提了新的返水 —— 生产常态,必须落到「部分」而不是「已领取」
  assert.equal(rebateStatusLabel(1500n, 1000n), '部分已领取');
  // 一分没产生的那天:两个数都是 0 → 「已领取」而不是「未领取」(没有欠玩家的钱)
  assert.equal(rebateStatusLabel(0n, 0n), '已领取');
});

test('活动状态只有三档,没有「已结束」', () => {
  assert.equal(campaignStatusLabel('available'), '可参加');
  assert.equal(campaignStatusLabel('running'), '进行中');
  assert.equal(campaignStatusLabel('participated'), '已达参加上限');
  // 已结束的活动根本不进玩家列表(promoPlayer 的产品决定),所以这里也不该有这一档 ——
  // 有的话说明某处把结束的活动也喂进来了。
  assert.ok(!Object.keys(CAMPAIGN_STATUS_LABEL).includes('ended'));
  assert.equal(campaignStatusLabel('ended'), '状态未知');
});

test('签到「今天签了没」只出 `"true"` / `"false"`,不出中文短语', () => {
  // 口径时间线:我方 08-12 提议人话串 → **对方同日回执明确采纳**(至此是双方确认过的口径)
  // → 对方 08-14 反转要布尔串 → 08-15 补上理由:他们那侧已给 `bool` 加了渲染,
  // 模型永远看不到裸 `false`,所以我方当初那条顾虑不再成立;剩下的问题只有
  // **中文短语在英文会话里会原样漏出去**。
  //
  // 勘误(2026-08-15):本条 08-14 那一版的注释写着「人话串是我方提的,对方从未要求过」,
  // **那句是错的** —— 查证时只读了我方发出的那份文档,漏了对方的回执。
  //
  // 入参是 `canClaim`(还能不能领),与字段语义**相反** —— 写反了两个值都合法、
  // 都不报错,而 AI 会用确定的语气把它念反,所以两个方向都钉。
  assert.equal(checkinTodayClaimed(false), 'true', '不能再领 = 今天已经签过了');
  assert.equal(checkinTodayClaimed(true), 'false', '还能领 = 今天还没签');
  for (const v of [checkinTodayClaimed(true), checkinTodayClaimed(false)]) {
    assert.ok(['true', 'false'].includes(v),
      `出了 "${v}" —— 对方按会话语言渲染这一格,中文短语会原样漏给英文玩家`);
  }
});

// ── 白名单:响应键集合恰好等于协议规定 ──────────────────────────────────────
test('白名单:十类响应的键集合被钉死(多一个键就红)', () => {
  // 这条防的是「哪天顺手往响应里加了个 email」。断言的是**恰好相等**,不是包含。
  assert.deepEqual([...SUPPORT_DATA_KEYS.balance], ['currency', 'available', 'frozen']);
  assert.deepEqual([...SUPPORT_DATA_KEYS.deposit], ['id', 'amount', 'currency', 'status', 'channel', 'createdAt']);
  assert.deepEqual([...SUPPORT_DATA_KEYS.withdrawal], ['id', 'amount', 'currency', 'status', 'reason', 'createdAt']);
  // 2026-09-11 追加 `roundNo`(注单号)—— **需求变更**,依据 PRD `2026-09-08-round-number-and-status` §3.5;
  // 对方允许在预置类型上追加字段(ai-support ADR-48 §二 字段级合并),但必须在 ping 里声明,
  // 那两条由 `test/supportRoundNo.test.ts`「协议」三条钉住。本条仍是「恰好相等」:多出别的键照样红。
  assert.deepEqual([...SUPPORT_DATA_KEYS.order],
    ['id', 'product', 'amount', 'currency', 'status', 'createdAt', 'settledAt', 'payout', 'roundNo']);
  // 扩六类。**逐条钉,不合成一句**(纪律 ②⁷):合起来写的话,某一类多带一个字段照样绿。
  assert.deepEqual([...SUPPORT_DATA_KEYS.bonus],
    ['id', 'amount', 'currency', 'status', 'wagerRequired', 'wagerDone', 'expireAt', 'createdAt']);
  assert.deepEqual([...SUPPORT_DATA_KEYS.rebate], ['period', 'amount', 'currency', 'status']);
  assert.deepEqual([...SUPPORT_DATA_KEYS.referral], ['level', 'inviteeCount', 'commission', 'currency', 'period']);
  assert.deepEqual([...SUPPORT_DATA_KEYS.vip], ['level', 'xp', 'xpToNext']);
  assert.deepEqual([...SUPPORT_DATA_KEYS.checkin], ['todayClaimed', 'streakDays', 'nextReward']);
  assert.deepEqual([...SUPPORT_DATA_KEYS.campaign], ['name', 'progress', 'target', 'rewardStatus']);
  assert.equal(Object.keys(SUPPORT_DATA_KEYS).length, 10);

  // 被禁字段一个都不许出现在任何一类里(ADR-30 红线 + ADR-38 例外的边界)。
  const banned = ['email', 'phone', 'telegram', 'address', 'toAddress', 'txHash', 'password', 'ip', 'deviceId'];
  for (const [kind, keys] of Object.entries(SUPPORT_DATA_KEYS)) {
    for (const b of banned) {
      assert.ok(!(keys as readonly string[]).some((k) => k.toLowerCase().includes(b.toLowerCase())),
        `${kind} 的白名单里出现了被禁字段 ${b}`);
    }
  }
});

test('形状层是纯层:不 import prisma、不读时钟', () => {
  const src = readFileSync(new URL('../src/lib/supportDataShape.ts', import.meta.url), 'utf8');
  assert.ok(src.includes('usdAmount'), '扫到的不是目标文件');
  assert.ok(!/from '\.\/prisma'|from '@\/lib\/prisma'/.test(src), '纯层不许 import prisma');
  assert.ok(!/Date\.now\(\)|new Date\(\)/.test(src), '纯层不许读时钟 —— 时间要由调用方传进来才测得住');
});

// ── `period` 是机器口径(2026-08-15 对方把它提升成独立字段类型)────────────────
// 对方按会话语言渲染这一格(`all` → 中文「累计」/ 英文「All time」),
// **认不出来的写法会被原样显示给玩家** —— 与签到那格是同一个缺陷类:
// 我方的内部措辞漏进玩家看到的句子里。

test('返佣的 `period` 是 `"all"`,不是中文「累计」', () => {
  assert.equal(REFERRAL_PERIOD, 'all');
  assert.ok(isSupportPeriod(REFERRAL_PERIOD), '不在对方认得的四种写法里 = 会被原样显示');
  assert.ok(!/[一-龥]/.test(REFERRAL_PERIOD),
    '带中文的话,英文会话的玩家会看到一句中文 —— 这正是这一轮在修的东西');
});

test('`period` 只认对方那四种写法,自由文本一律不认', () => {
  for (const ok of ['all', '2026-W33', '2026-08-14', '2026-08']) {
    assert.ok(isSupportPeriod(ok), `${ok} 是对方明确列出的写法`);
  }
  for (const bad of ['累计', 'lifetime', '本周', '2026年8月', '2026-8', '2026-W3', 'ALL', '']) {
    assert.ok(!isSupportPeriod(bad), `"${bad}" 不该被当成合法 period —— 它会原样显示给玩家`);
  }
});

test('返水的 `period` 用自然日键,同样落在对方认得的写法里', () => {
  // 返水那一格填的是 `RebateSettlement.dateKey`(租户时区自然日)。
  // 这条钉的是**两个 period 落点用的是同一套判据** —— 各写一遍必然漂。
  assert.ok(isSupportPeriod('2026-08-14'));
  assert.ok(!isSupportPeriod('2026-08-14 00:00'), '带时间的话对方认不出来,会原样显示');
});
