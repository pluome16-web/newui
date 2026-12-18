/**
 * 一次性运维动作:登记表 + 判定口径(纯层:无 IO、无 server-only,测试喂数据直接跑)。
 * PRD `docs/prd/2026-09-13-one-time-ops-watch.md`;探针(IO 层)在 `oneTimeOps.ts`。
 *
 * ── 它补的是哪个洞 ────────────────────────────────────────────────────────
 * 回填 / 迁移 / 物化 / 清理 / 手工建索引这类「某个库上必须有人跑一次」的动作,漏跑时零信号:
 * 页面正常、不报错,只是能力静默消失。2026-09-13 远端连续查出四条漏跑(分类迁移 · PP 退役清理 ·
 * 场馆物化 · 出款代币回填),全靠截图偶然发现(`docs/inventory/audit-2026-09-13-远端分类与一次性脚本.md`)。
 *
 * ── 判据:查现状,不记执行(PO 2026-09-13 定)────────────────────────────────
 * 每条登记一个只读探针,问库里「还剩多少没处理」,> 0 = 没做完。不记「跑过没有」:
 * 新装的库从来不需要跑,记执行会让它常亮;跑了一半的,记执行会把它当成做完。
 *
 * ── 三条口径 ──────────────────────────────────────────────────────────────
 * ① 查不了 = 判不了,绝不当成 0。当 0 就是把「探针坏了」显示成「做完了」。
 *    探针结果缺席(接线漏了一条)同样算判不了。
 * ② 「怎么做」只指交接文档 §3 的小节标题,不抄命令:抄一份必漂,而这类脚本分 dry-run 与写入两档,
 *    抄错一档就是直接写生产库。
 * ③ 登记项只在它查的那样东西从代码里删掉时才删(守卫退休条款 ①)。「所有实例早就是 0」不是理由 ——
 *    新拉起的自托管实例、从旧备份恢复出来的库,正是它要接住的对象。
 *
 * ── 为什么分类表要覆盖全部连库生产脚本 ─────────────────────────────────────
 * `PROD_OK_DB_SCRIPTS` 由 `test/testDbGate.test.ts` 按 import 闭包逼着维护(新脚本不登记就红),
 * 所以「它是不是一次性动作」挂在那份清单上才有人管。按「交接文档点没点名」取面的话,
 * 这次漏跑的三个脚本名字都不像回填 / 导入,下一个同形脚本照样漏。守卫 `test/oneTimeOps.test.ts`。
 */
import type { RuntimeNotice } from './deploymentConfig';

export type OpWhen = 'before-deploy' | 'after-deploy' | 'anytime';

export interface OneTimeOp {
  key: string;
  /** 人话标题,进提醒标题。 */
  title: string;
  /** 交接文档 §3 小节标题原文,去掉 markdown 强调符与代码引号(提醒文案不许带 markdown)。守卫断言 §3 里搜得到。 */
  heading: string;
  /** `scripts/` 下的脚本文件名;手工建索引的为 null。 */
  script: string | null;
  when: OpWhen;
  /** 前置:这些还没做完时,提醒里写「先做」。不隐藏后项 —— 隐藏会让人以为只欠一条。 */
  after: readonly string[];
  /** 「还剩 N <单位>」。 */
  unit: string;
}

export const ONE_TIME_OPS = [
  {
    // 红线①′ 撤销的前置排查(2026-09-19,PRD `2026-09-19-uncapped-cash-on-event`)。
    // **它与别的一次性动作方向相反**:多数是「上线后补数据」,这条是
    // **拆闸之前先看见有没有会突然开始发钱的存量行** —— 这种行今天被判 spec-invalid
    // 而停发,闸一撤当场开始发免打码现金。所以 `when: 'anytime'`(拆闸前就该跑),
    // 而不是 `after-deploy`。
    key: 'event-creditcash-rules', title: '有活动是「事件触发 + 免打码现金」(拆闸后会立刻开始发钱)',
    heading: '⚠️ 上线这一批之前:查一遍「事件触发 + 免打码现金」的存量活动(2026-09-19,红线①′ 撤销)',
    script: 'check-event-creditcash-rules.ts', when: 'anytime', after: [], unit: '条活动',
  },
  {
    key: 'multi-action-rules', title: '有活动因配了多个奖励动作已停发',
    heading: '⚠️ 上线这一批之前:查一遍「配了多个奖励动作」的活动(2026-09-11,积木台批 1)',
    script: 'check-multi-action-rules.ts', when: 'anytime', after: [], unit: '条活动',
  },
  {
    key: 'lottery-drawdate', title: '六合彩期次缺开奖日期',
    heading: '⚠️ 六合彩开奖日期:开奖日期回填随部署同批跑,年界折算可提前,之后每年元旦前要补一条映射(2026-09-12,战役「六合彩修复」T21)',
    script: 'lottery-drawdate-backfill.ts', when: 'after-deploy', after: [], unit: '期',
  },
  {
    key: 'lottery-yearboundary', title: '六合彩年界不是香港零点',
    heading: '⚠️ 六合彩开奖日期:开奖日期回填随部署同批跑,年界折算可提前,之后每年元旦前要补一条映射(2026-09-12,战役「六合彩修复」T21)',
    script: 'lottery-yearboundary-migrate.ts', when: 'before-deploy', after: [], unit: '条年界',
  },
  {
    key: 'idx-rebatevenue-gamecode', title: '场馆表缺「一款游戏一行」唯一约束',
    heading: '场馆表的 gameCode 唯一约束 —— 只有已经有这张表的库要人工跑(2026-09-08)',
    script: null, when: 'anytime', after: [], unit: '项',
  },
  {
    key: 'idx-user-playerno', title: '玩家编号缺唯一约束',
    heading: '⚠️ 唯一约束为什么要人工建一次(2026-08-29,玩家编号)',
    script: null, when: 'anytime', after: [], unit: '项',
  },
  {
    key: 'playerno-backfill', title: '老玩家没有玩家编号',
    heading: '⚠️ 唯一约束为什么要人工建一次(2026-08-29,玩家编号)',
    script: 'playerno-backfill.ts', when: 'after-deploy', after: ['idx-user-playerno'], unit: '个玩家',
  },
  {
    key: 'idx-chaintoken-payout', title: '每条链「只能有一个出款代币」的约束没建',
    heading: '⚠️ 出款代币的唯一索引要人工建一次(2026-09-02,第二轮盘点 #5)',
    script: null, when: 'anytime', after: [], unit: '项',
  },
  {
    key: 'payout-token-backfill', title: '在途提现单缺出款代币',
    heading: '⚠️ 出款代币的唯一索引要人工建一次(2026-09-02,第二轮盘点 #5)',
    script: 'payout-token-backfill.ts', when: 'after-deploy', after: [], unit: '笔',
  },
  {
    key: 'idx-account-ownerkey', title: '账户归属键约束没建',
    heading: '⚠️ 唯一约束要人工建一次(2026-09-01,账户归属键)',
    script: null, when: 'anytime', after: [], unit: '项',
  },
  {
    key: 'roundno-backfill', title: '老注单没有注单号',
    heading: '⚠️ 存量注单补注单号(2026-09-10,战役「注单编号与状态」T04)——必须在 T03 那版代码上线之后跑',
    script: 'roundno-backfill.ts', when: 'after-deploy', after: [], unit: '局自研注单',
  },
  {
    key: 'retire-referral-commission-dispatch', title: '已停用的旧返佣订阅者还有待投递的行',
    heading: '⚠️ 推广佣金改按有效投注按天结算:清掉旧返佣订阅者的待投递行(2026-09-17)——新代码上线之后跑一次',
    script: 'retire-referral-commission-dispatch.ts', when: 'after-deploy', after: [], unit: '行投递记录',
  },
  {
    key: 'referralcode-backfill', title: '老玩家的推广码还不是 10 位新格式',
    heading: '⚠️ 存量推广码换成 10 位(2026-09-11,返佣批)——新代码上线之后跑一次',
    script: 'referralcode-backfill.ts', when: 'after-deploy', after: [], unit: '个玩家',
  },
  {
    key: 'sweep-token-contract', title: 'Tron 归集记录的代币合约被转成了小写',
    heading: '归集记录的 Tron 代币合约回填(2026-09-04,只影响跑过 Tron 归集的实例)',
    script: 'sweep-token-contract-backfill.ts', when: 'anytime', after: [], unit: '条归集记录',
  },
  {
    key: 'pp-retire-cleanup', title: '已退役的 PP 直连游戏还留在库里',
    heading: '「PP 电子」退役后的库内清理(2026-09-04,task-18)——一次性,建议先备份',
    script: 'pp-retire-cleanup.ts', when: 'anytime', after: [], unit: '行',
  },
  {
    key: 'merge-legacy-categories', title: '旧一级分类(老虎机 / 桌游 / 快开)还在',
    heading: '分类管理页新旧两套分类并存的收口(2026-09-13)——一次性,只影响没跑过 8-28 分类迁移的库',
    script: 'merge-legacy-categories-2026-09-13.ts', when: 'anytime', after: ['pp-retire-cleanup'], unit: '行',
  },
  {
    key: 'materialize-venues', title: '租户的返水价目还在旧结构里,新读侧读不到',
    heading: '⚠️ 返水与打码改按场馆定价:切换之前必须先物化一次(2026-09-07 战役 T06 返水 / 2026-09-08 T11 打码)',
    script: 'materialize-venues.ts', when: 'before-deploy', after: ['merge-legacy-categories'], unit: '个租户',
  },
] as const satisfies readonly OneTimeOp[];

export type OneTimeOpKey = (typeof ONE_TIME_OPS)[number]['key'];

/** 已删除的旧返佣订阅者名(PRD 2026-09-17-referral-turnover-commission §3.3)。探针与清理脚本共用这一份。 */
export const RETIRED_REFERRAL_SUBSCRIBER = 'referral-commission';
/** 还算「欠着」的投递状态:待投 / 认领中 / 重试超限。 */
export const RETIRED_REFERRAL_DISPATCH_STATUSES = ['pending', 'processing', 'failed'] as const;

/** 是一次性动作,但不登记探针。脚本类进 `scripts`,守卫按它核分类覆盖;非脚本类 `scripts` 为空。 */
export const NOT_PROBEABLE: readonly { name: string; scripts: readonly string[]; why: string }[] = [
  { name: 'geoip:import', scripts: ['geoip-import.ts'], why: '已有信号在部署指南页(没导入 / 超 45 天),再登记一次就是同一件事两套判定' },
  { name: 'instance:setup', scripts: ['instance-setup.mjs'], why: '没做的话后台进不去,页面上的提醒没人看得到' },
  { name: 'seed', scripts: [], why: '同上:没有平台超管进不去后台' },
  { name: 'profile-backfill', scripts: ['profile-backfill.ts'], why: '没有判据(全量重算才知道写了几行);周期任务 profile-refresh 首轮跑完即覆盖,那条任务停跑已有超时判据' },
  { name: 'paypwd:require-backfill', scripts: ['paypwd-require-backfill.ts'], why: '运营关掉「提现必须支付密码」是合法选择,探针分不出没回填还是故意关,登记就是常亮' },
  { name: '8-28 分类迁移', scripts: ['migrate-categories-2026-08-28.ts'], why: '被 merge-legacy-categories 那条覆盖' },
  { name: '换钥重加密', scripts: ['reencrypt-secrets.ts'], why: '已有信号:服务状况页「加密配置读不出来」' },
  {
    name: '交接文档 §3 之外的存量迁移 / 回填',
    scripts: ['category-key-backfill.ts', 'geo-backfill.ts', 'rewards-backfill.ts', 'migrate-limits-narrow.ts', 'migrate-wagering-scope.ts'],
    why: '范围外:不在交接文档 §3 里,都是 7–9 月的存量动作。PO 2026-09-14 定不补',
  },
  {
    name: '线上 test1 六合彩测试期次删除', scripts: ['lottery-draw-purge-test1-2026-09-13.ts'],
    why: '只针对线上 test1 那 12 期测试数据(PRD 2026-09-13-lottery-test1-draw-purge),不是每个库都欠的动作;不在交接文档 §3 里',
  },
  {
    name: '线上 test1 孤儿场馆行删除', scripts: ['purge-orphan-venue-2026-09-14.ts'],
    why: '只针对线上 test1 那一行分类已被删的自动场馆(2026-09-14 已由 PO 执行完);不是每个库都欠的动作,不在交接文档 §3 里。同形态今后由删分类预演随删除一并收掉(PRD 2026-09-14-category-delete-venue-cleanup)',
  },
  { name: 'ProviderTransaction 带时间的索引', scripts: [], why: '不是静默失效(只影响快慢);db push 也建得出同名索引,探针分不出' },
  { name: '物化的打码那一半', scripts: [], why: '两种正常库会常亮:只有逐游戏非 0 覆盖的租户 · 非满额挂在已失效分组上的租户' },
];

/** 设计上连生产库、但不是一次性动作的脚本:库里没有「欠着」这种状态,按需手动跑。 */
export const NOT_ONE_TIME: readonly { scripts: readonly string[]; why: string }[] = [
  { scripts: ['tz-migration-parity.ts', 'tz-report-diff.ts', 'tz-report-smoke.ts'], why: '只读对拍 / 冒烟,迁机器或改报表口径时跑' },
  { scripts: ['ai-quality-probe.ts', 'ai-redline-probe.ts'], why: '换模型 / 改提示词之后跑的探针' },
  { scripts: ['cryptogame-recon.ts', 'features-export.ts'], why: '对账 CLI / 训练集导出' },
  {
    scripts: ['cryptogame-contract-probe.ts', 'cg-daily-scan.ts', 'cg-inbound-probe.ts', 'cg-launch-probe.ts', 'cg-mint-tokens.ts',
      'cg-raw-probe.ts', 'cg-repush-probe.ts', 'cg-security-probe.ts', 'cg-verify-rounds.ts'],
    why: '与游戏方联调的探针',
  },
  {
    scripts: ['probe-thirdparty-evidence.ts'],
    why: '链上独立取数只读探针(T7b):按需手动跑,验证第三方(TronScan / Etherscan)与同源(TronGrid / EVM 节点)对真实地址写出的观测是否一致,库里没有"欠着"这种状态',
  },
];

// ── 探针共用的常量(IO 层读;与对应脚本的一致性由 E2E「跑脚本之后探针归零」钉住)──────────────
/** `merge-legacy-categories-2026-09-13.ts` 收掉的三个旧一级分类。 */
export const LEGACY_CATEGORY_KEYS: readonly string[] = ['slots', 'table', 'crash'];
/** 已退役的 PP 直连在库里的 provider 键(EliteHubz 下的真 Pragmatic Play 是另一家,不是这个)。 */
export const RETIRED_PROVIDER_KEY = 'pragmatic';
/** PP 演示厅总闸的 SystemState 精确键。隔壁 `ehDemo.adminOn` 是活的,绝不用前缀匹配。 */
export const RETIRED_DEMO_SWITCH_KEY = 'ppDemo.adminOn';
/** 交接文档里手工建的几条约束 / 索引的名字,一字不差(换名字 Prisma 认不出它是那条约束)。 */
export const INDEX_NAMES = {
  rebateVenueGameCode: 'RebateVenue_tenantId_gameCode_key',
  userPlayerNo: 'User_playerNo_key',
  chainTokenPayout: 'ChainToken_one_payout_per_network',
  accountOwnerKey: 'Account_tenantId_type_currency_ownerKey_key',
} as const;

/** 一条探针的结果。`pending: null` = 判不了。 */
export interface ProbeResult {
  key: string;
  pending: number | null;
  /** 为省开销只查了「有没有」:提醒里数字写「至少 N」。 */
  atLeast?: boolean;
  /** 涉及的租户(slug)。 */
  tenants?: readonly string[];
  error?: string;
}

const MAX_TENANTS_SHOWN = 5;

const WHEN_HINT: Record<OpWhen, string | null> = {
  'before-deploy': '这一步本该在部署前做;现在补做,并核对这段时间受了什么影响',
  'after-deploy': '要在对应版本的代码上线之后做',
  anytime: null,
};

function titleOf(key: string): string {
  return ONE_TIME_OPS.find((o) => o.key === key)?.title ?? key;
}

/** 前置里还没做完的(判不了、结果缺席都算没做完 —— 与「判不了不当 0」同一口径)。 */
function pendingPrereqs(op: OneTimeOp, byKey: ReadonlyMap<string, ProbeResult>): string[] {
  return op.after.filter((k) => byKey.get(k)?.pending !== 0).map(titleOf);
}

/**
 * 服务状况页「运行期提醒」里的一次性动作条目。做完的不出;没做完与判不了各一条。
 */
export function oneTimeOpsNotices(results: readonly ProbeResult[]): RuntimeNotice[] {
  const byKey = new Map(results.map((r) => [r.key, r]));
  const out: RuntimeNotice[] = [];
  for (const op of ONE_TIME_OPS as readonly OneTimeOp[]) {
    const r = byKey.get(op.key);
    const where = `照交接文档 §3「${op.heading}」做`;
    if (!r || r.pending === null) {
      const why = r?.error ? `(${r.error})` : '(这一条这次没有被检查)';
      out.push({
        key: `oneTimeOps.${op.key}`, level: 'warn',
        title: `一次性动作判不了:${op.title}`,
        detail: `查不出这一步做没做完${why}。在修好之前请人工核一遍:${where}。`,
      });
      continue;
    }
    if (r.pending <= 0) continue;
    const tenants = r.tenants ?? [];
    const shown = tenants.slice(0, MAX_TENANTS_SHOWN).join('、');
    const more = tenants.length > MAX_TENANTS_SHOWN ? ` 等 ${tenants.length} 个租户` : '';
    const parts = [
      `还剩${r.atLeast ? '至少 ' : ' '}${r.pending} ${op.unit}${shown ? `(${shown}${more})` : ''}`,
      where,
    ];
    const pre = pendingPrereqs(op, byKey);
    if (pre.length) parts.push(`先做:${pre.join('、')}`);
    const hint = WHEN_HINT[op.when];
    if (hint) parts.push(hint);
    out.push({ key: `oneTimeOps.${op.key}`, level: 'warn', title: `一次性动作没做完:${op.title}`, detail: `${parts.join(' · ')}。` });
  }
  return out;
}

/**
 * 给每小时巡检任务的结论。**没做完的不让任务变黄**(页面提醒栏已逐条列出,任务行再黄一次就是一屏两处);
 * 任务只在「判不了」时降级 —— 那是它自己的问题:这一轮查没查成。告警两种都报。
 */
export function oneTimeOpsVerdict(results: readonly ProbeResult[]): { pending: string[]; unknown: string[]; detail: string } {
  const byKey = new Map(results.map((r) => [r.key, r]));
  const pending: string[] = [];
  const unknown: string[] = [];
  for (const op of ONE_TIME_OPS) {
    const r = byKey.get(op.key);
    if (!r || r.pending === null) unknown.push(op.key);
    else if (r.pending > 0) pending.push(op.key);
  }
  const say = (keys: string[]) => keys.map(titleOf).join('、');
  const detail = [
    pending.length ? `${pending.length} 条没做完:${say(pending)}` : '',
    unknown.length ? `${unknown.length} 条判不了:${say(unknown)}` : '',
  ].filter(Boolean).join(';');
  return { pending, unknown, detail: detail ? `${detail}。逐条的剩余数量与做法见服务状况页。` : '登记的一次性动作全部做完' };
}

/**
 * 探针报错时给提醒用的一行原因。**取最后一个非空行,不取第一行**:Prisma 的报错以换行开头、
 * 真正的原因(「表不存在」)在最后一行 —— 取第一行拿到空串,提醒就把「查不了」说成
 * 「这一条这次没有被检查」(E2E ③ 实撞)。带上 Prisma 错误码便于搜;去掉反引号(提示文案不带 markdown)。
 */
export function probeErrorText(e: unknown): string {
  const code = (e as { code?: unknown } | null)?.code;
  const msg = e instanceof Error ? e.message : String(e);
  const last = msg.split('\n').map((l) => l.trim()).filter(Boolean).pop() ?? '';
  const text = `${typeof code === 'string' ? `${code} ` : ''}${last}`.replace(/`/g, '').trim();
  return (text || '未知错误').slice(0, 160);
}

function asObj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** 旧五层(default / groups / vendors / subcats / games)里任一层配了 `rebate` 对象。 */
function hasRebateLayer(v: unknown, depth: number): boolean {
  const o = asObj(v);
  if (!o || depth > 3) return false;
  if (asObj(o.rebate)) return true;
  return Object.values(o).some((x) => hasRebateLayer(x, depth + 1));
}

/**
 * 场馆物化那条的判据:返水价目还在旧结构(`gamePlane.*.rebate`)而新结构 `config.rebate` 不存在。
 *
 * 不用脚本自己的「有改动」判据(`materialize-venues.ts` 的 `configChanged`):它对**任何**没有
 * `rebate` 块的租户都判有改动,从没配过返水的租户会被判成待做 —— 常亮。
 * 只判返水那一半:打码那一半会在正常库上常亮(见 `NOT_PROBEABLE`)。
 */
export function hasLegacyRebatePending(config: unknown): boolean {
  const c = asObj(config);
  if (!c) return false;
  if (c.rebate !== undefined && c.rebate !== null) return false;
  return hasRebateLayer(c.gamePlane, 0);
}
