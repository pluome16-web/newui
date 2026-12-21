import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/prisma';
import { adminScope } from '@/lib/adminScope';
import { adminTenantConfigView, TenantNotFoundError } from '@/lib/adminTenantConfig';
import { writeAudit } from '@/lib/audit';
import { diffTenantConfig, summarizeChanges, auditActionFor } from '@/lib/configAudit';
import { weakenedControls } from '@/lib/controlWeakening';
import { SPLIT_MIN_COUNT_FLOOR, SPLIT_MIN_COUNT_CEIL, SPLIT_WINDOW_HOURS_FLOOR, SPLIT_WINDOW_HOURS_CEIL } from '@/lib/splitWithdrawalSpec';
import {
  ControlRelaxError, relaxSummaryText, soloExitNotice, splitWeakenedSave, type RelaxItem,
} from '@/lib/controlRelaxSpec';
import { submitRelaxOrThrow } from '@/lib/relaxGate';
import { countApproversByAction, type SubmitResult } from '@/lib/approvals';
import { approverCountOf, needsApproval, parseApprovalConfig } from '@/lib/approvalSpec';
import { applyTenantConfigEffects } from '@/lib/tenantConfigEffects';
import { sendToTenantOperators } from '@/lib/notifications';
import { writePendingApprovalAudit, writeRejectionAudit } from '@/lib/audit';
import { ACCOUNT_CURRENCY } from '@/lib/money';
// 应用与判宽(只许收紧,T02 / 盘点 #6)在 `prepareTenantProviderLimits` 里,**不在这里手写合并** ——
// 手写一份的形态是页面判了宽、接口没判,或者反过来。
import { prepareTenantProviderLimits } from '@/lib/providerLimits';
import { tenantLimitsZod } from '@/lib/tenantLimitsZod';
import { REBATE_BLOCK_KEYS, realtimeVenuesBlockingTiered, type RebateBlock } from '@/lib/rebateVenueSpec';
import { listVenues } from '@/lib/venues';
import { venueMarginFacts } from '@/lib/venueMarginFacts';
import { sanitizeVenueMargins } from '@/lib/venueMarginSpec';
import { REFERRAL_RATE_KEYS, rateSaveError, anyRate, referralRateConfigFrom, dropUnknownRateKeys } from '@/lib/referralDailySpec';
import { loadCategoryMaps } from '@/lib/gameCategories';
import { DomainError } from '@/lib/domainError';
import { updateTenantConfig } from '@/lib/tenant';
import { configWithoutCustody, platformDefaultMinDepositUsd } from '@/lib/custody';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { bumpTenantCache } from '@/lib/tenantCache';

export async function GET() {
  try {
    const { operator: admin } = await adminScope('settings.manage', { tenantOnly: true });
    // 读侧在 `@/lib/adminTenantConfig`(2026-08-27 搬出去,七个配置表单页要服务端直出首屏)。
    return jsonOk(await adminTenantConfigView(admin.tenantId ?? ''));
  } catch (e) {
    if (e instanceof TenantNotFoundError) return jsonError(e.message, 404);
    return handleError(e);
  }
}

// A single reward-type wagering config (打码倍数 + 过期天数)。
const rewardWagerSchema = z.object({
  wagerX: z.number().int().min(0).max(100),
  expiryDays: z.number().int().min(1).max(3650),
});
const schema = z.object({
  // **租户不许改自己的「名称」**(2026-08-27 用户拍板定归属)。
  // `name` 是**平台给这个租户的内部标签** —— 它只出现在后台页头、平台租户列表、
  // 审批通知、游戏方结算分摊表里,**玩家永远看不到**(玩家看的是 `config.brandName`)。
  // 租户改得动它,平台的列表与结算口径就跟着变,而平台不知道谁改的。
  // 界面已改成只读;这里一并拦住,否则「只读」只是画上去的。
  name: z
    .string()
    .optional()
    // ⚠️ **判据必须是「有值才拒」**(`v === undefined` 放行),不能写成 `() => false`:
    // zod 对 `.optional()` 字段**缺席时也会跑 refine**,写死 false 会把「根本没传这个字段」
    // 的正常保存一并拒掉 —— 2026-08-27 实机撞到:两边的保存当场全废,而单测全绿
    // (守卫只检查了提示语在不在)。
    .refine((v) => v === undefined, { message: '租户名称由平台维护,如需更改请联系平台' }),
  // **只认 USD**(2026-08-27 用户拍板)。`tenant.defaultCurrency` 不驱动任何东西 ——
  // 账本一律 `ACCOUNT_CURRENCY = 'USD'`,放行别的值只会在库里留一个与事实不符的字符串。
  // 界面已不再提交这个字段;留着校验是为了挡住直接打接口的写入。
  defaultCurrency: z
    .literal(ACCOUNT_CURRENCY, { errorMap: () => ({ message: '结算币种目前只支持 USD(USDT/USDC 按 1:1 折算入账)' }) })
    .optional(),
  brandName: z.string().max(40).optional(),
  // 【已退役】「主题色」(`primaryColor`,2026-08-31)与「玩家端配色」(`fggScheme`,2026-09-19 PO 拍板,
  // PRD 2026-09-19-player-skin-switcher):玩家端配色从此只认前台换肤面板,两个键都不再收。
  // zod 默认把未声明的键**静默剥掉**,旧客户端再传也只是被丢弃,不会落库;库里已存的旧值无人读取。
  // 【已退役 2026-08-10】`supportContact` 随 AI 客服接入一起删除;客服配置走 /api/admin/support。
  // 实时投注流「大奖」倍率阈值(服务端筛选 /api/feed?big=1 用;默认 50)
  bigWinMultiplier: z.number().int().min(2).max(1_000_000).optional(),
  // **结算时区不在这张表里**(2026-08-14 用户拍板):它只在建租户那一刻写一次,此后
  // 任何人都不能改。zod 默认会把未声明的键**静默剥掉**,所以即使有人照旧提交
  // `timezone`,也只是被丢弃 —— 不会落库。别把它加回来。
  depositMinUsd: z.number().min(0).max(100_000).nullable().optional(),
  // ── 资金限额页那五个键(人工入账上限 / 差错复核门槛 / gameLimits / adjustLimits / providerLimits)──
  // 声明搬到纯模块 `@/lib/tenantLimitsZod`(T39):范围只在那里判一次、每条越界原因点名是哪一格,
  // 单测直接 import 它(路由文件不许有 HTTP 方法以外的具名导出)。**按键引用,别在这里另写一份。**
  // 人工入账上限:留空(null,删掉该键)= 默认 $1,000;0 = 不限;正数 = 该值。
  depositManualCreditMaxUsd: tenantLimitsZod.depositManualCreditMaxUsd,
  // 差错复核门槛(T30):**`> 0`**,没有「0 = 不限」这一档;留空 = 默认 $100。
  reconReviewThresholdUsd: tenantLimitsZod.reconReviewThresholdUsd,
  // Loyalty config
  // 全民推广按有效投注计佣(PRD 2026-09-17-referral-turnover-commission §3.1)。
  // 旧的多级比例 / 单级比例 / 要求下线已充值三个键已退役 —— zod 不再声明,请求里带了也会被剥掉。
  // **起算时刻 `referralTurnoverSince` 故意不在这里**:只由服务端在首次合格保存时写入。
  // 比例存储单位:每 $10,000 有效投注返多少分(0.50% 存 5000;页面填百分比,换算在 `referralDailySpec`);长度、合计、级数一致性在保存时锁内判(`rateSaveError`)。
  referralRateLevels: z.number().int().min(1).max(3).optional(),
  referralRateByCategory: z.record(z.string().min(1).max(64), z.array(z.number()).max(3)).optional(),
  referralRateByVenue: z.record(z.string().min(1).max(64), z.array(z.number()).max(3)).optional(),
  referralMinDepositCents: z.number().int().min(0).max(1_000_000_000_00).optional(),
  referralMinTurnoverCents: z.number().int().min(0).max(1_000_000_000_00).optional(),
  referralMinClaimCents: z.number().int().min(0).max(100_000_000).optional(),
  // 返佣总开关 + 单人封顶(2026-08-07 用户定:租户管理员可在后台关掉返佣)。
  // 封顶单位是 USD 分,0 = 不限;按币种各算各的(见 referralConfig 注释)。
  referralEnabled: z.boolean().optional(),
  // 里程碑锁定奖金的有效期(天)。下限 1:0 会让奖金在发出的同一刻过期,
  // 表现是「发了但玩家永远看不到」—— 静默且极难排查。
  referralMilestoneExpiryDays: z.number().int().min(1).max(365).optional(),
  referralLifetimeCapCents: z.number().int().min(0).max(1_000_000_000_00).optional(),
  referralDailyCapCents: z.number().int().min(0).max(1_000_000_000_00).optional(),
  // 里程碑奖金的打码倍数。此前**有人读、无入口写**(反向的假配置面):`referrals.ts` 按它
  // 决定发锁定奖金还是现金,而后台页自己写着「本页暂无编辑入口」,改只能手动改库。
  // 上限 100 与「打码范围」等其它倍数口径一致;0 = 直接发现金(旧行为)。
  referralMilestoneWagering: z.number().int().min(0).max(100).optional(),
  referralMilestones: z
    .array(z.object({ invites: z.number().int().min(1).max(100_000), rewardCents: z.number().int().min(1).max(100_000_000) }))
    .max(20)
    .optional(),
  // 签到 7 天周期(每天 USD 金额,>=0)
  checkinSchedule: z.array(z.number().min(0).max(1_000_000)).length(7).optional(),
  // 每日签到总开关(T13,2026-09-05)。**未配 = 开**(`checkinConfig.checkinEnabled`),
  // 存量租户零回填。⚠️ 这一行不能省:`z.object()` **默认剥掉未声明的键**、不报错不警告,
  // 少了它的形态是运营在后台把签到关掉、界面显示已关,而玩家照常领钱(2026-08-06
  // 提现白名单与新地址冷静期两道闸就是这么静默失效的)。
  checkinEnabled: z.boolean().optional(),
  // 营销小游戏开关(PRD `2026-09-19-minigames-wheel-chohan` §3.3):每款一个布尔,**未配 = 关**
  // (`minigameConfig.minigameEnabled`)。键清单写死两款 —— `.strict()` 让一个拼错的游戏码当场 400,
  // 而不是被 zod 默认剥掉、运营以为开了而玩家那边还是关的。
  minigames: z.object({ luckywheel: z.boolean().optional(), chohan: z.boolean().optional() }).strict().optional(),
  // 新版玩家前端 /v2 的租户开关(PRD `2026-12-19-new-ui-v2-integration` §3.4):未配 = 关(`playerUiV2Config.playerUiV2Enabled`)。
  // 这一行不能省:zod 默认剥掉未声明的键,少了它运营在后台点开、界面显示已开,而 /v2 照旧 404。
  playerUiV2: z.boolean().optional(),
  // 风控规则(每场景:开关 + 阈值;处置办法由场景固定 — 投注类通知运营、提现类转人工审核)
  risk: z
    .object({
      largeBet: z.object({ enabled: z.boolean(), thresholdUsd: z.number().min(0).max(10_000_000) }).optional(),
      betVelocity: z.object({ enabled: z.boolean(), perMin: z.number().int().min(1).max(100_000) }).optional(),
      largeWithdrawal: z.object({ enabled: z.boolean(), thresholdUsd: z.number().min(0).max(10_000_000) }).optional(),
      rapidWithdrawal: z.object({ enabled: z.boolean() }).optional(),
      multiAccount: z.object({ enabled: z.boolean(), minAccounts: z.number().int().min(2).max(1000), windowDays: z.number().int().min(1).max(365), matchUa: z.boolean() }).optional(),
      largeDeposit: z.object({ enabled: z.boolean(), thresholdUsd: z.number().min(0).max(10_000_000) }).optional(),
      depositVelocity: z.object({ enabled: z.boolean(), perDay: z.number().int().min(1).max(10_000) }).optional(),
      chargeback: z.object({ enabled: z.boolean(), maxCount: z.number().int().min(1).max(1000) }).optional(),
      // ↓ 这两个键 2026-09-12 补。**它们从仓库基线(2026-07-09)起就不在这里,而 zod
      // 默认剥掉未声明的键** —— 表单照常提交、接口照常返回成功、值被静默丢弃。
      // 表现是运营关掉「过账套现」或「大额中奖」、界面显示已关,而两道闸一直按默认值
      // (开 · 30% / 72 小时 · $1,000)在跑,零报错。与 2026-08-06 的提现白名单同一形态。
      // 范围与 `risk.ts` 的规范化口径一致:比例 clamp 0..100 取整、窗口 ≥1 小时取整、
      // 阈值 ≥0 —— 口径两边不一致的话,zod 放行的值会被读侧悄悄改成别的数。
      passThrough: z.object({ enabled: z.boolean(), minWagerRatioPct: z.number().int().min(0).max(100), windowHours: z.number().int().min(1).max(8760) }).optional(),
      // 拆单检测(2026-09-20,T52):整组声明 —— 少一个键就是运营在风控规则页改了而被静默丢弃。
      // 上下限取自纯层 `splitWithdrawalSpec` 的同一组常量(读侧夹值 `resolveRiskRules` 用的也是它们):
      // zod 放行的值被读侧悄悄改成别的数,就是页面上填一个数、闸按另一个数在跑。
      splitWithdrawal: z.object({ enabled: z.boolean(), minCount: z.number().int().min(SPLIT_MIN_COUNT_FLOOR).max(SPLIT_MIN_COUNT_CEIL), windowHours: z.number().int().min(SPLIT_WINDOW_HOURS_FLOOR).max(SPLIT_WINDOW_HOURS_CEIL) }).optional(),
      bigWin: z.object({ enabled: z.boolean(), thresholdUsd: z.number().min(0).max(10_000_000) }).optional(),
      scoring: z.object({ highThreshold: z.number().int().min(1).max(100), forceReviewHighRisk: z.boolean() }).optional(),
    })
    .optional(),
  // 提现规则(最小/最大/手续费/每日额度/每日笔数,单位 USD;0=不限)
  withdrawal: z
    .object({
      autoApprove: z.boolean(),
      requirePaymentPassword: z.boolean(),
      minUsd: z.number().min(0).max(10_000_000),
      maxUsd: z.number().min(0).max(10_000_000),
      feePercent: z.number().min(0).max(100),
      feeFixedUsd: z.number().min(0).max(1_000_000),
      dailyMaxUsd: z.number().min(0).max(100_000_000),
      dailyMaxCount: z.number().int().min(0).max(10_000),
      cryptoAutoApproveMaxUsd: z.number().min(0).max(10_000_000),
      // ↓ 这三个键 2026-08-06 补。**它们此前不在这里,而 zod 默认剥掉未声明的键** ——
      // 表单照常提交、接口照常返回成功、值被静默丢弃。表现是运营打开「提现白名单」
      // 和「新地址冷静期」,界面显示开着,而两道防盗提币的闸一直是关的。
      // 判据推广:**配置对象的 zod 声明必须覆盖它所属 Config 类型的每一个键**,
      // 少一个就是一次静默丢弃 —— `test/loginAlert.test.ts` 有一条结构守卫钉住这件事。
      whitelistOnly: z.boolean(),
      addressCooldownHours: z.number().min(0).max(8760),
      // 密码重置后的提现冷静期(2026-08-05 那批建的常量与解析器,但一直没有运营入口)
      resetCooldownHours: z.number().min(0).max(8760),
      // ⚠️ `payoutNetworks` / `payoutMode` **故意不在这里**(2026-09-02 第二轮盘点 #11)。
      // 它们 2026-09-02 搬到了资金托管 · 提现,写入方只有 `PUT /api/admin/custody` 的
      // `setPayoutNetworks` / `setPayoutMode`(各自写自己的审计行)。
      // 留在这份 zod 里的后果:这条接口**收得下**它们,而没有任何界面会送 ——
      // 一条没人看着的写入通道,走它既绕过「唯一写入方」,也不留那条审计。
      // 摘掉之后即使有人硬塞,zod 会静默剥掉;守卫钉住"它们不许回到这里"。
    })
    .partial()
    .optional(),
  // 异地 / 新设备登录提醒(2026-08-06)。四项都要有入口,否则就是假配置面。
  // `maxPerDay` 的 0 = **不限**(与提现限额同口径);窗口与保留期没有"关闭"语义,故 min 1。
  loginAlert: z
    .object({
      enabled: z.boolean(),
      maxPerDay: z.number().int().min(0).max(50),
      knownWindowDays: z.number().int().min(1).max(3650),
      retentionDays: z.number().int().min(1).max(3650),
    })
    .partial()
    .optional(),
  vipTiers: z
    .array(
      z.object({
        name: z.string().min(1).max(40),
        threshold: z.number().min(0),
        rakebackBps: z.number().int().min(0).max(10000),
        color: z.string().max(20).optional(),
      }),
    )
    .max(10)
    .optional(),
  // 新 VIP 模型(config.vip):开关 / 等级表 / 礼金打码 / 结算日。等级表由 zod 强校验
  // (名称非空、金额非负整数)—— 这是 F1 要求的写时校验(等级位置化、只升不降,不容脏行)。
  vip: z
    .object({
      enabled: z.boolean().optional(),
      tiers: z
        .array(
          z.object({
            name: z.string().min(1).max(40),
            xpThresholdCents: z.number().int().min(0),
            levelUpCents: z.number().int().min(0),
            weeklyCents: z.number().int().min(0),
            monthlyCents: z.number().int().min(0),
            birthdayCents: z.number().int().min(0),
            // 周/月礼金双门槛(2026-09-05 PRD §3.3)。⚠️ 这里少声明一个键,那个键就会被 zod
            // **静默剥掉**(2026-08-06 提现两道闸实撞)—— `test/vipStipendGate.test.ts` 逐键比对
            // `VipTier` 与这份声明。旧键 weeklyActiveCents / monthlyActiveCents 已作废,提交进来被剥掉是对的。
            weeklyXpThresholdCents: z.number().int().min(0),
            monthlyXpThresholdCents: z.number().int().min(0),
            weeklyDepositCents: z.number().int().min(0),
            monthlyDepositCents: z.number().int().min(0),
            dailyRebateCapCents: z.number().int().min(0),
          }),
        )
        .min(1)
        .max(20)
        .optional(),
      rewards: z
        .object({
          levelUp: rewardWagerSchema, weekly: rewardWagerSchema, monthly: rewardWagerSchema, birthday: rewardWagerSchema,
        })
        .partial()
        .optional(),
      weeklyStipendDay: z.number().int().min(1).max(7).optional(),
      monthlyStipendDay: z.number().int().min(1).max(28).optional(),
      // 周/月礼金租户开关(未配 = 开;关闭期间的周期不补发,见 vipRewards.settleStipend)。
      weeklyEnabled: z.boolean().optional(),
      monthlyEnabled: z.boolean().optional(),
      birthdayMinSetDays: z.number().int().min(0).max(3650).optional(),
      rebateClaimMinCents: z.number().int().min(0).optional(), // 返水最低领取门槛(分,默认 $10,0=无门槛)
    })
    .optional(),
  // ⚠️ **`gamePlane` 这一块 2026-09-08(战役 T13)从这份 zod 里删掉了,不是漏写。**
  // 旧的「三旋钮 · 五层继承」定价面已整体退役:返水 T04 / 打码 T09 / 成长值 T12 各自
  // 搬到了场馆表与有效投注系数上,发放侧没有任何一条路径还在读 `config.gamePlane`。
  // 编辑面也在 T05/T09/T12 分三次摘光,今天没有任何界面会提交它。
  //
  // **删的是写入口,不是数据**:库里的存量值原样留着,只读。唯一的读侧是
  // `scripts/materialize-venues.ts` —— 还没物化过的租户(以及将来新接进来的)要靠它
  // 把旧值搬成场馆行,PRD §3.8 那道「差异为零才许切换」的硬闸也是拿它算的。
  // 留一条没有界面、也没有发放侧读者的写路径,等于给那份**迁移取值源**开一个
  // 谁都能悄悄改写的口子 —— 而改写了不会有任何信号,直到物化对照报告开始说谎。
  // 返水按**场馆**定价(config.rebate)。2026-09-07 战役 T04,PRD §3.3 / §5。
  // 形状的事实源是纯层 `rebateVenueSpec.RebateBlock`,键清单 `REBATE_BLOCK_KEYS`。
  //
  // ⚠️ **键必须逐个声明**:`z.object()` 默认剥掉未声明的键、不报错不警告 ——
  // 运营改了、界面显示改了、值被静默丢弃(2026-08-06 提现三键实撞两道防盗提币的闸)。
  // `test/rebateVenueSpec.test.ts` 钉住:`RebateBlock` 里每个键都要出现在这份 zod 里。
  //
  // ⚠️ **返水页在 `settings.manage` 这条 PUT 上,不新开路由**(PRD D-13):
  // 系数(T03)与打码贡献(T09)的权限是 `games.manage`,所以它们各开一条专用路由(D-20);
  // 返水规则页本身就是 `settings.manage`,加进这里才是对的。
  rebate: z
    .object({
      enabled: z.boolean(),
      mode: z.enum(['matrix', 'tiered']),
      // matrix[场馆key][等级] = bps。等级键是数字字符串,由页面按等级表生成。
      matrix: z.record(z.string().min(1).max(64), z.record(z.string().max(4), z.number().int().min(0).max(10000))),
      // tiers[场馆key] = 该行自己的档位。上限 10 档与旧 gamePlane 阶梯一致。
      tiers: z.record(
        z.string().min(1).max(64),
        z.array(z.object({ minCents: z.number().int().min(0), bps: z.number().int().min(0).max(10000) })).max(10),
      ),
      settleMode: z.record(z.string().min(1).max(64), z.enum(['realtime', 'daily'])),
      // 下标 = VIP 等级,单位分,**0 = 不限**(与 rebate.applyDailyCap 同口径)。
      // 长度上限跟 `vip.tiers` 的 20 档一致。
      dailyCapByLevel: z.array(z.number().int().min(0).max(1_000_000_000_00)).max(20),
      excluded: z.array(z.string().min(1).max(80)).max(1000),
      // 场馆利润空间(PRD 2026-09-17-venue-margin)。值的范围**不在 zod 里判**,在合并前由
      // `sanitizeVenueMargins` 判 —— zod 的报错只会说「Number must be ≤ 10000」,说不出是哪一行。
      venueMarginBps: z.record(z.string().min(1).max(64), z.number()),
    })
    .partial()
    .optional(),
  // 自研游戏敞口护栏(config.gameLimits):单笔最高投注 / 单笔最高派彩(分)。
  // 语义:数值 = 显式配置(0=不限);null = 清除该键(回退平台默认);缺键 = 不改。范围见 `tenantLimitsZod`。
  gameLimits: tenantLimitsZod.gameLimits,
  // 后台调额护栏(config.adjustLimits):单笔上限(分)。语义与 gameLimits 同一套三态。
  adjustLimits: tenantLimitsZod.adjustLimits,
  // 三方供应商资金闸的**租户覆盖**(config.providerLimits.<provider>.*,单位分)。
  // 平台默认在 `PROVIDER_FIELDS`,取值单源 `effectiveProviderLimits`(PRD 2026-09-05 §3.9,Q2=C)。
  // 三个键逐个声明在 `tenantLimitsZod.providerLimits`(少一个 = 静默剥掉;`test/providerLimitsSpec.test.ts` 钉着)。
  // 上限下界是 1 不是 0:0 = 不限只许平台配(PO 定);负余额阈值必须 ≤ 0(正数是把 -100 敲成 100 的笔误)。
  // **只许收紧**(T02,盘点 #6):比平台有效值宽 → 在锁内拒绝、整笔不存,文案带平台值(`tenantOverrideRejection`)。
  providerLimits: tenantLimitsZod.providerLimits,
});

/**
 * 「阶梯 + 还有场馆行配着实时结算」的业务拒绝(T104,PO 2026-09-10 A+C:切换自由、保存时拦)。
 * 继承 `DomainError` 而不是裸 `Error`:裸 `Error` 会被 `handleError` 当成未预期异常 → 500 +
 * 一句「服务器错误」,真实原因(哪几行)被吞掉,而监控面的 5xx 里混进一批正常拒绝。
 */
class RebateTieredSettleError extends DomainError {}

/** 场馆利润空间越界(非自动行的值不是 0~10000 的整数)。说出行名,不吞成「参数错误」。 */
class VenueMarginRangeError extends DomainError {}
/** 推广比例保存校验不过(缺级数 / 缺有效下线门槛 / 级数不符 / 合计超 100%)。文案在 `referralDailySpec.rateSaveError`。 */
class ReferralRateSaveError extends DomainError {}

export async function PUT(req: Request) {
  try {
    const { operator: admin } = await adminScope('settings.manage', { tenantOnly: true });
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError(parsed.error.issues[0]?.message || '参数错误');
    const d = parsed.data;

    const tenant = await prisma.tenant.findUnique({ where: { id: admin.tenantId ?? '' } });
    if (!tenant) return jsonError('租户不存在', 404);

    // 顶层列(name / defaultCurrency)与 config 分开写:config 必须在行锁下读改写(#224),
    // 而这两列是独立标量,不参与 jsonb 的丢更新问题。
    if (d.name !== undefined || d.defaultCurrency !== undefined) {
      await prisma.tenant.update({
        where: { id: tenant.id },
        data: {
          ...(d.name !== undefined ? { name: d.name } : {}),
          ...(d.defaultCurrency !== undefined ? { defaultCurrency: d.defaultCurrency } : {}),
        },
      });
      await bumpTenantCache().catch(() => {}); // 缓存失效(§3.3)
    }

    // **config 的读改写在行锁下完成**(审查 #224)。此前是事务外读整包 → spread → 整包写,
    // 当年与 promoCutover 的开关写入交错就会把 `promoRulesV2` 静默抹掉(或反向复活)——
    // 那个开关与切换机器已于 2026-07-24 退役删除,但**丢更新这一类问题本身没有消失**,
    // 而彼时预算已搬走、活动已冻结 —— 两套计数分家且零信号。详见 updateTenantConfig。
    // 改前快照 **在锁内取**(见下面那行 `structuredClone`)。锁外先读一次的话,
    // 中间夹进来的别人的写入会被算成"本次改的" —— 审计是最不能撒谎的那张表。
    let before: Record<string, unknown> = {};
    // 放松管控(T13b)的三样产出,都在锁内算好、锁外用:转审批的项 / 直接生效的放松项 / 走了单人出口的路径。
    let pendingItems: RelaxItem[] = [];
    let submitted: SubmitResult | null = null;
    let appliedWeakened: ReturnType<typeof weakenedControls> = [];
    let soloPaths: string[] = [];
    // 返水块要判「阶梯 + 实时行」时需要**这一页列得出来的行**(第二个参数)—— 不传的话
    // 孤儿键(行删了、配置键还在)会被当成拦截项,消息里出现一个页面上不存在的编号(2026-09-08 实撞)。
    // 场馆表与 `Tenant.config` 是两张表,读它不必进那把行锁;判定本身在锁内做(见下)。
    const touchesReferralRates = REFERRAL_RATE_KEYS.some((k) => d[k] !== undefined);
    const liveVenues = d.rebate !== undefined || touchesReferralRates ? await listVenues(tenant.id) : [];
    // 推广比例:本租户不存在的大类 / 场馆 key 丢掉并留痕(PRD §3.1)。取数在锁外,判定用的是这两份清单。
    let droppedReferralKeys: string[] = [];
    // 报错里说运营看得懂的名字(大类名 / 场馆名),不说 key。
    const categoryLabels = touchesReferralRates
      ? new Map((await loadCategoryMaps(tenant.id)).categories.filter((c) => c.key).map((c) => [c.key as string, c.label]))
      : new Map<string, string>();
    const referralLabelOf = (kind: '大类' | '场馆', k: string) =>
      (kind === '大类' ? categoryLabels.get(k) : liveVenues.find((v) => v.key === k)?.name) ?? k;
    if (d.referralRateByCategory !== undefined) {
      const known = new Set(categoryLabels.keys());
      const r = dropUnknownRateKeys(d.referralRateByCategory, known);
      d.referralRateByCategory = r.kept;
      droppedReferralKeys = droppedReferralKeys.concat(r.dropped.map((k) => `大类 ${k}`));
    }
    if (d.referralRateByVenue !== undefined) {
      const r = dropUnknownRateKeys(d.referralRateByVenue, new Set(liveVenues.map((v) => v.key)));
      d.referralRateByVenue = r.kept;
      droppedReferralKeys = droppedReferralKeys.concat(r.dropped.map((k) => `场馆 ${k}`));
    }
    let referralStartedAt: string | null = null;
    // 场馆利润空间(PRD 2026-09-17-venue-margin §3.5):
    // · 自动行(全自研,取庄家优势)的键**丢掉、不拒绝** —— 残留键在页面上是只读格,运营清不掉,
    //   整笔拒绝会让整页返水规则从此存不了(与上面「孤儿键被当成拦截项」2026-09-08 同一形态);
    // · 丢掉的行名与值记进这次保存的审计,事后查得到;
    // · 非自动行越界 → 拒绝并说出行名。判定在纯层 `venueMarginSpec`,这里只接线。
    let droppedAutoMargins: { venueKey: string; name: string; value: unknown }[] = [];
    if (d.rebate?.venueMarginBps !== undefined) {
      const facts = await venueMarginFacts(tenant.id, liveVenues, tenant.config);
      const autoKeys = new Set(Object.entries(facts).filter(([, f]) => f.autoBps !== null).map(([k]) => k));
      const { kept, dropped, invalid } = sanitizeVenueMargins(d.rebate.venueMarginBps, autoKeys);
      const venueName = (k: string) => liveVenues.find((v) => v.key === k)?.name ?? k;
      if (invalid.length > 0) {
        throw new VenueMarginRangeError(`这些场馆的利润空间不在 0%~100% 之间,或小数超过两位:${invalid.map(venueName).join('、')}`);
      }
      d.rebate.venueMarginBps = kept;
      droppedAutoMargins = dropped.map((x) => ({ venueKey: x.venueKey, name: venueName(x.venueKey), value: x.value }));
    }
    // 三方资金闸:平台有效值在锁外取(另一张表),应用与判宽在锁内做(要对着锁内读出的已存值判)。
    const applyProviderLimits = d.providerLimits !== undefined ? await prepareTenantProviderLimits(d.providerLimits) : null;
    const updated = await updateTenantConfig(tenant.id, async (cfg) => {
    before = structuredClone(cfg);
    if (d.brandName !== undefined) cfg.brandName = d.brandName;
    if (d.bigWinMultiplier !== undefined) cfg.bigWinMultiplier = d.bigWinMultiplier;
    if (d.checkinSchedule !== undefined) cfg.checkinSchedule = d.checkinSchedule;
    if (d.checkinEnabled !== undefined) cfg.checkinEnabled = d.checkinEnabled;
    // 小游戏:按键覆盖(只开 / 关一款时不动另一款)。
    if (d.minigames !== undefined) cfg.minigames = { ...((cfg.minigames as Record<string, unknown>) ?? {}), ...d.minigames };
    if (d.playerUiV2 !== undefined) cfg.playerUiV2 = d.playerUiV2;
    if (d.depositMinUsd !== undefined || d.depositManualCreditMaxUsd !== undefined) {
      const dep = { ...((cfg.deposit as Record<string, unknown>) ?? {}) };
      if (d.depositMinUsd !== undefined) {
        if (d.depositMinUsd === null) delete dep.minUsd;
        else dep.minUsd = d.depositMinUsd;
      }
      if (d.depositManualCreditMaxUsd !== undefined) {
        if (d.depositManualCreditMaxUsd === null) delete dep.manualCreditMaxUsd;
        else dep.manualCreditMaxUsd = d.depositManualCreditMaxUsd;
      }
      if (Object.keys(dep).length === 0) delete cfg.deposit;
      else cfg.deposit = dep;
    }
    if (d.reconReviewThresholdUsd !== undefined) {
      const rc = { ...((cfg.recon as Record<string, unknown>) ?? {}) };
      if (d.reconReviewThresholdUsd === null) delete rc.reviewThresholdUsd;
      else rc.reviewThresholdUsd = d.reconReviewThresholdUsd;
      if (Object.keys(rc).length === 0) delete cfg.recon;
      else cfg.recon = rc;
    }
    if (d.risk !== undefined) cfg.risk = { ...((cfg.risk as Record<string, unknown>) ?? {}), ...d.risk };
    if (d.withdrawal !== undefined) cfg.withdrawal = { ...((cfg.withdrawal as Record<string, unknown>) ?? {}), ...d.withdrawal };
    if (d.loginAlert !== undefined) cfg.loginAlert = { ...((cfg.loginAlert as Record<string, unknown>) ?? {}), ...d.loginAlert };
    // 新 VIP:shallow-merge(tiers/rewards 整块替换,enabled/结算日按键覆盖)。
    if (d.vip !== undefined) cfg.vip = { ...((cfg.vip as Record<string, unknown>) ?? {}), ...d.vip };
    // 返水按场馆定价:**按键整块替换**,不许用浅合并。
    // 理由是硬的:`matrix` / `tiers` / `settleMode` 是编辑器一次提交全表的整块数据 ——
    // 浅合并的话,运营在返水页删掉一行场馆的费率,保存后那一行**还在库里**
    // (旧键没被覆盖到),于是「删掉了」这个动作静默失效,而页面看起来已经删了。
    // `dailyCapByLevel` 是数组,浅合并对数组本来就不成立(PRD D-10 搬存储的理由)。
    //
    // 键清单从纯层取,**不在这里手抄一份** —— 抄一份的形态是纯层加了第八个键,
    // 而这里少写一行,运营改了那一项被静默丢弃(与上面 providerLimits 同一条教训)。
    if (d.rebate !== undefined) {
      const rb = { ...((cfg.rebate as Record<string, unknown>) ?? {}) };
      for (const k of REBATE_BLOCK_KEYS) {
        const v = d.rebate[k];
        if (v !== undefined) rb[k] = v;
      }
      // 安全比例已删(2026-09-17 PO 定:超额直接和利润空间比)。存量配置里可能还躺着这个键,
      // 没有任何代码读它;保存返水规则时顺手清掉,免得下一个人以为它还生效。
      delete rb.marginSafetyBps;
      // **阶梯 + 还有实时行 → 拒绝,整笔不存**(T104)。阶梯只支持日结(PRD D-5,取值层
      // `venueSettleMode` 在阶梯下恒返回日结),存进去的话那些行的玩家从「下注即到账」变成
      // 「次日到账」而后台一个字都不说。页面保存前拦的是同一个纯函数,这里是绕过页面那条路的闸。
      // ⚠️ 判的是**合并后的最终配置** `rb`,不是 `d.rebate`:别的调用方只提交 `mode` 不提交
      // `settleMode` 时,旧配置里的实时行照样算数,不许放行。判定只有 `realtimeVenuesBlockingTiered`
      // 这一份,不在这里另写一遍(`rebateRulesFormSpec` 头注 ④)。
      if (rb.mode === 'tiered') {
        const blockers = realtimeVenuesBlockingTiered(rb as RebateBlock, liveVenues.map((v) => v.key));
        if (blockers.length > 0) {
          const names = blockers.map((k) => liveVenues.find((v) => v.key === k)?.name ?? k);
          throw new RebateTieredSettleError(`这些场馆还配着实时结算,阶梯模式下不能保存:${names.join('、')}。请先把它们改成日结。`);
        }
      }
      cfg.rebate = rb;
    }
    // 敞口护栏:按键 set/delete —— 数值覆盖,null 删除该键(回退平台默认),缺键不动。
    // 全部键删空则连 gameLimits 一并移除,保持「未配置」与「配置了默认值」可区分。
    if (d.gameLimits !== undefined) {
      const gl = { ...((cfg.gameLimits as Record<string, unknown>) ?? {}) };
      for (const k of ['maxBetCents', 'maxPayoutCents'] as const) {
        if (d.gameLimits[k] === undefined) continue;
        if (d.gameLimits[k] === null) delete gl[k];
        else gl[k] = d.gameLimits[k];
      }
      if (Object.keys(gl).length === 0) delete cfg.gameLimits;
      else cfg.gameLimits = gl;
    }
    // 三方资金闸的租户覆盖:按供应商、按键 set/delete —— null 删该键(回落平台值),缺键不动;
    // 比平台宽的新值抛 `ProviderLimitRejectError`,事务回滚、整笔不存。
    // 某供应商的键全删空就连它那一层一起移除,保持「没覆盖」与「覆盖成默认值」可区分(同一份函数里)。
    if (applyProviderLimits) applyProviderLimits(cfg);
    // 调额护栏:同一套三态口径。
    if (d.adjustLimits !== undefined) {
      const al = { ...((cfg.adjustLimits as Record<string, unknown>) ?? {}) };
      if (d.adjustLimits.maxPerTxCents !== undefined) {
        if (d.adjustLimits.maxPerTxCents === null) delete al.maxPerTxCents;
        else al.maxPerTxCents = d.adjustLimits.maxPerTxCents;
      }
      if (Object.keys(al).length === 0) delete cfg.adjustLimits;
      else cfg.adjustLimits = al;
    }

    if (
      touchesReferralRates || d.vipTiers !== undefined || d.referralMinClaimCents !== undefined ||
      d.referralMilestones !== undefined || d.referralMilestoneWagering !== undefined ||
      d.referralEnabled !== undefined || d.referralLifetimeCapCents !== undefined || d.referralDailyCapCents !== undefined ||
      d.referralMilestoneExpiryDays !== undefined
    ) {
      const loyalty = { ...((cfg.loyalty as Record<string, unknown>) ?? {}) };
      for (const k of REFERRAL_RATE_KEYS) if (d[k] !== undefined) loyalty[k] = d[k];
      if (d.referralMinClaimCents !== undefined) loyalty.referralMinClaimCents = d.referralMinClaimCents;
      if (d.referralMilestones !== undefined) loyalty.referralMilestones = d.referralMilestones;
      if (d.referralMilestoneWagering !== undefined) loyalty.referralMilestoneWagering = d.referralMilestoneWagering;
      if (d.referralMilestoneExpiryDays !== undefined) loyalty.referralMilestoneExpiryDays = d.referralMilestoneExpiryDays;
      if (d.referralEnabled !== undefined) loyalty.referralEnabled = d.referralEnabled;
      if (d.referralLifetimeCapCents !== undefined) loyalty.referralLifetimeCapCents = d.referralLifetimeCapCents;
      if (d.referralDailyCapCents !== undefined) loyalty.referralDailyCapCents = d.referralDailyCapCents;
      if (d.vipTiers !== undefined) loyalty.vipTiers = d.vipTiers;
      // **只在本次请求带了推广比例键时判**,按合并后的 loyalty 判 —— VIP 等页面保存 loyalty 时不带这些键,
      // 不许被这道闸拒掉(PRD §3.1)。锁内判:与别人同时改门槛的写入不会让两边各自合格、合起来不合格。
      if (touchesReferralRates) {
        const err = rateSaveError({ merged: loyalty, labelOf: referralLabelOf });
        if (err) throw new ReferralRateSaveError(err);
        // 起算(PO 7A):第一次合格保存、至少一个比例 > 0 → 写入此刻,之后不再改。
        if (typeof loyalty.referralTurnoverSince !== 'string' && anyRate(referralRateConfigFrom(loyalty))) {
          referralStartedAt = new Date().toISOString();
          loyalty.referralTurnoverSince = referralStartedAt;
        }
      }
      cfg.loyalty = loyalty;
    }

    // ── 放松管控:按叶子路径拆开(T13b,PRD §3.3「行为」段)───────────────────────────
    // 到这里为止 `cfg` 是「本次保存想要的完整配置」。下面三步都在**同一把配置行锁内**:
    //  ① 拿完整的改前 / 改后两份判「放松了哪几项」(不是那份会被截到 40 条的变更清单);
    //  ② 闸开着时把放松项**还原成改前值**,收紧与无关改动照常落库;
    //  ③ 有要转审批的项就在锁内建单 —— 建单走独立连接、立刻可见,于是第二个并发保存
    //     在拿到这把锁之后**看得到**它,被整次拒绝(「一租户一张在途」)。
    // 闸开不开按**改前**的配置判:用改后的判会留一个洞 —— 同一次保存里先关总开关,别的放松项就跟着直接生效了。
    const nextCfg = structuredClone(cfg);
    const weakened = weakenedControls(before, nextCfg, { platformMinDepositUsd: platformDefaultMinDepositUsd() });
    const gateOpen = needsApproval(parseApprovalConfig(before.approvals), 'control.relax');
    const split = splitWeakenedSave({
      before, next: nextCfg, weakened, gateOpen,
      approverCounts: gateOpen && weakened.length > 0 ? await countApproversByAction(tenant.id) : {},
    });
    appliedWeakened = split.applied;
    soloPaths = split.soloPaths;
    if (split.pending.length > 0) {
      // **先判断、后写库**:抛出去事务整体回滚,一格都不写(收紧部分也不生效)——
      // 一半成功一半失败比整次拒绝更难向运营解释(指挥官在 PRD 未写明处的选择)。
      // 「查在途 + 核提交权限 + 建单」收在 `relaxGate.submitRelaxOrThrow`(T13c 起六条保存路径共用一份;
      // 各写一遍的话漏掉查在途的那一份能在已有单在等批时再提一张,而「一租户一张在途」正是靠它成立)。
      pendingItems = split.pending;
      submitted = await submitRelaxOrThrow({ tenantId: tenant.id, items: split.pending, operator: admin });
      // 把还原过的那份写回去 —— `cfg` 是落库用的那个对象,必须就地替换内容。
      for (const k of Object.keys(cfg)) delete cfg[k];
      Object.assign(cfg, split.config);
    }
    }).catch(async (e: unknown) => {
      // 被拒也留痕(T17 的 `writeRejectionAudit`,尽力而为、不抛):拒绝本身已经成立,
      // 审计写不进去不该把「已有一张在等批」变成 500。状态码与文案一字不变。
      if (e instanceof ControlRelaxError) {
        await writeRejectionAudit({
          tenantId: tenant.id, actorLabel: admin.email, action: 'tenant.limits.update',
          targetType: 'tenant', targetId: tenant.id, reason: e.message,
        });
      }
      throw e;
    });
    // 落库后的副作用(缓存失效 / 撤销在途申请 / 风控档重算)走**共用函数** ——
    // 「放松管控」审批批准后由执行器调同一个。另抄一份的形态是「走审批的那些放松,缓存没失效、
    // 风控档没重算」,而闸恰恰是给最该被复核的那批改动开的(`tenantConfigEffects.ts` 头注)。
    await applyTenantConfigEffects({
      tenant: updated, before, after: (updated.config ?? {}) as Record<string, unknown>, actorLabel: admin.email,
    });
    // **审计要记改了什么、从多少改到多少**(2026-08-31)。此前这里只写一行
    // `tenant.update` + 空 metadata,于是改品牌名和把单笔调额上限从 $1,000 调到 $500,000
    // 在审计表里长得一模一样。资金闸尤其要紧:调高上限 → 走一笔 → 调回来,
    // 三步之后什么都查不出来(那笔调额自己的审计只会说"在上限之内",它当时确实在)。
    // 口径抽在纯模块 `configAudit.ts`(无 IO、可喂真实形状跑),这里只负责接线。
    const afterConfig = (updated.config ?? {}) as Record<string, unknown>;
    // **放松管控判定**(T13a,口径单源 `controlWeakening.weakenedControls`):判定在锁内、拿**完整的**改前 / 改后配置跑过了,
    // 在 `diffTenantConfig` 截断之前 —— 读的不是那份会被截到 40 条的清单。
    // 这里用的是**真正生效了的**那几条(T13b):闸关时 = 全部放松项;闸开时 = 只有走单人锁死出口的那几条,
    // 转审批的已经被还原成改前值、不在这次的改动里。**不在这里重判一次** —— 重判的形态是
    // 「锁内按改前配置判、锁外按改后配置又判一次」,两次结论不同而两边代码单看都对。
    const weakened = appliedWeakened;
    const changes = diffTenantConfig(before, afterConfig, weakened);
    await writeAudit({
      tenantId: tenant.id,
      actorLabel: admin.email,
      // 动了资金闸就换动作名 —— 否则「谁动过限额」要从几百行 tenant.update 里肉眼捞。
      action: auditActionFor(changes),
      targetType: 'tenant',
      targetId: tenant.id,
      metadata: {
        summary: summarizeChanges(changes), changes,
        // 只在真有放松项时写(收紧 / 无关改动保持原来的形状);`weakenedPaths` 是完整清单,不受 `changes` 截断影响。
        ...(weakened.length > 0 ? { weakened: true, weakenedPaths: weakened.map((w) => w.path) } : {}),
      } as unknown as Prisma.InputJsonValue,
    });
    // 被丢掉的自动行利润空间(PRD 2026-09-17-venue-margin §3.5):它们不入配置,所以上面那条的 `changes`
    // 里看不到 —— 单写一条,事后查得到「谁往自动行塞过什么值」。**不并进上面那条的 metadata**:
    // 那一行的形状由 `test/configAudit.test.ts` ⑧ 钉着,审计页也按它渲染。
    if (referralStartedAt) {
      await writeAudit({
        tenantId: tenant.id, actorLabel: admin.email, action: 'tenant.referral_turnover.started',
        targetType: 'tenant', targetId: tenant.id,
        metadata: { summary: `推广佣金新规则起算:从 ${referralStartedAt} 起按下线有效投注计佣`, since: referralStartedAt },
      });
    }
    if (droppedReferralKeys.length > 0) {
      await writeAudit({
        tenantId: tenant.id, actorLabel: admin.email, action: 'tenant.referral_rate.dropped_unknown',
        targetType: 'tenant', targetId: tenant.id,
        metadata: { summary: `丢掉了 ${droppedReferralKeys.length} 个本站不存在的推广比例行:${droppedReferralKeys.join('、')}`, dropped: droppedReferralKeys },
      });
    }
    if (droppedAutoMargins.length > 0) {
      await writeAudit({
        tenantId: tenant.id,
        actorLabel: admin.email,
        action: 'tenant.venue_margin.dropped_auto',
        targetType: 'tenant',
        targetId: tenant.id,
        metadata: {
          summary: `丢掉了 ${droppedAutoMargins.length} 个自动取值场馆的利润空间(这些场馆取自研庄家优势,不存运营值):${droppedAutoMargins.map((x) => `${x.name} = ${String(x.value)}`).join('、')}`,
          droppedAutoMargins,
        } as unknown as Prisma.InputJsonValue,
      });
    }
    // 转审批留痕:`approval.submit` 那条只带 payloadHash,不带「哪几项从多少改到多少」——
    // 事后要回答「谁申请把哪个闸调松了」得靠这一条(T17 的 `writePendingApprovalAudit`)。
    // TS 的控制流分析看不进 `updateTenantConfig` 的回调(赋值发生在那里面),所以这里显式取一次。
    const sub = submitted as SubmitResult | null;
    if (sub) {
      await writePendingApprovalAudit({
        tenantId: tenant.id, actorLabel: admin.email, action: 'tenant.limits.update',
        targetType: 'tenant', targetId: tenant.id,
        approvalId: sub.id, requiredCount: sub.requiredCount,
        metadata: {
          weakened: true,
          weakenedPaths: pendingItems.map((i) => i.path),
          summary: relaxSummaryText(pendingItems),
        },
      });
    }
    // 单人锁死出口(Q8 = A / D-329):留痕 + 通知全体审批人。告警条由「近 7 天带 weakened 的配置审计」
    // 常驻显示,读的就是上面那条审计,不另写一条状态。
    // ⚠️ 今天只有「发给本租户全体运营」这一条通道(`sendToTenantOperators`);
    // 「发给指定操作员」是 T14 才补的,到时候这里可以换成只发审批人。
    let soloNotice: string | null = null;
    if (soloPaths.length > 0) {
      const notice = soloExitNotice(appliedWeakened.filter((w) => soloPaths.includes(w.path)), approverCountOf(await countApproversByAction(tenant.id), 'control.relax'));
      soloNotice = notice;
      await writeAudit({
        tenantId: tenant.id, actorLabel: admin.email, action: 'approval.solo_relax_exit',
        targetType: 'tenant', targetId: tenant.id,
        metadata: { summary: notice, paths: soloPaths },
      });
      await sendToTenantOperators({
        tenantId: tenant.id, senderLabel: admin.email,
        title: '审批设置被单人修改(防锁死出口)', body: notice,
      }).catch(() => {});
    }
    return jsonOk({
      name: updated.name,
      config: configWithoutCustody(updated.config),
      // 前端据此告诉运营「哪些已生效、哪几项在等谁批」—— 没有这两样的话,被还原的那几项
      // 看起来像「保存成功了但值没变」,运营只会再点一次(共用展示 helper:`tenantSaveResult.ts`)。
      applied: changes.map((c) => c.path),
      pendingApproval: sub
        ? {
            id: sub.id,
            requiredCount: sub.requiredCount,
            approverHint: sub.approverHint,
            items: pendingItems.map((i) => ({ path: i.path, label: i.label, from: i.from, to: i.to })),
          }
        : null,
      soloExitPaths: soloPaths,
      soloExitNotice: soloNotice,
    });
  } catch (e) {
    return handleError(e);
  }
}
