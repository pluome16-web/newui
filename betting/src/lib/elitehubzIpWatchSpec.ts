/**
 * EliteHubz 两端 IP 变更的**判定口径**(纯函数、无 IO、无 `server-only`,单测直接喂数据跑;
 * 出口在 `elitehubzIpWatch.ts`)。游戏接入生产就绪战役 T16,2026-09-06。
 *
 * ── 要解决的形态 ──────────────────────────────────────────────────────────
 * IP 白名单是「配过一次就以为永远对」的东西,两个方向都会静默坏掉:
 *  · **入站**:对方换机房,回调来源 IP 变了 → 我方拒收(`ip_not_allowed`),玩家侧所有三方下注失败,
 *    日志里只有一行;
 *  · **出站**:我方换机器,出口 IP 变了 → 对方拒我方,`/start` 全 500、目录同步与拨测一起红,
 *    而红灯与「对方挂了」长得一模一样(上一战役 L-11)。
 * 所以两条告警**文案必须说得出「哪一端的 IP 变了、该找谁」**,标题里就带旧 → 新。
 *
 * ── 三条口径(与本项目「正常的不许黄」同源)───────────────────────────────
 * ① **首次没有旧值不告警**:第一次记下来的是基线,不是变化。
 * ② **相同则清**:告警不是 latch。新地址一旦被记为当前值,下一次同地址回调就把告警收掉,
 *    收掉那条消息的标题写的是「已稳定在 X」而不是重复一遍「变了」。
 * ③ **入站按「见过的地址集」判,不只按上一次**:对方有两个以上出口时来源会在几个地址之间来回切
 *    (聚合商常态),只比「上一次」会每一笔都告警一次、下一笔又清掉 —— 告警通道被刷成噪音。
 *    见过的地址不再告警;**新出现**的地址才是「变了」。集合上限 `KNOWN_INBOUND_MAX`,
 *    超了淘汰最久没见的 —— 对方真的一路换下去,最旧的那个再出现会再告警一次,这是接受的。
 *
 * ⚠️ **记录点只在验签之后**(路由侧的硬约束,守卫用 `regionFrom` 切验签之前那段钉住):
 * 验签之前记的话,任何人随手打一串伪造来源就能把告警通道刷满、把真实基线冲掉。
 * 代价是白名单**已配且不含新地址**时,对方换 IP 的那些回调在白名单闸就被拒了、到不了记录点 ——
 * 那种情形的信号仍是回调日志里的 `ip_not_allowed`(本单不改闸的顺序,见任务单「明确不做」)。
 */

import { fmtAgo } from './cronSpec';
import type { OpsAlert } from './opsAlertSpec';

// ── SystemState 里的两行 ────────────────────────────────────────────────────

export const EH_IP_STATE_KEY = {
  /** 最近一次**通过验签**的回调来源 IP。 */
  inbound: 'elitehubz:lastCallbackIp',
  /** 上次核对时本站点的出站 IP。 */
  egress: 'elitehubz:lastEgressIp',
} as const;

/** 入站见过的地址集上限(见文件头 ③)。 */
export const KNOWN_INBOUND_MAX = 8;

export interface IpRecord {
  /** 当前值。 */
  ip: string;
  /** 当前值从什么时候开始(ISO)。 */
  since: string;
  /** 上一个值;首次记录时为 null。 */
  prev: string | null;
  /** 见过的地址(含当前值),最近见到的在前;出站不用它,恒为 `[ip]`。 */
  known: string[];
  /** 出站那一行才有:值是从哪个配置项取到的。 */
  source?: EgressSource;
}

export function parseIpRecord(value: string | null | undefined): IpRecord | null {
  if (!value) return null;
  try {
    const v = JSON.parse(value) as Partial<IpRecord>;
    if (!v || typeof v !== 'object' || typeof v.ip !== 'string' || !v.ip) return null;
    const known = Array.isArray(v.known) ? v.known.filter((k): k is string => typeof k === 'string' && !!k) : [];
    return {
      ip: v.ip,
      since: typeof v.since === 'string' && v.since ? v.since : new Date(0).toISOString(),
      prev: typeof v.prev === 'string' && v.prev ? v.prev : null,
      known: known.includes(v.ip) ? known : [v.ip, ...known],
      ...(v.source === 'APP_EGRESS_IP' || v.source === 'FLY_PUBLIC_IP' ? { source: v.source } : {}),
    };
  } catch {
    return null;
  }
}

// ── 比对 ───────────────────────────────────────────────────────────────────

export type IpChange =
  | { kind: 'first' }
  | { kind: 'same' }
  | { kind: 'changed'; prev: string };

/**
 * 入站:与见过的地址集比(文件头 ③)。没有记录 → 首次;在集合里 → 相同;否则 → 变了(prev = 当前值)。
 */
export function compareInboundIp(prev: IpRecord | null, next: string): IpChange {
  if (!prev) return { kind: 'first' };
  if (prev.ip === next || prev.known.includes(next)) return { kind: 'same' };
  return { kind: 'changed', prev: prev.ip };
}

/**
 * 出站:只与上一次比。出口地址是我方自己的配置 / 平台注入值,一个进程里只有一个,
 * 不存在「几个值来回切」的常态 —— 来回切本身就该告警。
 */
export function compareEgressIp(prev: IpRecord | null, next: string): IpChange {
  if (!prev) return { kind: 'first' };
  if (prev.ip === next) return { kind: 'same' };
  return { kind: 'changed', prev: prev.ip };
}

/** 比对之后该落库的新记录。相同时只是把地址挪到集合最前(最近见到),`since` 不动。 */
export function nextIpRecord(prev: IpRecord | null, next: string, change: IpChange, now: Date, source?: EgressSource): IpRecord {
  const src = source ? { source } : {};
  if (change.kind === 'first' || !prev) return { ip: next, since: now.toISOString(), prev: null, known: [next], ...src };
  if (change.kind === 'same') {
    return { ...prev, known: [next, ...prev.known.filter((k) => k !== next)].slice(0, KNOWN_INBOUND_MAX), ...src };
  }
  return {
    ip: next,
    since: now.toISOString(),
    prev: change.prev,
    known: [next, ...prev.known.filter((k) => k !== next)].slice(0, KNOWN_INBOUND_MAX),
    ...src,
  };
}

// ── 出站 IP 从哪取 ──────────────────────────────────────────────────────────

export type EgressSource = 'APP_EGRESS_IP' | 'FLY_PUBLIC_IP';

/**
 * 出站 IP 的取值顺序:
 *  ① `APP_EGRESS_IP` —— 运维写的「报给对方加白的那个地址」,两种部署形态都认。Fly 上分配了
 *     静态出口(`fly machine egress-ip allocate`)之后也写这里,它才是对方真正看到的值;
 *  ② Fly 上退到 `FLY_PUBLIC_IP` —— 平台注入的**机器公网 IPv6**。它不是对方看到的 IPv4 出口,
 *     但机器被替换时它必变,所以拿它当「机器换了」的信号;文案里要说清这一层;
 *  ③ 都没有 → 取不到,页面写「未配置,无法检测」,不告警(没有值就没有比对)。
 */
export function resolveEgressIp(
  env: { APP_EGRESS_IP?: string; FLY_PUBLIC_IP?: string },
  platform: 'fly' | 'generic',
): { ip: string; source: EgressSource } | { ip: null; source: null } {
  const cfg = (env.APP_EGRESS_IP ?? '').trim();
  if (cfg) return { ip: cfg, source: 'APP_EGRESS_IP' };
  const fly = (env.FLY_PUBLIC_IP ?? '').trim();
  if (platform === 'fly' && fly) return { ip: fly, source: 'FLY_PUBLIC_IP' };
  return { ip: null, source: null };
}

// ── 告警文案(走 opsAlert 现成的节流;key 恒定,同一件事不会被当成新告警)──────

export const EH_INBOUND_IP_ALERT_KEY = 'elitehubz.callbackIpChanged';
export const EH_EGRESS_IP_ALERT_KEY = 'elitehubz.egressIpChanged';

const SERVICES_HREF = '/admin/services';

/** 入站变了:变的是**对方**打到我方的来源,该找**对方**确认、改的是**我方**的白名单。 */
export function inboundIpChangedAlert(prev: string, next: string, allowCsv: string | undefined): OpsAlert {
  const configured = (allowCsv ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const inList = configured.includes(next);
  const whitelist = configured.length === 0
    ? '白名单 ELITEHUBZ_ALLOWED_IPS 当前未配(闸不启用),这条只需知会,不用动作;等要配的时候,清单要包含新地址。'
    : inList
      ? `白名单 ELITEHUBZ_ALLOWED_IPS 已配且已含 ${next},回调没有被拒;若对方还有别的出口没进清单,下一个新地址来的时候会在白名单闸被拒。`
      : `白名单 ELITEHUBZ_ALLOWED_IPS 已配但不含 ${next} —— 按理这条回调该在白名单闸就被拒,能到这里说明来源是回环地址或闸被绕过了,请立刻核对清单与部署形态。`;
  return {
    key: EH_INBOUND_IP_ALERT_KEY,
    severity: 'warn',
    title: `EliteHubz 回调来源 IP 变了:${prev} → ${next};白名单若已配需要更新`,
    detail: `变的是对方(EliteHubz)打到我方的来源地址,不是我方出口。这条回调已通过签名校验,所以不是伪造。`
      + `处置:找 EliteHubz 对接人确认是否换了机房 / 出口;${whitelist}`
      + `见后台「服务状况」页 EliteHubz 卡的「入站最近来源 IP」行。`,
    href: SERVICES_HREF,
  };
}

/** 入站稳定(同一地址再次到达):收掉告警用的标题 —— 说的是「现在是什么」,不重复「变了」。 */
export function inboundIpStableAlert(ip: string): OpsAlert {
  return {
    key: EH_INBOUND_IP_ALERT_KEY,
    severity: 'warn',
    title: `EliteHubz 回调来源 IP 已稳定在 ${ip}(已记为当前值,不再提醒)`,
    detail: '',
    href: SERVICES_HREF,
  };
}

/** 出站变了:变的是**我方**出口,该**报给对方**加白名单。 */
export function egressIpChangedAlert(prev: string, next: string, source: EgressSource): OpsAlert {
  const via = source === 'FLY_PUBLIC_IP'
    ? `来源 FLY_PUBLIC_IP(Fly 注入的机器公网 IPv6,通常意味着机器被替换过;对方实际看到的 IPv4 出口请用 fly machine egress-ip list 核对,核对后把它写进 APP_EGRESS_IP)。`
    : `来源 APP_EGRESS_IP(运维配置的出口地址)。`;
  return {
    key: EH_EGRESS_IP_ALERT_KEY,
    severity: 'warn',
    title: `我方出站 IP 变了:${prev} → ${next} —— 要报 EliteHubz 加白名单`,
    detail: `变的是我方(本站点)打到 EliteHubz 的出口地址,不是对方。对方白名单里登记的还是旧值 ${prev}:`
      + `在对方把 ${next} 加进白名单并确认之前,/start 启动、目录同步、在线拨测都可能被对方拒`
      + `(表现是玩家点 EliteHubz 游戏报启动失败、拨测卡变红,而这与对方挂了长得一样)。`
      + `处置:把新地址报给 EliteHubz 对接人,对方确认后看拨测卡是否恢复。${via}`,
    href: SERVICES_HREF,
  };
}

export function egressIpStableAlert(ip: string): OpsAlert {
  return {
    key: EH_EGRESS_IP_ALERT_KEY,
    severity: 'warn',
    title: `我方出站 IP 已稳定在 ${ip}(已记为当前值,不再提醒)`,
    detail: '',
    href: SERVICES_HREF,
  };
}

// ── 服务状况页 EliteHubz 卡上的两行 ──────────────────────────────────────────

export interface EhIpLinesInput {
  inbound: IpRecord | null;
  /** 入站那一行最后一次写入(SystemState.updatedAt);没有行为 null。 */
  inboundSeenAt: Date | null;
  allowCsv: string | undefined;
  egress: IpRecord | null;
  egressNow: { ip: string; source: EgressSource } | { ip: null; source: null };
  now: number;
}

/** 两行,顺序固定:入站在前、出站在后。**纯文本**(进 antd `<Text>`,不许 markdown 星号)。 */
export function ehIpCardLines(i: EhIpLinesInput): [string, string] {
  const allow = (i.allowCsv ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const allowText = allow.length ? `白名单已配 ${allow.length} 项` : '白名单未配(闸不启用,只剩签名一层)';

  let inbound: string;
  if (!i.inbound) {
    inbound = `入站最近来源 IP:尚无记录(还没有通过签名校验的回调)· ${allowText}`;
  } else {
    const seen = i.inboundSeenAt ? `${fmtAgo(Math.max(0, i.now - i.inboundSeenAt.getTime()))}前` : '时间未知';
    const since = `自 ${fmtAgo(Math.max(0, i.now - Date.parse(i.inbound.since)))}前起`;
    const prev = i.inbound.prev ? `;此前 ${i.inbound.prev}` : '';
    inbound = `入站最近来源 IP:${i.inbound.ip}(最近一次 ${seen},${since}${prev})· ${allowText}`;
  }

  let egress: string;
  if (!i.egressNow.ip) {
    egress = '出站 IP:未配置,无法检测 —— 自托管请配 APP_EGRESS_IP(报给对方加白的那个地址);Fly 上分配静态出口后也写它';
  } else {
    const src = i.egressNow.source === 'FLY_PUBLIC_IP' ? 'FLY_PUBLIC_IP,机器公网 IPv6,非对方看到的 IPv4 出口' : 'APP_EGRESS_IP';
    const rec = !i.egress
      ? '尚未核对(下一轮拨测时记基线)'
      : i.egress.ip === i.egressNow.ip
        ? `与上次核对一致${i.egress.prev ? `;此前 ${i.egress.prev}` : ''}`
        : `与上次核对的 ${i.egress.ip} 不一致,下一轮拨测会告警`;
    egress = `出站 IP:${i.egressNow.ip}(来源 ${src})· ${rec}`;
  }
  return [inbound, egress];
}
