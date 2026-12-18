// 后台操作员账号安全的**判定口径与文案**(无 IO、客户端安全;只依赖同为纯层叶子的文件 `lockNotice.ts`)。
// PRD `docs/prd/2026-09-20-operator-account-security.md`(战役「风控与审计整改」批 3 · T36)。
//
// ── 为什么单独成层 ────────────────────────────────────────────────────────
// 与 `loginDeviceSpec` / `approvalSpec` 同一模式:判定抽成纯函数,断言写在**行为**上,
// 而不是 grep 源码里出现过某个符号(纪律 ②ˣ)。本层只依赖零依赖的纯层叶子,所以后台的客户端组件
// (操作员管理页要在按钮上置灰并说明原因)也能直接引 —— 界面与接口读**同一份**判定,
// 各写一遍的形态是「界面说能点、点了服务端拒」或反过来。
//
// ── 四件事各自落在哪(别在别处再写一遍)──────────────────────────────────────
// ① 锁号后果的文案                     → `lockNotice`(发送在 `operatorLockAlert`)
// ② 陌生设备提醒的文案                 → `deviceAlertNotice`(判定在共享的 `loginDeviceSpec`,不在这里)
// ③ 超管强制两步验证的条件             → `mustBindTwoFactor`(第二个入参 = ⑥ 的开关结果,必填)
// ④ 替人重置两步验证的闸               → `operatorManageVerdict` / `resetTwoFactorVerdict`
//    (`operators/[id]` PATCH 与 `reset-2fa` 两条路由共用 `operatorManageVerdict`,三道闸只有这一份)
// ⑥ 后台两步验证开关(平台总开关 + 租户覆盖)→ `operator2faPolicy` / `loginRequiresTotp`(读取与写入在 `operatorTwoFactorPolicy.ts`)
// ⑤ 锁定期内拒绝登录时说的话           → `lockedRetryText`(转出自叶子文件 `lockNotice.ts`,与本文件里的 `lockNotice()` 函数不是一回事;约几分钟后可再试,分钟数只从解锁时刻算,不另写时长)
//
// 文案不写 markdown 记号、不写方位词(`test/noMarkdownLiterals.test.ts` 扫字面量)。

// ── ③ 强制两步验证 ─────────────────────────────────────────────────────────

/**
 * 强制态页头的话。**只有这一句**:页面(账号安全页)与守卫都读它。
 * 说的是**下一步做什么**,不是「出了什么错」—— 这是每个超管必经的一步,不是故障
 * (为什么必须绑,写在标题下面的说明里)。
 */
export const FORCE_BIND_NOTICE = '请先完成两步验证绑定';

/** `disable` 对超管的拒绝。它同时是账号安全页里「超管看不到关闭按钮」的那句解释。 */
export const SUPER_DISABLE_REJECT = '超级管理员的两步验证只能由另一位管理员替你重置';

/**
 * 这个操作员**此刻**是不是必须先去绑两步验证。
 *
 * **「超管」只认 `Operator.isSuper` 这一列**(PRD §-1 第 3 问):不认「挂了『超级管理员』角色名」
 * 那一路 —— 代码里 `isTenantSuper()` 与这一列有两套读法,两者今天结果相同,只有手工改角色才会分岔
 * (分歧登记在 PRD §10)。**别在这里换成 `isTenantSuper`。**
 */
export function mustBindTwoFactor(op: { isSuper: boolean; twoFactorEnabled: boolean }, twoFactorOn: boolean): boolean {
  return twoFactorOn === true && op.isSuper === true && op.twoFactorEnabled !== true;
}

// ── ⑥ 后台两步验证开关(2026-09-24,PRD `docs/prd/2026-09-24-operator-2fa-switch.md`)──────────
// 平台总开关存 `SystemState`(键见下),租户覆盖存 `Tenant.config.security.operator2fa`。
// **只在这里解析**:登录、共用外壳、两个账号安全页都拿 `operator2faPolicy` 的结果,不各自读配置。
// 默认开启(fail-closed):键缺失、值认不出、读取抛错,一律按「开启」。

export const OPERATOR_2FA_PLATFORM_KEY = 'operator2fa:enabled';

export type TenantOperator2faMode = 'on' | 'off';

/** 平台总开关:只有明确写成 `'0'` 才算关,其余(含缺失)都是开。 */
export function parsePlatformOperator2fa(raw: string | null | undefined): boolean {
  return raw !== '0';
}

/** 租户覆盖:只认 `'on'` / `'off'`,其余一律视为「跟随平台」(返回 null)。 */
export function parseTenantOperator2faMode(config: unknown): TenantOperator2faMode | null {
  if (!config || typeof config !== 'object') return null;
  const security = (config as Record<string, unknown>).security;
  if (!security || typeof security !== 'object') return null;
  const mode = (security as Record<string, unknown>).operator2fa;
  return mode === 'on' || mode === 'off' ? mode : null;
}

/** 这个操作员此刻的两步验证是否开启。平台侧操作员只看平台总开关,不受任何租户覆盖影响。 */
export function operator2faPolicy(input: {
  platformEnabled: boolean; tenantMode: TenantOperator2faMode | null; isPlatformOperator: boolean;
}): boolean {
  if (input.isPlatformOperator || input.tenantMode === null) return input.platformEnabled;
  return input.tenantMode === 'on';
}

/** 登录时要不要校验动态码:开关开着、且这个账号真的绑过。 */
export function loginRequiresTotp(op: { twoFactorEnabled: boolean; twoFactorSecret: string | null }, twoFactorOn: boolean): boolean {
  return twoFactorOn === true && op.twoFactorEnabled === true && !!op.twoFactorSecret;
}

/** 开关关闭时账号安全页页头的话。 */
export const OPERATOR_2FA_OFF_NOTICE = '后台两步验证已被平台关闭,登录暂不校验动态码;你在这里的绑定会保留,重新开启后恢复生效。';

/** 改开关的两个接口对非平台超管的拒绝。 */
export const OPERATOR_2FA_SWITCH_FORBIDDEN = '只有平台超级管理员能修改后台两步验证开关';

// ── ⑤ 登录被锁时的话 ────────────────────────────────────────────────────────
// 话术与「约几分钟」的算法**搬到了中性叶子文件 `lockNotice.ts`**(不是本文件里的 `lockNotice()` 函数)。
// 原因:TW6 起玩家侧登录等同形处也要用,玩家路由不该引后台的判定文件。这里只是**转出**,原来的导入路径与导出名一个都没变。
// 口径(分钟数只从「解锁时刻 − 此刻」算 · 向上取整至少 1 分钟 · 空 / 已过回落原句)写在 `lockNotice.ts` 头部。
export { LOGIN_LOCKED_FALLBACK, lockedRetryText } from './lockNotice';

// ── ④ 谁管得了谁 ───────────────────────────────────────────────────────────

/** 一个账号管理动作被挡下的三种原因。 */
export type ManageBlock = 'other-org' | 'super' | 'self';

export type ManageVerdict =
  | { ok: true }
  | { ok: false; block: ManageBlock; status: 400 | 403 };

/**
 * **账号管理动作的三道闸,只有这一份**:同组织 · 非超管不能动超管 · 不能动自己。
 * 判的顺序是有意的(与改造前 `operators/[id]` PATCH 里那三行逐字同序):先判「是不是你的组织」,
 * 再判「是不是超管」,最后才判「是不是自己」—— 顺序反了,跨组织的人会拿到「不能改自己」这种
 * 与事实无关的话。
 *
 * `tenantId`:平台账号是 `null`,租户账号是租户 id(与 `adminScope.isPlatform` 同源)。
 */
export function operatorManageVerdict(
  actor: { id: string; tenantId: string | null; isSuper: boolean },
  target: { id: string; tenantId: string | null; isSuper: boolean },
): ManageVerdict {
  if (target.tenantId !== actor.tenantId) return { ok: false, block: 'other-org', status: 403 };
  if (target.isSuper && !actor.isSuper) return { ok: false, block: 'super', status: 403 };
  if (target.id === actor.id) return { ok: false, block: 'self', status: 400 };
  return { ok: true };
}

/** 三种原因说给运营听的话。`edit` = 改账号(PATCH 原文,一字未改);`reset2fa` = 重置两步验证。 */
export function operatorManageMessage(block: ManageBlock, kind: 'edit' | 'reset2fa'): string {
  if (block === 'other-org') return '无权操作';
  if (block === 'super') return kind === 'edit' ? '无权修改超级管理员' : '只有超级管理员能重置超级管理员的两步验证';
  return kind === 'edit'
    ? '不能修改自己的账号(请联系其他管理员)'
    : '不能重置自己的两步验证(请联系其他管理员;自己的两步验证在「账号安全」里管理)';
}

/** 目标根本没开两步验证时的提示。**不写审计**(没有发生任何变化)。 */
export const RESET_NOT_ENABLED = '该账号没有开启两步验证,无需重置';
/** 原因没填。服务端校验,纯空白也拒(事后追责唯一能问的就是它)。 */
export const RESET_REASON_REQUIRED = '请填写重置原因';
/** 原因上限。审计 metadata 与站内信都会带它,不给上限会被灌进一大段文字。 */
export const RESET_REASON_MAX = 200;

export type ResetVerdict =
  | { ok: true; reason: string }
  | { ok: false; status: 400 | 403; message: string; /** 没开 2FA:提示但不留痕、也不算错误操作 */ noop?: boolean };

/**
 * 替人重置两步验证的**全部前置判定**(纯函数)。路由只把结论变成响应 / 写库。
 *
 * 顺序:三道账号闸 → 原因 → 目标有没有开 2FA。**最后一条放在最后**是有意的:
 * 一个没权限的人不该靠「该账号没开 2FA」这句话探出别的组织里谁开了 2FA。
 */
export function resetTwoFactorVerdict(args: {
  actor: { id: string; tenantId: string | null; isSuper: boolean };
  target: { id: string; tenantId: string | null; isSuper: boolean; twoFactorEnabled: boolean };
  reason: unknown;
}): ResetVerdict {
  const gate = operatorManageVerdict(args.actor, args.target);
  if (!gate.ok) return { ok: false, status: gate.status, message: operatorManageMessage(gate.block, 'reset2fa') };
  const reason = typeof args.reason === 'string' ? args.reason.trim() : '';
  if (!reason) return { ok: false, status: 400, message: RESET_REASON_REQUIRED };
  if (reason.length > RESET_REASON_MAX) {
    return { ok: false, status: 400, message: `原因最多 ${RESET_REASON_MAX} 个字` };
  }
  if (!args.target.twoFactorEnabled) return { ok: false, status: 400, message: RESET_NOT_ENABLED, noop: true };
  return { ok: true, reason };
}

/**
 * 操作员管理页里「重置两步验证」这颗按钮**要不要置灰、灰的理由是什么**。
 * 返回 `null` = 可点。**与服务端读同一份判定**:同组织由列表的取数范围保证(列表只列本组织),
 * 所以这里给两边同一个占位 `tenantId`,让 `operatorManageVerdict` 只剩「超管 / 自己」两道在起作用。
 */
export function resetTwoFactorGreyReason(
  me: { id: string; isSuper: boolean },
  target: { id: string; isSuper: boolean; twoFactorEnabled: boolean },
): string | null {
  const gate = operatorManageVerdict(
    { id: me.id, tenantId: null, isSuper: me.isSuper },
    { id: target.id, tenantId: null, isSuper: target.isSuper },
  );
  if (!gate.ok) return operatorManageMessage(gate.block, 'reset2fa');
  if (!target.twoFactorEnabled) return RESET_NOT_ENABLED;
  return null;
}

// ── 收件人(①②共用,口径只有一份)────────────────────────────────────────────

/** 「管理操作员」权限键。锁号 / 陌生设备提醒的收件人 = 本人 + 同租户持它的在职操作员。 */
export const OPERATOR_ALERT_PERMISSION = 'operators.manage';

export interface HolderRow { id: string; isSuper: boolean; perms: string[] }

/**
 * 从**在职**操作员里挑出持某权限的人。规则与 `approvals.holds` / `approverCount.countApprovers`
 * 同一句:**超管列为真 或 角色权限里有这个键**(租户超管自动持有全部租户域权限)。
 * 传进来的必须已经是「本租户、在职」—— 租户与在职这两道闸在取数那一步(`operatorAlertRecipients`),
 * 这里只做「谁持有」。
 */
export function pickHolders(ops: HolderRow[], perm: string): string[] {
  return ops.filter((o) => o.isSuper || o.perms.includes(perm)).map((o) => o.id);
}

/** 本人 + 持权限者,去重,本人在前。本人**不要求**持权限、也不要求在职(被锁的号本人要知道)。 */
export function alertRecipientIds(selfId: string, holderIds: string[]): string[] {
  return [selfId, ...holderIds.filter((id) => id !== selfId)]
    .filter((id, i, all) => all.indexOf(id) === i);
}

// ── ⑥ 操作员列表页的锁定状态(2026-09-21,战役「风控与审计整改」T-tw78 #15)──────
// 锁定账号在原来的操作员管理页显示绿色「正常」,与真的正常账号一模一样 —— 「状态」列只读
// `Operator.status`(ACTIVE/SUSPENDED),没有把 `lockedUntil` 这个字段考虑进来。这里只判定
// 「此刻是不是还在锁定窗口内」,列表页据此在 ACTIVE 档里再叠一个「已锁定至 HH:mm」的中间态,
// 不加解锁按钮(解锁能力明确排除在这一单之外,进 roadmap)。

/**
 * 这个账号**此刻**是不是还在锁定窗口内(与 `auth.ts#isLocked` 同一句判定,
 * 但那份文件带 `import 'server-only'`,客户端组件不能碰 —— 这里是给客户端组件用的等价物,
 * 判定逻辑一字不改,只是换了个不受 `server-only` 限制的家)。
 *
 * @param lockedUntil ISO 时刻串(接口给的是 `Date`,JSON 序列化后是字符串);没锁过是 null。
 * @param nowMs 当前时刻(测试传固定值;页面不传,默认真实 `Date.now()`——这是客户端组件的
 *        `useEffect` 后取数据,不是首屏服务端直出,不存在水合不一致的风险)。
 */
export function operatorIsLocked(lockedUntil: string | null | undefined, nowMs: number = Date.now()): boolean {
  if (!lockedUntil) return false;
  const t = new Date(lockedUntil).getTime();
  return Number.isFinite(t) && t > nowMs;
}

// ── ① 锁号文案 ─────────────────────────────────────────────────────────────

/** 锁号是从哪条路径触发的(审计 `metadata.via` 的取值)。三个调用点一个不能少。 */
export const LOCK_VIA = ['login_password', 'login_totp', 'change_password'] as const;
export type LockVia = (typeof LOCK_VIA)[number];

export function lockViaText(via: LockVia): string {
  if (via === 'login_totp') return '连续输错两步验证动态码';
  if (via === 'change_password') return '连续输错改密码时的当前密码';
  return '连续输错登录密码';
}

/**
 * 锁号通知。写明**谁的账号、因什么被锁、锁到几点、来源 IP(脱敏)**。
 * 不写 markdown、不写方位词;`untilText` 由调用方按租户时区格式化好传进来。
 */
export function lockNotice(args: {
  accountEmail: string; via: LockVia; untilText: string | null; ipMasked: string | null;
}): { title: string; body: string } {
  const until = args.untilText ? `${args.untilText} 之前无法登录` : '暂时无法登录';
  return {
    title: '后台账号已被临时锁定',
    body: [
      `后台账号 ${args.accountEmail} 因${lockViaText(args.via)},已被临时锁定,${until}。`,
      `来源 IP:${args.ipMasked ?? '未知'}`,
      '如果不是账号本人在操作,说明有人在尝试猜测口令,请联系管理员核查,并在解锁后立即修改密码。',
    ].join('\n'),
  };
}

// ── ② 陌生设备文案 ─────────────────────────────────────────────────────────

/**
 * 陌生设备 / 陌生国家登录提醒。**标题由调用方传进来**(用共享的 `loginDeviceSpec.alertTitle`,
 * 判定与措辞的分档只有玩家侧那一份);这里只拼「这是谁的账号 · 什么时候 · 从哪 · 什么设备」。
 */
export function deviceAlertNotice(args: {
  title: string;
  accountEmail: string;
  whenText: string;
  countryName: string | null;
  deviceLabel: string;
  ipMasked: string | null;
  newDevice: boolean;
  newCountry: boolean;
}): { title: string; body: string } {
  return {
    title: `后台账号${args.title}`,
    body: [
      `后台账号 ${args.accountEmail} 在 ${args.whenText} 有一次登录:`,
      `· 地点:${args.countryName ?? '未知'}${args.newCountry ? '(首次)' : ''}`,
      `· 设备:${args.deviceLabel}${args.newDevice ? '(首次)' : ''}`,
      `· 来源 IP:${args.ipMasked ?? '未知'}`,
      '',
      '是账号本人的话,忽略这条消息即可。',
      '不是本人的话,请立即修改密码并联系管理员。',
    ].join('\n'),
  };
}

// ── ④ 被重置者收到的话 ─────────────────────────────────────────────────────

export function resetNotice(args: {
  actorEmail: string; reason: string; wasSuper: boolean;
}): { title: string; body: string } {
  const next = args.wasSuper
    ? '你是超级管理员,重新登录后需要先绑定新的两步验证才能使用后台。'
    : '需要的话,可以在「账号安全」里重新开启。';
  return {
    title: '你的两步验证已被重置',
    body: [
      `管理员 ${args.actorEmail} 已重置你的后台账号的两步验证,原因:${args.reason}。`,
      `你在所有设备上的登录已下线,请重新登录。${next}`,
      '如果这不是你预期的操作,请立即联系其他管理员。',
    ].join('\n'),
  };
}
