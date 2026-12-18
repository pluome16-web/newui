// 游戏状态的**口径层**(纯函数、无 IO、客户端安全)。
//
// ── 为什么状态不是一个枚举字段,而是由两条轴合成 ────────────────────────────
// 这两条轴的**变更者、变更频率、可逆性**完全不同,合成一个字段必然互相覆盖:
//
//   · `upstreamEnabled` = **对方的现实**。目录同步任务写(一天一轮):游戏从对方清单里
//     消失 → false;回到清单 → true。我方不写它。
//   · `enabled` = **我方的决定**。只有平台运营写,带原因与操作人。同步任务永不碰它。
//
// 合成一个字段的后果是:对方下架再上架,会把我方运营自己关掉的开关覆盖成开
//(这条判据 2026-08-17 接 EliteHubz 时就写在 schema 注释里,这里只是把它落成展示口径)。
//
// ── 玩家可见 = 四道闸全开 ──────────────────────────────────────────────────
//   我方开(enabled)· 对方开(upstreamEnabled)· 平台授权给该租户 · 租户已上架
// 本模块只回答前两道;后两道分别在授权面与上架面。
//
// ── 五态与它们的信号来源(P3 落地,2026-08-28)────────────────────────────
//
//   正常        两条轴都开
//   维护中       从对方清单消失 < 7 天       ← 自动,可逆
//   疑似退市     从对方清单消失 ≥ 7 天       ← 自动,可逆(只是提示去核实)
//   已退市       人工确认                    ← **只有人能按**,触发不可逆清理
//   平台停用     我方关闸                    ← 人工,带原因;**原因=上游维护时玩家端是遮罩**
//                                              (2026-08-29 用户拍板),其余原因整卡消失
//
// **中间三档的原始信号完全一样**:游戏从对方清单里消失了。对方接口不给区分
// (问卷 23a「单款游戏临时下架如何得知」至今未答),所以我方靠**时长**推断:
// `missingSince` 记下消失那一刻,超过阈值升级为「疑似」,再由人拍板成「已退市」。
//
// 自动的部分**到「疑似」为止**且完全可逆 —— 对方清单抽风少返回 500 款时,
// 自动升级只是把标签变橙,不动任何配置;跨到「已退市」才动配置,所以必须有人按。

/** 平台停用的原因档位(2026-08-28 用户拍板四档)。**停用必填**。 */
export const DISABLE_REASONS = [
  { key: 'maintenance', label: '上游维护' },
  { key: 'compliance', label: '合规风控' },
  { key: 'commercial', label: '商务结算' },
  { key: 'other', label: '其他' },
] as const;

export type DisableReasonKey = (typeof DISABLE_REASONS)[number]['key'];

/**
 * **停用原因里唯一走遮罩的那一档**(2026-08-29 用户拍板)。
 *
 * 「停用·上游维护」在玩家端显示**遮罩卡**(蒙层「维护中」,点不进去),
 * 其余原因(合规风控/商务结算/其他)仍是**整卡消失** —— 那些场景往往就是要它不出现。
 * 分流的理由:「上游维护」语义上就是「会回来」,而遮罩正是为会回来的游戏设计的;
 * 在此之前手工只有「停用=消失」,运营想主动标维护做不到。
 *
 * ⚠️ 这个常量同时喂两处:`visibleToPlayer`/`maskLabelOf`(纯函数)与
 * `listProviderGames` 的玩家口径 SQL(读侧过滤)。**两处必须引用同一个常量** ——
 * 各写一份字面量的话,SQL 放行了、纯函数说不可见(或反过来),遮罩卡时有时无。
 */
export const MASKED_DISABLE_REASON: DisableReasonKey = 'maintenance';

const REASON_LABEL = new Map<string, string>(DISABLE_REASONS.map((r) => [r.key, r.label]));

/** 原因键 → 中文。未登记的键**原样回落**,不吞掉 —— 吞掉的话历史数据会显示成空白。 */
export function disableReasonLabel(key: string | null | undefined): string {
  if (!key) return '未填原因';
  return REASON_LABEL.get(key) ?? key;
}

/** 疑似退市的判定阈值(2026-08-28 用户拍板 7 天)。
 *  **宁长勿短**:设短了频繁误报打扰运营,设长了只是确认退市晚几天,没有实际损失。 */
export const SUSPECTED_DELIST_DAYS = 7;

export type GameStateKey = 'ok' | 'maintenance' | 'suspected' | 'delisted' | 'disabled';

export interface GameStateRow {
  /** 我方总闸。自研游戏没有这个概念,传 undefined 视为开。 */
  enabled?: boolean;
  /** 对方现实。自研游戏没有这个概念,传 undefined 视为开。 */
  upstreamEnabled?: boolean;
  disabledReason?: string | null;
  /** 从对方清单消失的那一刻(ISO 串或 Date)。**判「维护中 vs 疑似退市」的唯一依据**。 */
  missingSince?: string | Date | null;
  /** 人工确认退市的时刻。非空 = 已退市。 */
  delistedAt?: string | Date | null;
}

export interface GameState {
  key: GameStateKey;
  label: string;
  /** antd Tag 的颜色;`undefined` = 默认灰(正常态不该抢眼)。 */
  color?: 'red' | 'orange' | 'gold';
  /** 一句「这是什么、该怎么办」。状态只报结论不给出路,运营下一步还是要来问人。 */
  tip: string;
}

/** 消失了多少天。`missingSince` 为空 → null(没消失,或历史行没打上锚)。 */
export function missingDays(row: GameStateRow, now: Date = new Date()): number | null {
  if (!row.missingSince) return null;
  const t = row.missingSince instanceof Date ? row.missingSince : new Date(row.missingSince);
  if (Number.isNaN(t.getTime())) return null;
  return Math.floor((now.getTime() - t.getTime()) / 86_400_000);
}

/**
 * 两条轴 → 展示状态。
 *
 * **平台停用优先于上游维护**:两者同时成立时显示「平台停用」——
 * 因为它是**我方的决定、要我方动手才能撤销**;显示成「维护中」会让运营等对方恢复,
 * 而对方恢复了它照样不可见(我方的闸还关着),且没有任何地方会报错。
 * 上游那一半写进 tip,不丢信息。
 */
export function gameStateOf(g: GameStateRow, now: Date = new Date()): GameState {
  const upstreamDown = g.upstreamEnabled === false;
  if (g.enabled === false) {
    const why = disableReasonLabel(g.disabledReason);
    // tip 按原因分流(2026-08-29):「上游维护」的停用玩家端是遮罩卡,不是消失 ——
    // 文案说错这半句,运营会去玩家端找一张「应该消失」的卡片。
    const playerSide = g.disabledReason === MASKED_DISABLE_REASON
      ? '玩家端显示「维护中」遮罩卡,点不进去。'
      : '全部租户的玩家都看不到、也打不开。';
    return {
      key: 'disabled',
      label: '平台停用',
      color: 'red',
      tip: `本平台已停用这款游戏(原因:${why})。${playerSide}`
        + (upstreamDown ? ' 同时对方清单里也没有它 —— 即使恢复本平台的开关,仍要等对方上架。' : '')
        + ' 租户的上架状态不受影响,重新启用后会原样回到玩家面前。',
    };
  }
  if (g.delistedAt) {
    return {
      key: 'delisted',
      label: '已退市',
      color: 'red',
      tip: '已人工确认这款游戏被供应商永久下线。它不会再回来,玩家端已完全移除。'
        + ' 目录里保留这一行是因为历史注单与返水流水都锚着它的游戏码,删行会打断账本。',
    };
  }
  if (upstreamDown) {
    const days = missingDays(g, now);
    const long = days !== null && days >= SUSPECTED_DELIST_DAYS;
    if (long) {
      return {
        key: 'suspected',
        label: '疑似退市',
        color: 'orange',
        tip: `已连续 ${days} 天不在供应商清单里(阈值 ${SUSPECTED_DELIST_DAYS} 天)。`
          + ' 多半是永久下线而不是维护 —— 请与供应商核实:确认下线就点「确认退市」,'
          + ' 仍在维护则无需操作,它回到清单后会自动恢复。玩家端仍看得到卡片,但被遮罩挡住、点不进去。',
      };
    }
    return {
      key: 'maintenance',
      label: '维护中',
      color: 'gold',
      // ⚠️ 这里**不许再写「对方恢复后会自动回来,无需任何操作」**(2026-08-28 用户指出)。
      // 那句话对一款已永久下线的游戏是假的,而在拆出「疑似退市」之前,这一档同时装着
      // 真维护、疑似退市、已退市三种现实 —— 说得越肯定,误导越大。
      tip: (days !== null ? `已有 ${days} 天不在供应商清单里。` : '不在供应商清单里。')
        + ` 可能是维护、升级,也可能是永久下线 —— 满 ${SUSPECTED_DELIST_DAYS} 天会自动升级为「疑似退市」提醒你核实。`
        + ' 玩家端仍看得到卡片,但被遮罩挡住、点不进去;租户的上架状态不受影响。',
    };
  }
  return { key: 'ok', label: '正常', tip: '我方与对方都正常。玩家能不能看到还取决于平台授权与租户上架。' };
}

/**
 * **玩家端看不看得到这张卡**(2026-08-28 用户拍板)。
 *
 * 维护中 / 疑似退市 → **留在大厅但遮住**:它们大概率会回来,整卡消失会让玩家以为
 * 「这个站的游戏在变少」;而遮罩明确说了原因,比凭空消失体面。
 * 已退市 / 平台停用 → **整卡移除**:前者不会回来了,后者是我方的决定(可能是合规原因),
 * 都不该继续摆在货架上。
 */
export function visibleToPlayer(g: GameStateRow, now?: Date): boolean {
  const k = gameStateOf(g, now).key;
  // 停用按原因分流(2026-08-29):「上游维护」→ 留在大厅(遮罩);其余 → 整卡消失。
  if (k === 'disabled') return g.disabledReason === MASKED_DISABLE_REASON;
  return k !== 'delisted';
}

/** **玩不玩得了**。只有正常态可玩 —— 遮罩挡住的那两档,直连地址也必须打不开。 */
export function playableByPlayer(g: GameStateRow, now?: Date): boolean {
  return gameStateOf(g, now).key === 'ok';
}

/** 遮罩上写什么。非遮罩态返回 null。 */
export function maskLabelOf(g: GameStateRow, now?: Date): string | null {
  const k = gameStateOf(g, now).key;
  // 疑似退市对玩家也只说「维护中」—— 「疑似退市」是给运营看的判定,
  // 对玩家说这个词只会让人以为这站要黄了。
  // 「停用·上游维护」同样只说「维护中」:是谁停的(我方还是对方)是运营的视角,
  // 玩家只需要知道「暂时玩不了、会回来」。
  if (k === 'maintenance' || k === 'suspected') return '维护中';
  if (k === 'disabled' && g.disabledReason === MASKED_DISABLE_REASON) return '维护中';
  return null;
}

/** 状态筛选的取值。`abnormal` = 非正常态(有信息量的是例外)。 */
export type GameStateFilter = 'all' | 'ok' | 'abnormal' | GameStateKey;

export function matchesState(g: GameStateRow, f: GameStateFilter | undefined): boolean {
  if (!f || f === 'all') return true;
  const k = gameStateOf(g).key;
  if (f === 'abnormal') return k !== 'ok';
  return k === f;
}

/** 每一档各多少款。**按全集算、不含状态条件本身** —— 与别的聚合同一条口径。 */
export function stateCounts(games: GameStateRow[]): Record<GameStateKey, number> {
  const out: Record<GameStateKey, number> = { ok: 0, maintenance: 0, suspected: 0, delisted: 0, disabled: 0 };
  for (const g of games) out[gameStateOf(g).key] += 1;
  return out;
}
