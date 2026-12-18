import {
  APPROVAL_ACTION_KEYS, DEFAULT_REQUIRED_APPROVERS, actionLabel, parseApprovalConfig, soloRelaxExit,
  type ApprovalConfig, type ApproverCounts,
} from './approvalSpec';
import { moneyGateOf } from './configAudit';
import type { WeakenedItem } from './controlWeakening';
import { LOTTERY_CONFIG_PREFIX, LOTTERY_DRAW_PREFIX, lotteryPathLabel } from './lotteryRelaxSpec';
// 「一项长什么样」的渲染住在 `tenantSaveResult`(那一份要被客户端组件 import,而本文件的引用闭包上
// 有 `node:crypto`,反过来 import 会让 `next build` 直接失败)。这里调它,保证审批页摘要与保存提示同一句话。
import { relaxItemText } from './tenantSaveResult';
import { DomainError } from './domainError';

// 「放松管控」的**拆分与比对口径**(战役「风控与审计整改」T13b,PRD
// `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.3「行为」段)。
// **纯函数、无 IO、无 `server-only`** —— 判定要能喂真实配置形状跑一遍,不能靠 grep 源码证明(纪律 ②ˣ)。
//
// ── 它做三件事 ────────────────────────────────────────────────────────────────
// ① **拆**:一次保存按叶子路径分成「立即生效」与「转审批」两堆 —— 收紧与无关改动照常落库,
//    放松的那几项在写库前**还原成改前值**(改前是「未设」的删掉那个键,不是写 `null`);
// ② **记**:转审批的那几项变成审批单的 payload(路径 → 改前值 → 改后值 + 给人看的展示串);
// ③ **比**:批准执行时在配置行锁内逐路径比对「当前值是不是还等于提交时的改前值」,
//    任一项被别人改过 → 整单作废并**点名是哪一项、现在是什么**(「批的是内容」,粒度改为逐路径)。
//
// ── 两条容易写错的地方,都在这里收口 ──────────────────────────────────────────
// · **路径里可能带点**:`approvals.required.withdrawal.approve` 的叶子键是 `withdrawal.approve`,
//   按 `.` 一刀切会变成四段、写进一个根本不存在的嵌套对象里(而且不报错)。分段只有 `configPathSegments` 一份。
// · **审批人数按有效值比,不按原始 JSON 值比**:配置里「缺这个键」与「显式写 1」生效完全一样
//   (`parseApprovalConfig`:缺失 / 非法 = 平台默认),按原始值比会把一张**没人动过**的单判成「被改过」而作废。

/**
 * 「放松管控」路径上的业务拒绝(已有在途单 / 批准时内容已变)。
 * **抛 `DomainError` 的子类,不抛裸 `Error`** —— 裸 `Error` 会被接口层当成未预期异常,
 * 变成 500 + 一句与事实无关的「服务器错误」,而真实原因被吞掉。
 */
export class ControlRelaxError extends DomainError {}

/** 一个叶子的取值结果。`set: false` = 那个键在配置里**不存在**(「未设」),与「值是 null」是两回事。 */
export interface LeafValue {
  set: boolean;
  value: unknown;
}

/** 审批单 payload 里的一项:路径 → 改前值 → 改后值 + 展示串。 */
export interface RelaxItem {
  path: string;
  label: string;
  /** 展示串(与审计里那一条同一个格式),给审批人看「从多少改到多少」。 */
  from: string;
  to: string;
  beforeSet: boolean;
  before?: unknown;
  afterSet: boolean;
  after?: unknown;
}

const APPROVALS_ENABLED = 'approvals.enabled';
const APPROVALS_REQUIRED_PREFIX = 'approvals.required.';

// ── 按前缀分派到存放位置(T13c)────────────────────────────────────────────────
/**
 * 一条放松路径的值**存在哪里**。三处各有各的行锁,执行器按这个分派:
 *  · `tenant`        —— `Tenant.config`(资金闸 / 风控规则 / 审批配置 / 托管国库与出款密钥);
 *  · `lotteryConfig` —— `LotteryConfig.plays`(六合彩默认赔率模板与限额);
 *  · `lotteryDraw`   —— `LotteryDraw.plays`(某一期的赔率与限额)。
 */
export type RelaxStore = 'tenant' | 'lotteryConfig' | 'lotteryDraw';

export interface RelaxTarget {
  store: RelaxStore;
  /** 在那个存放位置里的**相对路径**(租户配置就是路径本身)。 */
  rel: string;
  /** `lotteryDraw` 才有。 */
  drawId?: string;
}

/**
 * 路径 → 存放位置 + 相对路径。
 *
 * **判据是前缀,不是「路径里有没有 lottery 这个词」** —— 租户配置里将来真出现一个 `lottery.*` 键时,
 * 前缀是 `lottery.config.` / `lottery.draw.` 两个完整段,不会误伤。
 */
export function relaxTargetOf(path: string): RelaxTarget {
  if (path.startsWith(LOTTERY_CONFIG_PREFIX)) {
    return { store: 'lotteryConfig', rel: path.slice(LOTTERY_CONFIG_PREFIX.length) };
  }
  if (path.startsWith(LOTTERY_DRAW_PREFIX)) {
    const rest = path.slice(LOTTERY_DRAW_PREFIX.length);
    const i = rest.indexOf('.');
    if (i <= 0) throw new ControlRelaxError(`认不出这条本期赔率路径:${path}`);
    return { store: 'lotteryDraw', rel: rest.slice(i + 1), drawId: rest.slice(0, i) };
  }
  return { store: 'tenant', rel: path };
}

/** 这批项落在哪几个存放位置(执行器用它判「这张单是不是只碰一个地方」)。 */
export function relaxStoresOf(items: readonly { path: string }[]): RelaxStore[] {
  return [...new Set(items.map((i) => relaxTargetOf(i.path).store))].sort();
}

/** 本期赔率那一档:按 `drawId` 分组(一张单里理论上只有一期,但分组让「多期」也不会串行锁错行)。 */
export function groupRelaxItemsByDraw<T extends { path: string }>(items: readonly T[]): { drawId: string; items: T[] }[] {
  const by = new Map<string, T[]>();
  for (const it of items) {
    const t = relaxTargetOf(it.path);
    if (t.store !== 'lotteryDraw' || !t.drawId) continue;
    const arr = by.get(t.drawId) ?? [];
    arr.push(it);
    by.set(t.drawId, arr);
  }
  return [...by.entries()].map(([drawId, v]) => ({ drawId, items: v }));
}

/**
 * 提交这张放松单**需要什么权限**(T13c,给 T14 的「执行前重核提交人仍有提交权限」用)。
 *
 * 注册表里 `control.relax` 的 `submitPermission` 是 `settings.manage`(两个配置保存路由用的就是它),
 * 而六合彩那两个保存入口要的是 `lottery.manage` —— T14 一旦按动作名重核,六合彩来源的单会被**误判**成
 * 「提交人没有提交权限」而失败。所以判据按**路径前缀**给,而不是按动作名。
 */
export function submitPermissionOfRelax(items: readonly { path: string }[]): string {
  const stores = relaxStoresOf(items);
  return stores.every((s) => s === 'lotteryConfig' || s === 'lotteryDraw') && stores.length > 0
    ? 'lottery.manage'
    : 'settings.manage';
}

/**
 * 读 / 写一个叶子的方式。**租户配置与六合彩 plays 共用同一套拆分 / 比对 / 回写逻辑**,
 * 差别只在「路径要不要先剥掉前缀」—— 各写一遍的形态是两边的三态口径(未设 / null / 0)慢慢漂开。
 */
export interface LeafIO {
  read(obj: Record<string, unknown> | null | undefined, path: string): LeafValue;
  write(obj: Record<string, unknown>, path: string, v: LeafValue): void;
}

/** 租户配置:路径就是路径。 */
export const TENANT_LEAF_IO: LeafIO = {
  read: (o, p) => leafOf(o, p),
  write: (o, p, v) => writeLeaf(o, p, v),
};

/** 六合彩 plays:先剥掉 `lottery.config.` / `lottery.draw.<drawId>.` 前缀,再按点走。 */
export const PLAYS_LEAF_IO: LeafIO = {
  read: (o, p) => leafOf(o, relaxTargetOf(p).rel),
  write: (o, p, v) => writeLeaf(o, relaxTargetOf(p).rel, v),
};

/** 这条路径是不是审批配置那一段(它的取值与写入走 `parseApprovalConfig` 的有效值口径)。 */
export function isApprovalConfigPath(path: string): boolean {
  return path === APPROVALS_ENABLED || path.startsWith(APPROVALS_REQUIRED_PREFIX);
}

/**
 * 路径 → 对象里的层级段。
 *
 * **`approvals.required.<动作key>` 的动作 key 本身带点**(`withdrawal.approve` / `user.adjust` …),
 * 所以它只切成三段、最后一段整个是 key。其余路径没有带点的键(资金闸与风控规则的叶子都是单词),
 * 按 `.` 切即可。
 */
export function configPathSegments(path: string): string[] {
  if (path.startsWith(APPROVALS_REQUIRED_PREFIX)) {
    return ['approvals', 'required', path.slice(APPROVALS_REQUIRED_PREFIX.length)];
  }
  return path.split('.');
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * 取一条路径**此刻生效的叶子值**(用来与审批单里的改前值比对)。
 *
 * 审批配置那两类走 `parseApprovalConfig` 的有效值(缺失 / 非法 = 平台默认),其余路径取原始 JSON 值。
 */
export function leafOf(cfg: Record<string, unknown> | null | undefined, path: string): LeafValue {
  const c = cfg ?? {};
  if (path === APPROVALS_ENABLED) {
    return { set: true, value: parseApprovalConfig(c.approvals).enabled };
  }
  if (path.startsWith(APPROVALS_REQUIRED_PREFIX)) {
    const key = path.slice(APPROVALS_REQUIRED_PREFIX.length);
    const req = parseApprovalConfig(c.approvals).required;
    return { set: true, value: req[key] ?? DEFAULT_REQUIRED_APPROVERS };
  }
  let cur: unknown = c;
  for (const seg of configPathSegments(path)) {
    if (!isPlainObject(cur) || !(seg in cur)) return { set: false, value: undefined };
    cur = cur[seg];
  }
  return { set: true, value: cur };
}

/**
 * 把一条路径写回配置(原地改)。`set: false` = **删掉那个键**,不是写 `null` ——
 * 全站三态口径是「留空 = 回退平台默认 · 0 = 不限」,写 `null` 会把「未设」变成一个非法值。
 * 删到中间层空了就把空对象一并删掉(与 `PUT /api/admin/tenant` 里 `gameLimits` / `deposit` 的写法一致:
 * 保持「没配过」与「配成了默认值」可区分)。
 */
export function writeLeaf(cfg: Record<string, unknown>, path: string, v: LeafValue): void {
  const segs = configPathSegments(path);
  const chain: Record<string, unknown>[] = [cfg];
  for (let i = 0; i < segs.length - 1; i++) {
    const parent = chain[i];
    const seg = segs[i];
    const child = parent[seg];
    if (isPlainObject(child)) {
      // 拷一层再写,避免与调用方手里的旧快照共享引用
      const copy = { ...child };
      parent[seg] = copy;
      chain.push(copy);
    } else {
      if (!v.set) return; // 要删的键,父层本来就不在 —— 什么都不用做
      const created: Record<string, unknown> = {};
      parent[seg] = created;
      chain.push(created);
    }
  }
  const last = segs[segs.length - 1];
  const leafParent = chain[chain.length - 1];
  if (v.set) leafParent[last] = v.value;
  else delete leafParent[last];
  // 自底向上清掉被删空的中间层
  for (let i = chain.length - 1; i >= 1; i--) {
    if (Object.keys(chain[i]).length > 0) break;
    delete chain[i - 1][segs[i - 1]];
  }
}

/** 两个叶子值相不相等(未设 ≠ null;对象 / 数组按 JSON 比,与 `configAudit` 的 diff 同一口径)。 */
export function sameLeaf(a: LeafValue, b: LeafValue): boolean {
  if (a.set !== b.set) return false;
  if (!a.set) return true;
  if (a.value === b.value) return true;
  try {
    return JSON.stringify(a.value) === JSON.stringify(b.value);
  } catch {
    return false;
  }
}

/** 从一条放松判定结果造出审批单里的那一项。 */
export function relaxItemOf(
  w: WeakenedItem,
  before: Record<string, unknown> | null | undefined,
  next: Record<string, unknown> | null | undefined,
  io: LeafIO = TENANT_LEAF_IO,
): RelaxItem {
  const b = io.read(before, w.path);
  const a = io.read(next, w.path);
  return {
    path: w.path, label: w.label, from: w.from, to: w.to,
    beforeSet: b.set, ...(b.set ? { before: b.value } : {}),
    afterSet: a.set, ...(a.set ? { after: a.value } : {}),
  };
}

export interface SplitInput {
  /** 改前的完整配置(锁内读出来的那一份)。 */
  before: Record<string, unknown>;
  /** 本次保存想要的完整配置(全部改动都已应用)。 */
  next: Record<string, unknown>;
  /** 放松判定的结果(`controlWeakening.weakenedControls`,**拿完整配置算的**,不是截断后的变更清单)。 */
  weakened: readonly WeakenedItem[];
  /**
   * 「放松管控」这一类要不要审批 —— **按改前的审批配置判**。
   *
   * 用改后的判会留一个洞:同一次保存里先把总开关关掉,别的放松项就跟着直接生效了。
   * 反方向(闸原本关着、这次顺手开闸)按改前判 = 直接生效,那是对的:闸开之前本来就没有保护。
   */
  gateOpen: boolean;
  /** 每一类动作各有几个人批得了(`approvals.countApproversByAction`),判锁死出口用。
   *  **按动作分,不是一个总数** —— 批准权限按动作配,总数够不代表挡路的那一类有人批。 */
  approverCounts: ApproverCounts;
  /**
   * 叶子怎么读写。默认是租户配置;六合彩那两类传 `PLAYS_LEAF_IO`(路径要先剥前缀)。
   * **拆分 / 还原 / 比对只有这一份实现** —— 另写一份的形态是两边的三态口径慢慢漂开。
   */
  io?: LeafIO;
}

export interface SplitResult {
  /** 真正该写库的配置:转审批的那几项已还原成改前值。 */
  config: Record<string, unknown>;
  /** 转审批的项(闸关时为空)。 */
  pending: RelaxItem[];
  /** 放松但**直接生效**了的项:闸关时是全部,闸开时是走了单人锁死出口的那几条。 */
  applied: WeakenedItem[];
  /** 走了单人锁死出口的路径(要留痕 + 告警 + 通知审批人)。 */
  soloPaths: string[];
}

/**
 * 一次保存按叶子路径拆开。
 *
 * **不放松的部分永远立即生效** —— 不这么拆的话,一次同时含收紧与放松的保存会把收紧也一起押到批准之后,
 * 等于拖慢了加固(PRD §3.3)。
 */
export function splitWeakenedSave(input: SplitInput): SplitResult {
  const { before, next, weakened, gateOpen, approverCounts } = input;
  const io = input.io ?? TENANT_LEAF_IO;
  const config = structuredClone(next);
  const pending: RelaxItem[] = [];
  const applied: WeakenedItem[] = [];
  const soloPaths: string[] = [];
  if (!gateOpen) return { config, pending, applied: [...weakened], soloPaths };

  const prevApprovals = parseApprovalConfig(before.approvals);
  const nextApprovals = parseApprovalConfig(next.approvals);
  const seen = new Set<string>();
  for (const w of weakened) {
    if (seen.has(w.path)) continue; // 同一叶子只处理一次(判定理论上不该给重复路径,这里兜住)
    seen.add(w.path);
    if (soloRelaxExit(w.path, prevApprovals, nextApprovals, approverCounts)) {
      applied.push(w);
      soloPaths.push(w.path);
      continue;
    }
    pending.push(relaxItemOf(w, before, next, io));
    io.write(config, w.path, io.read(before, w.path));
  }
  return { config, pending, applied, soloPaths };
}

export interface PathMismatch {
  path: string;
  label: string;
  /** 提交时的改前值,展示串。 */
  expected: string;
  /** 现在的值,展示串。 */
  actual: string;
}

/** 展示一个叶子值(给作废文案用;「未设」与 `null` 分得开)。 */
function showLeaf(v: LeafValue): string {
  if (!v.set) return '未设';
  if (v.value === null) return 'null';
  if (typeof v.value === 'boolean') return v.value ? '开' : '关';
  if (typeof v.value === 'string') return v.value === '' ? '(空)' : v.value;
  if (typeof v.value === 'number') return String(v.value);
  try {
    return JSON.stringify(v.value) ?? String(v.value);
  } catch {
    return String(v.value);
  }
}

/**
 * 逐路径比对:提交时记的改前值,现在还是不是那个值。
 *
 * **每一条都要比**(不是比到第一条就返回)—— 作废文案要说清「是哪几项变了」,
 * 只比第一条的形态是「第二项被人改了却照样批准执行」。
 */
export function pathMismatches(
  cfg: Record<string, unknown> | null | undefined,
  items: readonly RelaxItem[],
  io: LeafIO = TENANT_LEAF_IO,
): PathMismatch[] {
  const out: PathMismatch[] = [];
  for (const it of items) {
    const expected: LeafValue = { set: it.beforeSet, value: it.beforeSet ? it.before : undefined };
    const actual = io.read(cfg, it.path);
    if (sameLeaf(expected, actual)) continue;
    out.push({ path: it.path, label: it.label, expected: showLeaf(expected), actual: showLeaf(actual) });
  }
  return out;
}

/** 作废文案:点名哪几项变了、现在是什么值。运营可见,**不写 markdown**。 */
export function mismatchMessage(bad: readonly PathMismatch[]): string {
  const parts = bad.map((m) => `${m.label}(提交时 ${m.expected},现在 ${m.actual})`);
  return `这几项在等审批期间被改过,原申请作废,请重新提交:${parts.join('、')}`;
}

/** 把审批单里的每一项写进配置(批准执行时用)。 */
export function applyRelaxItems(
  cfg: Record<string, unknown>,
  items: readonly RelaxItem[],
  io: LeafIO = TENANT_LEAF_IO,
): void {
  for (const it of items) {
    io.write(cfg, it.path, { set: it.afterSet, value: it.afterSet ? it.after : undefined });
  }
}

/** 审批页摘要:谁要把哪几项从多少改到多少。**不写 markdown**(审批页那一列不解析它)。 */
export function relaxSummaryText(items: readonly RelaxItem[]): string {
  if (items.length === 0) return '放松管控:没有具体项(申请内容为空)';
  return `放松管控 ${items.length} 项:${items.map(relaxItemText).join(';')}`;
}

/**
 * 被单人锁死出口放行的那几项,给运营 / 审批人看的一句话。
 * 「凑不齐」是这个出口存在的唯一理由,所以文案里必须说出来。
 */
export function soloExitNotice(items: readonly WeakenedItem[], approverCount: number): string {
  const names = items.map((i) => `${i.label} ${i.from} → ${i.to}`).join(';');
  return `审批设置已被单人直接修改(当前在职审批人 ${approverCount} 名,这几项原本要求的人数再也凑不齐,按防锁死出口放行):${names}`;
}

/** 供守卫与调用方使用:审批动作的全部 key(避免调用方再 import 一次 approvalSpec 只为这一件事)。 */
export const RELAX_APPROVAL_PATHS: readonly string[] = [
  APPROVALS_ENABLED,
  ...APPROVAL_ACTION_KEYS.map((k) => `${APPROVALS_REQUIRED_PREFIX}${k}`),
];

/** 供调用方判「这次要不要开单」。拆出来是为了让路由那一行读起来就是判据本身。 */
export function hasPendingRelax(r: SplitResult): boolean {
  return r.pending.length > 0;
}

export type { ApprovalConfig };

/**
 * 一条放松路径的中文名(告警条用)。
 *
 * **不在告警条里另建一张名字表** —— 资金闸与风控规则的名字只在 `configAudit` 的登记表里有一份,
 * 审批配置那两类的名字跟着动作清单走。各写一遍的形态是「审计里叫 A、告警条里叫 B」,
 * 而运营对不上这两处说的是不是同一件事。
 */
export function weakenedPathLabel(path: string): string {
  if (path === APPROVALS_ENABLED) return '审批闸总开关';
  if (path.startsWith(APPROVALS_REQUIRED_PREFIX)) {
    return `${actionLabel(path.slice(APPROVALS_REQUIRED_PREFIX.length))}所需审批人数`;
  }
  // 六合彩那两类不在 `GATES` 里(它们不是租户配置的叶子),名字跟着玩法清单走。
  if (path.startsWith(LOTTERY_CONFIG_PREFIX) || path.startsWith(LOTTERY_DRAW_PREFIX)) return lotteryPathLabel(path);
  return moneyGateOf(path)?.label ?? path;
}

/**
 * 「已有一张在等批」的拒绝话术。
 *
 * **时间说「多久以前」,不说绝对时刻** —— 服务端不知道运营的时区,而后台一切时刻都按租户时区显示
 * (`useAdminTime`)。直接把 `toISOString()` 塞进文案,运营看到的是一串 UTC:实机第一版就是这样,
 * 与页面上别处的时间对不上,他只能自己换算。相对时间没有这个问题,也与待审列表的「等待时长」同口径。
 */
export function relaxInFlightMessage(args: {
  by: string; requiredCount: number; createdAt: Date; now?: Date;
}): string {
  const ms = Math.max(0, (args.now ?? new Date()).getTime() - args.createdAt.getTime());
  const mins = Math.floor(ms / 60_000);
  const ago = mins < 1 ? '刚刚' : mins < 60 ? `${mins} 分钟前` : mins < 1440 ? `${Math.floor(mins / 60)} 小时前` : `${Math.floor(mins / 1440)} 天前`;
  return `已有一张放松管控申请在等 ${args.requiredCount} 人批准(${args.by} ${ago}提交),等它结了再提。只收紧的保存不受影响`;
}
