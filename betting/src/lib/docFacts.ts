/**
 * 文档事实守卫的**判定层**(纯函数,无 IO、不 import 任何业务模块)。
 *
 * 防的是主线三的**镜像**:退役守卫(`retiredMechanisms.ts`)管的是「删掉的东西还活在文案里」,
 * 这里管的是它反过来的那一半 —— **「做了的东西没进文案」与「能从代码数出来的数字被手抄」**。
 *
 * 为什么这一半更贵:文案说得比实际少,后果是**照着旧文档做规划,把已有的东西再做一遍**。
 * 2026-08-03 盘点一次查出四项已交付被标成「→ Next / ❌」、三处计数全是旧的;
 * 08-04 复查时「已挂 21 个 job」实际 23 —— 而同一行还写着「数量以 JOBS 为准,别在文档里手写」。
 * **一句提醒挡不住手抄,只有会红的东西挡得住。**
 *
 * 两类事实:
 *  · `COUNT_FACTS`   —— 可从代码数出来的数量。文档里凡是声称这个数,必须与真值相等。
 *  · `DELIVERED_FACTS` —— 已交付的功能。① 活文档里必须提到它 ② 不许被描述成未做。
 *
 * 判定为什么要抽在这里而不是写进测试:grep 能证明某个字符串出现过,**永远证明不了它指的是什么**
 * (纪律 ②ˣ)。所以「这个数字说的是不是租户报表视图数」这种判断做成可以喂真实句子跑的函数,
 * 单测里用的就是文档里真实存在的那几行。
 */

/** 整份豁免的文件:历史记录 / 冻结快照 / 守卫自身(断言文本里必然写着被扫的那个名字)。 */
export const ARCHIVES = [
  'docs/CHANGELOG.md',            // 迭代历史:当时的数字就该停在当时
  'docs/decisions.md',            // ADR:决策当时的事实
  'docs/inventory-2026-08-01.md', // 冻结快照,文件开头自己写明「日期一过按快照读」
  'src/lib/docFacts.ts',
  'test/docFacts.test.ts',
  '.claude/rules/change-discipline.md', // 教训里会原样引用被推翻的旧说法
];

/**
 * 前缀豁免:PRD 定稿即冻结(CLAUDE.md 明文),不当状态追踪器;docs/archive/ 是过程稿归档(2026-08-27 建);
 * docs/reviews/ 是关卡验收报告(2026-09-01 建,`docs/review-protocol.md`)—— 报告定稿即冻结,
 * 里面的数字是**那一刻的证据**,后来修好了也不回改。不豁免的话,一份说了当时实话的报告
 * 会随着代码前进而变红 —— 而**守卫红在正确的文本上,下场是被人关掉**。
 */
export const ARCHIVE_PREFIXES = [
  'docs/prd/', 'docs/archive/', 'docs/reviews/',
  // CHANGELOG 按体积切出的分片(2026-09-13,战役「开发速度优化」T05):原来那份整文件里的历史条目,
  // 与 ARCHIVES 里 `docs/CHANGELOG.md` 同一个理由 —— 当时的数字就该停在当时。
  'docs/changelog/',
  // 发布说明(`npm run release:notes` 生成,每次推远端一份):写的是**那一次发布**带上线的东西,
  // 里面的数字(如「全景页限流分母改为 30/203」)是那次发布时的事实,与 CHANGELOG 分片同一个理由 ——
  // 不豁免的话,下一个加接口的人会被一份说了当时实话的旧发布说明打红(2026-09-19 营销小游戏批实撞)。
  'docs/releases/',
  // 模块盘点快照(2026-09-01 定落点):audit-<日期>-<模块>.md 定稿即冻结,数字停在盘点那天。
  // 只豁免 audit- 前缀 —— 同目录的 product-status.html 是常驻盘点页,数字必须保持新,继续扫。
  'docs/inventory/audit-',
  // 已收口战役的编排文档:收口后目录只作历史留存(先例:964a4a6 归档提交原话),里面的数字
  // 是派单/收口那一刻的证据,不回改(2026-09-08 实撞:任务数从 40 涨到 42,增长与忠诚战役的
  // 历史派单被打红)。**只豁免已收口的,活战役继续扫**;收口一条补一行,与
  // test/retiredMechanisms.test.ts 的 CLOSED_CAMPAIGNS 保持同一份名单。
  'docs/campaigns/2026-09-02-对账优化/',
  'docs/campaigns/2026-09-02-法币充值支付/',
  'docs/campaigns/2026-09-03-供应商接入面/',
  'docs/campaigns/2026-09-04-增长与忠诚修复/',
  'docs/campaigns/2026-09-04-资金补验/',
];

/**
 * 行级豁免标记(纪律 ②ʸ:扫描器分不出「主张」与「对主张的引用」)。
 *
 * `当时` 的豁免面偏宽,是**明知而接受的代价**:活文档里有大量「阶段 X ✅ 已交付(当时 12 型…)」
 * 这类历史交付记录,它们是对的,守卫不该红。换来的风险是有人把一句真错误说法混进带「当时」的行里。
 * 判断依据:守卫红在正确的文本上,下场是被人关掉 —— 那比漏掉一条更糟。
 */
export const EXEMPT_MARKERS = ['勘误', '当时', '历史记录', '已过时'];

export function isExemptLine(line: string): boolean {
  return EXEMPT_MARKERS.some((m) => line.includes(m));
}

/**
 * 数量主张的豁免必须**就近**判,不能整行豁免。
 *
 * 2026-08-04 装这条守卫时当场撞上:`product-architecture.md` 有一行同时写着
 * 「已挂 21 个 job」(过时,实际 23)和句尾一句「2026-08-03 勘误:…」——
 * 按整行豁免的话守卫全绿,而它要抓的那个数就在同一行里。
 * 这正是纪律 ②ʸ 配套那条「勘误说明与状态标记要分行」的另一面:
 * **写文档的人做不到永远分行,那就让判定自己分得开。**
 */
const EXEMPT_WINDOW = 32;

function exemptNear(line: string, at: number): boolean {
  const seg = line.slice(Math.max(0, at - EXEMPT_WINDOW), at + EXEMPT_WINDOW);
  return EXEMPT_MARKERS.some((m) => seg.includes(m));
}

export function isArchive(path: string): boolean {
  return ARCHIVES.includes(path) || ARCHIVE_PREFIXES.some((p) => path.startsWith(p));
}

const CN_NUM: Record<string, number> = {
  一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
  十一: 11, 十二: 12, 十三: 13, 十四: 14, 十五: 15, 十六: 16, 十七: 17, 十八: 18,
  十九: 19, 二十: 20, 二十一: 21, 二十二: 22, 二十三: 23, 二十四: 24,
};

/** 「八」/「23」都要认;认不出返回 null(**不猜**,猜错等于凭空造一条主张)。 */
export function parseNum(raw: string): number | null {
  const t = raw.trim();
  if (/^\d+$/.test(t)) return Number(t);
  return CN_NUM[t] ?? null;
}

/** 判断某个数字**紧邻的上文**属于谁 —— 同一行里同时出现租户与平台两个数是常态。 */
const SCOPE_WINDOW = 16;

export interface CountFact {
  key: string;
  label: string;
  /** 必须带一个捕获组:数字本身。 */
  patterns: RegExp[];
  /** 数字前 16 字内**必须**出现其一(留空 = 不要求)。 */
  nearAny?: string[];
  /** 数字前 16 字内**不许**出现任何一个。 */
  farFrom?: string[];
  why: string;
}

export const COUNT_FACTS: CountFact[] = [
  {
    // 2026-08-11 补:文档散文写「15/133」,实测 23/157 —— 分母比机器数的少 24。
    // 这两个数**都可以从代码数出来**,却一直是手抄的,正是「可推导事实不许手写」漏掉的一处。
    key: 'apiRoutes',
    label: '接口路由总数',
    // **锚点写进模式本身,不用 nearAny** —— `SCOPE_WINDOW` 只有 16 字,
    // 而「限流」离那个数字 28 个字符,nearAny 版本扫不到任何东西(第一版就是这样,
    // 证伪当场没红才发现)。模式自带锚点后,窗口大小就不再是隐藏前提。
    patterns: [/限流[^。\n]{0,40}?\d+\s*\/\s*(\d+)/g],
    why: 'src/app/api 下 route.ts 的个数是唯一事实源;手抄的分母每加一个接口就旧一次',
  },
  {
    key: 'rateLimitedRoutes',
    label: '已接限流的路由数',
    patterns: [/限流[^。\n]{0,40}?(\d+)\s*\/\s*\d+/g],
    why: '真正 await persistentRateLimit( / await ipRateLimit( 的路由数是唯一事实源(2026-08-30 起 IP 维度走后者)',
  },
  {
    key: 'cronJobs',
    label: '定时任务数',
    // 「已挂 21 个 job」「21 个定时任务」两种写法都出现过。
    patterns: [/(\d+)\s*个\s*job/g, /(\d+)\s*个定时任务/g, /定时任务[^。\n]{0,6}?(\d+)\s*个/g],
    why: '调度器 JOBS 是唯一事实源;手抄的数字每加一个任务就旧一次',
  },
  {
    key: 'eventTypes',
    label: '事件类型数',
    patterns: [/(\d+)\s*种事件/g, /事件类型[^。\n]{0,6}?(\d+)\s*种/g],
    why: 'EVENT_TYPES 注册表是唯一事实源',
  },
  {
    key: 'tenantReportViews',
    label: '租户报表视图数',
    // 「`/admin/reports` 八视图」;数字与「视图」之间不许有「个」——
    // 「第八个视图」「三个视图」说的是别的东西(某一个视图 / 埋点页),不是总数。
    patterns: [/([一二三四五六七八九十]|\d+)\s*视图/g],
    nearAny: ['租户', '/admin/reports'],
    farFrom: ['平台'],
    why: 'TENANT_REPORT_VIEWS 注册表是唯一事实源',
  },
  {
    key: 'platformReportViews',
    label: '平台报表视图数',
    patterns: [/([一二三四五六七八九十]|\d+)\s*视图/g],
    nearAny: ['平台'],
    why: 'PLATFORM_REPORT_VIEWS 注册表是唯一事实源',
  },
];

export interface Claim {
  line: number;
  text: string;
  claimed: number;
}

/** 扫出某份文本里所有「声称 fact 的数量」的地方。豁免行不计。 */
export function claimsIn(text: string, fact: CountFact): Claim[] {
  const out: Claim[] = [];
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    for (const pat of fact.patterns) {
      const re = new RegExp(pat.source, pat.flags.includes('g') ? pat.flags : `${pat.flags}g`);
      let m: RegExpExecArray | null;
      while ((m = re.exec(line)) !== null) {
        const n = parseNum(m[1]);
        if (n == null) continue;
        const before = line.slice(Math.max(0, m.index - SCOPE_WINDOW), m.index);
        if (fact.nearAny && !fact.nearAny.some((w) => before.includes(w))) continue;
        if (fact.farFrom && fact.farFrom.some((w) => before.includes(w))) continue;
        if (exemptNear(line, m.index)) continue;
        out.push({ line: i + 1, text: line.trim(), claimed: n });
      }
    }
  });
  return out;
}

export interface DeliveredFact {
  key: string;
  /** 运营/产品会用的那个词 —— 扫的是它,不是变量名(与退役登记表同一条口径)。 */
  label: string;
  /** 交付证据:某个文件里含某个字符串。判「它真的做完了」,而不是「我记得做完了」。 */
  evidence: { file: string; contains: string };
  why: string;
}

/**
 * 已交付功能登记表。每加一项要问:**它被标成未做的话,下一个人会不会重做一遍?**
 * 会,就登记;不会(比如内部重构),就别登记 —— 登记表长了没人维护,等于没有。
 */
export const DELIVERED_FACTS: DeliveredFact[] = [
  {
    key: 'sweepDelivered',
    label: '资金归集',
    evidence: { file: 'src/app/api/internal/sweep/route.ts', contains: 'sweepRecord.createMany' },
    why: '2026-09-01 批 G 交付(SweepRecord 入库 + 内部接口 + 参考签名器 + 对账页已归集/待归集),'
      + '而功能状态唯一来源 product-architecture.md 到 09-02 仍写着 signer 侧工具还没做、需租户手动归集(归集盘点 #5)——'
      + '下一个人照旧文档会把它再做一遍',
  },
  {
    key: 'operatorTwoFactor',
    label: '平台操作员两步验证',
    evidence: { file: 'src/app/api/admin/2fa/setup/route.ts', contains: 'twoFactorSecret' },
    why: '2026-08-07 交付,而 roadmap 到 2026-09-01 仍写着「缺设置 API+UI,平台超管现为纯密码,高优」——'
      + '这是"做了的没进文案"里最贵的一种:下一个人会把它再做一遍,'
      + '而且会误以为平台超管此刻是裸密码,据此做错安全判断',
  },
  {
    key: 'referralFallback',
    label: '代理归属回落',
    evidence: { file: 'src/lib/acquisitionSpec.ts', contains: 'referralCodeFromTouch' },
    why: '2026-08-05 交付。它改的是分佣依据 —— 文档没写的话,下一个人查「为什么这人有上级但注册时没带码」会当成缺陷去「修」',
  },
  {
    key: 'segmentMerge',
    label: '圈人条件合流',
    evidence: { file: 'src/lib/segmentSpec.ts', contains: 'SEGMENT_DIMS' },
    why: '2026-08-05 交付。站内信圈人从 2 个维度扩到 8 个,与营销活动同一套;文档还写着「按价值档 × 生命周期」的话,运营不会去找流失分那一栏',
  },
  {
    key: 'broadcastAttribution',
    label: '群发效果归因',
    evidence: { file: 'src/lib/broadcastAttribution.ts', contains: 'export' },
    why: '2026-08-03 盘点实测:已交付、连 PRD 都在,文档仍标「→ Next」',
  },
  {
    key: 'bandHistory',
    label: '档位历史',
    evidence: { file: 'src/app/admin/users/Profile360Drawer.tsx', contains: '档位历史' },
    why: '同上,已在 360 抽屉里跑',
  },
  {
    key: 'geoFactor',
    label: '市场分层',
    evidence: { file: 'src/lib/geoTiers.ts', contains: 'export' },
    why: '地理已是正式画像因子且后台可配,盘点时文档全节未提',
  },
  {
    key: 'marketDistribution',
    label: '市场分布',
    evidence: { file: 'src/lib/reportViews.ts', contains: "value: 'market'" },
    why: '平台报表第十个视图,盘点时清单里没有它',
  },
  {
    key: 'churnExport',
    label: '流失分',
    // ⚠️ 落点 2026-08-29 换过:原来钉的是列表的「流失分 ≥」筛选,而那个框已让位给「账号状态」
    // (用户拍板)。**流失分本身没有被撤** —— 列表仍能按它排序、营销仍能按它圈人,
    // 所以这条事实要留着(它防的是「已交付被写成没做」),只是换一个还活着的落点来钉。
    evidence: { file: 'src/lib/adminUserList.ts', contains: 'churnScore: { sort:' },
    why: '2026-08-04 交付列表排序 + 圈人条件(筛选框 08-29 让位给账号状态)',
  },
  {
    key: 'providerOrders',
    label: '注单明细',
    evidence: { file: 'src/lib/cryptogameOrders.ts', contains: 'ingestOrders' },
    why: '三方局内明细已接,盘点前文档写「卡在游戏方不回传」(不成立)',
  },
  {
    key: 'visitDimension',
    label: '访问',
    evidence: { file: 'src/lib/acquisitionSpec.ts', contains: 'VISIT_COOKIE' },
    why: '2026-08-04 事件仓一期:事件带访问维度,不可回填',
  },
  {
    key: 'behaviorFeatures',
    label: '行为特征',
    evidence: { file: 'src/lib/eventFeatureSpec.ts', contains: 'withinDataBoundary' },
    why: '登录/访问/游戏启动进画像因子体系',
  },
  {
    key: 'profileSummary',
    label: '画像摘要',
    evidence: { file: 'src/lib/profileSummary.ts', contains: 'export' },
    why: 'LLM 画像摘要层已交付',
  },
  {
    key: 'supportCapabilities',
    label: '能力声明',
    evidence: { file: 'src/lib/supportDataShape.ts', contains: 'buildCapabilities' },
    why:
      '2026-08-12 交付(AI 客服数据接口的筛选/翻页 + 声明)。登记它是因为它已经被写错过一次:'
      + '同一节里「AI 答得出个人问题」顶着 ❌ 挂了两天,而那套 API 早在 08-10 就上线了 —— '
      + '一条写着「没做」的已交付功能,后果是下一个人照着它再做一遍。'
      + '而这一档更贵:重做的人很可能先声明再实现,那正好是对方红线二说的最坏顺序',
  },
];

// 「待做」2026-09-02 补(归集盘点 #5):product-architecture 把已交付的归集写成
// 「signer 侧工具待做」挂了一天多,而这个词当时不在表里 —— 守卫对它是瞎的。
const NEGATIVE = ['❌', '未做', '没做', '尚未实现', '暂未实现', '→ Next', '压根没有', '待做'];
const POSITIVE = ['✅', '已交付', '已实现', '已接', '已上线'];

/**
 * 「这一行把某个已交付功能说成了没做」。
 *
 * 判据不是「同一行出现了名字和 ❌」—— 一行里列十项、其中九项已交付一项没做是常态。
 * 要求:名字与否定词**相距 ≤24 字**,且这段区间里**没有**任何肯定标记。
 */
export function staleClaimsIn(text: string, fact: DeliveredFact): Claim[] {
  const out: Claim[] = [];
  text.split('\n').forEach((line, i) => {
    if (isExemptLine(line)) return;
    let from = 0;
    for (;;) {
      const at = line.indexOf(fact.label, from);
      if (at < 0) break;
      from = at + fact.label.length;
      for (const neg of NEGATIVE) {
        for (const [a, b] of [[from, from + 24], [Math.max(0, at - 24), at]] as const) {
          const seg = line.slice(a, b);
          if (!seg.includes(neg)) continue;
          if (POSITIVE.some((p) => seg.includes(p))) continue;
          out.push({ line: i + 1, text: line.trim(), claimed: 0 });
        }
      }
    }
  });
  return out;
}
