/**
 * 已决定不做 / 已删除的机制登记表。
 *
 * ── 为什么需要它(2026-08-03 盘点定)──────────────────────────────────────
 * 这个项目有一条纪律:「删一个机制,除了删代码,还要 grep 它在运营文案里的名字」。
 * 纪律本身是对的,失效点在**执行**:grep 的范围是「我想得起来的文件」。
 * 实测连着漏了同一批:`.env.example`、`docker-compose.yml`、`roadmap.md`
 * 从来没进过检索面 —— 于是删了 KYC 之后,新人 `cp .env.example .env` 仍会照着
 * 配一个不存在的服务商;删了「客服渠道可配」的待办之后,路线图里还挂着它。
 *
 * 靠人记得去 grep 哪些文件 = 不可靠。**这张表把它变成会红的东西**:
 * 守卫扫**全部被 git 跟踪的文件**,不是某几个目录。
 *
 * ── 提名字不等于违规 ─────────────────────────────────────────────────────
 * 解释「这东西已经没了」时必须能提它的名字,否则留痕就得删干净,
 * 而删干净会让它以「遗漏」的形式复活(与 ADR-26 保留那条 ADR 同一理由)。
 * 所以判据是:**可以提,但同一行要说明它已经没了** —— 带上 `RETIREMENT_MARKERS`
 * 里任一个词即可。这与「勘误行要带勘误二字」(纪律 ②ʸ)是同一套约定的推广。
 */

export interface RetiredMechanism {
  /** 人话名字,报错时显示给写代码的人 */
  label: string;
  /** 这个机制在代码/配置/文档里可能出现的标识符与变量名 */
  names: string[];
  /** 拍板依据(ADR 编号或日期),报错时一并给出,免得有人以为是误报 */
  decision: string;
  /**
   * **同音词**:含登记名却指着另一件**仍然生效**的东西的写法。
   *
   * 退役的是产品功能,不是那个词。`责任博彩红线`(禁止按风险画像定向发营销)至今
   * 由 schema 注释、两处 reporting 剥离、三条测试共同守着 —— 它跟「限额/自我排除
   * 那个已下线的功能」只是共用了四个字。不写明的话,守卫会逼人把一条**活着的**
   * 红线注释改成「已退役」,那比不扫更糟。
   */
  aliases?: string[];
}

export const RETIRED_MECHANISMS: RetiredMechanism[] = [
  {
    label: '「免打码现金不得绑事件触发」这条红线(经济不变量② / ADR-24)',
    // ⚠️ **为什么这条要进这张表**:它被撤销时,判定层(zod)改一处就生效了,
    // 而钉着它的**夹具与文案散在 `scripts/` 与 `docs/` 里**,`npm test` 不跑 E2E 脚本 ——
    // 于是「本地全绿、CI 红在一条 AI 起草的 E2E 上」,而那条红出现在推完之后。
    // 这张表扫的是**全部被 git 跟踪的文件**,正好补上那个盲区。
    //
    // 只登记**合起来才有意义**的说法。不登记 `creditCash` 裸词 —— 那个动作本身还活着
    // 且到处都是,登记进来守卫会恒红(这张表文件头写过:粗粒度的词会撞同音词,那比不扫更糟)。
    names: ['禁绑事件', '不得绑事件触发', '不能绑事件触发'],
    // 同音词:仍然活着的三条准入里,「打码基数只能 BONUS」常与它写在同一段落。
    // 它管的是「锁定奖金按什么基数算打码」,与发不发免打码现金无关,**没有跟着撤**。
    aliases: ['打码基数只能', 'wageringBasisMustBeBonus'],
    decision: 'ADR-24 已撤销;2026-09-19 PO 拍板「甲 · 无条件放开」,PRD docs/prd/2026-09-19-uncapped-cash-on-event.md',
  },
  {
    label: '推广返佣按下线逐局净亏计佣',
    // 只登记旧计提入口与三个退役配置读取的标识符。「净亏」「整局」是通用词(亏损返现、按局触发的活动都还在用),
    // 登记进来会逼人把活着的东西改成「已退役」—— 这张表文件头写过的那条判据。
    names: ['accrueReferralCommission', 'reaccrueReferralCommissionAfterLateSettlement', 'referralLevelsBps', 'referralRequireDeposit', 'planReferralChain'],
    decision: 'ADR-52;2026-09-17 PO 批 PRD docs/prd/2026-09-17-referral-turnover-commission.md(改按下线每日有效投注按天结算)',
  },
  {
    label: '营销活动的四步向导与模板层',
    // ⚠️ **只登记那几个「合起来才有意义」的说法**,不登记「向导」「模板」这两个裸词:
    // 前者在别处指着活着的东西(新建租户向导、活动向导的后继),后者更是通用词
    // (站内信模板、发布说明模板)—— 登记进来守卫会恒红,而那比不扫更糟
    // (「先问这个名字是不是别的名字的前缀 / 同音词」,这张表的文件头已写过这条)。
    // ⚠️ 一度还登记了 `paramsOf(` 与「模板认不出来」—— **太粗**:前者是很常见的局部
    // helper 名,后者是解释历史时的正常措辞,第一次跑就撞在一批完全正确的散文上。
    // 这张表的文件头写过这条判据(粗粒度的词会撞同音词,那比不扫更糟),这次自己栽了一次。
    names: ['四步向导', '活动类型 ②奖励设置', 'promoTemplates', 'TPL_DEFAULTS', 'tplKeyOf'],
    // 「新建向导」在别的模块里还活着;「模板」在站内信与发布说明里是另一回事。
    aliases: ['站内信模板', '发布说明模板', '知识卡模板', '提示词模板'],
    decision: '2026-09-11 用户拍板推翻重做成积木台(PRD 2026-09-11-promo-block-builder 批 1)',
  },
  {
    label: '营销活动的 AI 对话面板',
    // 对话面板本身退役;**AI 建活动这件事没退役** —— 它现在长在积木台那一行输入框里。
    // 所以登记的是面板的标识符,不是「AI 建活动」这个能力名。
    // **只登记标识符**。一度把「对话流」「左对话」也登记了 —— 它们是通用 UI 词,
    // 第一次跑就撞在 2026-08-09 那份历史原型件上(那份是定稿归档,本来就该留着当时的说法)。
    // 这张表的文件头写过这条:粗粒度的词会撞同音词,而那比不扫更糟。
    names: ['AiPanel', 'ReadbackPane', 'ConfirmWalk'],
    aliases: ['AI 建活动', 'AI 摆积木', 'ai-draft'],
    decision: '2026-09-11 用户拍板:逐项确认的载体从清单换成画布上的黄积木(PRD 2026-09-11-promo-block-builder D-3)',
  },
  {
    label: '链接式邮箱验证',
    // 中文名一起登记 —— 运营文案与玩家提示里写的是「验证链接」,不是函数名。
    // ⚠️ **不要登记 `bindEmail` / `confirmEmail` 这两个裸函数名**:它们太短,
    // 容易是别的活着的函数名(如 `sendBindCode` / `confirmBind`)的子串,登记进来会让守卫恒红 ——
    // 与玩家端规范里「先问这个名字是不是别的名字的前缀」同一个坑,装这条时当场撞到。
    names: ['/verify-email', 'verify-email', '验证链接'],
    // 「验证码」是活着的机制,别把它一起扫掉。
    aliases: ['邮箱验证码', '验证码'],
    decision: '2026-08-30 用户拍板改为 6 位验证码 + 换绑新旧双验(PRD 2026-08-30-account-security-hardening)',
  },
  {
    label: '身份核验(KYC)旧桩',
    // 原来这里连中文名「身份核验」一起登记(漏掉的那几处写的从来不是变量名,是运营看得懂的那个词)。
    // **2026-09-10 起不再登记中文名**:PO 把 KYC 改判为后期做,它现在是计划中的能力,
    // 路线图与合规清单里写它是正当的 —— 继续登记会逼人给一条活着的待办挂「已退役」。
    // 退役的只是 8-03 删掉的那套旧桩(下面这几个标识符);重做 KYC 时是新结构,开工前先移除本条。
    names: ['KYC_PROVIDER', 'KYC_API_KEY', 'kycStatus', 'KycRecord', 'KycStatus', 'getKycProvider'],
    decision: 'ADR-31(2026-08-03 删除旧桩;2026-09-10 PO 改判为后期做 —— 退役的是旧实现,不是这个能力)',
  },
  {
    label: '责任博彩',
    names: ['responsibleGambling', 'selfExcludedUntil', 'dailyLossLimit', '责任博彩'],
    aliases: ['责任博彩红线'],
    decision: 'ADR-26(2026-07-27 用户拍板永久不做)',
  },
  {
    label: '营销双轨切换机器',
    names: ['promoRulesV2', 'rewardsSwitch', 'dispatchSwitch', 'PromoShadowHit'],
    decision: '2026-07-24 双轨退役(L3 成为唯一发放路径)',
  },
  {
    label: '活动互斥组(设计从未实现)',
    names: ['exclusivityGroup', 'PromoRuleMode'],
    decision: '2026-07-25 删除(同一未实现设计的两半)',
  },
  {
    label: '时区「首笔真实充值后冻结」(改为开通时定死、永不可改)',
    // **只登记这套判定专有的标识符**。中文的「冻结」二字**故意不登记** ——
    // 它在本仓库同时指着好几件**仍然生效**的事(活动 `frozenAt`、提现冻结余额),
    // 登记粗粒度词会逼人把活着的红线改成「已退役」,那比不扫更糟(见上方 aliases 注释)。
    names: ['tzChangeVerdict', 'TzChangeInput', 'tenantHasRealDeposit', 'tzHasRealDeposit', 'tzIsPlatform', 'tzFrozen', 'tenant.timezone.change', '时区冻结', '时区已冻结'],
    decision: '2026-08-14 用户拍板:时区在开通租户时定死,此后任何人(含平台)都不能改(取代 ADR-42 规则 4 的首充冻结)',
  },
  {
    label: '直连供应商「PP 电子」(我方内置的 Pragmatic Play 协议模拟器,含演示厅与模拟 RGS)',
    // **中文名一起登记** —— 运营看得懂的那个词是「内置 PP 演示厅」「模拟 RGS」,不是变量名;
    // 只扫标识符 = 只扫了我自己写的那一半(纪律 ②ᶻ)。
    //
    // ⚠️ **这四个字不许粗到只写「演示厅」或「PP」**:
    //  · 「演示厅」与 EliteHubz 的**试玩通道**用词接近,而后者是**活着的能力**
    //    (玩家页「试玩」胶囊 · 服务状况页通道行 · 后台 EliteHubz 卡上的开关都在读它);
    //  · 「PP」两个字母是 `PRGM`(EliteHubz 聚合商下的 **Pragmatic Play 真厂牌,库里 759 款**)
    //    的日常简称。**那家没有退役**,退役的是我方自签自结的模拟器。
    // 粗词会逼人把活着的东西改成「已退役」,那比不扫更糟(见本文件顶部 aliases 注释)。
    //
    // ⚠️ **没有 aliases 是核查过的,不是漏写**:上面每个名字都不是「Pragmatic Play」/「PRGM」
    // 的子串(`includes` 大小写敏感,`pragmaticPlay` ≠ `Pragmatic Play`),所以那两个活着的
    // 名字不会被本条误伤,也就不需要同音词豁免。**加一条用不上的 alias 等于给守卫开一个洞**
    // (它会连带豁免同一行里真正的违规),所以刻意留空。
    //
    // ⚠️ **还有两个中文名没登记进来,是被在途文件挡住的**(交 task-18):
    //  · 「PP 电子」(玩家可见的厅名)—— `test/gameHall.test.ts` 与 `docs/releases/` 各有一处;
    //  · 「MockPPGame」—— `.claude/rules/frontend-aurora.md` 与 `docs/design-system.md` 各一处。
    // 这四处都是别的会话在途或历史发布说明,本单不碰。它们清干净之后要把这两个名字补进来。
    names: [
      'PP_PROVIDER', 'PragmaticAggregator', 'syncPragmaticCatalog', 'DEFAULT_PP_GAMES', 'pragmaticPlay',
      'PP_DEMO', 'PP_API_URL', 'PP_SECURE_LOGIN', 'PP_HASH_ALGO',
      'ppDemoStateNow', 'setPpDemoAdminOn', 'ppDemoSpec', '/play/pp', '/api/mock-pp',
      '内置 PP 演示厅', '模拟 RGS',
    ],
    decision: '2026-09-04 PO 拍板「产品里删除 PP 电子供应商,这个是模拟的,所以要删除」,选大档(连适配器一起删)；代码面 task-17,数据与文档收口 task-18',
  },
  {
    label: '返水的五层继承定价链与「默认层」兜底(返水改按场馆定价)',
    // ⚠️ **只登记「返水限定」的说法,裸的「五层继承」「默认层」两个词故意不登记。**
    // ⚠️ **勘误(2026-09-08,战役 T12)**:本段原写「那两个词此刻仍然指着活着的东西:
    // 经验比例与打码贡献还走那条链」——**两半都已不成立**:打码 2026-09-07(T09)、
    // 经验 2026-09-08(T12,PRD D-3 取消整个旋钮)先后改按场馆/系数算,
    // 五层链上**没有任何一个旋钮还在被发放侧读**。那一页也已第三次改名成「生效值总览」,
    // 三个旧页名(游戏打码返水规则 / 打码与经验 / 经验比例)都已退役。
    // **两个裸词仍然不在这里登记**。⚠️ **勘误(2026-09-08,战役 T13)**:上一版写的理由是
    // 「它们指的是 `gamePlane.ts` 里还没拆掉的解析代码与旧值(T13 整块退役)」——
    // **T13 做完了,而这条理由只兑现了一半,所以结论不变**:
    //  · 兑现的那一半:按五层解析三个旋钮的导出(`gameXpBps` / `gameWagerBps` /
    //    `resolveRebate`)与返水比例表的按层枚举已删,发放侧零消费方;
    //  · **没兑现的那一半**:`rebateSource` / `effectiveKnob` / `rebateKeysOf` 连同
    //    五层解析器**仍然活着**,读它们的是 `scripts/materialize-venues.ts` ——
    //    还没物化过的租户要靠它把旧值搬成场馆行(PRD §3.8)。所以「五层继承」
    //    这四个字此刻**仍然指着活代码**,登记它会让那段代码自己先红。
    //  · 另外那条理由一个字没变:本战役目录里的 plan / 派单必然原样写着这两个词,
    //    那是**决策记录**不是活指引(实测:登记「五层继承」会红在 46 行、
    //    「默认层」46 行,含**冻结的 PRD**与指挥官的 CHANGELOG)。
    // 登记粗粒度词会逼人把那些改成「已退役」,那比不扫更糟(见本文件顶部 aliases 注释)。
    // 三个旧页名已于 2026-09-11(战役「开发速度优化」T09)单独登记,见下方「生效值总览页的三个旧页名」一条;
    // 原来卡住它的理由(本战役目录里的 plan / 派单原样写着旧名)随战役 09-08 收口、目录进 CLOSED_CAMPAIGNS 而解除。
    //
    // ⚠️ **代码里那几个导出(`rebateRowKeys` / `REBATE_LAYERS` / `planeKeysOfRow` /
    //     `RebateRowKey` / `gamesWithOwnRebate` / `gameOwnRebate`)2026-09-08 已随 T13 删除,
    //     但**仍然没登记在这里**,同样不是漏写**:登记它们会红在本战役目录的派单上
    //     (task-01 归宿清单 / task-13 派单里逐个点着名字,那是决策记录)。
    //     防它们被接回去的仍是那条更精确的守卫 —— `test/gameVendorLevel.test.ts` ⑩,
    //     T13 起它的方向从「零消费方」改成「已删且不许回来」,并且**先去注释再判**:
    //     旧版用裸 `includes` 做前置断言,符号删掉后被 `gamePlane.ts` 里那句
    //     「这几个导出已在 T13 删除」的**说明**喂饱,恒绿(纪律 ②ʸ,当场撞到)。
    //
    // 登记的是**运营与玩家看得见的那几句话**:比例表里的「🎮 游戏专属比例」整块已经没了
    // (逐游戏覆盖现在是一行 `games` 场馆),「按分组比例」也不再是返水的算法。
    names: [
      '返水五层继承', '返水的五层继承', '返水默认层', '返水的默认层',
      '游戏专属比例', '专属比例优先', '按分组比例', '返水分组比例',
    ],
    // 「返水分组名的名册」(`rebateLabels` / `rebateLabelSpec`)**仍然活着**:返水明细读的是
    // 历史事件里的裸桶键(可能是已删分类、旧厂商 key、场馆 key),那条兜底链一直承重。
    aliases: ['返水分组名'],
    decision: 'PRD 2026-09-07-rebate-venue-split §3.3 / §3.6 / §4;战役 T04(计提改按场馆分桶)+ T07(玩家端三层)',
  },
  {
    label: '偿付资产口径旧说明(充值地址余额不计入资产)',
    // 只登记整句 —— 「刻意不算」这四个字太粗,别处解释取舍时还会用到。
    // 这句在 2026-09-01 F4(充值地址纳入资产)后仍挂在对账页说明里一天多,
    // 与同屏上方的「待归集」自相矛盾 —— 运营读到的口径与页面数字相反。
    names: ['未归集的充值地址余额刻意不算'],
    decision: '2026-09-01 盘点 F4 已把真收到过钱的充值地址纳入资产;2026-09-02 归集盘点 #4 用户拍板清除旧口径句并钉死名',
  },
  // ── 以下四条 2026-09-11 由战役「开发速度优化」T09 从各测试里散着的死名守卫并进来 ──────────
  // 原守卫已删,前置断言(已知实例)搬进了 test/retiredMechanisms.test.ts;逐条对照见战役目录的并表对照表。
  {
    label: '后台自写的日期范围筛选组件(随筛选「二档」删除)',
    names: ['DateRangeFilter'],
    decision: '2026-09-06 后台列表页筛选换成 AdminQueryFilter(二档)时删除,零消费方;日期口径只剩 adminQuerySpec 一处(原守卫 test/adminQueryFilter.test.ts ⑤)',
  },
  {
    label: '活动配图字段 PromoRule.bannerKey(零消费方的假配置面)',
    // 与「营销双轨切换机器」那一条里的影子表同日从两个库删除;原守卫只扫 schema,本表扫全部被跟踪文件。
    names: ['bannerKey'],
    decision: '2026-08-02 清理:零消费方,活动配图曾因这个字段还在而被当成可用功能(原守卫 test/capture.test.ts)',
  },
  {
    label: '租户「客服联系方式」(被 AI 客服悬浮球取代的旧入口)',
    names: ['tenantSupportContact', 'supportContactHref', 'SupportContactProvider'],
    decision: '2026-08-10 用户拍板「旧联系方式直接替换」(PRD 2026-08-10-ai-support-integration-stage1);两个客服入口并存 = 玩家不知道该点哪个(原守卫 test/preLaunchFixes2.test.ts)',
  },
  {
    label: '「生效值总览」页的三个旧页名',
    // **带书名号登记**:裸的「打码与经验」撞同形词(「反转打码与经验」),裸的「经验比例」撞活代码里的字段说明 ——
    // 2026-09-11 干跑实测裸词分别红 5 / 35 行,带书名号只红在真把它当页名用的地方。
    names: ['游戏打码返水规则', '「打码与经验」', '「经验比例」'],
    decision: '2026-09-08 战役「返水按场馆定价」T12 第三次改名为「生效值总览」;该战役 09-08 收口后登记(原守卫 test/wagerVenueSpec.test.ts)',
  },
  {
    label: '租户后台「玩家端配色」与首页主题坞',
    // 玩家端配色从此只认前台换肤面板(`skinSpec.ts` / `SkinPanel.tsx`),首页也一样。
    // 2026-09-20 复核:首页静态稿的生成物(`home.css` / `home.script.ts` / `styles/fgg/`)已随亚洲版首页删除,
    // 原来「不登记 `data-scheme` / 主题坞」的理由(登记了会逼人去改不许手改的生成物)随之消失。
    // **仍然没有登记这两个词**:它们在已冻结的历史文档(CHANGELOG / 发布说明 / 归档)里大量出现,
    // 而那些不能为了过守卫去改 —— 要登记先给这份名单加豁免面,别硬塞。
    names: ['fggScheme', 'tenantScheme', 'resolveScheme', 'FGG_SCHEMES', 'SCHEME_SWATCH', 'HomeThemeDock', '玩家端配色'],
    decision: '2026-09-19 PO 拍板(PRD docs/prd/2026-09-19-player-skin-switcher.md §3.2)',
  },
];

/**
 * 「这一行是在说明它已经没了」的标记。
 *
 * 命中任一即放行 —— **不是豁免文件,是豁免这一行**:同一份文件里,一句解释退役的
 * 注释可以留,而一个真的还在读它的赋值语句照样会红。
 *
 * ⚠️ **「取消」故意不在表内,退役一律写「已删除」**(PO 2026-09-11 定,战役「开发速度优化」T09 Q2)。
 * 「取消」是常用词(取消订单 / 取消活动 / 取消冻结),放进来等于给**所有**登记名多开一个豁免口。
 * 曾经 `test/wagerVenueSpec.test.ts` 的旧页名守卫放行过「取消」(PRD 原话是「取消经验比例这个旋钮」),
 * 并进本表时收紧了 —— 撞到了就把那一行的用词改成「已删除」,别把「取消」加进来。
 */
export const RETIREMENT_MARKERS = [
  // '撤销'(2026-09-20 补):一条**被撤销的红线**与一个**被删掉的机制**,对本表是同一类 ——
  // 提它的名字是在解释「这道闸已经不在了」,而那正是本表允许的用法。
  '退役', '已删', '删除', '停写', '永久不做', '不做', '不再', '下线', '曾', '原写', '勘误', '撤销',
  'ADR-26', 'ADR-31', 'removed', 'retired', 'deleted',
];

/**
 * 「这一行在断言它不存在」的形态。
 *
 * 别的守卫为了钉住「它不许回来」,必须把名字原样写进断言里 —— 那正是**最该留着**的一类出现,
 * 却也是逐字扫描最容易误伤的一类。判据不靠语义猜测:这些写法本身就只有「断言缺席」一个含义。
 */
export const ABSENCE_ASSERTION_MARKERS = [
  'doesNotMatch', 'doesNotInclude', '!existsSync', 'not.toContain', '不许', '不得出现', '必须不存在',
];

/** 登记表里所有名字的扁平集合(守卫用)。 */
export function allRetiredNames(): string[] {
  return RETIRED_MECHANISMS.flatMap((m) => m.names);
}

/** 这一行里的命中其实是某条登记的「同音词」(指着另一件仍生效的事)。 */
export function isAlias(line: string): boolean {
  return RETIRED_MECHANISMS.some((m) => m.aliases?.some((a) => line.includes(a)));
}

/** 某个名字属于哪条登记(报错时给出拍板依据)。 */
export function retirementOf(name: string): RetiredMechanism | undefined {
  return RETIRED_MECHANISMS.find((m) => m.names.includes(name));
}
