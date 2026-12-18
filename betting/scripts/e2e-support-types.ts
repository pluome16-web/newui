// AI 客服业务数据接口 · **扩六类**(奖金 / 返水 / 返佣 / VIP / 签到 / 活动)的服务层 E2E。
// betting_test 专用。
//
// ── 为什么这条非有不可 ──────────────────────────────────────────────────────
// 这六类的守卫**只能是源码守卫**:服务层引用链上有 `server-only`,单测文件 import 它会
// 整个中止(纪律 ②ᶜ)。而源码守卫分不出「字符串还在、语义变了」(纪律 ②ˣ)——
// `case 'rebates':` 在不在,与那条分支返回的数**对不对**,是两件事。
//
// 所以行为那一半全压在这里。六件事必须拿真数据跑:
//   ① **红线一**:玩家 A 报出玩家 B 的奖金单号 → 必须查不到(泄露的是金额与打码进度);
//   ② **返水按天聚合**:同一天两个分组的行必须合成一行,而不是两行;
//   ③ **返水的日键按租户时区**:UTC+8 租户在 UTC 的 23:00 产生的返水,归的是**第二天**——
//      拿 `createdAt` 当天筛的实现在这里会错开一天,且不报错;
//   ④ **返佣一级的下线人数 = 玩家推广页那个数**:两处对不上比没有这个数更糟;
//   ⑤ **fail-closed 闸**:给返水发一个 `status`(我方没声明的维度)→ 必须回空,
//      **绝不能原样回全部** —— 那正是对方红线二原文那个最坏形态;
//   ⑥ **VIP/签到是单对象**,且租户没开 VIP 时给空对象而不是 `level: 0`。
import { prisma } from '../src/lib/prisma';
import { runSupportDataQuery, type SupportListBody } from '../src/lib/supportDataApi';
import {
  BONUS_STATUS_LABEL, SUPPORT_DATA_KEYS, buildCapabilities,
  type SupportBonusRow, type SupportRebateRow, type SupportReferralRow,
  type SupportVip, type SupportCheckin, type SupportCampaignRow,
} from '../src/lib/supportDataShape';
import type { Tenant } from '@prisma/client';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

const TAG = 'e2e-suptyp';
const ORIGIN = 'https://play.e2e.local';

/**
 * 时间锚钉死在过去的固定一天,不从 `Date.now()` 派生 —— 夹具里凡是有
 * 「同日 / 相差 N 小时」这类互相约束的日期,随日历漂就会在月末那几天必红。
 */
const BASE = Date.parse('2026-03-05T00:00:00.000Z');
const H = 3_600_000;
const at = (h: number) => new Date(BASE + h * H);

/** 租户时区固定 UTC+8 —— ③ 那条日界断言依赖它,不能用默认值。 */
const TZ_MIN = 480;

async function q<T>(tenant: Tenant, type: string, userId: string, limit = 10, filters?: Record<string, unknown>): Promise<T> {
  const r = await runSupportDataQuery(
    tenant, { v: 1, type, userId, limit, ...(filters ? { filters } : {}) } as never, ORIGIN,
  );
  if (!r.ok) throw new Error(`查询被拒:${r.denial}`);
  return r.body as T;
}

/** 响应里的键必须**恰好等于**协议白名单(允许缺可选键,绝不允许多键)。 */
function keysWithin(row: object, allowed: readonly string[]): string[] {
  return Object.keys(row).filter((k) => !allowed.includes(k));
}

async function main() {
  const T = Date.now();
  const made: string[] = [];

  const tenant = await prisma.tenant.create({
    data: {
      slug: `${TAG}-${T}`, name: 'SupTyp', status: 'ACTIVE',
      config: {
        timezoneOffsetMin: TZ_MIN,
        // 两层返佣。2026-09-17 起层数读新规则的 `referralRateLevels`(旧 `referralLevels` 只剩「以前配过」
        // 这一个意思,老租户按 3 层答),所以夹具配新键。
        loyalty: { referralRateLevels: 2, referralRateByCategory: { inhouse: [500, 200] } },
        vip: { enabled: true, tiers: [
          { level: 0, name: '新手', xpThresholdCents: 0 },
          { level: 1, name: '青铜', xpThresholdCents: 100_000n.toString() },
        ] },
        checkin: { schedule: [100, 200, 300, 400, 500, 600, 700] },
      },
    },
  });
  made.push(tenant.id);

  try {
    const mk = (n: string, referredById?: string) => prisma.user.create({
      data: {
        tenantId: tenant.id, username: `${TAG}-${n}-${T}`, displayName: n,
        passwordHash: 'x', role: 'PLAYER', status: 'ACTIVE',
        ...(referredById ? { referredById } : {}),
      },
    });
    const alice = await mk('alice');
    const bob = await mk('bob');
    // 推广树:alice → (d1, d2) → (g1)。一级 2 人、二级 1 人。
    const d1 = await mk('d1', alice.id);
    const d2 = await mk('d2', alice.id);
    await mk('g1', d1.id);

    // ══ ① 奖金 ═════════════════════════════════════════════════════════════
    const grant = (u: string, status: 'ACTIVE' | 'COMPLETED', h: number) => prisma.bonusGrant.create({
      data: {
        tenantId: tenant.id, userId: u, currency: 'USD',
        amountCents: 5_000n, wageringRequiredCents: 50_000n, wageringProgressCents: 12_345n,
        status, expiresAt: at(h + 240), createdAt: at(h),
      },
    });
    const aliceBonus = await grant(alice.id, 'ACTIVE', 10);
    await grant(alice.id, 'COMPLETED', 12);
    const bobBonus = await grant(bob.id, 'ACTIVE', 14);

    const bon = await q<SupportListBody<SupportBonusRow>>(tenant, 'bonuses', alice.id);
    check('奖金:只拿到自己的两笔', bon.rows.length === 2, `实拿 ${bon.rows.length}`);
    check('奖金:金额与打码两个数都给了(玩家问的是「还差多少」)',
      bon.rows[0].amount === '50.00' && bon.rows[0].wagerRequired === '500.00' && bon.rows[0].wagerDone === '123.45',
      JSON.stringify(bon.rows[0]));
    check('奖金:响应键不超出协议白名单', keysWithin(bon.rows[0], SUPPORT_DATA_KEYS.bonus).length === 0,
      keysWithin(bon.rows[0], SUPPORT_DATA_KEYS.bonus).join(','));

    // **红线一**:玩家 A 报出玩家 B 的单号 —— 泄露的是金额与打码进度。
    const stolen = await q<SupportListBody<SupportBonusRow>>(tenant, 'bonuses', alice.id, 10, { id: bobBonus.id });
    check('奖金红线一:拿别人的单号查 → 空', stolen.rows.length === 0, `实拿 ${stolen.rows.length}`);
    const own = await q<SupportListBody<SupportBonusRow>>(tenant, 'bonuses', alice.id, 10, { id: aliceBonus.id });
    check('奖金:自己的单号查得到(前置断言 —— 否则上一条恒真)', own.rows.length === 1);

    // 状态筛选真的下推 SQL(不是取回来再滤)
    const done = await q<SupportListBody<SupportBonusRow>>(
      tenant, 'bonuses', alice.id, 10, { status: BONUS_STATUS_LABEL.COMPLETED });
    check('奖金:按「已转可提现」筛只剩一笔', done.rows.length === 1 && done.rows[0].status === BONUS_STATUS_LABEL.COMPLETED,
      `实拿 ${done.rows.length}`);

    // ══ ② ③ 返水:按天聚合 + 日键按租户时区 ═════════════════════════════════
    // 同一天两个分组 → 必须合成一行;UTC 23:00 那笔在 UTC+8 属于**第二天**。
    const reb = (dateKey: string, groupKey: string, rebate: bigint, claimed: bigint) =>
      prisma.rebateSettlement.create({
        data: {
          tenantId: tenant.id, userId: alice.id, dateKey, groupKey, groupName: groupKey,
          mode: 'daily', turnoverCents: rebate * 100n, rebateCents: rebate, claimedCents: claimed,
        },
      });
    await reb('2026-03-05', 'dy:slots', 1_000n, 0n);
    await reb('2026-03-05', 'dy:live', 500n, 500n);   // 同一天第二个分组
    await reb('2026-03-04', 'dy:slots', 800n, 800n);

    const rb = await q<SupportListBody<SupportRebateRow>>(tenant, 'rebates', alice.id);
    check('返水:两天各一行(同一天的两个分组已合并)', rb.rows.length === 2, `实拿 ${rb.rows.length}`);
    check('返水:03-05 合计 $15.00 而不是分成两行', rb.rows[0].period === '2026-03-05' && rb.rows[0].amount === '15.00',
      JSON.stringify(rb.rows[0]));
    check('返水:领了一部分 → 「部分已领取」', rb.rows[0].status === '部分已领取', rb.rows[0].status);
    check('返水:全领了 → 「已领取」', rb.rows[1].status === '已领取', rb.rows[1].status);
    check('返水:响应键不超出白名单', keysWithin(rb.rows[0], SUPPORT_DATA_KEYS.rebate).length === 0);

    // **③ 日界 —— 时刻必须挑一个 UTC 与 UTC+8 分属两天的**。
    // 写第一版时这里用的是 `T00:00:00Z`,而它在两种时区下都是 03-05,
    // **折不折算结果一样**,那条断言等于没验(纪律 ②⁶:走到了那一行,但初始状态下同值)。
    // `2026-03-04T20:00:00Z` 在 UTC 是 03-04、在 UTC+8 是 03-05 的凌晨 4 点:
    //   · 按租户时区折(正确)→ 起始日键 2026-03-05 → 只剩 1 行;
    //   · 按 UTC 折(错误)  → 起始日键 2026-03-04 → 2 行,而且不报错。
    const win = await q<SupportListBody<SupportRebateRow>>(
      tenant, 'rebates', alice.id, 10, { dateFrom: '2026-03-04T20:00:00.000Z' });
    check('返水:日期起点按租户时区折成日键,03-04 被排除', win.rows.length === 1 && win.rows[0].period === '2026-03-05',
      win.rows.map((r) => r.period).join(','));

    // **⑤ fail-closed**:`status` 是我方**没给返水声明**的维度。
    // 回空是对的;回两行 = 把没筛过的结果当成筛选结果(红线二那个最坏形态)。
    const bad = await q<SupportListBody<SupportRebateRow>>(
      tenant, 'rebates', alice.id, 10, { status: '已领取' });
    check('返水:发来未声明的 status → 回空,绝不原样回全部', bad.rows.length === 0 && bad.hasMore === false,
      `实拿 ${bad.rows.length}`);

    // ══ ④ 返佣 ═════════════════════════════════════════════════════════════
    await prisma.referralEarning.create({
      data: { tenantId: tenant.id, referrerId: alice.id, refereeId: d1.id, level: 1, currency: 'USD', amount: 300n, basisBps: 500 },
    });
    await prisma.referralEarning.create({
      data: { tenantId: tenant.id, referrerId: alice.id, refereeId: d1.id, level: 1, currency: 'USD', amount: 200n, basisBps: 500 },
    });
    // 新规则按天结算的一行(PRD 2026-09-17 §8A:佣金 = 旧逐局 + 新按天,与玩家推广页「累计返佣」同口径)。
    await prisma.referralDailyEarning.create({
      data: {
        tenantId: tenant.id, referrerId: alice.id, refereeId: d1.id, dateKey: '2026-09-16', level: 1, currency: 'USD',
        venueKey: 'rt:e2e', venueName: 'E2E 场馆', categoryKey: 'inhouse',
        turnoverCents: 200_000n, ratePerWanCents: 50_000, baseCents: 100n, amountCents: 100n,
      },
    });
    const ref = await q<SupportListBody<SupportReferralRow>>(tenant, 'referrals', alice.id);
    check('返佣:配了两层就出两行', ref.rows.length === 2, `实拿 ${ref.rows.length}`);
    check('返佣:一级佣金累计 $6.00(旧逐局两笔 $5.00 + 新按天一笔 $1.00)', ref.rows[0].commission === '6.00', ref.rows[0].commission);

    // **一级人数必须与玩家推广页那个数逐字相同** —— 页面数的是 referredById 的全部直属下线,
    // 含还没产生佣金的 d2。按「产生过佣金的人数」实现的话这里会是 1,而页面显示 2。
    const pageCount = await prisma.user.count({ where: { tenantId: tenant.id, referredById: alice.id } });
    check('返佣:一级下线人数 = 玩家推广页的「已邀请」', ref.rows[0].inviteeCount === pageCount,
      `AI 说 ${ref.rows[0].inviteeCount},页面说 ${pageCount}`);
    check('返佣:二级按树数出 1 人', ref.rows[1].level === 2 && ref.rows[1].inviteeCount === 1,
      `level=${ref.rows[1].level} count=${ref.rows[1].inviteeCount}`);
    check('返佣:没有佣金的层照样出行(佣金 0),不是整行不给', ref.rows[1].commission === '0.00', ref.rows[1].commission);
    // 勘误:原断言写「恒为『累计』」—— 那是 08-14 前的旧口径,08-15 已改机器值 `all`(见 REFERRAL_PERIOD)。
    check('返佣:period 恒为机器口径 all', ref.rows.every((r) => r.period === 'all'), ref.rows.map((r) => r.period).join(','));
    check('返佣:响应键不超出白名单', keysWithin(ref.rows[0], SUPPORT_DATA_KEYS.referral).length === 0);

    // ══ ⑥ VIP / 签到:单对象 ════════════════════════════════════════════════
    await prisma.user.update({ where: { id: alice.id }, data: { vipLevel: 0, vipXp: 30_000n } });
    const vip = await q<SupportVip>(tenant, 'vip', alice.id);
    check('VIP:等级与经验都给了', vip.level === 0 && vip.xp === 300, JSON.stringify(vip));
    check('VIP:经验单位是「加权打码美元」,与玩家 VIP 页同源(分÷100)', vip.xp === 300, String(vip.xp));
    check('VIP:距下一级 700(1000 − 300)', vip.xpToNext === 700, String(vip.xpToNext));
    check('VIP:是单对象,没有 rows', !('rows' in (vip as object)));
    check('VIP:响应键不超出白名单', keysWithin(vip, SUPPORT_DATA_KEYS.vip).length === 0);

    const ck = await q<SupportCheckin>(tenant, 'checkin', alice.id);
    // 勘误:原断言写「人话字符串『今日未签到』」—— 08-15 口径反转为只出 "true"/"false"(见 checkinTodayClaimed)。
    check('签到:今日状态只出 "true"/"false" 字符串', ck.todayClaimed === 'false', ck.todayClaimed);
    check('签到:下次奖励给的是第 1 天的 $1.00', ck.nextReward === '1.00', ck.nextReward);
    check('签到:响应键不超出白名单', keysWithin(ck, SUPPORT_DATA_KEYS.checkin).length === 0);

    // ══ ⑦ 活动 ═════════════════════════════════════════════════════════════
    // 复用玩家活动页的读侧解析器 —— 这里只验「同一批 + 形状对」,活动本身的
    // 可见性/时间窗/限领三道过滤由营销那批 E2E 守着,不在这里重复。
    const camp = await q<SupportListBody<SupportCampaignRow>>(tenant, 'campaigns', alice.id);
    check('活动:新租户没有活动 → 空列表而不是报错', Array.isArray(camp.rows) && camp.rows.length === 0);
    check('活动:空列表时不给 nextCursor', camp.hasMore === false && camp.nextCursor === undefined);

    // ══ ⑧ 能力声明:六类真的出现在 ping 里 ═══════════════════════════════════
    const ping = await runSupportDataQuery(tenant, { v: 1, type: 'ping' } as never, ORIGIN);
    const caps = ping.ok ? (ping.body as { capabilities?: ReturnType<typeof buildCapabilities> }).capabilities : undefined;
    check('ping:带出逐类型声明', !!caps?.types && caps.types.length === 7, String(caps?.types?.length));
    check('ping:返水只声明 dateRange(它筛不了 status)',
      caps?.types.find((t) => t.key === 'rebates')?.filters.join(',') === 'dateRange',
      caps?.types.find((t) => t.key === 'rebates')?.filters.join(','));
    check('ping:返佣/活动一维都不声明',
      caps?.types.find((t) => t.key === 'referrals')?.filters.length === 0 &&
      caps?.types.find((t) => t.key === 'campaigns')?.filters.length === 0);
    check('ping:奖金给了状态枚举', (caps?.statusValues.bonuses?.length ?? 0) === 4,
      String(caps?.statusValues.bonuses?.length));

    // ══ ⑨ 租户没开 VIP:空对象,不是 level 0 ═════════════════════════════════
    const noVip = await prisma.tenant.create({
      data: { slug: `${TAG}-novip-${T}`, name: 'NoVip', status: 'ACTIVE', config: { vip: { enabled: false } } },
    });
    made.push(noVip.id);
    const nu = await prisma.user.create({
      data: { tenantId: noVip.id, username: `${TAG}-nv-${T}`, displayName: 'nv', passwordHash: 'x', role: 'PLAYER', status: 'ACTIVE' },
    });
    const emptyVip = await q<SupportVip>(noVip, 'vip', nu.id);
    check('VIP:租户没开 VIP → 空对象(给 level 0 等于凭空造出一条规则)',
      Object.keys(emptyVip).length === 0, JSON.stringify(emptyVip));

    // ══ ⑩ 跨租户:换个租户查同一个 userId 必须查无此人 ═══════════════════════
    for (const type of ['bonuses', 'rebates', 'referrals', 'campaigns', 'vip', 'checkin']) {
      const cross = await runSupportDataQuery(noVip, { v: 1, type, userId: alice.id, limit: 5 } as never, ORIGIN);
      check(`跨租户 ${type} → 查无此人`, !cross.ok && cross.denial === 'user_not_found',
        cross.ok ? '居然返回了数据' : cross.denial);
    }
  } finally {
    for (const id of made) await prisma.tenant.delete({ where: { id } }).catch(() => {});
    await prisma.$disconnect();
  }
}

main().then(() => process.exit(failed)).catch((e) => { console.error(e); process.exit(1); });
