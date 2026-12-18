/**
 * 降级登记表每一条的**处置方**:服务状况页亮起这盏黄灯,该平台去处理还是该租户去处理(T06,2026-09-13)。
 *
 * ── 为什么要有这一层 ──────────────────────────────────────────────────────
 * `DEGRADED_OF` 里每一条只说「出了什么事」,不说「该谁动手」。有的补救动作只有租户后台才点得到,
 * 有的只有平台能处理,混在一张表里,运营看到一行黄灯不知道该找谁。
 * **谁看得见定时任务按部署形态分**(D-307 推翻 D-220 ①,2026-09-18,PRD `docs/prd/2026-09-18-cron-visibility-by-deploy-mode.md`):
 * · 中心托管 —— 全部定时任务只有平台看得见;这张表回答的是平台运营看到黄灯后,是自己动手,
 *   还是转给哪个租户去哪一页动手。六合彩那一条的待录号 / 待审核 / 积压 / 卡住四档**不再进平台文案**
 *   (D-308),由租户服务状况页按本租户实时算;
 * · 自托管实例 —— 实例里没有平台,租户超管在自己的服务状况页看全部定时任务,
 *   同一条登记换一组词说(`ownerTag` 的读者参数):平台处置 →【运维处理】(要上服务器)·
 *   租户处置 →【后台处理:「某页」】(在后台点)。
 *
 * ── 三条口径 ──────────────────────────────────────────────────────────────
 * ① **按任务 key 登记,一条一个处置方**。键的集合与 `DEGRADED_OF` 必须一模一样 ——
 *    类型上由 `Record<DegradedKey, …>` 逼着(少一条编译不过),运行期由 `test/cronDegradedOwner.test.ts` 再核一遍。
 * ② **声明为「租户」必须指到租户后台真实存在的落点**(侧栏菜单路径,或顶栏待办条的某一项)。
 *    指不到落点的「租户处置」等于让平台转告一句「去后台处理」,而租户找不到那个地方。
 * ③ **一条任务里既有平台的活、也有租户的活时,整条判「平台」**,理由里写明哪一档要转租户、转到哪一页。
 *    是否拆到分档级,是产品决定,清单在 `docs/campaigns/2026-09-11-六合彩修复/verify/t06/owners.md`。
 *
 * 纯模块:不 import `server-only`、不碰 prisma(纪律 ②ᶜ)。
 */
import type { DegradedKey } from './cronDegraded';
import { ADMIN_PREFIX } from './adminSides';
import { TENANT_MENUS } from './permissions';

/** 租户后台里的落点:侧栏菜单(按地址)或顶栏待办条的某一项(按 `AdminShell` 里 `TODOS` 的 key)。 */
export type DegradedLanding = { menu: string } | { todo: string; label: string };

export type DegradedOwner =
  | { owner: 'platform'; why: string }
  | { owner: 'tenant'; landing: DegradedLanding; why: string };

const P = (why: string): DegradedOwner => ({ owner: 'platform', why });

export const OWNER_OF: Record<DegradedKey, DegradedOwner> = {
  'sgpay-order-poll': P('轮询积压与凭据 / 网络故障都在部署侧,租户后台没有能动它的地方'),
  'detail-archive': P('卡单要顺着结算链路查原因,租户后台没有对应动作'),
  'risk-band-refresh': P('空扫是这条任务自己没干活,租户无从下手'),
  'table-size-watch': P('分区 / 归档是数据库运维'),
  'promo-emit-backfill': P('补回事件说明有写入点漏了,是代码缺陷'),
  'elitehubz-catalog-sync': P('供应商接入、游戏库(确认退市)都在平台后台,场馆行由平台任务自动建;混合:「场馆行建不出来」那档文案指向租户侧的「场馆」页'),
  'session-cleanup': P('保留期或条件写错,是代码 / 配置缺陷'),
  'catalog-audit': P('目录跨模块不一致,要查同步与分类映射,都在平台'),
  'cryptogame-order-pull': P('供应商接口与保留期清理,都在平台'),
  'elitehubz-betdata-pull': P('与游戏方对账,游戏方结算在平台后台'),
  'referral-milestone-sweep': P('判不清:补发失败要先从日志看原因(可能是预算耗尽,也可能是配置坏了),先由平台查'),
  'promo-dispatch': P('投递队列终态失败是系统侧问题'),
  'promo-sweep-settle': P('混合:「规则没配预算 → 停发中」要租户在「营销预算」页配;另两档是任务本身失败'),
  'promo-holds-sweep': P('待清队列上涨是容量信号,先由平台看是哪条活动批量落的'),
  'rebate-daily': P('日结任务失败,租户后台没有补发按钮'),
  'referral-daily': P('日结任务失败,租户后台没有补发按钮'),
  'vip-weekly': P('礼金发放任务失败或经验重算出错,租户后台没有补发按钮'),
  'vip-monthly': P('礼金发放任务失败或经验重算出错,租户后台没有补发按钮'),
  'vip-birthday': P('礼金发放任务失败,租户后台没有补发按钮'),
  'vip-levelup-backfill': P('补发任务失败,租户后台没有补发按钮'),
  'risk-sweep': P('巡检任务失败,租户后台没有重跑入口'),
  'lottery-tick': P('D-307 / D-308(PO 2026-09-18,推翻 D-220 ①):中心托管下待录号 / 待审核 / 积压 / 卡住四档只给租户看(租户服务状况页按本租户实时算),平台文案里剩下的续跑失败 / 开不了盘 / 场馆查询失败全归平台;自托管实例里仍是混合 —— 待录号 / 待审核两档的动作在后台开奖管理页(顶栏待办已有落点),文案里已写明去哪一页'),
  'cryptogame-orphan-sweep': P('账本纪元、退款失败都要与供应商核,在平台'),
  'cryptogame-status-probe': P('游戏方不可用或我方拨测打错,找供应商或研发'),
  'elitehubz-status-probe': P('游戏方不可用或我方拨测打错,找供应商或研发'),
  'cryptogame-game-sync': P('游戏目录与封面同步在平台游戏库'),
  'cryptogame-daily-statement': P('与游戏方的日对账单在平台后台游戏方结算'),
  'backup-watchdog': P('数据库备份是部署运维'),
  'one-time-ops-watch': P('一次性运维动作由平台运维照交接文档执行'),
  'ledger-audit': P('账本自洽核对报问题,要平台查'),
  'bonus-expire': P('没收任务稳定失败是数据问题,租户后台没有对应动作'),
  'central-recon': P('链上对账不符在自托管中心核'),
  'analytics-archive': P('归档停了是系统侧问题'),
  'dispatch-cleanup': P('清理停了是系统侧问题'),
  'promo-dispatch-backfill': P('补回投递行说明有写入点漏了,是代码缺陷'),
  'profile-refresh': P('混合:「画像配置无效」要租户在「画像维度配置」页改;快照写入失败与空扫是任务本身的问题'),
  'solvency-check': P('混合:「链上资产覆盖不了负债」要租户补足资金(资金托管);「链上余额没查到」是 RPC 故障'),
  'system-balance-rollup': P('汇总变慢要改实现,是研发的活'),
  'user-scoring-refresh': P('整体算失败是平台任务故障;混合:「配置解析失败、已回退默认」那档要转租户去「用户管理 → 高级权重打分项」页改配置'),
  'user-scoring-review': P('月度评审失败是平台任务故障,租户后台没有能重跑评审的地方'),
  'provider-loss-accrual': P('补计任务失败或积压是代码/调度问题,租户后台没有对应动作'),
  'chain-evidence-tron': P('链上独立取数是对账用的后台数据接入层,不写分录、不改余额,租户后台没有对应动作'),
  'crypto-recon-d01': P('加密充值链上勾对是对账判定层,不写分录、不改余额;熔断后的处理入口在差错台(第③段),不是这条任务本身的处置动作'),
  'crypto-recon-d04': P('地址余额筛查与冻结检查是对账判定层,不写分录、不改余额;余额没读到时下一轮按轮转接着读,冻结单与熔断的处理入口在差错台,不是这条任务本身的处置动作'),
  'fiat-recon-d05': P('法币逐笔复核是对账判定层,不写分录、不改余额;查单被对方拒绝或预算不够时下一轮自动接着查,差错与熔断的处理入口在差错台,不是这条任务本身的处置动作'),
  'fiat-recon-d06': P('法币余额粗核是对账判定层,不写分录、不改余额;余额快照没拍成时下一小时自动重试,差错单(含商户出金登记)的处理入口在差错台,不是这条任务本身的处置动作'),
  'recon-balance-sheet': P('混合:「对方余额没读到」是节点 / RPC 或国库登记的问题,平台处理;「调节项金额取不到 / 方向未登记」要改差错单或补登记,平台看原因;表不平已建严重单,处理入口在差错台 —— 调节页在第③段,落地后再评估转租户'),
  'recon-backfill': P('混合:回补任务某天失败多半是取数 / 查单那一侧的故障(第三方接口、节点),先由平台看原因;修好后要转租户去「加密渠道对账」或「法币渠道对账」页的「回补任务」里对剩下的日期重新发起 —— 回补任务是租户运营发起的,平台没有替他重发的入口'),
};

/** 落点在页面上叫什么。菜单按 `TENANT_MENUS` 的名字取,取不到就退回地址(守卫保证取得到)。 */
export function landingLabel(landing: DegradedLanding): string {
  if ('todo' in landing) return `顶栏待办「${landing.label}」`;
  return TENANT_MENUS.find((m) => m.path === landing.menu)?.label ?? landing.menu;
}

/** 落点是否在租户后台那一侧(地址前缀)。 */
export function isTenantMenuPath(path: string): boolean {
  const prefix = ADMIN_PREFIX.tenant;
  return path === prefix || path.startsWith(`${prefix}/`);
}

/**
 * 标记写给谁看(D-307,2026-09-18)。标记在任务跑完时就拼进结果落库(`scheduler.ts` 调 `DEGRADED_OF`),
 * 所以读者由**这台机器的部署形态**决定,不由打开页面的人决定:
 * · `central` —— 中心托管,读者是平台运营;
 * · `instance` —— 自托管实例,读者是租户超管,他同时是跑服务器的人和点后台的人。
 */
export type DegradedReader = 'central' | 'instance';

/**
 * 降级文案开头的处置方标记。**不许写 markdown** —— 它和正文一起落在服务状况页的 antd `<Text>` 里,原样显示。
 * 没登记(理论上不会发生,守卫钉着)时返回空串:宁可少一个标记,也不让这盏黄灯因为登记缺失而不亮。
 *
 * 实例里没有「平台」:写【平台处理】会让读的人以为不关自己的事。那里的问题不是「归谁」,
 * 是「这件事要上服务器,还是在后台点」—— 所以换成【运维处理】/【后台处理:「X」】(PRD §3.3,PO §11 ② 选 A)。
 * 读者参数**必填、不给默认值**:默认值会承重 —— 实例里漏传就静默退回【平台处理】。
 * **中心托管的两种写法一个字不改**(平台页其余行改前改后逐字相同,`test/tenantCronVisibility.test.ts` 钉着)。
 */
export function ownerTag(o: DegradedOwner | undefined, reader: DegradedReader): string {
  if (!o) return '';
  if (reader === 'instance') {
    if (o.owner === 'platform') return '【运维处理】';
    return 'todo' in o.landing ? `【后台处理:顶栏待办「${o.landing.label}」】` : `【后台处理:「${landingLabel(o.landing)}」】`;
  }
  if (o.owner === 'platform') return '【平台处理】';
  return `【租户处理:租户后台「${landingLabel(o.landing)}」】`;
}
