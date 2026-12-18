/**
 * 定时任务的「跑完了但没干成事」判据(**纯函数,无 IO,可直接喂数据跑**)。
 *
 * ── 这一层为什么存在(2026-08-06 三方游戏盘点)──────────────────────────────
 * 调度器原来只有一个判据:`run()` 抛没抛异常。而本项目几乎每条周期任务都**刻意**
 * 不让局部失败冒泡 —— 那是对的:一天拉不到不该打断另外六天,拉取挂了不该连带停掉
 * 保留期清理。代价是失败被降级成 summary 里的一个计数,而**没有任何东西在读那个计数**。
 *
 * 实撞三条:
 * • `cryptogame-order-pull` 两段各自 catch 成 `{error}` 返回 → 外层恒记 `ok: true`。
 *   对方接口挂一个月,注单表一条不涨,服务状况页全程绿灯。
 * • `cryptogame-daily-statement` 逐日失败计进 `res.failed` 后正常返回 → 同上。
 * • `promo-sweep-settle` 的 `failed` 字段注释原文写着「>0 = 有人该拿没拿到,且不会
 *   自动补 —— **必须有人看**」,而在此之前没有任何东西在看(纪律 ②:知识必须落到
 *   会红的东西上,写在注释里等于没写)。
 *
 * ── 为什么抽成独立模块而不是写在 `scheduler.ts` 的每条任务上 ────────────────
 * ① **可测**。`scheduler.ts` 的引用链上有 `server-only`,测试文件 import 它会在
 *    import 阶段整个中止(本仓库 2026-08-05 因此有 14 个测试文件覆盖为零)。
 *    判据留在那里 = 只能 grep 源码,而 grep 证明不了谓词此刻会不会返回非 null(纪律 ②ˣ)。
 * ② **改名不会静默失效**。按 job key 查表,守卫可以断言「表里每个 key 都是真任务」——
 *    而写成每条任务上的一个可选字段时,重构中删掉它没有任何东西会红。
 *
 * ── 写谓词的两条口径 ──────────────────────────────────────────────────────
 * • **只报异常,不报正常状态的一部分**。对方 `game/list` 返回全量游戏,「他有我没有」
 *   是常态;开关没开也是常态。按这些标黄会让某一行**永远**黄着 —— 而一页里只要有一行
 *   永远黄的,整页就没人看了(同一教训写在 `cryptogameHealth.ts` 文件头)。
 * • **服务层返回事实,这里下结论**。「几条算没干成」属于运维口径、会随监控需要调整;
 *   服务层不该替监控做这个判断。
 */

/** summary 是 `unknown`(每条任务形状不同);这两个助手免得 20 个谓词各写一遍类型断言。 */
function num(summary: unknown, key: string): number {
  const v = (summary as Record<string, unknown> | null | undefined)?.[key];
  return typeof v === 'number' ? v : 0;
}
function str(summary: unknown, key: string): string | null {
  const v = (summary as Record<string, unknown> | null | undefined)?.[key];
  return typeof v === 'string' && v ? v : null;
}
function bool(summary: unknown, key: string): boolean {
  return (summary as Record<string, unknown> | null | undefined)?.[key] === true;
}

/** 首例错误的尾巴 —— 没有它,「3 个租户失败」这句话无法开始排查。 */
function errTail(summary: unknown): string {
  const e = str(summary, 'firstError');
  return e ? `。首例:${e}` : '';
}
/** 逐项失败的首例。与 `errTail` 分开 —— 两层的排查方向不同(查租户 vs 查那几个人)。 */
function itemTail(summary: unknown): string {
  const e = str(summary, 'firstItemError');
  return e ? `。首例:${e}` : '';
}
/** 自动建场馆行的首例错误(与上面两个分开:它是目录同步 summary 里的第三个错误源)。 */
function venueTail(summary: unknown): string {
  const e = str(summary, 'venuesFirstError');
  return e ? `。首例:${e}` : '';
}

/**
 * 巡检类发钱任务的**逐项**失败(2026-09-05 盘点 #5)。
 *
 * 这几条任务的真实形状是「逐个玩家发钱」,而 08-11 那轮只数了**租户级** ——
 * 租户跑完没抛异常,`tenantErrors` 就是 0,判据读的又只有它。
 * 于是「这个租户里 30 个玩家的礼金没发」与「一切正常」在页面上完全同形。
 *
 * ⚠️ 计数侧已经把「幂等竞态输掉」排除在外(见 `sweepFailures.ts`),所以这里
 * 只要非零就是真的有人没拿到 —— **正常的一轮恒为 0,不会长期黄着**。
 */
function itemDegraded(summary: unknown, what: string): string | null {
  const n = num(summary, 'itemErrors');
  return n === 0 ? null : `${n} 个${what} —— 他们该拿的这一轮没拿到,不会自动补${itemTail(summary)}`;
}

/** 两层合并成一句:整租户塌了 + 租户跑完但有人没发出去。都没有 → null。 */
function joinDegraded(parts: Array<string | null>): string | null {
  const live = parts.filter((p): p is string => !!p);
  return live.length === 0 ? null : live.join(';');
}

/** 三条 VIP 礼金巡检的文案只差一个词,合并成一处免得三份各自漂。 */
function stipendDegraded(summary: unknown, what: string): string | null {
  const n = num(summary, 'tenantErrors');
  const tenantPart = n === 0 ? null : `${n} 个租户的 VIP ${what}发放失败 —— 这些租户的玩家该拿的礼金没到账,不会自动补${errTail(summary)}`;
  return joinDegraded([tenantPart, itemDegraded(summary, `玩家的 VIP ${what}没发出去`)]);
}
/**
 * 周 / 月礼金「本周期经验」重放时的场馆解析失败(T04,2026-09-13)。
 *
 * 失败时按 100% 系数算经验(方向不改),而经验决定礼金门槛 —— 系数不是 100% 的场馆里,
 * 玩家会被多算或少算,于是「该发的没发 / 不该发的发了」,已发出的不会自动更正。
 * 只挂在周 / 月两条上:生日礼与升级礼金补发不读周期经验,它们的 summary 里没有这个字段。
 * 尾巴**在分支之前取**(与 `venueTail` 同一个理由:形状契约的 Proxy 要观测得到它)。
 */
function xpVenueDegraded(summary: unknown, what: string): string | null {
  const n = num(summary, 'venueResolveErrors');
  const first = str(summary, 'venueFirstError');
  if (n === 0) return null;
  return `本周期经验重算时有 ${n} 次场馆归属查询失败 —— 涉及的注按 100% 系数算经验,`
    + `系数不是 100% 的场馆里玩家的「本周期经验」被多算或少算,${what}门槛可能判错(该发的没发、或不该发的发了),`
    + `已发出的不会自动更正${first ? `。首例:${first}` : ''}`;
}
function len(summary: unknown, key: string): number {
  const v = (summary as Record<string, unknown> | null | undefined)?.[key];
  return Array.isArray(v) ? v.length : 0;
}

import { SUSPECTED_DELIST_DAYS } from './gameStateSpec';
import { staleClosedRemedy, staleEnteredRemedy } from './lotteryDrawActions';
import { staleSettlingKind } from './lotteryTickSpec';
import { probeDegraded } from './providerProbeSpec';

import { OWNER_OF, ownerTag, type DegradedReader } from './cronDegradedOwner';
import { isInstanceMode } from './deploymentMode';

export type DegradedPredicate = (summary: unknown) => string | null;
/**
 * 表内谓词多收一个「读者」(D-307 / D-308,2026-09-18)。目前只有 `lottery-tick` 读它:
 * 中心托管下它的待录号 / 待审核 / 积压 / 卡住四档不进平台文案。其余谓词不看它,写成单参即可。
 */
type ReaderPredicate = (summary: unknown, reader: DegradedReader) => string | null;

/**
 * key = `scheduler.ts` 里的任务 key。没有条目的任务 = 「这条任务失败一定会抛异常」,
 * 由 `ok: false` 那条路径覆盖。
 *
 * 新增周期任务时的判据:**它的 summary 里有没有一个字段,非零时表示「该做的事没做成」?**
 * 有就必须在这里登记 —— 否则那个字段又是一个没人读的计数。
 * **同时要在 `cronDegradedOwner.ts` 声明处置方**(平台 / 租户),少了编译不过。
 *
 * ⚠️ **这张表里任何一句会进页面的字符串都不许有 markdown**(`**…**` / 反引号)。
 * 它们最后落在服务状况页的 antd `<Text>` 里,原样显示成字面星号 —— 2026-09-12 T03 实机撞到过。
 * 注释里写 markdown 没问题。守卫 `test/cronDegradedOwner.test.ts` 把每条喂摘要真跑,扫全部产出。
 */
const PREDICATES = {
  // 客户评级 · 每日批算(2026-09-14)。两种真降级:
  // ① 租户整体失败 —— 那些人的等级停在昨天,而页面上看不出来;
  // ② 配置解析失败回退了默认 —— **运营改的权重没生效**,而界面照常显示他改的值。
  // ⚠️ `shadowTenants` **刻意不入判据**:参考分布样本不足是新租户的**常态**,
  // 按它标黄会让某一行永远黄着,而一页里只要有一行永远黄的,整页就没人看了。
  'user-scoring-refresh': (s) => {
    const te = num(s, 'tenantErrors');
    if (te > 0) return `${te} 个租户的客户评级整体算失败 —— 他们的等级停在上一次的值`;
    const bad = num(s, 'configInvalidTenants');
    if (bad > 0) return `${bad} 个租户的评级配置解析失败、已回退默认 —— 运营改的权重没生效,而页面照常显示他改的值`;
    return null;
  },

  // 客户评级 · 月度评审。失败的后果是生效等级停在上个月 ——
  // 客服看的正是生效等级,停了不会有任何人主动发现。
  'user-scoring-review': (s) => {
    const te = num(s, 'tenantErrors');
    if (te > 0) return `${te} 个租户的月度评审失败 —— 生效等级停在上一期,客服看到的是过期的档`;
    return null;
  },

  // SGPay 订单兜底轮询(PRD §3.5)。两种真降级:①积压 —— 在途单排不进本轮
  // (每轮上限 200),回调丢失的单收敛变慢,也可能是有人刷单;②整轮全失败 ——
  // 网络断或凭据错,兜底整个失效,漏单风险。⚠️ notFound(10117 僵尸单)与
  // inprogress 是**正常态**,绝不入判据 —— 一张废单让这行永远黄着,整页就没人看了。
  'sgpay-order-poll': (s) => {
    const backlog = num(s, 'backlog');
    if (backlog > 600) return `${backlog} 张在途单排不进本轮轮询(每轮上限 200)—— 回调丢失的单收敛变慢;量异常放大时先查是否被刷单`;
    const scanned = num(s, 'scanned');
    const errors = num(s, 'errors');
    if (scanned > 0 && errors === scanned) return '本轮全部查询失败(网络或凭据)—— 回调丢失的单没人兜,存在漏单风险';
    return null;
  },

  // 历史明细归档(§3.4③):超保留期仍 PENDING 的彩票注单 = 卡单证据,归档刻意不删。
  // 它不会自愈(正常结算最迟开奖日就终态了),必须有人查 —— 静默跳过就永远没人知道。
  'detail-archive': (s) => {
    const stuck = num(s, 'stuckPending');
    return stuck > 0 ? `${stuck} 笔超保留期仍未结算的彩票注单被跳过 —— 这是卡单证据,不会自愈,需人工查(归档只删终态行)` : null;
  },

  // 风控档刷新(2026-08-26 补:此前 33 条任务里唯一"不是清理类却没有判据"的一条)。
  // **判据不是 `oldestBandChangeAgeHours`** —— 那个数只在档位真的变了时才动,
  // 稳定用户会让它无限增长,据它报黄会得到一行永远黄着的卡(详见 riskProfile 里的勘误)。
  // 真正会静默的形态是**空扫**:任务跑完、没抛错,却一个用户都没扫到 ——
  // 于是全站风控档停在旧值,而提现/下注的风控闸正是按档位放行的。
  'risk-band-refresh': (s) => {
    const tenants = num(s, 'tenants');
    const scanned = num(s, 'scanned');
    return tenants > 0 && scanned === 0
      ? `有 ${tenants} 个活跃租户,却一个用户都没扫到 —— 风控档从此停在旧值,而风控闸按档位放行`
      : null;
  },

  // 大表体积水位(§3.4):任一重表超过阈值 = 该启动分区/归档评估了。
  // 阈值 20GB:账本类到这个量级时,全量重算(rollup/audit)与无分区索引膨胀
  // 开始进入分钟级 —— 这不是"坏了",是「要开始做分区决策」的信号,所以是黄不是红。
  'table-size-watch': (s) => {
    const tables = (s as { tables?: Array<{ table?: unknown; gb?: unknown }> } | null)?.tables;
    if (!Array.isArray(tables)) return null;
    const over = tables.filter((t) => typeof t.gb === 'number' && t.gb >= 20);
    return over.length > 0
      ? `${over.map((t) => `${String(t.table)} 已 ${t.gb}GB`).join('、')} —— 超过 20GB 水位,按 data-model.md 的保留口径启动分区/归档评估`
      : null;
  },

  // 缺口理论为 0(emit 与业务同事务);非 0 = 有写入点漏了 emit。
  'promo-emit-backfill': (s) => {
    const total = num(s, 'total');
    return total > 0 ? `补回了 ${total} 条本该与业务同事务写入的事件 —— 这个数应恒为 0,非 0 说明有写入点漏了 emit` : null;
  },

  // 整轮失败被 catch 成正常返回值(与 cryptogame-order-pull 同形);
  // 未配置(skipped)不黄 —— 没接 EliteHubz 的实例上这条任务本来就该安静。
  'elitehubz-catalog-sync': (s) => {
    const err = str(s, 'error');
    if (err) return `目录拉取失败:${err} —— 大厅停在旧目录,对方新上/下架不再同步`;
    const unknown = num(s, 'skippedUnknownType');
    if (unknown > 0) return `有 ${unknown} 款游戏带未知 Type 被跳过 —— 对方加了新类型,映射表(elitehubz/spec.ts)要补`;
    // 对方给重复游戏码是常态(实测 27 个),**只记数不标黄** —— 报了这一行就永远黄着,
    // 而一页里有一行永远黄的,整页就没人看了。真正有害的是**两条记录算出的分类不一样**:
    // 目录同步按码 upsert、后写覆盖先写,顺序由对方返回决定,于是同一款落哪个分类是随机的,
    // 而分类决定返水分组。今天恒为 0(那两个 Category 在映射表里都没登记,回落同一档),
    // 所以它变黄的那一天一定是真出事了 —— 通常是有人给其中一个配了细分分类。
    const dupConflict = num(s, 'duplicateConflicts');
    if (dupConflict > 0) {
      return `对方返回里有 ${dupConflict} 个重复游戏码的两条记录算出了不同分类 —— 谁覆盖谁取决于对方返回顺序,`
        + '同一款游戏的分类会在两次同步之间跳变(分类决定返水分组)。查 elitehubz/spec.ts 的 EH_TYPE_SUBCATEGORY,'
        + '给这些码定一个唯一分类';
    }
    // 封面逐张失败刻意不冒泡(一张裂图不该打断整轮);大面积失败才是信号 ——
    // 通常 = 对方 CDN 挡了我方(如按 UA 拦)或换了域,表现是新游戏全部渐变兜底而零报错。
    // 阈值 100:正常轮次的 skipped 是个位数(个别空地址),不会误黄(正常的不许黄)。
    const covSkipped = num(s, 'coversSkipped');
    if (covSkipped > 100) return `${covSkipped} 张封面拉不下来 —— 疑似对方 CDN 拦截或换域,新游戏在大厅只有渐变兜底`;

    // ── 厂牌币种清单拉不到(2026-09-05,T15)──────────────────────────────
    // **必须报**,理由与别的黄灯不同:这一格黄的时候,上架的币种闸正**退在放行那一档**
    // (判不出来就放行,见 `providerVendorSpec.ts` 文件头)。fail-open 的代价只有在
    // 「有人看得见它退了」时才是可接受的 —— 没有这一行,它就退化成「没有闸」,
    // 而闸挡的是「对方按别的币种记账、金额差两三个数量级」。
    // 不会永远黄着:对方接口恢复的下一轮就自己好了。
    // ⚠️ **不按 `vendorsUnsupported` 报** —— 14 家里 13 家不含 USD 是对方的常态事实,
    // 按它标黄这一行会永远黄着,而一页里有一行永远黄的,整页就没人看了。
    if (num(s, 'vendorsFetchFailed') > 0) {
      return '厂牌币种清单没拉到 —— 上架的币种闸这段时间退到放行(判不出来就放行),'
        + '不支持本站结算币种的厂牌可能被上架。先查供应商接入面的连接,恢复后下一轮自动好';
    }

    // ── 游戏状态的异常水位(2026-08-29 加)──────────────────────────────────
    // 在此之前**状态链路没有任何主动信号**:疑似退市堆到 50 款、某厂商整体下线,
    // 运营不打开游戏库那一页就永远不知道。五态的自动部分到「疑似」为止、
    // 跨到「已退市」必须有人按 —— 而「有人按」的前提是有人被通知到。
    //
    // 口径(与文件头那两条一致):
    // · **疑似退市 >0 就报**。它不是常态:自动判据已经等满 7 天,且有明确的人工出口
    //   (与供应商核实 → 确认退市,或对方放回清单后自动恢复)。处理完就不黄了,
    //   不会变成「永远黄着的那一行」。
    // · **维护中要有阈值**。单款维护几天是常态,报了就会永远黄;
    //   **大面积同时维护**才是信号(通常 = 某个厂商整条线下线,而不是逐款维护)。
    //   阈值 50:目录 2361 款外部游戏,正常轮次的维护中是个位数到几十(正常的不许黄)。
    const susp = num(s, 'suspectedDelist');
    if (susp > 0) {
      return `${susp} 款游戏连续 ${SUSPECTED_DELIST_DAYS} 天不在供应商清单里(疑似永久下线)`
        + ' —— 玩家端是「维护中」遮罩卡、点不进去。去游戏库筛「疑似退市」逐款与供应商核实:'
        + '确认下线就点「确认退市」,仍在维护则无需操作';
    }
    const mnt = num(s, 'maintenance');
    if (mnt > 50) {
      return `${mnt} 款游戏同时处于「维护中」—— 数量远超常态,通常是某个厂商整条线下线`
        + '(而不是逐款维护)。去游戏库筛「维护中」按厂商看一眼是不是集中在一家';
    }

    // ── 自动建场馆行(2026-09-07,战役 T02)──────────────────────────────────
    // ⚠️ **不按 `venuesCreated` 判**:「这一轮没有新厂商、建了 0 行」是**常态**,
    // 按它标黄这一行会永远黄着(而一页里有一行永远黄的,整页就没人看了)。
    // 该报的是「该建却没建成」—— 那一批游戏在新模型里未归属 = 不返水 + 打码 0%,
    // 方向虽然是收紧的,但它不会自愈:没人来建,那批游戏永远拿不到返水。
    const vFail = num(s, 'venuesFailed');
    const vTenant = num(s, 'venuesTenantErrors');
    // 尾巴**在分支之前算**,不是懒到用时才取:这样形状契约那道守卫
    // (`cronDegradedShape`)的 Proxy 才观测得到 `venuesFirstError`,
    // 从而 tsc 会去核它真的在这条任务的返回类型顶层。留在分支里的话,
    // 改名把它写没了没有任何东西会红,表现是排查时那句「首例」永远是空的。
    const vTail = venueTail(s);
    if (num(s, 'venuesSweepFailed') > 0) {
      return '场馆行自动维护这一整轮没跑起来 —— 新厂商/新分类的游戏归不到场馆,'
        + `在新的返水模型里是不返水 + 打码 0%,而且不会自愈${vTail}`;
    }
    if (vFail > 0 || vTenant > 0) {
      const parts = [
        vFail > 0 ? `${vFail} 行场馆建不出来` : null,
        vTenant > 0 ? `${vTenant} 个租户整轮失败` : null,
      ].filter(Boolean).join(';');
      return `${parts} —— 落在这些格子里的游戏归不到场馆,新返水模型下是不返水 + 打码 0%,`
        + `不会自愈。去「返水场馆」页看哪几家厂商没有行${vTail}`;
    }
    // 回填自检:分类补完标识之后还有空的,说明写入被吞了 —— 那类分类下的游戏同样未归属。
    const keysEmpty = num(s, 'categoryKeysEmpty');
    if (keysEmpty > 0) {
      return `${keysEmpty} 个一级分类补完之后仍然没有稳定标识 —— 它们下面的游戏归不到场馆行`
        + '(不返水 + 打码 0%)。先手工跑一次 npx tsx scripts/category-key-backfill.ts 看它报什么';
    }
    return null;
  },

  // 会话清理(2026-08-29)。**只报「清完之后一行不剩」** —— 那说明保留期算错了
  // 或者 where 条件写反了,把有效会话也删了(表现是全站玩家被登出,而任务显示成功)。
  // 删了 0 行**不报**:那是常态(没有够老的行),按它标黄会让这一行长期亮着。
  'session-cleanup': (s) => {
    const remaining = num(s, 'sessionsRemaining');
    const deleted = num(s, 'sessionsDeleted');
    if (deleted > 0 && remaining === 0) {
      return `会话清理删了 ${deleted} 行之后一行都不剩 —— 多半是保留期算错或条件写反,`
        + '把还有效的会话也删了(玩家会被集中登出)。先看这条任务 summary 里的 keepDays';
    }
    return null;
  },

  // 目录一致性核对(2026-08-29)。判据全在 `catalogAuditSpec`,这里只把它的结论接出来 ——
  // **不在这里重算**:重算一遍的形态正是这个核对本身要防的「同一件事两处各写一遍」。
  'catalog-audit': (s) => {
    const level = str(s, 'level');
    if (level === 'ok' || !level) return null;
    // warn 与 critical 都标黄(告警通道那一层已经按 critical 分过流了)。
    // 这里报的是**结论原文**,不是「有 N 条问题」—— 后者要人再去别处查一次才知道是什么。
    return str(s, 'detail') ?? '目录一致性核对发现问题(详情缺失)';
  },

  // 两段各自 catch 成正常返回值,外层于是恒记 ok。一天只跑一次,挂了完全无声。
  //
  // 第三种形态(2026-09-05,T01):拉取**成功**,但对方 transactions 里没给押注字段
  // (betType / betValue)—— 四款游戏曾为空(r1 Q12),补齐后是否也在 transactions 里对方未答
  // (r16 §六)。服务层不把它当失败(整轮不该为此中断),落 `null` 并计进 `missingBetFields`;
  // 这里把它接成**黄灯** —— 否则表现与改造前一模一样:页面上押注一片空白、零报错。
  // `missingBetFields` 为 0 的一轮**不黄**:那是 r16 那一问的自然闭环,不是异常。
  'cryptogame-order-pull': (s) => {
    const o = s as { ingest?: unknown; pruned?: unknown } | null;
    const parts: string[] = [];
    const ingestErr = str(o?.ingest, 'error');
    const prunedErr = str(o?.pruned, 'error');
    const missing = num(o?.ingest, 'missingBetFields');
    // T02(2026-09-15,盘点 #20 · #13):下面三条原来不进判据 —— 字段定义处自己写着「必须出现在 summary 里,
    // 静默丢弃是最坏形态」,而没有任何东西在读。开工先量过本机 betting:对方日单营业额与我方逐日完全相等、
    // 最近一轮 unknownPlayer = 0,**不是常态非 0**,所以接成黄不会让这一行永远黄着。
    const unknownPlayer = num(o?.ingest, 'unknownPlayer');
    const malformed = num(o?.ingest, 'malformed');
    const missedDays = num(o?.ingest, 'missedDayCount');
    const missedFrom = str(o?.ingest, 'missedFrom');
    const missedTo = str(o?.ingest, 'missedTo');
    if (ingestErr) parts.push(`注单拉取失败(${ingestErr})`);
    if (missing > 0) parts.push(`押注字段缺席 ${missing} 条(对方 transactions 未返回 betType/betValue,已落空值 —— 客服看到的押注内容为空,去催 r16 §六那一问)`);
    if (unknownPlayer > 0) {
      parts.push(`对方注单里有 ${unknownPlayer} 条的玩家在我方查无此人,已丢弃 —— 这些注单没有落库,客服查不到。`
        + '去核对方是不是把别的环境 / 站点的注单发过来了');
    }
    if (malformed > 0) parts.push(`${malformed} 条注单缺交易号、下注时间或金额认不出,已丢弃 —— 对方响应形状变了?`);
    if (missedDays > 0) {
      parts.push(`${missedDays} 天超出补拉窗口(一轮最多往回补 7 天)没拉到对方注单:${missedFrom ?? '?'} 到 ${missedTo ?? '?'} —— `
        + '这几天的注单明细永久缺失(客服查不到押注内容);常驻进程停过这么久,要找对方单独要这几天的数据');
    }
    if (prunedErr) parts.push(`保留期清理失败(${prunedErr})`);
    return parts.length ? parts.join(';') : null;
  },

  // EliteHubz 注单拉取(T12)。**这是本项目最容易做假的一处判据**,所以口径写清楚:
  //
  // · **拉取失败不在这里** —— 它由 `runEhBetdataPull` 抛出去,调度器写 `ok: false` = **红灯**。
  //   `cryptogame-order-pull` 当年把拉取错 catch 成返回值,外层恒记 ok,对方接口挂一个月
  //   而服务状况页全程绿;这条任务不重复那个形态。这里只接**没抛、但没干成**的那半。
  // · `unknownPlayer > 0`:对方账上有一批局,`PlayerCode` 在我方查无此人 —— 那些局**没落库**。
  //   静默丢弃是最坏形态,所以它必须说出来。
  // · `tamperCount > 0`:已冻结(终态)的局再拉到不同金额,我方**没有覆盖**。
  //   这是「对方改了已经结清的历史」,要人去核。
  // · `malformed` / `missingBetTxn`:前者是丢了行,后者是落了行但连不回我方流水(勾对做不了)。
  // · **保留期清理失败**只黄不红:它不影响任何账,但不管的话表会悄悄涨。
  //
  // **正常的不许黄**:`skipped`(未配置的实例)、`nonTerminal > 0`(拉前一日时对方还没结的局
  // 是常态,见 elitehubzOrders.ts 文件头)、`dayFallback > 0`(对方没给 SettleDate 时的归日退回,
  // 与 cryptogame 同口径,只计数)—— 三者都不标黄,否则没接这家 / 每天都有在途局的实例上
  // 这一行会**永远**黄着,而一页里有一行永远黄的,整页就没人看了。
  'elitehubz-betdata-pull': (s) => {
    const o = s as { ingest?: unknown; pruned?: unknown } | null;
    const parts: string[] = [];
    const unknownPlayer = num(o?.ingest, 'unknownPlayer');
    const tamper = num(o?.ingest, 'tamperCount');
    const malformed = num(o?.ingest, 'malformed');
    const missingBetTxn = num(o?.ingest, 'missingBetTxn');
    const missedDays = num(o?.ingest, 'missedDayCount');
    const missedFrom = str(o?.ingest, 'missedFrom');
    const missedTo = str(o?.ingest, 'missedTo');
    const unparsedDates = num(o?.ingest, 'unparsedDates');
    const prunedErr = str(o?.pruned, 'error');
    if (unknownPlayer > 0) {
      parts.push(`对方账上有 ${unknownPlayer} 局的 PlayerCode 在我方查无此人 —— 这些局没有落库,`
        + '第二份账缺这一块,逐笔勾对会把它们漏掉。去核对方是不是把别的站点的局发过来了');
    }
    if (tamper > 0) {
      parts.push(`${tamper} 局已结清的注单被对方改了金额 —— 我方按「拉到即冻结」没有覆盖,`
        + '库里仍是首次拉到的值。这是对方改动历史账的信号,要与对方核实');
    }
    if (malformed > 0) parts.push(`${malformed} 局缺局号或金额认不出,已丢弃 —— 对方响应形状变了?`);
    // K-07(T02 · D-259):对方日期既不是 ISO 也不是「日/月/年 12 小时制」。认得出另一个字段的局照旧归日,
    // 两个都认不出的已按上一句丢弃 —— 两种情况都不许静默,归日可能错或整局没进第二份账。
    if (unparsedDates > 0) {
      parts.push(`${unparsedDates} 局的注单日期(Date / SettleDate)认不出格式 —— 这些局可能归错日或没有落库,`
        + '对方日期格式又变了?去看任务摘要里那一天的原始响应');
    }
    if (missingBetTxn > 0) {
      parts.push(`${missingBetTxn} 局在对方响应里一笔带交易号的交易都没有 —— 这些局连不回我方扣款流水,`
        + '逐笔勾对对它们无效。先核对方 Bet Data 的 Transactions 里到底给不给 TransactionId');
    }
    // 超期未拉到(T02,盘点 #13)。**只接这一档**:补拉窗口(7 天)之外的日子不会再被拉、
    // 也不会再被勾对(勾对只回看 3 天)—— 那才是「超期仍未核对」。窗口之内的「未核对」照旧不黄(见下方 UNCHECKED 那句)。
    if (missedDays > 0) {
      parts.push(`${missedDays} 天超出补拉窗口(一轮最多往回补 7 天)没拉到对方注单:${missedFrom ?? '?'} 到 ${missedTo ?? '?'} —— `
        + '这几天没有第二份账,也不会再被逐笔勾对;常驻进程停过这么久,要找对方单独要这几天的 Bet Data');
    }
    if (prunedErr) parts.push(`保留期清理失败(${prunedErr})—— 注单表会一直涨`);

    // ── 逐笔勾对(T13)。**只接 🔴,不接 🟡** ────────────────────────────────
    // 🔴 =「对方有我方没有」(对方记了一笔我方没记账)与「两边金额不等」——
    //    这两类才是钱可能少了/多了的信号。
    // 🟡 =「我方有对方没有」**刻意不标黄**:拉的时候对方还没结的局是常态(见
    //    elitehubzOrders.ts 文件头),按它标黄的话这一行**每天都黄**,而一页里有一行
    //    永远黄的,整页就没人看了 —— 真信号被埋在里面。它照样让当日落 DIFF,
    //    在结算页上看得见,只是不上告警面。
    // 「这一天没拉到对方单」(UNCHECKED)同样不标黄:新装的实例、还没开通的日子本来就是
    //    这一档;拉不到那一次由任务体抛错承担(红灯)。
    const rec = (s as { reconcile?: unknown } | null)?.reconcile;
    const recErr = str(rec, 'error');
    if (recErr) {
      parts.push(`逐笔勾对没跑成(${recErr})—— 注单拉回来了但没人去对,`
        + '对方多扣一笔、漏派一笔仍然看不出来');
    } else if (rec) {
      const theirsOnly = num(rec, 'theirsOnly');
      const amountDiff = num(rec, 'amountDiff');
      const txAnchor = num(rec, 'txAnchorMismatch');
      const otherLegs = num(rec, 'otherLegs');
      const zeroAmt = num(rec, 'theirsZeroAmount');
      if (theirsOnly > 0) {
        parts.push(`勾对:${theirsOnly} 局对方账上有、我方一分没记`
          + (zeroAmt > 0 ? `(其中 ${zeroAmt} 局对方金额全 0 —— 多半是促销赠额,我方还没实现那两个动词)` : '')
          + '。去结算页当日的差异清单看是哪几局');
      }
      if (amountDiff > 0) parts.push(`勾对:${amountDiff} 局两边金额不等 —— 逐局金额在当日对账单的 raw 里`);
      if (txAnchor > 0) {
        parts.push(`勾对:${txAnchor} 局两张表连不起来(对方交易号拼出的 txRef 在我方这一局里找不到)`
          + ' —— 这些局是靠局号对上的,金额相符也不能当已核');
      }
      if (otherLegs > 0) {
        parts.push(`勾对:${otherLegs} 局带 BET/WIN 之外的腿(退款族)—— 勾对结果对它们不作数,`
          + '本层不猜退款的方向。要它们进勾对,得先在日汇总里定下口径');
      }
    }
    return parts.length ? parts.join(';') : null;
  },

  // 一个推广人的补发失败不会打断整轮(下一个人与他无关),于是外层恒记 ok。
  // 而失败的含义是「他这一轮该拿没拿到」—— 下一轮会再试,但如果是稳定失败
  // (预算耗尽、配置坏了),它会**每天静默失败一次**直到有人看见。
  // 注意 `awarded > 0` **不标黄**:运营新增档位或推广人解封后本来就该补发,
  // 按它标黄会让这一行长期黄着,而一页里有一行永远黄的,整页就没人看了。
  'referral-milestone-sweep': (s) => {
    const failed = num(s, 'failed');
    return failed > 0 ? `${failed} 个推广人的里程碑补发失败 —— 他们该拿的这一轮没拿到` : null;
  },

  // `failedTotal` 是队列里**累计**的终态失败(不只本轮)→ 有发放永久没落地。
  'promo-dispatch': (s) => {
    const total = num(s, 'failedTotal');
    return total > 0 ? `投递队列里有 ${total} 条事件已判定终态失败 —— 对应的发放不会自动补` : null;
  },

  'promo-sweep-settle': (s) => {
    const parts: string[] = [];
    const failed = num(s, 'failed');
    const tenantErrors = num(s, 'tenantErrors');
    const budgetUnconfigured = num(s, 'budgetUnconfigured');
    const firstError = str(s, 'firstError');
    if (failed > 0) parts.push(`${failed} 人该拿返现没拿到(不会自动补)${firstError ? `,首例:${firstError}` : ''}`);
    if (tenantErrors > 0) parts.push(`${tenantErrors} 个租户整体结算失败`);
    if (budgetUnconfigured > 0) parts.push(`${budgetUnconfigured} 条规则没配预算 → 停发中`);
    return parts.length ? parts.join(';') : null;
  },

  // 出款条件清理(2026-09-11 积木台批 2)。**这一条要黄的不是「有没有清掉」** ——
  // 清掉多少是它的本职,按它标黄这一行会长期黄着。要黄的是 `truncated`:
  // 本轮打码义务扫到了上限(20000 行)还没扫完,说明待清队列在涨。
  //
  // ⚠️ 它**不影响放不放行** —— 提现那条路按现值现算,不读这个任务的成果
  // (口径在 `promoWithdrawalHolds.ts` 文件头③)。所以这里说的是「队列在涨,
  // 去看看是不是哪条活动把义务批量落给了所有人」,不是「有人被错误挡住」。
  // 把话说准很重要:说成资损会让运营去查一个根本不存在的事故。
  'promo-holds-sweep': (s) => {
    const truncated = (s as Record<string, unknown> | null | undefined)?.truncated === true;
    if (!truncated) return null;
    const scanned = num(s, 'scanned');
    return `本轮扫到上限(${scanned} 行)仍未清完待结的打码义务 —— 放行判定不受影响,但待清队列在涨,去看看是哪条活动批量落的`;
  },

  // ── 五条巡检类发钱/风控任务(2026-08-11 全平台盘点一次查出)────────────────
  //
  // 五条**形状完全一样**:for 每个租户 → try/catch,catch 是空的、任务从不抛异常 → 恒绿。
  // 而失败的形态是「那个租户的玩家这个月没收到钱」/「那个租户当轮零告警」。
  //
  // **这五条是「数同类」失败的直接证据**:当天早上刚给六合彩修过同一条,
  // 再往前 8-07 修 cryptogame 那两条时也没数到六合彩。三次全靠人记,三次全漏。
  // 所以这一轮同时装了结构守卫(见 `test/cronDegraded.test.ts`「发钱类任务必须有判据」),
  // 让第六条加进来时漏了会红。
  //
  // 文案分开写,不合并成「N 个租户失败」—— 运营看到的后果不同:
  // 返水/礼金是「玩家该拿的没拿到」,风控是「该看见的没看见」。
  //
  // 2026-09-05 盘点 #5 补第二层:逐组(用户×返水分组)失败原来是 `catch { continue; }`,
  // 租户不抛 → tenantErrors 恒 0 → 判据读不到 → 「这个租户里 30 个玩家的返水没发」全绿。
  // 推广佣金日结(2026-09-17):与返水日结同形。逐项 = 「推广人 × 结算日」没结成(或结完后的里程碑复查失败)。
  'referral-daily': (s) => {
    const n = num(s, 'tenantErrors');
    const tenantPart = n === 0 ? null : `${n} 个租户的推广佣金日结失败 —— 这些租户的推广人这一天的佣金一分没有,下个小时会重试(往前补 3 个推广开关开着的日子)${errTail(s)}`;
    return joinDegraded([tenantPart, itemDegraded(s, '「推广人×结算日」没结算成')]);
  },
  'rebate-daily': (s) => {
    const n = num(s, 'tenantErrors');
    const tenantPart = n === 0 ? null : `${n} 个租户的返水日结失败 —— 这些租户的玩家今天的返水一分没有,不会自动补${errTail(s)}`;
    return joinDegraded([tenantPart, itemDegraded(s, '「玩家×返水分组」没结算成')]);
  },
  // 链上独立取数 · TRON 同源(T7a)。**与上面几条不同,这条不发钱** —— 「核不了」
  // (节点没追上/翻页失败/覆盖不足)是任务的正常返回值(已写一行 ReconRun,不算失败,
  // 见 `chainEvidence.ts` 头部说明),按它标黄会让这一行长期黄着。这里只报**异常**:
  // 整个租户塌了(`tenantErrors`,连时区都没取到之类)或某条链某一轮没跑成
  // (`itemErrors`,没写下 ReconRun,下一轮会自然重试)。
  'chain-evidence-tron': (s) => {
    const n = num(s, 'tenantErrors');
    const tenantPart = n === 0 ? null : `${n} 个租户的链上独立取数整体失败 —— 这些租户这一轮的同源核对没跑,下个小时会重试${errTail(s)}`;
    return joinDegraded([tenantPart, itemDegraded(s, '「租户×链」这一轮取数异常中止(不是"核不了",是没跑成)')]);
  },
  // 加密充值链上勾对(T8a 第②段)。**与上面 `chain-evidence-tron` 同一条口径**:
  // 熔断("疑似批量异常"暂停建单)与"核不了"(继承取数层原因/无法归一化观测)都是
  // 判定的正常返回值(已写一行 `ReconRun`,已在熔断时写 `ReconCircuitBreak` 并告警),
  // 按它们标黄会让这一行长期黄着。这里只报**异常**(某个租户/某条链这一轮没跑成)。
  'crypto-recon-d01': (s) => {
    const n = num(s, 'tenantErrors');
    const tenantPart = n === 0 ? null : `${n} 个租户的加密充值链上勾对整体失败 —— 这些租户这一轮 D01 判定没跑,下个小时会重试${errTail(s)}`;
    return joinDegraded([tenantPart, itemDegraded(s, '「租户×链」这一轮 D01 判定异常中止(不是"核不了"或"熔断",是没跑成)')]);
  },
  // 地址余额筛查与冻结检查(T8d)。与 `crypto-recon-d01` 同一条口径:「覆盖存疑」(不建单)、「核不了」
  // (取余额失败 / 预算没轮到,已写一行 `ReconRun`,覆盖率与原因在那一行里)与熔断都是判定的正常返回值,
  // 按它们标黄会让这一行长期黄着。这里只报**异常**(某个租户 / 某个「租户×链」这一轮没跑成)。
  'crypto-recon-d04': (s) => {
    const n = num(s, 'tenantErrors');
    const tenantPart = n === 0 ? null : `${n} 个租户的地址余额筛查整体失败 —— 这些租户这一轮 D04 没跑,下个小时会重试${errTail(s)}`;
    return joinDegraded([tenantPart, itemDegraded(s, '「租户×链」这一轮 D04 余额筛查异常中止(不是"核不了"或"熔断",是没跑成)')]);
  },
  // 法币逐笔复核(T10a)。与 `crypto-recon-d01` 同一条口径:熔断与"核不了"(查单失败 / 对方状态认不出 /
  // 本轮预算用尽)都是判定的正常返回值(已写一行 `ReconRun`,覆盖率与原因在那一行里),按它们标黄会让这一行
  // 长期黄着。这里只报**异常**(某个租户 / 某个窗口这一轮没跑成)。
  'fiat-recon-d05': (s) => {
    const n = num(s, 'tenantErrors');
    const tenantPart = n === 0 ? null : `${n} 个租户的法币逐笔复核整体失败 —— 这些租户这一轮 D05 复核没跑,下个小时会重试${errTail(s)}`;
    return joinDegraded([tenantPart, itemDegraded(s, '「租户×窗口」这一轮 D05 复核异常中止(不是"核不了"或"熔断",是没跑成)')]);
  },
  // 法币余额粗核(T10c)。同一条口径:余额快照没拍成(已记来源健康表,下一小时重试)与窗口「核不了」
  // (缺快照 / 手续费未知)都是正常返回值,已落结论行,按它们标黄会让这一行长期黄着。这里只报**异常**
  // (某个租户 / 某个「租户×通道」这一轮没跑成)。
  'fiat-recon-d06': (s) => {
    const n = num(s, 'tenantErrors');
    const tenantPart = n === 0 ? null : `${n} 个租户的法币余额粗核整体失败 —— 这些租户这一轮 D06 没跑,下个小时会重试${errTail(s)}`;
    return joinDegraded([tenantPart, itemDegraded(s, '「租户×通道」这一轮 D06 余额快照或粗核异常中止(不是"核不了",是没跑成)')]);
  },
  // 准调节表(T15 第②段,战役「对账优化」)。**与上面几条对账任务口径不同,刻意的**:「核不了」在这里标黄 ——
  // 任务卡 §1 第 8 条明文「含金额未知项 → 核不了、不建单,但出信号(进调度降级黄灯与数据源健康),不许静默」:
  // 调节表是每通道每天唯一一张总账核对,它核不了 = 这一天这条钱路的账实相符没人证明过,与逐笔层「这一轮有几笔核不了」
  // 不是一个量级。「不平」不标黄(已建严重单,差错台与站内信是它的处置入口)。尾巴在分支之前取(形状契约的 Proxy 要观测得到)。
  'recon-balance-sheet': (s) => {
    const n = num(s, 'tenantErrors');
    const firstUnres = str(s, 'firstUnresolvable');
    const tenantPart = n === 0 ? null : `${n} 个租户的准调节表整体失败 —— 这些租户这一轮没出表,下个小时会重试${errTail(s)}`;
    const u = num(s, 'unresolvable');
    const unresPart = u === 0 ? null : `${u} 张调节表核不了(没建单)—— 对方余额没读到或有调节项金额取不到,这些通道这一天的账实相符没被证明过${firstUnres ? `。首例:${firstUnres}` : ''}`;
    return joinDegraded([tenantPart, itemDegraded(s, '「租户×通道」这一轮调节表异常中止(不是"核不了",是没跑成)'), unresPart]);
  },
  // 对账历史回补执行器(T9c 第③段,战役「对账优化」,D-592)。某天失败时执行器**不抛错**(执行器没坏,是运营发起的
  // 某个回补任务停在某天:任务行已标「失败」、写明哪天与原因),失败计数进本轮 summary,这里读它标黄 + warn。
  // 一轮只推进一个任务,所以 `failedJobs` 只会是 0 / 1;下一轮推进别的任务时回到 0、黄灯消失 —— 这没问题:
  // 那个失败任务一直留在对账页「回补任务」抽屉里(状态「失败」、失败那天与原因),不靠这盏灯记着它。
  // 「核不了」是结论不是失败,不进这里。尾巴在分支之前取(形状契约的 Proxy 要观测得到 `firstError`)。
  'recon-backfill': (s) => {
    const n = num(s, 'failedJobs');
    const tail = errTail(s);
    if (n === 0) return null;
    return `历史回补有 ${n} 个任务在某天失败 —— 任务已停在失败那天,不会自动续跑;之前跑完的日子结论保留。`
      + `运营可在加密 / 法币渠道对账页「回补任务」里看原因,并对剩下的日期重新发起${tail}`;
  },
  // 周 / 月两条多一层:「本周期经验」重放时场馆解析失败(T04)。它不是「有人没发出去」,
  // 是「门槛可能判错」,所以单独成句,不并进逐项失败那一句。
  'vip-weekly': (s) => joinDegraded([stipendDegraded(s, '周礼金'), xpVenueDegraded(s, '周礼金')]),
  'vip-monthly': (s) => joinDegraded([stipendDegraded(s, '月礼金'), xpVenueDegraded(s, '月礼金')]),
  'vip-birthday': (s) => stipendDegraded(s, '生日礼'),

  // 升级礼金补发(2026-09-05 盘点 #2)。这条任务本身就是别人的兜底,
  // **它自己静默失败的代价是"兜底也没了"** —— 玩家的等级涨了、礼金永久不到账,
  // 而升级礼金没有任何其它自愈路径(周/月/生日靠每小时 tick 重来,它不行)。
  //
  // `granted > 0` **不标黄**:补出去正是它的本职,按它标黄这一行会长期黄着,
  // 而一页里只要有一行永远黄的,整页就没人看了(与推广里程碑补发同一条判据)。
  'vip-levelup-backfill': (s) => stipendDegraded(s, '升级礼金补发'),
  'risk-sweep': (s) => {
    const n = num(s, 'tenantErrors');
    // 这条与发钱那几条的性质不同:没有人少拿钱,但**该被发现的没被发现** ——
    // 而「零告警」和「本来就没有可疑行为」在页面上完全同形,不标黄就永远分不出来。
    const tenantPart = n === 0 ? null : `${n} 个租户的风控巡检失败 —— 这些租户当轮零告警,而零告警与「没有可疑行为」在页面上长得一样${errTail(s)}`;
    // 逐项 = 摘要没发出去(T07,盘点 #15):原来发送失败被吞掉、照样计为已发,这一项恒为 0。
    // 告警本身已在风控页,少的是「提醒运营去看」这一步,所以单独成句,不并进上一句。
    const m = num(s, 'itemErrors');
    const digestPart = m === 0 ? null : `${m} 个租户的风控每日摘要没发出去 —— 待处理告警仍在风控页,但运营没收到站内信提醒${itemTail(s)}`;
    return joinDegraded([tenantPart, digestPart]);
  },

  // 六合彩(2026-08-11 盘点补)。**这条任务在此之前恒绿** —— 两个 catch 是空的、
  // 任务本身从不抛异常,于是「彩票停售」和「奖金没派出去」这两件事都不会让任何东西变色。
  // 与 8-07 修 cryptogame 两条任务(#424)完全同一条判据,那次没数同类到这里。
  //
  // 三种降级性质不同,所以分开说人话,别合并成一句「有 N 个错误」:
  //   · settleErrors —— 我方跑失败了,**玩家的钱该到没到**;
  //   · laneErrors   —— 我方跑失败了,**下一期顶不上来 = 彩票停售**;
  //   · staleClosed  —— 我方没失败,**是该有人来干活而没人干**(录开奖号是纯人工动作)。
  // 第三条尤其要有:封盘之后系统不会再自己动,没人录就永远停着,而玩家的钱一直冻着。
  //
  // 第四条 `staleSettling`(T03,2026-09-11 立)与 `settleErrors` **不是一回事**,
  // 别合并:后者是「跑了、抛异常了」,前者是「**结算中超过 10 分钟没有进展**」。
  // 审核通过后结算改成由本任务续跑(PRD §3.5 A5)之后,**它是结算的唯一入口** ——
  // 它推不动的表现是「后台一切正常,玩家奖金一分不到」,这正是最该被看见的一种静默失败。
  //
  // ⚠️ 判据 T05 改过(2026-09-18):原是「结算中超过 10 分钟」,推翻 D-189,见 PRD
  // 2026-09-17-lottery-settle-throughput §3.4 —— 分轮续跑之下大期次要跨好几轮、每轮都在推进,
  // 照旧判据会被误报。现在数的是「10 分钟没有进展」,并按 summary 的 `settleBudgetExhausted`
  // (本轮结算预算是否用尽)**分两种说法**,因为要查的方向不同:
  //   · 没用尽 → 卡住:有能力却没推进 = 出错(多半每轮都在同一处抛错,看首例错误);
  //   · 用尽   → 积压:同时结算的期次太多、一轮轮不到它们 = 能力不够。
  // 两种都亮黄:PO 定的可接受口径是「持续有进展」(Q4=A),10 分钟一注未结不满足它,无论原因。
  // 口径(卡住 / 积压 的判据)在纯层 `lotteryTickSpec.staleSettlingKind`,这里只管说人话。
  //
  // ⚠️ **四档只在实例形态下进这句话**(D-307 / D-308,PO 2026-09-18,推翻 D-220 ①;
  // PRD `docs/prd/2026-09-18-cron-visibility-by-deploy-mode.md` §3.2 末条,§11 ⓪ 选 B)。
  // 待录号 / 待审核 / 结算中积压 / 结算中卡住是**某个租户的期次**停着:
  //   · 中心托管 —— 读这句话的是平台运营,PO 定这四档平台不看,由租户服务状况页按本租户实时算
  //     (`serviceHealth.tenantLotteryCronRow` + 纯层 `tenantCronSpec`)。平台这边剩续跑失败 /
  //     开不了盘 / 场馆查询失败三档。**代价(PO 知情后选的)**:没有报错的「卡住」平台一个信号都没有,
  //     只靠租户看到后联系平台;带报错的卡住仍从「续跑失败」那一档看到;
  //   · 自托管实例 —— 读这句话的就是那个租户(实例里全局 = 本租户),整段照旧。
  // **计数照旧留在任务结果里**(实例要用),变的只是平台那份文案里不再说它们。
  'lottery-tick': (s, reader) => {
    const parts: string[] = [];
    const tenantFacing = reader === 'instance';
    const settleErrors = num(s, 'settleErrors');
    const laneErrors = num(s, 'laneErrors');
    const stale = num(s, 'staleClosed');
    const staleSettling = num(s, 'staleSettling');
    const staleEntered = num(s, 'staleEntered');
    const venueErrors = num(s, 'venueResolveErrors');
    const venueFirst = str(s, 'venueFirstError');
    const firstError = str(s, 'firstError');
    if (settleErrors > 0) parts.push(`${settleErrors} 期结算续跑失败 —— 这些期的玩家奖金还没派出去`);
    if (laneErrors > 0) parts.push(`${laneErrors} 个租户的下一期开不了盘 —— 对玩家表现为彩票停售`);
    // 补救动作**从「状态→动作」那张表生成**,不在这里写死一句话(T02)。
    // 写死的代价已经付过一次:这句原文是「需要人去后台录号或作废」,而封盘之后作废按钮
    // 根本不存在 —— 服务状况页指着一个不存在的出口指了很久。表变了这句就跟着变。
    if (tenantFacing && stale > 0) parts.push(`${stale} 期封盘超过 2 小时还没录开奖号 —— 玩家注单停在「待开奖」、投注款一直冻着,${staleClosedRemedy()}`);
    // 录完号、没人审(T04,2026-09-13)。**与上一句分开说**:冻着玩家钱的效果一样,
    // 但要做的事不同(待录入是录号,待审核是审核),补救动作同样从表里生成。
    // 末尾那句是「一直凑不齐人」的排查方向 —— 配置页保存时也会提示,但存量配置不会重新保存一次。
    if (tenantFacing && staleEntered > 0) {
      parts.push(`${staleEntered} 期录完开奖号超过 2 小时还没审核通过(停在「待审核」)—— 玩家注单停在「待开奖」、投注款一直冻着,`
        + `${staleEnteredRemedy()}。一直凑不齐审核人时,先看六合彩配置里的「开奖审核所需人数」是否超过了有审核权的人数减一(录号人不能审核自己录的期次)`);
    }
    // 结算时场馆归属查库失败(T04)。失败按 100% 计入打码与经验,方向不改;这里只让它被看见。
    if (venueErrors > 0) {
      parts.push(`结算时有 ${venueErrors} 次场馆归属查询失败 —— 涉及的注按 100% 计入打码进度与 VIP 经验,`
        + '对应场馆配的系数不是 100% 时这些玩家被多算或少算,不会自动更正。偶发多是数据库抖动,持续出现要查场馆数据与数据库连接'
        + `${venueFirst ? `。首例:${venueFirst}` : ''}`);
    }
    // 这句**不给补救动作**,是有意的:「结算中」那一档后台没有、也不该有任何人工按钮
    // (抢过来就是双付,`lotteryDrawActions` 对 SETTLING 返回空动作集)。运营能做的是
    // 找人来看这条任务为什么没把它结完,所以话要说到「不是等你动手」为止。
    //
    // ⚠️ **这句话里不许出现 markdown**(`**…**` / 反引号)。这一串最后落在服务状况页的
    // antd `<Text>` 里,**原样显示**成字面星号 —— 2026-09-12 T03 实机当场撞到
    // (change-discipline「渲染 = 不看也知道」那一行的第一条教训就是它,而这次是同一个坑)。
    // 注释里写 markdown 没问题,进 `parts.push` 的字符串不行。
    if (tenantFacing && staleSettling > 0) {
      parts.push(staleSettlingKind(bool(s, 'settleBudgetExhausted')) === 'backlog'
        ? `积压:${staleSettling} 期结算中超过 10 分钟没有进展,本轮结算能力已用满 —— 玩家奖金还在排队;`
          + '同时在结算的期次太多、每轮轮不到它们,这一档不需要运营动手(结算中的期次本来就没有人工动作),持续出现要看是不是多个租户同时在开大期次'
        : `卡住:${staleSettling} 期结算中超过 10 分钟没有进展 —— 玩家奖金还没派出去,而后台看不出异常;`
          + '本轮结算能力没用满,是这几期自己推不动(多半每轮都在报错,看首例错误),这一档不需要运营动手(结算中的期次本来就没有人工动作),要查这条定时任务为什么结不动它们');
    }
    if (parts.length && firstError) parts.push(`首例错误:${firstError}`);
    return parts.length ? parts.join(';') : null;
  },

  // 读**持久的告警行**而不是本轮的 `epochChanged`:后者只在这一轮恰好扫到候选注时才有值,
  // 窗口内没孤儿注的轮次会让「自动退款已停摆」这个信号一闪一灭。
  // `skippedFlagOff`(开关没开)刻意不算降级 —— 那是部署的正常状态。
  //
  // `failed` 是 2026-09-09(T06 / 分诊 C3-13)补的第三条:在它之前,退款事务撞了任何
  // 唯一约束都被当成「已经退过了」跳过 —— 那笔既不进 `refunded` 也不进任何计数,
  // **这一行恒绿**。三条分开说,因为运营的下一步动作不同:纪元要人工核对方的库,
  // 缺纪元要催对方升版本,退款失败要查那笔注撞的是什么。
  'cryptogame-orphan-sweep': (s) => {
    const parts: string[] = [];
    const alert = str(s, 'epochAlert');
    if (alert) parts.push(`对方账本纪元变了(${alert})—— 自动退款已整轮停止,人工核对前不会恢复`);
    const blocked = num(s, 'blockedNoEpoch');
    if (blocked > 0) parts.push(`${blocked} 笔孤儿注因对方未返回账本纪元而不敢退 —— 玩家的钱还扣着`);
    const failed = num(s, 'failed');
    if (failed > 0) {
      parts.push(`${failed} 笔孤儿注退款没成 —— 这些玩家被扣的钱还挂着。下一轮会重试,`
        + `持续非 0 = 有笔永远退不出去,要人去查它撞的是什么${errTail(s)}`);
    }
    // T02(2026-09-15,盘点 #12 · D-245):扫描改成水位 + 重试名单之后的三种失败,各说各的下一步。
    // 水位正常推进、名单为空的一轮不黄 —— `retryPending` 本身**不进判据**:名单里挂着几笔是常态的一部分
    // (刚查失败、下一轮就会重查),按它标黄会让偶发的网络抖动变成一行常亮的黄灯。
    const finalStateFailed = num(s, 'finalStateFailed');
    const fsFirst = str(s, 'finalStateFirstError');
    if (finalStateFailed > 0) {
      parts.push(`${finalStateFailed} 笔疑似孤儿注查对方终态失败(网络或对方接口报错)—— 已进重试名单,下一轮先重查;`
        + `持续出现说明对方终态接口不可用,被扣的钱退不出去${fsFirst ? `。首例:${fsFirst}` : ''}`);
    }
    const full = num(s, 'retryListFull');
    if (full > 0) {
      parts.push(`重试名单已满,本轮有 ${full} 笔查不到结论的注记不下 —— 扫描停在它们前面不再往后推,`
        + '后面的真孤儿会被挡住;先查对方终态接口为什么一直失败');
    }
    const expiredN = num(s, 'retryExpired');
    if (expiredN > 0) {
      parts.push(`${expiredN} 笔注 48 小时内一直查不到结论,已移出重试名单、不再自动处理 —— `
        + '其中若有真孤儿,玩家被扣的钱要人工核对后退回');
    }
    return parts.length ? parts.join(';') : null;
  },

  // 拨测本身跑成功了,但它测出对方是挂的 —— 「ok 不等于一切正常」的原型。
  // 返回 null(凭据未配 / 未接入环境)不是故障。
  // 两家拨测共用一个谓词(`providerProbeSpec.probeDegraded`),喂的是任务真实返回的摊平 HealthState。
  // 2026-09-04 查出此前 cryptogame 那条任务返回的是 `{ next, … }`、谓词读顶层 `downSince` 恒 null ——
  // 生产上这盏黄灯从来没亮过。现在任务返回 `t.next`,`test/cronDegraded.test.ts` 用状态机真实产出钉住。
  'cryptogame-status-probe': probeDegraded('cryptogame'),
  'elitehubz-status-probe': probeDegraded('elitehubz'),

  // **`unknownToUs` 刻意不算降级**:对方清单返回全量游戏,「他有我没有」是常态,
  // 按它标黄会永远黄着。
  'cryptogame-game-sync': (s) => {
    const parts: string[] = [];
    if (len(s, 'missingFromTheirs')) parts.push(`我方目录有 ${len(s, 'missingFromTheirs')} 款游戏在对方清单里找不到(未自动下架,需人工核)`);
    if (len(s, 'coversSkipped')) parts.push(`${len(s, 'coversSkipped')} 款游戏的封面没拉下来`);
    return parts.length ? parts.join(';') : null;
  },

  // **`diff` 不算降级**:发现差异正是这条任务的本职,而晚到回滚会让 diff 常态非 0;
  // 真正说明「对不上且解释不了」的是 `unresolvable`。
  'cryptogame-daily-statement': (s) => {
    const parts: string[] = [];
    const failed = num(s, 'failed');
    const unresolvable = num(s, 'unresolvable');
    if (failed > 0) parts.push(`${failed} 天的对账单没拉到(共查 ${num(s, 'scanned')} 天)`);
    if (unresolvable > 0) parts.push(`${unresolvable} 天两边对不上且无法解释 —— 需人工核`);
    // 月单(T02,盘点 #20):原来单个月失败被 `catch {}` 吞掉,月度结算单停在中间态而这一行恒绿。
    const periodsFailed = num(s, 'periodsFailed');
    const periodsFirst = str(s, 'periodsFirstError');
    if (periodsFailed > 0) {
      parts.push(`${periodsFailed} 个月的月度结算单没拉到 —— 结算页的月度应付与我方复算停在上一次拉到的状态,下轮会重试`
        + `${periodsFirst ? `。首例:${periodsFirst}` : ''}`);
    }
    return parts.length ? parts.join(';') : null;
  },

  // 看门狗**跑成功**了,但它看的那件事(备份)停了。这是「跑完了没干成」的
  // 一个变体:任务本身没错,它报告的事实是坏的。
  //
  // **必须同时进这张表和告警通道**:通道没配的实例上,服务状况页是唯一的信号;
  // 而只报页面又回到了「要人主动去看」——评估当天查实的正是这个形态。
  'backup-watchdog': (s) => {
    const stale = (s as Record<string, unknown> | null | undefined)?.stale;
    return stale === true ? (str(s, 'detail') ?? '数据库备份已停') : null;
  },

  // 一次性运维动作巡检(PRD 2026-09-13-one-time-ops-watch)。**只在探针查不了时降级** ——
  // 没做完的动作已逐条出现在服务状况页提醒栏,任务行再黄一次就是同一件事一屏两处;
  // 而「查不了」是本任务自己的问题:这一轮没查成。
  'one-time-ops-watch': (s) => {
    const unknown = (s as Record<string, unknown> | null | undefined)?.unknown;
    return Array.isArray(unknown) && unknown.length > 0
      ? `${unknown.length} 条一次性动作查不出做没做完 —— 逐条原因见本页提醒栏`
      : null;
  },

  // 账本自洽核对(第二批)。任务本身跑成功了,它报告的**事实**是坏的 ——
  // 与备份看门狗同一形态。
  //
  // **`negativeUserAccounts` 不算降级**:冲正欠款把玩家余额推成负数是设计允许的,
  // 按它标黄会让某些租户永远黄着,而一页里只要有一行永远黄的,整页就没人看了。
  // 只认 `level`(判据在 `ledgerAuditSpec.auditVerdict`,那里已经把这三档分好)。
  'ledger-audit': (s) => {
    const level = str(s, 'level');
    if (level !== 'critical' && level !== 'warn') return null;
    return str(s, 'detail') ?? '账本核对报告了问题';
  },

  // ── 批四 ②(2026-08-25):评估查出 10 条任务无判据,逐条审完的结果 ──────────
  //
  // 登记 4 条(下面),**不登记 6 条并写明为什么**(不许为凑数硬加 —— 一条永远黄的
  // 会让整页没人看):risk-band-refresh 与五条清理/归档类(analytics-archive /
  // llm-usage-archive / llm-trace-cleanup / login-event-cleanup / dispatch-cleanup)
  // 内部**没有**吞错的 catch,任何失败都会抛穿 —— 批一起「任务抛错」已直接走告警通道,
  // 不需要降级判据这一层。

  // 到期奖金没收失败 = 锁定的钱既不释放也不没收。瞬时失败下轮自愈;
  // **稳定失败**(数据坏了)会每轮被跳过、永远滞留,而页面此前恒绿。
  'bonus-expire': (s) => {
    const failed = num(s, 'failed');
    return failed > 0 ? `${failed} 笔到期奖金没收失败(本轮到期 ${failed + num(s, 'expired')} 笔)—— 这些玩家的锁定余额既没释放也没没收,稳定失败不会自愈,需人工查` : null;
  },

  // 链上对账不符 = 实例上报的资金事件与链上事实对不上 —— 这是「钱以链上为准」
  // 信任模型里最重的信号,自建成起没人读过这个计数。
  // `checked=0` 不黄:没有待核对项是常态。
  // ⚠️ 勘误(T16,2026-09-25):本条原写「fail-open 的 unverified 由中心页单独列」——
  // 中心页 09-15 已删,「核不了」不再单独有页面。它现在**只在服务状况页的「说明」列**
  // 显示数量(`centralReconSpec.centralReconState` 拼的四个数),**仍不单独触发降级**——
  // 判据不变,只是「核不了去哪看」这句话此前指向一个已经不存在的地方。
  'central-recon': (s) => {
    const mismatches = num(s, 'mismatches');
    return mismatches > 0 ? `链上对账发现 ${mismatches} 笔不符(本轮核 ${num(s, 'checked')} 笔)—— 实例上报与链上事实对不上,需人工核` : null;
  },

  // 与 promo-emit-backfill 同族:投递行理论上与事件同批写入,缺口恒 0 ——
  // 补回了 N 条 = 有写入点漏建投递行,是 bug 信号不是日常。skipped(窗口未到)不黄。
  // ── 归档与投递清理(2026-09-02 盘点 #5)──────────────────────────────────
  //
  // 这两条此前**没有判据** —— 而同一批的三条事件流任务都有。它们的共同点是
  // 「跑完了但没干成」与「本来就没事可干」在 summary 里长得一模一样:都是一串 0。
  // 归档尤其要紧:它是**唯一**挡住事件表无限增长的东西,而事件表 87% 是心跳与页面浏览,
  // 按 10 万日活约 300 万行/天。它停了的表现是表一直长、分析页越来越慢,没有任何信号。
  //
  // 判据是「**有积压 且 这一轮一行都没删**」,不是「有积压」——
  // `maxBatches` 会合法地截断一轮(首次上线积压多天时分多轮追平),
  // 按「有积压」判会在正常追平期间天天报黄,而永远黄着的牌等于没有牌。
  'analytics-archive': (s) => {
    const backlog = num(s, 'backlog');
    const deleted = num(s, 'deleted');
    if (backlog > 0 && deleted === 0) {
      return `还有 ${backlog} 行行为数据超过保留期没归档,而这一轮一行都没删 —— 归档停了,事件表会一直长下去`;
    }
    return null;
  },

  'dispatch-cleanup': (s) => {
    const backlog = num(s, 'backlog');
    const cleaned = num(s, 'done') + num(s, 'failed');
    if (backlog > 0 && cleaned === 0) {
      return `还有 ${backlog} 行投递记录超过保留期没清理,而这一轮一行都没删 —— 清理停了`;
    }
    return null;
  },

  'promo-dispatch-backfill': (s) => {
    const restored = num(s, 'restored');
    return restored > 0 ? `补回了 ${restored} 条本该与事件同批写入的投递行 —— 这个数应恒为 0,非 0 说明有投递写入点漏了` : null;
  },

  // 字段注释原文写着「必须在 summary 里看得见」,而在此之前没有任何东西在看 ——
  // 与当年 promoSweepExecutor.failed 完全同形(纪律 ②:知识写在注释里等于没写)。
  'profile-refresh': (s) => {
    const parts: string[] = [];
    const snapErr = num(s, 'snapshotErrors');
    const badCfg = num(s, 'invalidConfigs');
    if (snapErr > 0) parts.push(`${snapErr} 个玩家的画像快照写入失败(档位已刷,趋势图会缺点)`);
    if (badCfg > 0) parts.push(`${badCfg} 个租户的画像配置无效,正按默认档在跑 —— 运营以为生效的分层没有生效`);
    // 空扫(与 risk-band-refresh 同形,2026-08-26 数同类补):跑完没抛错却一个人没扫到,
    // 表现是画像/分层全站停在旧值,而运营照着它圈人群、发活动。
    if (num(s, 'tenants') > 0 && num(s, 'scanned') === 0) parts.push('有活跃租户却一个用户都没扫到 —— 画像与分层从此停在旧值');
    return parts.length ? parts.join(';') : null;
  },

  // 偿付能力核对(批五)。insolvent 已走告警通道(critical),这里让页面也黄;
  // 「核不了 · 部分链没查到」(RPC 取数失败)是独立信号 —— 连续如此 = 核对已经名存实亡。
  // 「核不了 · 没有已知地址」(原 skipped)与「核不了 · 有法币入账」**不黄**(2026-09-28 D-570):
  // 前者是常态、由对账页的引导文案兜底;后者是 PO 2026-09-22 定的常态口径(法币的钱在通道商户余额里)。
  // 两者在 summary 里各自单独计数(`unverifiedNoKnownAddresses` / `unverifiedFiatDeposits`),不进这条判据。
  'solvency-check': (s) => {
    const parts: string[] = [];
    const insolvent = num(s, 'insolvent');
    const partial = num(s, 'unverifiedPartialChains');
    if (insolvent > 0) parts.push(`${insolvent} 个租户链上资产覆盖不了玩家负债 —— 玩家集中提现时可能付不出来`);
    if (partial > 0) parts.push(`${partial} 个租户的链上余额没查到(RPC 失败)—— 本轮没下结论,连续如此说明核对已停摆`);
    // T13b(D-577 / D-579):结论变化给租户运营发站内信,**发不出去不重发**(下一轮结论不变就不会再发)——
    // 这是唯一能让「该知道的运营没收到」被看见的地方。
    const noticeFailed = num(s, 'noticesFailed');
    if (noticeFailed > 0) {
      const first = str(s, 'noticeFirstError');
      parts.push(`偿付结论变了,但有 ${noticeFailed} 条站内信没发出去 —— 不会重发,请把结论转告该租户的对账运营${first ? `。首例:${first}` : ''}`);
    }
    return parts.length ? parts.join(';') : null;
  },

  // 系统账户余额汇总(批三 v2)。全量重算随分录量线性变慢 —— 超阈值时提示改增量,
  // 与账本核对的 SLOW_MS 同一思路:让"该改了"这件事自己喊,不靠人记得。
  // 阈值 30s:任务 5 分钟一跑,占掉 1/10 周期就该动手了。**正常轮次不黄**(现在是毫秒级)。
  'system-balance-rollup': (s) => {
    const ms = num(s, 'durationMs');
    return ms > 30_000
      ? `汇总一轮跑了 ${Math.round(ms / 1000)} 秒 —— 分录量长上来了,该把全量重算改成按水位的增量`
      : null;
  },

  // 三方输局补计(2026-09-15,战役「三方游戏修复」T06)。`backlog` 是唯一要黄的信号:
  // 到期超过补计容忍时长(与缺口面板三档共用同一个常量)仍没补上——任务落后或卡住。
  // `skippedAwaiting`(还没到期)与 `skipped` 里各原因(非 payoutOnly 厂牌 / 撤光 /
  // BetNSettle / 已有下文 / 上线前到期)都是设计内的常态,**不许按它们标黄**——
  // 每轮都会有一堆「还没到期」,按它标黄就是让这一行永远黄着。
  'provider-loss-accrual': (s) => {
    const failed = num(s, 'failed');
    const backlog = num(s, 'backlog');
    const parts: string[] = [];
    if (backlog > 0) parts.push(`${backlog} 局到期超过补计容忍时长仍未补上——任务落后或未运行`);
    if (failed > 0) parts.push(`${failed} 局补发事件失败(不会自动补,下一轮会重试)`);
    return parts.length ? parts.join(';') : null;
  },
} satisfies Record<string, ReaderPredicate>;

/** 登记了降级判据的任务 key。处置方登记表 `OWNER_OF` 按它逼全。 */
export type DegradedKey = keyof typeof PREDICATES;

/**
 * 按读者拼好的一整张表:每一句降级文案的开头都挂上处置方标记,判据本身一个字没动;
 * 没降级(`null`)照旧是 `null`,不会因为挂标记而变黄(T06)。
 *
 * 读者只有两种(`DegradedReader`):中心托管的平台运营 · 自托管实例的租户超管。两张表的差别只有两处 ——
 * 标记用词(`ownerTag`)与 `lottery-tick` 那四档进不进文案。测试用它直接取两种形态,不去改环境变量。
 */
export function degradedTable(reader: DegradedReader): Record<string, DegradedPredicate> {
  return Object.fromEntries(
    (Object.keys(PREDICATES) as DegradedKey[]).map((key) => {
      const pred: ReaderPredicate = PREDICATES[key];
      const tag = ownerTag(OWNER_OF[key], reader);
      return [key, (summary: unknown) => {
        const msg = pred(summary, reader);
        return msg === null ? null : `${tag}${msg}`;
      }];
    }),
  );
}

/**
 * 这台机器的读者。**标记与文案在任务跑完时就拼进结果落库**(`scheduler.ts` 调 `DEGRADED_OF`),
 * 所以按跑任务那台机器的部署形态定,与 `serviceHealth` 判「谁在跑这台机器」同一个开关(`DEPLOYMENT_MODE`)。
 */
export const DEGRADED_READER: DegradedReader = isInstanceMode() ? 'instance' : 'central';

/** 调度器与服务状况页读的就是这张表(按本机部署形态的那一份)。 */
export const DEGRADED_OF: Record<string, DegradedPredicate> = degradedTable(DEGRADED_READER);
