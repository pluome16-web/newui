/**
 * 游戏供应商**在线拨测**的口径层(纯函数、无 IO、无 `server-only`,单测直接喂数据跑)。
 *
 * 供应商接入面 task-08(2026-09-04,盘点 `audit-2026-09-03-三方游戏` #4)。
 *
 * ── 这一层为什么存在 ──────────────────────────────────────────────────────
 * 盘点时 cryptogame 的拨测已经连败一个月(累计 4495 次),而这个信号**只在平台后台 → 游戏方结算页**
 * 里出现;租户后台「服务状况」没有任何游戏方的行,EliteHubz 连拨测都没有。对方挂了,租户运营看不见;
 * EliteHubz 挂了谁都看不见,只有玩家看红字。PO 已答(2026-09-04):cryptogame **应该在跑**,那一行是真故障,
 * 该红就红,直到有人处理。
 *
 * 三样东西住在这里:
 * ① 拨测状态机(`evalHealthTransition`)—— 原来长在 `cryptogameHealth.ts`(server-only)里,
 *    搬到这里让两家共用一份、也让「谓词喂的是不是任务真实返回的形状」这件事能在单测里直接验
 *    (纪律 ②ᶜ:决定结论的纯函数不许长在带 server-only 的文件里)。**阈值一个没改**(任务单明确不改)。
 * ② **每家一行的拨测登记表**(`PROVIDER_PROBES`):键是供应商键(与 `PROVIDER_CAPS` / `PROVIDER_FIELDS` 同一命名空间),
 *    守卫从 `providerGames.ts` 的 `*_PROVIDER` 常量**动态枚举、逐个断言**(`test/providerProbe.test.ts`)。
 *    没有状态接口的家也要登记(`kind: 'none'` + 为什么)—— 缺一行是「忘了想」,登记 none 是「想过了」。
 *    键以字面量写、**零 import 供应商常量**:与 `providerCapabilities.ts` 同一先例,`providerGames.ts` 是 server-only,
 *    引进来这份就不再是纯模块。
 * ③ 服务状况页那一行怎么说(`probeVerdict`)+ 定时任务表那一行的降级谓词(`probeDegraded`)。
 *
 * ── 标签文案的规矩(本项目实撞过,2026-08-06)────────────────────────────
 * 服务卡的四态标签(运行中 / 延迟 / 停止 / 未启用)是给**常驻进程的心跳**写的。套到「对方活没活」上,
 * `warn` 会显示成「延迟」、`na` 会显示成「未启用」—— 而这一行的 `na` 是「运营主动关了,所以不拨测」,
 * 与「未启用」是两回事。所以这一行**自带标签**(`ProbeRowVerdict.label`),页面优先渲它;
 * 并且**说明列以标签那个词开头**(守卫钉),运营才能把颜色、标签、原因连成一句话。
 *
 * ── 「运营主动关闭」显示什么(任务单点名要写成断言)──────────────────────
 * 供应商被关闭 / 未配置 / 被总闸切断时,拨测按出站分类表属玩法侧 → 停。这一行**不能显示 down**
 *(那是「对方挂了」,会误导运营去查对方),也不能黄(一行永远黄的,整页就没人看了)——
 * 显示中性的「未拨测」+ 为什么没拨。四态里只有 `enabled` 才走到拨测结果。
 */

import { CLOSED_STATE_LABEL, fmtAgo, fmtEvery, type CronStatus } from './cronSpec';
import { EH_CHANNEL_LABEL, type EhChannel } from './ehDemoSpec';
import { disableReasonLabel } from './gameStateSpec';
import type { IntegrationState } from './providerIntegrationSpec';

// ── 状态机(自 cryptogameHealth.ts 原样搬入,2026-09-04)───────────────────────

/** 连续失败多少次判不可用(对方 r12 建议值)。 */
export const DOWN_THRESHOLD = 3;

/**
 * 这次拨测失败**该找谁**(2026-09-05 task-19)。
 *
 * 缘起:EliteHubz 拨测用 POST 打了一个只收 GET 的只读接口,对方回 405,而服务状况页把它
 * 渲成红色的「对方不可用」—— 对方好好的,红了一整天,信号指向完全错误的人。
 * 「拨不通」有两种,处置人完全不同,所以必须分开报:
 * · `ourRequest` —— 对方**明确拒绝了我方这次请求**(4xx:方法/路径/参数错)。找研发改拨测,别催对方;
 *   而且这一行**答不了「对方可不可用」**,它连问都没问对。
 * · `theirSide` —— 5xx / 超时 / 连不上 / 网关替它回了非 JSON。找对方或查网络。
 * · `unknown` —— 请求到了、对方也处理了,只是业务码非 0(如 EliteHubz 的 907 同时表示
 *   签名错 / 站点码错 / 时戳过期,对方不区分)。**故意倒向保守的那一侧**(按对方不可用报):
 *   把一次真实故障说成「我方打错了」会让人不去看对方,比反过来更贵。
 */
export type ProbeFailureKind = 'ourRequest' | 'theirSide' | 'unknown';

/** HTTP 状态码 → 该找谁。只认状态码这一件事,供两家拨测共用(cryptogame 与 EliteHubz 都写过 `HTTP ${status}`)。 */
export function httpFailureKind(status: number): ProbeFailureKind {
  if (status >= 400 && status < 500) return 'ourRequest';
  if (status >= 500) return 'theirSide';
  return 'unknown';
}

export interface HealthState {
  /** 连续失败次数(成功即清零)。 */
  fails: number;
  /** 判定不可用的时刻(null = 当前可用)。 */
  downSince: string | null;
  lastOkAt: string | null;
  lastError: string | null;
  /**
   * 最近这次失败该找谁(null = 没失败过,或旧格式的存量行)。
   * **必填**是有意的:拨测新增一条失败路径时,编译器会逼它表态该找谁 ——
   * 忘了表态的形态是「静默按对方故障报」,而那正是 task-19 修的那个缺陷。
   */
  lastErrorKind: ProbeFailureKind | null;
}

export interface HealthTransition {
  next: HealthState;
  /** 本次从可用翻到不可用(恰好第 DOWN_THRESHOLD 次失败)。 */
  wentDown: boolean;
  /** 本次从不可用恢复。 */
  recovered: boolean;
}

export const EMPTY_HEALTH: HealthState = { fails: 0, downSince: null, lastOkAt: null, lastError: null, lastErrorKind: null };

/**
 * 拨测状态机(纯函数,可单测)。
 *
 * 判据:**连续** `DOWN_THRESHOLD` 次失败才判不可用 —— 单次网络抖动不该拉警报;
 * 恢复即时:一次成功就清零并解除。`wentDown` 只在跨过阈值那一次为 true,
 * 之后持续失败不再重复告警(告警行保留,但不刷屏)。
 */
export function evalHealthTransition(
  prev: HealthState, ok: boolean, now: Date, error?: string, errorKind: ProbeFailureKind = 'unknown',
): HealthTransition {
  if (ok) {
    return {
      next: { fails: 0, downSince: null, lastOkAt: now.toISOString(), lastError: null, lastErrorKind: null },
      wentDown: false,
      recovered: prev.downSince !== null,
    };
  }
  const fails = prev.fails + 1;
  const crossing = fails >= DOWN_THRESHOLD && prev.downSince === null;
  return {
    next: {
      fails,
      downSince: crossing ? now.toISOString() : prev.downSince,
      lastOkAt: prev.lastOkAt,
      lastError: error ?? 'unknown',
      lastErrorKind: errorKind,
    },
    wentDown: crossing,
    recovered: false,
  };
}

/** 拨测状态在 `SystemState` 里的键。cryptogame 沿用它历史上的 `cryptogame:health`,所以形状就是 `<provider>:health`。 */
export function healthStateKey(provider: string): string {
  return `${provider}:health`;
}

/** 从 `SystemState.value` 读回状态;读不出来 = 从未拨测过(不是「坏了」)。 */
export function parseHealthState(value: string | null | undefined): HealthState | null {
  if (!value) return null;
  try {
    const v = JSON.parse(value) as Partial<HealthState>;
    if (!v || typeof v !== 'object' || typeof v.fails !== 'number') return null;
    return {
      fails: v.fails,
      downSince: typeof v.downSince === 'string' && v.downSince ? v.downSince : null,
      lastOkAt: typeof v.lastOkAt === 'string' && v.lastOkAt ? v.lastOkAt : null,
      lastError: typeof v.lastError === 'string' && v.lastError ? v.lastError : null,
      // 存量行没有这个键(2026-09-05 之前写的)—— 读成 null,按今天的口径就是「说不准」,
      // 不会把旧的 405 追认成「我方打错了」,也不会因为缺键就把整行判成读不出来。
      lastErrorKind: v.lastErrorKind === 'ourRequest' || v.lastErrorKind === 'theirSide' || v.lastErrorKind === 'unknown'
        ? v.lastErrorKind : null,
    };
  } catch {
    return null;
  }
}

// ── 每家一行的拨测登记表 ────────────────────────────────────────────────────────

export type ProbeEntry =
  | {
      kind: 'probe';
      /** `scheduler.ts` 里那条任务的 key(守卫钉它存在、且 intervalMs 相等)。 */
      jobKey: string;
      intervalMs: number;
      /** 一句人话:怎么拨、什么算在线。进说明列。 */
      how: string;
    }
  | {
      kind: 'none';
      /** 为什么这家不拨测。写不出来就不该登 none。 */
      why: string;
    };

export const PROVIDER_PROBES: Record<string, ProbeEntry> = {
  cryptogame: {
    kind: 'probe', jobKey: 'cryptogame-status-probe', intervalMs: 60_000,
    how: '免签名 GET /provider/status,code=0 且 status=UP 才算在线',
  },
  elitehubz: {
    kind: 'probe', jobKey: 'elitehubz-status-probe', intervalMs: 60_000,
    // **方法是 GET**(2026-09-05 task-19 修):这个只读接口只收 GET,POST 一律 405。
    // 原来写的就是 POST,于是拨测从上线起一次都没成功过,而卡片红着说「对方不可用」。
    how: '签名 GET /api/sm/services/providers(只读),Code=0 才算在线',
  },
};

// ── 服务状况页那一行 ────────────────────────────────────────────────────────

/** 服务状况页上拨测行的 `key` 前缀(`probe:<provider>`)。接口层据它识别哪些行要贴厂商显示名。 */
export const PROBE_SERVICE_KEY_PREFIX = 'probe:';

/** 这一行自带的标签词。**说明列必须以这个词开头**(守卫钉),标签与原因才连得起来。 */
export const PROBE_LABEL = {
  online: '在线',
  down: '不可用',
  notProbed: '未拨测',
  pending: '待拨测',
  stalled: '拨测停摆',
  /** 拨得出去、对方明确拒收 —— 我方请求形状错。这一档**不是**「对方不可用」(task-19)。 */
  probeBroken: '拨测异常',
} as const;

/**
 * 拨测结果多久没刷新算「拨测停摆」。拨测每 60s 一次,10 分钟 = 10 个周期没动 —— 与常驻进程心跳的
 * 「超过 10 分钟记停止」同一档。正常运行时永远到不了(所以不会常黄)。
 */
export const PROBE_STALE_MS = 10 * 60_000;

export interface ProbeRowInput {
  provider: string;
  /** 四态(`providerIntegration.getProviderIntegration(p).state`)。 */
  state: IntegrationState;
  /** 关闭原因键(四档之一)或 null。 */
  disabledReason: string | null;
  /** `SystemState[<provider>:health]` 读回的状态;null = 从未拨测。 */
  health: HealthState | null;
  /** 那一行的 `updatedAt`;null = 从未拨测。 */
  healthAt: Date | null;
  now: number;
}

export interface ProbeRowVerdict {
  status: CronStatus;
  label: string;
  detail: string;
}

/** ISO 时刻压成 `2026-07-31 03:12 UTC` —— 说明列是一句话,不走页面的时区单元格。 */
export function fmtIsoShort(iso: string): string {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/.exec(iso);
  return m ? `${m[1]} ${m[2]} UTC` : iso;
}

/**
 * 「这家此刻为什么开不了新局」的那半句话。**服务状况页上讲同一家供应商的每一行都要用它** ——
 * 各写各的形态是同一页上两行自相矛盾(2026-09-05 PO 验收实撞:拨测行写着「后台连接开关已关闭」,
 * 旁边的启动通道行同时写着「运行中 · 通道:真钱」,而此刻玩家一局都开不了)。
 */
export function providerClosedWhy(state: IntegrationState, disabledReason: string | null): string {
  return closedWhy(state, disabledReason);
}

function closedWhy(state: IntegrationState, disabledReason: string | null): string {
  const base = CLOSED_STATE_LABEL[state] ?? '供应商开不了新局';
  if (state === 'disabled' && disabledReason) return `${base}(原因:${disableReasonLabel(disabledReason)})`;
  return base;
}

/**
 * 服务状况页「游戏方在线拨测」那一行怎么说。**先判开关、再判拨测结果**:
 * 关着的供应商上一轮可能还留着「不可用」的状态行(拨测停了、行没删),按结果判会把运营主动关闭说成对方挂了。
 */
export function probeVerdict(input: ProbeRowInput): ProbeRowVerdict {
  const entry = PROVIDER_PROBES[input.provider];
  if (!entry) {
    return {
      status: 'na', label: PROBE_LABEL.notProbed,
      detail: `${PROBE_LABEL.notProbed}:供应商 ${input.provider} 没有登记拨测方式(providerProbeSpec.PROVIDER_PROBES)—— 接入面漏了一张表`,
    };
  }
  if (input.state !== 'enabled') {
    return {
      status: 'na', label: PROBE_LABEL.notProbed,
      detail: `${PROBE_LABEL.notProbed}:${closedWhy(input.state, input.disabledReason)} —— 供应商开不了新局时拨测按出站分类停掉;这不是对方故障,也不是本机进程停了`,
    };
  }
  if (entry.kind === 'none') {
    return { status: 'na', label: PROBE_LABEL.notProbed, detail: `${PROBE_LABEL.notProbed}:${entry.why}` };
  }
  const every = fmtEvery(entry.intervalMs);
  if (!input.health || !input.healthAt) {
    return {
      status: 'warn', label: PROBE_LABEL.pending,
      detail: `${PROBE_LABEL.pending}:已开启但还没有拨测结果 —— 拨测每 ${every}一次,由「定时任务调度循环」驱动;几分钟后仍如此,先看那张卡`,
    };
  }
  const age = input.now - input.healthAt.getTime();
  const h = input.health;
  const lastKnown = h.downSince
    ? `${PROBE_LABEL.down}(连败自 ${fmtIsoShort(h.downSince)} · 累计 ${h.fails} 次)`
    : PROBE_LABEL.online;
  if (age > PROBE_STALE_MS) {
    return {
      status: 'warn', label: PROBE_LABEL.stalled,
      detail: `${PROBE_LABEL.stalled}:上次拨测在 ${fmtAgo(age)}前(应每 ${every}一次)—— 下面这条结论可能已过时:${lastKnown};先看「定时任务调度循环」那张卡`,
    };
  }
  if (h.downSince) {
    const common = `连败自 ${fmtIsoShort(h.downSince)} · 累计 ${h.fails} 次${h.lastError ? ` · 最近错误:${h.lastError}` : ''} · 上次拨测 ${fmtAgo(age)}前`;
    // 我方请求形状错:**不许说「对方不可用」**,也不许说「玩家进不了该厅」——
    // 这次请求连问都没问对,对方到底活没活这一行答不了(task-19 实撞:405 红了一整天,对方好好的)。
    // 黄不是红:红在这张表里的含义是「对方挂了,玩家受影响」;这一档影响的是监控本身。
    // 它也不会变成「永远黄着的那一行」—— 这是我方代码缺陷,改完就没了。
    if (h.lastErrorKind === 'ourRequest') {
      return {
        status: 'warn', label: PROBE_LABEL.probeBroken,
        detail: `${PROBE_LABEL.probeBroken}:${common} —— 对方明确拒绝了我方这次请求(4xx),这是我方拨测打错了(方法 / 路径 / 参数),不是对方故障;对方可不可用这一行答不了。找研发改拨测,别去催对方`,
      };
    }
    return {
      status: 'down', label: PROBE_LABEL.down,
      detail: `${PROBE_LABEL.down}:${common} —— 玩家进不了该厅;这是对方侧或网络的故障,不是本机进程,也不是后台开关`,
    };
  }
  const flapping = h.fails > 0 ? ` · 最近 ${h.fails} 次失败,未到判定阈值 ${DOWN_THRESHOLD} 次` : '';
  return {
    status: 'up', label: PROBE_LABEL.online,
    detail: `${PROBE_LABEL.online}:上次拨测成功在 ${fmtAgo(age)}前 · 每 ${every}一次(${entry.how})${flapping}`,
  };
}


// ── EliteHubz 启动通道那一行(2026-09-05 task-20 追加,PO 验收当场发现)───────────
//
// 缘起:供应商被关闭时,这张卡照样显示「运行中 · 通道:真钱 · 近 24h 启动 3 次」——
// 而此刻玩家**一局都开不了**。旁边那张拨测卡知道开关关了,这张不知道:
// 判定只看「配没配齐」(`configured`),**全程不读开关**。
// 两张卡讲同一家供应商,一张说关了、一张说运行中 —— 运营信哪张?
//
// 改法与拨测行同一口径:开不了新局时转**中性档**并写明原因(`providerClosedWhy`),
// **不是 up、也不是红**。「运营主动关闭」是正常状态,按异常标黄的话这一行会永远黄着,
// 而一页里只要有一行永远黄的,整页就没人看了。
//
// ⚠️ **那两个数照常算**:近 24h 的启动次数与钱包回调是**过去发生的事实**,
// 与「此刻开不开得了」是两件事。关掉之后把它们藏起来,运营就查不了「关之前有没有人在玩」。

export interface EhChannelInput {
  /** 四态。 */
  state: IntegrationState;
  /** 关闭原因键(四档之一)或 null。 */
  disabledReason: string | null;
  /** 必填项齐不齐(`getProviderIntegration(p).configured`)。 */
  configured: boolean;
  /** 此刻走哪条通道(与 `/start` 传 `Demo` 同一个判定)。 */
  channel: EhChannel;
  /** 近 24h 铸出的启动令牌数;null = 读不到。 */
  launches: number | null;
  /** 近 24h 无缝钱包落库的交易数;null = 读不到。 */
  callbacks: number | null;
}

export interface EhChannelVerdict {
  /** **只有 `up` 与 `na` 两档**:两种通道都是正常状态,不许黄也不许红。 */
  status: Extract<CronStatus, 'up' | 'na'>;
  detail: string;
}

export function ehChannelVerdict(input: EhChannelInput): EhChannelVerdict {
  const n = (v: number | null) => (v === null ? '读不到' : String(v));
  const channelText = input.channel === 'demo'
    ? `${EH_CHANNEL_LABEL.demo}(不经钱包、不产生账本流水;玩家页面带「${EH_CHANNEL_LABEL.demo}」标识)`
    : EH_CHANNEL_LABEL.real;
  // 那两个数是历史,任何一档都照常给出(关掉之后运营正需要它们查「关之前有没有人在玩」)。
  const past = `近 24h 启动 ${n(input.launches)} 次 · 钱包回调 ${n(input.callbacks)} 笔`;
  if (!input.configured) {
    return { status: 'na', detail: 'EliteHubz 未接入(平台后台「游戏供应商」里必填项未配齐),没有启动可谈' };
  }
  if (input.state !== 'enabled') {
    return {
      status: 'na',
      detail: `${providerClosedWhy(input.state, input.disabledReason)} —— 玩家此刻开不了这家的新局(启动 / 钱包认证 / 下注拒);`
        + `在飞的派彩、结算照常。下面两个数是过去 24 小时的历史,照常统计:${past} · 开着时会走${channelText}`,
    };
  }
  return { status: 'up', detail: `通道:${channelText} · ${past}` };
}

// ── 定时任务表那一行的降级谓词(两家共用)──────────────────────────────────────

/**
 * 拨测任务**跑成功了**,但它测出对方是挂的 —— 「ok 不等于一切正常」的原型。
 * 喂的是任务 `run()` 的**真实返回形状** = `HealthState`(摊平的),不是 `HealthTransition`。
 * 2026-09-04 查出:此前 cryptogame 那条任务返回的是 `{ next, wentDown, recovered }`,
 * 而谓词读顶层 `downSince` —— 恒 null,**生产上这条黄灯从来没亮过**,单测喂的是摊平形状所以全绿(纪律 ②ˣ)。
 * 现在任务返回 `t.next`,谓词与 `test/cronDegraded.test.ts` 一起用状态机真实产出的形状钉住。
 */
export function probeDegraded(providerName: string): (summary: unknown) => string | null {
  return (summary) => {
    const h = summary as Partial<HealthState> | null | undefined;
    const downSince = typeof h?.downSince === 'string' && h.downSince ? h.downSince : null;
    if (!downSince) return null;
    const fails = typeof h?.fails === 'number' ? h.fails : 0;
    const lastError = typeof h?.lastError === 'string' && h.lastError ? h.lastError : null;
    const tail = lastError ? `,最近错误:${lastError}` : '';
    // 与 `probeVerdict` 同一条分岔:4xx 是我方打错了,报成「游戏方不可用」会让人去催对方(task-19)。
    if (h?.lastErrorKind === 'ourRequest') {
      return `${providerName} 拨测请求被对方拒绝:连败自 ${fmtIsoShort(downSince)} · 累计 ${fails} 次${tail} —— 这是我方拨测打错了(4xx),不是对方故障;这一行现在测不出对方状况,找研发`;
    }
    return `${providerName} 游戏方已判定不可用:连败自 ${fmtIsoShort(downSince)} · 累计 ${fails} 次 —— 玩家进不了三方厅${tail}`;
  };
}
