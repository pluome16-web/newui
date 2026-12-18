import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import { CONDITION_FIELDS } from './promoFields';

// 圈人维度注册表 —— **站内信群发与营销活动共用同一份「玩家维度」清单**(2026-08-05)。
//
// 为什么要有这个文件:两套圈人一直各写各的。营销活动能按 9 个玩家维度筛人
// (含流失分),站内信只有价值档 + 生命周期两个 —— 于是「把要流失的人捞回来」
// 这件事,发优惠能做、发一条挽留私信反而做不到。运营的解法是绕路:
// 去用户列表按流失分筛出来,一个个手动发。**能力是有的,只是没接到这一面。**
//
// **纯函数、零 IO**:where 片段由 `buildSegmentWhere` 现算,单测直接喂真实形状跑。
// 只 import `promoFields` 的字段白名单(**零依赖叶子模块**)—— 那是「两套必须对齐」的锚点。
// 不能引 `promoRules` 本体:它的依赖链上有 `node:crypto`,而圈人控件在客户端组件里,
// 打包会直接失败(2026-08-05 真构建炸过一次,typecheck 与单测都看不见这一类)。
//
// 判定口径与营销侧刻意保持一致,不许各写一套:
//   · 维内多选 = 或,维间 = 且,留空 = 不限
//   · **空值(null)不匹配任何条件** —— 流失分为 null 是「特征不足」不是 0,
//     SQL 的 `>=` / `<=` 天然把 null 排除,与营销侧「没数据的人不该被定向」同一条。

/** 数值区间。两端都可留空 = 该端不限。 */
export interface NumRange { min?: number | null; max?: number | null }

export interface Segment {
  valueBand?: string[];
  lifecycle?: string[];
  country?: string[];
  tags?: string[];
  vipLevel?: NumRange;
  checkinStreak?: NumRange;
  churnScore?: NumRange;
  daysSinceRegister?: NumRange;
}

export type SegmentKey = keyof Segment;

/**
 * **不做成可选条件的玩家维度,连同理由**。
 *
 * 这张表存在的意义是让「营销有、站内信没有」这件事必须**被显式决定**:
 * 下面那条守卫会拿营销的 `player.*` 白名单逐个来对,不在维度表也不在这张豁免表的,
 * 直接判红。加一个新维度的人躲不过去 —— 要么接进来,要么在这里写清为什么不接。
 */
export const SEGMENT_EXCLUDED: Record<string, string> = {
  // 群发的两道红线之一。做成可选条件 = 运营可以勾掉它给封禁账号发促销。
  status: '账号状态固定为「正常」,是不可关闭的红线,不做成筛选条件',
  // ── 账户当前状态四项(批 1,2026-09-18,PRD `2026-09-18-promo-p0-coverage` §3.3B)──
  // **不接的理由是同一条**,但必须逐项登记(合成一条的话,将来某一项接进来了、
  // 另外三项还在,这张表就说不清哪一项是有意不接的)。
  //
  // 理由:这张表生成的是**一条 `User` 上的 Prisma where**(`buildSegmentWhere`),
  // 而这四项一个都不在 `User` 表上 —— 余额在 `Account`、进行中打码在 `BonusGrant`、
  // 充过值在 `DepositOrder`、提过款在 `Transaction`。接它们不是「加一个维度」,
  // 是给圈人加一整套跨表聚合能力(而且每条都要能在几万人的人群上跑)。
  // 那是一个单独的决定,不该顺着活动那一批捎带进来。
  balanceCents: '余额不在 User 表上(在 Account),圈人要加跨表聚合能力 —— 单独立项,不在活动那一批里捎带',
  hasOpenWagering: '进行中的打码在 BonusGrant 上,同上:要跨表聚合才圈得出来',
  depositedEver: '有没有充值过要查 DepositOrder,同上:要跨表聚合才圈得出来',
  // 这一项还多一层:它的窗口是**本次结算周期**,而站内信群发压根没有「本期」这个量 ——
  // 就算接了跨表聚合,也得先回答「群发时那个窗口指的是哪一段」,那是产品决定。
  hasWithdrawnInWindow: '它的窗口是「本次结算周期」,而群发没有「本期」这个量 —— 接之前要先定窗口口径,那是产品决定',
  // 回归存送那两个(2026-09-20)。**照 `depositedEver` 的先例豁免,理由逐字同型**:
  // 一个要查 DepositOrder、一个要查 LoginEvent,都是跨表聚合,而那是单独一批的事
  // (本表头注写着:不该顺着活动那一批捎带进来)。
  //
  // ⚠️ **这两个维度对站内信其实很有用**(「给 30 天没充值的人发一条召回」是常见用法),
  // 所以豁免的意思是「还没做」而不是「不该做」—— 真要做的时候连同上面三条一起,
  // 一次把跨表聚合的能力建出来,别一条一条零敲碎打。
  daysSinceLastDeposit: '要查 DepositOrder 取最后一笔的时间,跨表聚合 —— 与 depositedEver 同一批单独立项',
  daysSinceLastLogin: '要查 LoginEvent 取最后一次登录,同上:跨表聚合才圈得出来',
};

type DimKind = 'multi' | 'range';

export interface SegmentDim {
  key: SegmentKey;
  /** 运营语言的名字。界面标签与审批摘要都取这里,**不许各写一份**。 */
  label: string;
  kind: DimKind;
  /** 一句话说清这个维度是什么 —— 界面上直接显示给运营看。 */
  hint: string;
  /** multi:固定值集(留空 = 自由输入,如国家/标签)。 */
  options?: { value: string; label: string }[];
  /** range:取值上下界(同时是 zod 的校验界)。 */
  numMin?: number;
  numMax?: number;
  /** range:两端的单位后缀,拼进审批摘要与历史条件列。 */
  unit?: string;
}

/**
 * 维度清单。**顺序即界面顺序**:前两个是既有的高频维度,放在最前面,
 * 其余进「更多条件」。加维度只改这一处 —— 界面、校验、审批摘要、历史条件列全部由它生成。
 */
export const SEGMENT_DIMS: SegmentDim[] = [
  {
    key: 'valueBand', label: '价值档', kind: 'multi',
    hint: '按充值与投注综合算出的价值分分档;「—」(空号)不在值集里 —— 没数据的人不该被定向',
    options: [
      { value: 'S', label: '价值 S 档' }, { value: 'A', label: '价值 A 档' },
      { value: 'B', label: '价值 B 档' }, { value: 'C', label: '价值 C 档' },
    ],
  },
  {
    key: 'lifecycle', label: '生命周期', kind: 'multi',
    hint: '玩家当前处于哪个阶段,由活跃与充值节奏推出',
    options: [
      { value: 'new', label: '新手' }, { value: 'inactive', label: '未激活' },
      { value: 'churned', label: '流失' }, { value: 'declining', label: '衰退' },
      { value: 'mature', label: '成熟' }, { value: 'growing', label: '成长' },
    ],
  },
  {
    key: 'churnScore', label: '流失分', kind: 'range', numMin: 0, numMax: 100, unit: '分',
    // 这一条正是做「合流」的直接动机:挽留活动能按它发钱,挽留私信却发不出去。
    hint: '越高越可能流失(0–100)。这是「要不要走」不是「危不危险」;分值未经真实历史训练,当参考不当结论。特征不足的玩家(显示「—」)不会被任何区间圈中',
  },
  {
    key: 'vipLevel', label: 'VIP 等级', kind: 'range', numMin: 0, numMax: 100, unit: '级',
    hint: '当前 VIP 等级(只升不降)',
  },
  {
    key: 'daysSinceRegister', label: '注册天数', kind: 'range', numMin: 0, numMax: 3650, unit: '天',
    hint: '距今注册了多少天。「最少 30 天」= 老玩家,「最多 7 天」= 新人',
  },
  {
    key: 'checkinStreak', label: '连续签到', kind: 'range', numMin: 0, numMax: 3650, unit: '天',
    hint: '当前连续签到天数',
  },
  {
    key: 'country', label: '注册地', kind: 'multi',
    hint: '按注册时的 IP 解析,只写一次(不随出差/VPN 变)。填两位国家代码,如 CN、JP',
  },
  {
    key: 'tags', label: '运营标签', kind: 'multi',
    hint: '人工打的运营标签,命中任意一个即算。禁止用它承载身份信息或风控结论',
  },
];

export const SEGMENT_KEYS = SEGMENT_DIMS.map((d) => d.key);
const DIM_BY_KEY = new Map<string, SegmentDim>(SEGMENT_DIMS.map((d) => [d.key, d]));

/** 营销侧 `player.*` 字段 → 本文件的维度键。两套对齐的守卫按它比对。 */
export function promoPlayerDimensions(): string[] {
  return CONDITION_FIELDS
    .filter((f) => f.startsWith('player.'))
    .map((f) => f.slice('player.'.length));
}

// ── 校验 ────────────────────────────────────────────────────────────────────
// zod 由注册表**生成**,不手写第二份 —— 手写的话加了维度而忘了放行,
// 表现是界面上勾得到、提交时被静默丢掉(圈人范围悄悄变大,发给了不该发的人)。

const MULTI_MAX = 20;
const FREE_VALUE = z.string().trim().min(1).max(32);

function dimSchema(d: SegmentDim): z.ZodTypeAny {
  if (d.kind === 'multi') {
    const item = d.options
      ? z.enum(d.options.map((o) => o.value) as [string, ...string[]])
      : FREE_VALUE;
    return z.array(item).max(MULTI_MAX);
  }
  const n = z.number().int().min(d.numMin ?? 0).max(d.numMax ?? Number.MAX_SAFE_INTEGER);
  return z.object({ min: n.nullish(), max: n.nullish() }).strict()
    // 上下界写反了要当场拒绝。放过去的话圈中人数恒为 0 —— 而「一个人都没圈到」
    // 与「这批人不存在」在界面上长得一模一样,运营会以为是画像没跑。
    .refine((r) => r.min == null || r.max == null || r.min <= r.max, {
      message: `${d.label}的下限不能大于上限`,
    });
}

export const SegmentSchema = z.object(
  Object.fromEntries(SEGMENT_DIMS.map((d) => [d.key, dimSchema(d).optional()])),
).strict() as z.ZodType<Segment>;

// ── where 构建 ──────────────────────────────────────────────────────────────

/** Prisma `UserWhereInput` 的子集。**显式列出每个键**,加维度时编译器会逼你回来补。 */
export interface SegmentWhere {
  tenantId: string;
  status: 'ACTIVE';
  riskBand: { not: string };
  valueBand?: { in: string[] };
  lifecycle?: { in: string[] };
  country?: { in: string[] };
  tags?: { hasSome: string[] };
  vipLevel?: { gte?: number; lte?: number };
  checkinStreak?: { gte?: number; lte?: number };
  churnScore?: { gte?: number; lte?: number };
  createdAt?: { gte?: Date; lte?: Date };
}

const DAY_MS = 86_400_000;

function rangeOf(r: NumRange | undefined): { gte?: number; lte?: number } | undefined {
  if (!r) return undefined;
  const out: { gte?: number; lte?: number } = {};
  if (r.min != null) out.gte = r.min;
  if (r.max != null) out.lte = r.max;
  return Object.keys(out).length ? out : undefined;
}

function listOf(v: string[] | undefined): string[] | undefined {
  const clean = (v ?? []).map((s) => s.trim()).filter(Boolean);
  return clean.length ? clean : undefined;
}

/**
 * 圈人条件 → 查询片段。**只有这一份** —— 预估人数与真实发送都调它,
 * 另写一份的话「审批人看到 500、实际发给 812」会静默发生,而两个数字都像是对的。
 *
 * 两道**不可关闭**的剔除(与营销引擎的硬闸是姊妹条款,不做成可选维度):
 *   · `status='ACTIVE'` —— 封禁/冻结账号不发;
 *   · `riskBand != 'high'` —— 合规红线从发钱层延伸到触达层,高风险玩家连促销消息也不定向。
 *
 * `now` 是入参而不是内部现取:注册天数要换算成注册时刻,而一个**会随调用时刻变**的
 * 查询条件没法被单测钉住(周期键那次 P0 就栽在「锚在此刻」上)。
 */
export function buildSegmentWhere(tenantId: string, seg: Segment, now: Date): SegmentWhere {
  const w: SegmentWhere = { tenantId, status: 'ACTIVE', riskBand: { not: 'high' } };

  const valueBand = listOf(seg.valueBand);
  if (valueBand) w.valueBand = { in: valueBand };
  const lifecycle = listOf(seg.lifecycle);
  if (lifecycle) w.lifecycle = { in: lifecycle };
  // 国家代码统一大写:库里存的是 ISO alpha-2 大写,运营手打小写会一个人都圈不到。
  const country = listOf(seg.country)?.map((c) => c.toUpperCase());
  if (country) w.country = { in: country };
  const tags = listOf(seg.tags);
  if (tags) w.tags = { hasSome: tags }; // 命中任意一个 = 维内「或」,与其余维度一致

  const vipLevel = rangeOf(seg.vipLevel);
  if (vipLevel) w.vipLevel = vipLevel;
  const checkinStreak = rangeOf(seg.checkinStreak);
  if (checkinStreak) w.checkinStreak = checkinStreak;
  const churnScore = rangeOf(seg.churnScore);
  if (churnScore) w.churnScore = churnScore;

  // **注册天数是反向的**:注册得越久,`createdAt` 越早。
  // 「至少 30 天」= 注册时刻 ≤ 30 天前;「至多 7 天」= 注册时刻 ≥ 7 天前。
  // 写顺手了就会把「找老玩家」变成「找新人」,而两边都能查出人来,零报错。
  const age = seg.daysSinceRegister;
  if (age && (age.min != null || age.max != null)) {
    const at: { gte?: Date; lte?: Date } = {};
    if (age.min != null) at.lte = new Date(now.getTime() - age.min * DAY_MS);
    if (age.max != null) at.gte = new Date(now.getTime() - age.max * DAY_MS);
    w.createdAt = at;
  }
  return w;
}

// ── 展示 ────────────────────────────────────────────────────────────────────

/** 这批条件是不是「谁都不限」(= 发给全体正常玩家)。 */
export function isUnrestricted(seg: Segment): boolean {
  return describeParts(seg).length === 0;
}

function labelOfValue(d: SegmentDim, v: string): string {
  return d.options?.find((o) => o.value === v)?.label ?? v;
}

function describeParts(segRaw: unknown): string[] {
  const seg = normalizeSegment(segRaw);
  const parts: string[] = [];
  for (const d of SEGMENT_DIMS) {
    const v = seg[d.key];
    if (d.kind === 'multi') {
      const list = listOf(v as string[] | undefined);
      if (list) parts.push(`${d.label} ${list.map((x) => labelOfValue(d, x)).join(' / ')}`);
    } else {
      const r = v as NumRange | undefined;
      if (!r || (r.min == null && r.max == null)) continue;
      const u = d.unit ?? '';
      if (r.min != null && r.max != null) parts.push(`${d.label} ${r.min}–${r.max}${u}`);
      else if (r.min != null) parts.push(`${d.label} ≥ ${r.min}${u}`);
      else parts.push(`${d.label} ≤ ${r.max}${u}`);
    }
  }
  return parts;
}

/**
 * 圈人条件 → 一句人话。审批摘要与群发历史的「圈人条件」列共用,不许各写一份
 * (审批人看到的条件与历史记录里的条件必须是同一句)。
 */
export function describeSegment(segRaw: unknown): string {
  const parts = describeParts(segRaw);
  return parts.length ? parts.join(' × ') : '不限(全体正常玩家)';
}

/**
 * 兼容读取历史批次的 `conditions`。
 *
 * 2026-08-05 之前落库的是 `{ valueBands: [...], lifecycles: [...] }`(复数键),
 * 之后是本文件的维度键。**存量批次是真实数据、要继续显示得出条件**,
 * 所以在读侧认两种形状 —— 而不是去改历史行(改历史 = 改一份已经发生过的记录)。
 */
export function normalizeSegment(raw: unknown): Segment {
  if (raw == null || typeof raw !== 'object') return {};
  const o = raw as Record<string, unknown>;
  const out: Segment = {};
  for (const d of SEGMENT_DIMS) {
    const v = o[d.key];
    if (v != null) (out as Record<string, unknown>)[d.key] = v;
  }
  // 历史形状:复数键。只在新键缺席时回落,避免两种键同时存在时打架。
  if (out.valueBand == null && Array.isArray(o.valueBands)) out.valueBand = o.valueBands as string[];
  if (out.lifecycle == null && Array.isArray(o.lifecycles)) out.lifecycle = o.lifecycles as string[];
  return out;
}

/**
 * 条件快照落库/写审计用。**只转类型,不转值** —— `Segment` 的每个字段本来就是
 * JSON 原生形状(字符串数组 / 数字对象),但它是具名接口、没有索引签名,
 * 而 Prisma 的 JSON 入参类型要求索引签名,直接传会红。
 */
export function segmentJson(seg: Segment): Prisma.InputJsonObject {
  return { ...seg } as Prisma.InputJsonObject;
}

export function dimByKey(key: string): SegmentDim | undefined {
  return DIM_BY_KEY.get(key);
}
