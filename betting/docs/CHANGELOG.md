# CHANGELOG · 迭代历史(倒序)

> **写新条目**:照旧写在本文件 —— 插在文末那一行 HTML 注释的**正下方**,最新在上。
> **历史条目**在 `docs/changelog/`,按体积切片(约 250 KiB 一片),文件名是片内条目的最早 / 最晚日期;
> 条目顺序与原来那份整文件一致,所以同一片的日期范围可能交叠(原文件里就有倒挂与写在模板下方的条目)。
> **收进分片**:跑 `node scripts/changelog-slice.mjs` —— 把收件区的条目收进分片、重排索引;
> 结果只由内容决定,可以反复跑。收件区超过 250 KiB 时 `test/changelogSlices.test.ts` 会红着提醒。

<!-- AUTO:changelog-index 由 scripts/changelog-slice.mjs 生成,勿手改 -->
共 12 片 · 1095 条(最新在上)

| 分片 | 条目数 | 体积(KiB) |
|---|---|---|
| [2026-09-28--09-30](changelog/2026-09-28--09-30.md) | 36 | 96.4 |
| [2026-09-21--09-28](changelog/2026-09-21--09-28.md) | 120 | 247.3 |
| [2026-09-14--09-21](changelog/2026-09-14--09-21.md) | 86 | 247.5 |
| [2026-09-10--09-18](changelog/2026-09-10--09-18.md) | 95 | 249.3 |
| [2026-09-08--09-12](changelog/2026-09-08--09-12.md) | 85 | 248.6 |
| [2026-09-04--09-08](changelog/2026-09-04--09-08.md) | 72 | 248.7 |
| [2026-08-31--09-08](changelog/2026-08-31--09-08.md) | 88 | 247.1 |
| [2026-08-15--08-31](changelog/2026-08-15--08-31.md) | 84 | 249.1 |
| [2026-08-03--08-15](changelog/2026-08-03--08-15.md) | 75 | 247.7 |
| [2026-07-25--08-03](changelog/2026-07-25--08-03.md) | 91 | 249.4 |
| [2026-07-18--07-25](changelog/2026-07-18--07-25.md) | 96 | 244.1 |
| [2026-06--09-10](changelog/2026-06--09-10.md) | 167 | 248.3 |
<!-- /AUTO:changelog-index -->

<!-- 新条目插在这一行下面(最新在上);scripts/changelog-slice.mjs 以这一行为界 -->

## 2026-12-25 · 自研游戏下注没收到结果时,不再叫玩家「请重试」(B 档 · T2)

- **影响**:骰子 / Limbo / 掷币 / Plinko。下注已送达、只是回应丢了时,原来显示「网络错误,请重试」且余额不变,玩家照做就多下一注。现在说明「这一注可能已经成功」,并自动重新读取余额和「我的投注」。
- **还断着网**:写明余额可能不准;网络恢复后自动再读一次,也可以点「刷新余额和投注」。另有「查看我的投注」按钮。
- **不变**:余额不足、超上限等明确拒绝,原文案照旧。绝不自动重下注。下注接口、账本、资金规则没动。
- **也算结果不明**:网关报错页等不是 JSON 的回应、服务器内部出错(500,原显示「服务器错误,请稍后重试」)。收到结果之后刷新记录失败,不再误报成下注失败。
- **更早那一局的「赢了 / 未中奖」会清掉**,不会被当成这一注的结果。
- **接受的风险**:下注接口仍没有防重编号,玩家不核对就再点一次,仍会是第二注。六合彩与两款小游戏有同类问题,本单没修,都登记在 roadmap。
- **文件**:`src/components/games/playRequest.ts`(新)· `src/app/games/[game]/GamePlay.tsx` · `test/playRequest.test.ts`(新)· `test/roundNoPlayer.test.ts`(类型搬家,守卫跟着改路径)。

## 2026-12-25 · 删掉旧站充值页写死的假牌价,两处后台说明改成真实算法(B 档 · R1 · D-776)

- **影响**:旧站电脑端充值页,下单前不再显示「锁定牌价 1 USD = 7.24 CNY · 预计到账 …」(那是原型的演示数)。下单后仍显示这张单锁定的真实牌价与预计到账。手机端与 /v2 原来就没有这一行。
- **后台说明**:租户「系统配置 → 站点基础」与平台「新建租户」的「结算币种」,原来写「其他币种按汇率折算」,改成:稳定币 1:1;人民币按下单时锁定的牌价折算,牌价由租户在「资金托管 → 法币支付」里填。
- **不变**:人民币充值入口、牌价配置、换算、入账。
- **守卫**:充值页与充值视图里出现写死的牌价就红,按写法判,换个数字也抓得到。
- **文件**:`src/components/wallet/DepositForm.tsx` · `src/styles/pc/wallet.css` · `src/app/admin/settings/SettingsForm.tsx` · `src/app/platform/tenants/TenantManager.tsx` · `test/depositFiatFlow.test.ts`。

## 2026-12-25 · 接口层回归补跑,修两处过时的周期键(B 档 · T1 · v2-features X3)

- **影响**:只改测试脚本,产品行为没变。
- **起因**:`npm run test:rewards` 的 HTTP 层红在「审批闸接线行为用例」。脚本手写的周期键 `2026-W19` 产品不认,按规则拒发;产品是对的,测试数据过时。
- **改法**:周期键改由 `previousPeriodTz` 按夹具租户的时区算。同类一处(`e2e-v2-me-columns.ts` 的两期返现)一并改,它原来是绿的。
- **结果**:HTTP 层 47 步全部跑过,47 绿 0 红。逐步结果见 `docs/campaigns/2026-12-24-v2-features/verify/X3/summary.md`。
- **文件**:`scripts/{e2e-approval-wiring-http,e2e-v2-me-columns}.ts`。

## 2026-12-25 · 停用站点的玩家能登录、看余额、提现(C 档 · T3 · v2-features X1)

- **影响**:只影响被平台停用的站点,旧站与 /v2 都是。以前横幅写着「余额可正常提现」,玩家却登录不进去、提不了。现在能登录(停用前已登录的也不掉线)、看余额与资金明细、提现、管理收款地址、设支付密码、改登录密码、看安全中心、踢设备、打开新版个人中心、退出登录;后台照常审批。
- **改登录密码为什么放行**:停用后余额还在站里,密码泄露时玩家得能换掉它、踢掉别的设备。它自己的限流、输错锁定、演示账号拦截都没动。改两步验证与邮箱仍拒绝。
- **推翻 2026-08-03「上线前四修 ①」的一半**:当时定的是「停用后已登录玩家一律当未登录」。名单里的这些不再如此(D-768 / D-778 / D-786);**名单以外仍按那条办**,默认取人函数没放宽。
- **仍然拒绝**:充值、下注、开游戏、领返水 / 佣金 / 签到 / 活动、改资料、改两步验证 / 邮箱、站内信、投注记录。接口回 401,页面送到钱包页(旧站 `/wallet`,新版 `/v2/funds`),不再「登录 → 又跳登录」。进钱、玩钱入口自己的停用闸一条没动。
- **不变**:正常站点;玩家自己被停用 / 注销照旧拒绝;未知的站点状态拒绝;提现规则与审批。
- **文件**:`src/lib/{auth,playerAccessSpec(新)}.ts` · 13 个接口文件 · 两版外壳与钱包 / 提现 / 收款地址 / 安全中心页 · `src/app/v2/me/page.tsx` · `src/app/login/page.tsx` · `src/app/(promo)/layout.tsx` · `src/app/games/`、`src/app/page.tsx`(停用时不再请已登录的玩家去登录)· `src/lib/v2/nextPath.ts` · `test/suspendedSiteAccess.test.ts`(新,名单逐个钉)。

## 2026-12-24 · 新版玩家前端 /v2:提款(C 档 · T3 · v2-features T08)

- **影响**:只影响开了 `playerUiV2` 的租户。提款按钮不再弹「暂未开放」,进 `/v2/withdraw`(需登录;访客登录后直接到这一页)。余额、手续费与到账预估、规则、网络、收款地址(地址簿选 / 手填 / 就地添加)、支付密码与旧页同一套;「提款记录」进资金明细的提现分类。
- **防重复提款**:提交流程从旧提现表单抽成一份,新旧共用。每次提交必带幂等钥匙,被拒、断网后重点仍是同一把,只有成功才换。接口、手续费、限额、冷静期、审批、账本都没动。
- **旧站的行为变化(三处,页面与游戏内弹窗)**:① 就地添加收款地址时连点只发一次请求;② 断网或接口返回乱码时,浏览器控制台不再多一条未捕获的报错(画面照旧没有提示);③ 先发的余额请求晚回来时,不再用旧余额盖掉新余额。其余 HTML 改前改后只差冷静期里写的时刻。
- **新版与旧站不同**:没收到提交结果时明说「钱可能已经冻结」,列出最近一笔提款并给记录入口,不说失败 · 成功后表单收起,只显示服务端返回的那张单 · 换到另一族链时清空已填的地址 · 会话没了回登录页。
- **已知限制**:同一把钥匙重发时,接口回「请勿重复提交」而不是返回原单(余额或当日额度已用完时,会先回那两句);不会多出一张单。没收到结果就刷新或离开页面,钥匙会换,页面上写明了先看记录。
- **文件**:`src/components/wallet/{withdrawFlow,useWithdraw,withdrawView}.ts`(新)· `WithdrawForm.tsx` · `src/app/(member)/wallet/{withdrawCooldown.ts(新),WithdrawCooldownNotice.tsx}` · `src/app/v2/withdraw/`(新)· `src/components/v2/pages/withdraw/`(新)· `src/app/v2/funds/page.tsx`(认 `?type=withdraw`)· `src/lib/v2/{entries,comingSoon,api}.ts` · `src/lib/trackPaths.ts` · `test/withdrawFlow.test.ts`(新)。

## 2026-12-24 · 新版玩家前端 /v2:充值(C 档 · T3 · v2-features T07)

- **影响**:只影响开了 `playerUiV2` 的租户。充值按钮(底栏、右上角、首页、「我的」)不再弹「暂未开放」,进 `/v2/deposit`(需登录;访客登录后直接到这一页)。链上网络与法币通道排成一排,地址、最低额、确认数、可收币种、合约与旧页相同;法币下单与每一种订单状态、「已转账但没到账?」都有。「充值记录」进资金明细的充值分类。
- **付完款跳回哪**:在新版下的单回 `/v2/deposit`,其余回 `/wallet/deposit`。请求只带来源标记,服务端在这两个固定地址里选(`depositReturnPath`);重试沿用建单时的来源。限额、牌价、入账、回调、扫链都没动。
- **旧站的行为变化(两处,页面与游戏内弹窗)**:① 同一刻连点「下一步」「重新获取支付信息」「已转账但没到账」只发一次请求;② 连着点两条链时,先点的那条晚回来不再盖掉后点的地址。其余 HTML 改前改后逐字节相同。
- **新版与旧站不同**:进页面就替玩家选好第一个方式(两种宽度都选)· 有没付完的订单先显示它,通道关掉了也看得到 · 断网统一说「网络异常,请稍后再试」· 会话没了回登录页。不出现写死的牌价、「1 倍流水」、「接入中」占位。
- **文件**:`src/components/wallet/{depositFlow,submitForm,useDeposit}.ts` · `depositView.tsx`(新)· `DepositForm.tsx` · `addressBookFlow.ts` · `src/lib/deposits.ts` · `src/app/api/wallet/deposit/route.ts` · `src/app/v2/deposit/`(新)· `src/components/v2/pages/deposit/`(新)· `src/app/v2/funds/page.tsx` · `FundsPage.tsx`(认 `?type=deposit`)· `src/lib/v2/{entries,actions,api}.ts` · `src/components/v2/common/{shellActions.ts,V2Surfaces.tsx}` · `src/lib/trackPaths.ts` · `test/depositFlow.test.ts`(新)。

## 2026-12-24 · 新版玩家前端 /v2:钱包管理(收款地址)(C 档 · T3 · v2-features T06)

- **影响**:只影响开了 `playerUiV2` 的租户。「钱包管理」不再弹「暂未开放」,进 `/v2/addresses`(需登录):看、复制、添加、删除提现用的收款地址。接口、规则(白名单、冷静期、支付密码、锁定)、提示语与旧站相同,新旧两边是同一批地址。
- **一份流程**:从旧组件抽成 `components/wallet/addressBookFlow.ts`(流程)与 `addressBook.ts`(数据),两套外观共用。旧站收款地址页的 HTML 改前改后逐字节相同。
- **旧站的行为变化**:同一刻连点「保存地址」「确认删除」,以前会发出好几次请求,现在只发一次。删除弹窗在请求回来之前关掉,晚到的失败提示不再留到下一次打开。
- **新版与旧站不同的三处**:断网时显示「网络异常,请稍后再试」(旧站各有各的写法,没改)· 地址重复时真的滚到那一条并标出来(旧站手机版只说「已为你定位到上方记录」,既不滚也不标)· 第一次就没取到列表时显示接口原话和「重试」。会话没了时回登录页。
- **支付密码**只在内存,关掉删除弹窗或离开页面即清空;不自动重试。
- **文件**:`src/components/wallet/{addressBook,addressBookPresentation}.ts` · `AddressBookManager.tsx` · `addressBookFlow.ts`(新)· `src/app/(member)/wallet/addresses/{page.tsx,addressBookProps.ts(新)}` · `src/app/v2/addresses/`(新)· `src/components/v2/pages/addresses/`(新)· `src/lib/v2/{api,entries,comingSoon}.ts` · `src/lib/trackPaths.ts` · `test/addressBookFlow.test.ts`(新),四份守卫跟着搬家改指。

## 2026-12-24 · 新版玩家前端 /v2:登录后也找得到客服、消息、公告(C 档 · T2 · v2-features X2)

- **影响**:只影响开了 `playerUiV2` 的租户。手机「我的 → 更多功能」与电脑左侧菜单「个人中心」末尾各加「联系客服」「消息」「公告」三行(D-772),原有各行顺序不变;访客在电脑上点消息、公告先登录再回到那一页。电脑「消息」一行带未读数,与手机首页同一个接口、同一个数,0 不画。
- **「我的 · 实际盈亏」**的箭头改进新版盈亏报表,站内跳转;「返水返佣」「彩金优惠」仍去旧站。
- **未读数**:换页时重取;在消息页标为已读,左侧的数当场跟着变,不多发请求。
- **左侧菜单收紧行高**(D-781):多了三行,屏幕不够高时原有各行挤紧一些,顺序、文字、去向不变;1440×900 与 1920×1080 全部看得见。更矮的屏幕(如 1366×768)仍要在菜单里往下滚。
- **素材**:没有客服图标,用的是底栏「我的」那张人像;消息、公告用首页那两张,染成菜单的灰色。

## 2026-12-24 · 新版玩家前端 /v2:VIP 特权、代理接上(C 档 · T3 · v2-features T05)

- **影响**:只影响开了 `playerUiV2` 的租户。「VIP特权」进 `/v2/vip`(等级、经验、各等级权益、礼金记录,加返水的四个数、领取、领取记录),「代理」进 `/v2/agency`(推广链接与二维码、返佣比例、下级名单、每日佣金、领取佣金),都需登录。数、门槛、说明与旧站同一份;旧站 VIP、返水、推广三页外观与行为不变。
- **返水与 VIP 各取各的**:本站没开 VIP、或 VIP 那一块没取到时,已经挣到的返水仍看得到、领得了。推广已暂停时佣金照常领,链接、二维码、比例收起(同旧站);从没配过推广的站点只有一句说明。
- **领取**:提交到重取数据完成之前锁住,连点只发一次请求,不自动重发。没收到回答(断网、超时、网关报错)时不说失败:重取数据,看到到账就说已领取多少,没看到就说还没收到结果、可以「重新查看」。只到账一次仍由服务端的锁保证,接口与发钱规则一行没动。
- **「我的」页余额卡**跟着外壳余额变(D-769),手动刷新照旧。
- **做法**:旧组件里的口径抽成 `vipTierView` · `rebateClaimView` · `referralPageView` 三个纯模块两边引;领取流程在 `lib/v2/claimFlow.ts`(无 IO)。推广页有五句说明被既有守卫钉在旧组件里没有搬,由测试对拍两边一字不差。
- **已知**:旧站返水页、推广页断网时仍会说「领取失败」,本单按要求没动旧站行为。推广里程碑、返水比例表不在新版这两页里,仍在旧站看。

## 2026-12-24 · 新版玩家前端 /v2:安全中心(C 档 · T3 · v2-features T04)

- **影响**:只影响开了 `playerUiV2` 的租户。「安全中心」不再弹「暂未开放」,进 `/v2/security`(需登录)。改登录密码、设 / 改支付密码、两步验证(开启、恢复码、重新生成、关闭)、绑定 / 更换邮箱、登录设备与登录记录都能在这里办,接口、校验、提示语与旧站相同。
- **一份流程**:从旧组件抽成 `src/lib/accountSecurityFlow.ts`,两套外观共用。旧站安全中心的页面 HTML 改前改后逐字节相同。
- **旧站唯一的行为变化**:同一刻连点「保存」之类的按钮,以前会发出好几次请求,现在只发一次(按钮变灰要等重画,挡不住同一刻的连点;重复开启两步验证会把刚发的恢复码作废)。
- **新版与旧站不同的三处**:断网时显示「网络异常,请稍后再试」(旧站什么都不显示)· 恢复码铺在页面上、不在弹窗里,不会被误关 · 「退出其他所有设备」先确认一次。这台设备已被别处踢下线时,一操作就回登录页。
- **敏感内容**:密码、动态码、密钥、恢复码只在内存,关掉弹窗或离开页面即清空;二维码在本机画。
- **文件**:`src/lib/accountSecurityFlow.ts`(新)· `src/components/account/useSecurityFlow.ts`(新)· `src/app/(member)/account/security/SecurityClient.tsx` · `src/app/v2/security/`(新)· `src/components/v2/pages/security/`(新)· `src/lib/v2/{api,entries,comingSoon}.ts` · `src/lib/trackPaths.ts` · `test/accountSecurityFlow.test.ts`(新)。

## 2026-12-24 · 新版玩家前端 /v2:消息、公告、联系客服、忘记密码接上(C 档 · T3 · v2-features T03)

- **影响**:只影响开了 `playerUiV2` 的租户。四个入口不再弹「暂未开放」:「消息」「公告」进 `/v2/messages` 各自的页签(需登录);「联系客服」就地打开与旧站同一个客服窗口,本站没接就说「本站暂未接入在线客服」;「忘记密码」进 `/v2/forgot-password`,三种方式、接口、文案与旧站相同。旧站的找回、重设、消息三页外观与行为不变。
- **邮件里的链接**:从新版申请的指向 `/v2/reset-password`。请求只带一个来源标记,服务端只在两个固定地址之间选(`resetPagePath`),标记恰为 `v2` 且本租户开着新版才指新版,其余(没带、乱填、填了外部地址、新版关着)一律旧站。邮箱存不存在,回答仍是同一句。
- **在线客服**:/v2 挂旧站同一个挂件、同一份参数;登录、换账号后重新报身份,退出时先切断客服身份再登出(口径同旧站)。挂件自带的悬浮球两种宽度都不显示。
- **做法**:找回 / 重设的流程抽成 `useForgotPassword` / `useResetPassword` 两个不含外观的 hook,新旧两版共用;站内信的来源写法与标已读抽成 `inboxView`。重置规则、令牌、限流、撤会话、演示账号的处理都没动。
- **已知**:新版里登录后的页面目前没有「联系客服」入口,宽屏没有「消息」「公告」入口(设计稿如此),本单没有加。

## 2026-12-24 · 新版玩家前端 /v2:投注记录(C 档 · T3 · v2-features T02)

- **影响**:只影响开了 `playerUiV2` 的租户。「我的」页的「投注记录」不再弹「暂未开放」,进 `/v2/bets`(需登录)。原创游戏、第三方、六合彩、小游戏的注合在一页,可按类型 / 状态 / 时间筛选,每页 20 条;每注有投注额、派彩、盈亏、状态、时间、可复制的注单号,有投注内容的可展开。旧站不加这一页。
- **与 AI 客服同一份**(D-766):注单合并查询从 `supportDataApi.ts` 原样抽到 `src/lib/betRecords.ts`,两边都用它 —— 同一注的金额、派彩、状态在页面上和 AI 客服嘴里相等。**AI 客服接口返回逐字节不变**(不加小游戏)。
- **盈亏什么时候写「—」**:还没结算;或本金已原路退回、而派彩记 0 的(六合彩作废 / 冲正 / 撤单、自研作废)—— 写成负数是假话。
- **翻到上限不说「没有」**:三方注单一次最多翻一定量,按状态筛时可能翻完一段一条都没对上。这时页面写明「已查到哪、更早的还没查完」,点「加载更多」接着查。
- **接口**:新增只读 `GET /api/account/bets`,查谁只从会话取;认不得的筛选值与坏游标回 400。出参不含游戏码、供应商内部名;目录里查不到的游戏显示分类名。供应商给的投注内容只当纯文字、限长。
- **已知**:明细只保留约 180 天,更早的查不到(页脚写明);自研老游戏、供应商没给内容的注,投注内容显示「—」。
- **文件**:`src/lib/{betRecords(新),playerBets(新),playerBetView(新),supportDataApi,trackPaths}.ts` · `src/lib/v2/{api,entries,comingSoon}.ts` · `src/app/api/account/bets/` · `src/app/v2/bets/` · `src/components/v2/pages/bets/` · `test/playerBets.test.ts`(新);四个既有守卫的扫描对象随代码搬家改指 `betRecords.ts`,判据没松。

## 2026-12-24 · 新版玩家前端 /v2:资金明细、盈亏报表接上真页面(C 档 · T2 · v2-features T01)

- **影响**:只影响开了 `playerUiV2` 的租户。「我的」页的「资金明细」「盈亏报表」不再弹「暂未开放」,进 `/v2/funds`、`/v2/report`(需登录,没登录先去登录再回来)。内容与旧版「交易记录」「我的数据」同一接口、同一口径。旧页外观与行为不变。
- **外壳补齐三样**(D-765;/v2 不套旧布局,这几样原来没有):时间按站点时区显示(原来会静默按 UTC+8)· 资金动作后余额自动更新(全 /v2 一处监听,连发只算一轮)· 租户停用横幅(判定与文案同旧站)。
- **做法**:入口表 `src/lib/v2/entries.ts` 先于 `comingSoon.ts` 查,同名同时在两张表会红;二级页框架与统一件在 `components/v2/common/`,写法见 `docs/campaigns/2026-12-24-v2-features/v2-subpage-pattern.md`;旧页里的显示口径抽成 `walletHistoryView` / `accountStatsView` / `listById` 三个纯模块,新旧两边共用。
- **还没有**:其余入口仍弹「暂未开放」;/v2 发起充值后的到账轮询等充值接入时再做。

## 2026-12-22 · 「距上次充值 / 登录天数」算不对的搭配,保存时就拒绝(B 档 · T2 · X24 · D-754)

- **影响**:下面这些搭配原来存得进去、零报错,但发得不对,现在存不进去(新建、改草稿、AI 摆积木都一样),并说清为什么、可以怎么改。① 充值到账 + 距上次充值天数:判定时取到的是刚到账的这一笔(0 天),「≥ 15 天」该发的不发,「≤ 3 天」连从没充过的人也发(**多发**)。② 当日首次登录 + 距上次登录天数:同理。③ 注册、周期结算(含申请制)+ 任意一个:取不到天数,谁都不发。积木台里这几块是灰的,下面写着原因;已经摆在画布上、再换成这几种触发时会被移走并提示。每注 / 每局 / 绑定地址 / 手动发放照常可配,充值 + 距上次登录、登录 + 距上次充值也照常。
- **回归存送现在配不出来**:「很久没充、回来充值就送」要等新版营销引擎(登记表 P21 / P22,已定取值时排除本次)。眼下能用的近似做法:「当日首次登录」触发 +「距上次充值天数 ≥ N」,回来登录就送。
- **已在库里的这种活动会停发**:保存校验与执行器是同一道门,执行器跳过并计进异常事件的 `invalidRules`;玩家活动页不再列出它;后台打开看得到红字原因。要改就先暂停、退回草稿。
- **做法**:新纯模块 `promoSinceLastSpec.ts`(触发 × 字段 → 拒绝原因,唯一一张表;加了新触发事件没归类编译不过),`promoRules` 保存校验与 `promoBlocks` 面板 / 预检都问它;`specFieldMeta` 两条说明去掉「回归存送靠它」、写明不能用在哪(AI 的说明书由它生成,同步改准);`promoSpecDraft` 把这种拒绝归进「不许模型自己改到能过」—— 模型最省事的改法是删掉条件,那就成了人人都发。**取数与发放零改动。**
- **合入清单六条**:① 钱会不会重复发 —— 不碰幂等;堵的是多发。② 换租户 —— 无新增查询。③ 运营点得到吗 —— 灰块就地写原因,预检与保存同一句。④ 失败有信号吗 —— 本单补的就是这一条。⑤ 字段有人读吗 —— 无新字段 / 开关。⑥ 两套并存 —— 没有:校验与面板同一张表。
- **已知不覆盖**:① **登录记录默认只留 180 天**,「距上次登录 ≥ 200 天」这类填得更大的活动永远不发,本单不设上限(新引擎 batch1 §3.4 已定)。② 预演对事件类活动用的是批量取数,配了这两个天数时恒报 0 人(盘点 #15,原有)。③ 停在库里的坏活动仍可点「启用」,启用后一分不发、只在异常事件里计数(原有,所有校验不过的活动都这样)。
- **E2E**:`e2e-promo-conditions.ts` 加两段(真实保存函数 6 拒 10 允 × 3 种比较方式;直写库的坏活动一分不发,改前「≤ 3 天、从没充过」会发 1 笔),收尾补清没有外键的表(原来每跑一次留十来条 `AnalyticsEvent` 孤儿行);`e2e-promo-player.ts` 里 X23 那两组周期结算夹具改为断言「存不进去、页面不列、一分不发」。
- **文件**:`src/lib/{promoSinceLastSpec(新),promoRules,promoBlocks,promoFields,specFieldMeta,promoSpecDraft}.ts` · `test/promoSinceLast.test.ts`(新)· `scripts/{e2e-promo-conditions,e2e-promo-player}.ts` · `docs/{flows-promo-trigger,modules}.md` · `docs/prd/2026-09-20-stacking-and-per-user-caps.md`(一行指针)· 战役目录 `verify/X24/`。

## 2026-12-22 · 活动卡写明玩家条件,不符合的人不报「预计返现」(B 档 · T2 · X23 · X21 复验 C-1)

- **影响**:只给 VIP 3 以上的周返现,VIP 0 的玩家原来看到「预计返现 $100.00」,全卡一个字不提 VIP,每期都看到、每期都不发。现在活动卡的「参与条件」逐条写明玩家自己知道的条件(VIP 等级、注册天数、连续签到、可用余额、本期提过款、有奖金在打码、是否充过值、距上次充值 / 登录天数),所有活动类型都写;登录后此刻不符合的多一句「你目前不符合参与条件,见上方「参与条件」。」,周期返现同时把预计返现报成 $0.00(累计照报)。卡片状态与按钮不变(条件会变,报名又要赶在期初)。后台「玩家会看到什么」预览同步出现这些条件行。**实际发多少钱一分没变**(发放侧零改动)。
- **不透露的条件**(价值档、生命周期、流失分、标签、国家、账号状态):卡上只有一句「本活动只面向部分玩家,是否符合以实际发放为准。」;带这类条件的返现**对所有人**都不给预计金额,游戏挑战**对所有人**都不显示「我的进度」(引擎只给符合条件的人推进度,「玩了却一直是 0」就等于告诉他不符合)。客服数据接口随之不带这两个数。
- **做法**:新纯模块 `promoConditionDisclosure.ts`(字段 → 写明 / 不透露的穷举表,漏登记编译不过)· `promoPlayerTerms.playerTermLines`(措辞单源)· `promoPlayer.unmetConditionRules`(只喂写明的那几条给 `conditionsMet`,取数按这条活动由哪条发放路径判来选:事件触发、申请制用 `accountStateFor`,定时结算用 `accountStatesFor`)。同时命中时的先后:活动时间 → 期中报名 → 条件不符 → 门槛。
- **合入清单六条**:① 钱会不会重复发 —— 只动显示,不写任何数据。② 换租户 —— 新增查询都走既有取数函数,带 `tenantId` + 本人 id。③ 运营点得到吗 —— 条件积木原来就有,预览里看得到新句子。④ 失败有信号吗 —— 本单补的就是这一条:「照着做却没拿到」现在事前说明。⑤ 字段有人读吗 —— 无新字段 / 开关。⑥ 两套并存 —— 没有:判断复用 `conditionsMet` 与发放侧的取数函数,措辞玩家页与后台预览同一份。
- **已知不覆盖**:① 注册天数按**此刻**判,结算按期末判:本期之内跨过天数线的人,这一期的预计可能与结算不同。② 「距上次充值 / 登录天数」配在定时结算的返现上**谁都不发**(发放侧批量取数不给这两个值,改动前就有,本单未改);页面照实报 $0.00 并说「目前不符合」。〔勘误 2026-12-22 · X24:这种搭配现在存不进去;已在库里的不再列在活动页上。〕③ 申请制的「本结算期」指被申请的那一期(上一期)。
- **守卫改期望**:`test/promoCapSpec.test.ts` 渲染条件由三态放宽到六态;`test/promoPlayerTerms.test.ts`「player.* 一句都不出」改为只钉 `eventTermLines`(勘误写在测试里)。
- **E2E**:`e2e-promo-player.ts` 加三段 —— 写明的条件「预计金额 > 0 ⇔ 结算会发」270 人期 0 不一致;不透露的条件,符合与不符合的两人拿到的活动数据 108 对逐字节相同;四种状态与先后顺序。
- **文件**:`src/lib/{promoConditionDisclosure(新),promoPlayerTerms,promoPlayer}.ts` · `src/app/(promo)/promotions/PromotionsClient.tsx` · `test/{promoPlayerConditions(新),promoCapSpec,promoPlayerTerms}.test.ts` · `scripts/e2e-promo-player.ts` · `docs/{flows,knowledge-base-player,modules}.md` · 战役目录 `verify/X23/`。

## 2026-12-22 · 活动改动记录里的起止写成日期 · 三处过期说法改正 · 补签到后刷新的实机(B 档 · T1 · X22)

- **影响**:运营改活动起止后,审计日志与积木台里的改动记录写「改了「结束时间」:2026-12-20 → 2026-12-31」(租户时区的日子,与积木台上选的同一天),原来是一串 UTC 时刻(`2026-12-31T16:00:00.000Z`)。旧草稿重选同一天、只有存的时刻变了时,写「日期没变(仍是 2026-12-31),只是存的具体时刻变了」。历史审计行不改写,仍是原来的串。玩家看不到变化。
- **做法**:`promoBlocks.diffGraphs` 收必填 `tzOffsetMin`,起止只经 `windowDays`(X21 那一份),「改没改」仍按原始时刻比,解析不出的时刻原样显示;`PUT /api/admin/promo-rules/[id]` 按会话租户取时区(在保存之前取)。另:`promoSpecDraft` 知识卡的说明注释归位;`playerUiV2Config` / `SettingsForm` 里「唯一读取方是 /v2 布局」改成事实(开关闸 `gate.ts` + 后台设置页);`closing-diff-P1` 第 9 条「近期获奖走首渲染空态」加勘误(X13 起整块不画)。
- **合入清单六条**:① 钱会不会重复发 —— 不碰发放 / 账本 / 判定。② 换租户 —— 时区取会话租户那一行,不信传参。③ 运营点得到吗 —— 审计日志详情与积木台改动记录,原入口。④ 失败有信号吗 —— 取时区失败 = 保存报错且没有存(排在保存之前);坏时刻原样写出,不吞。⑤ 字段有人读吗 —— 无新字段 / 开关。⑥ 两套并存 —— 没有:日期只经 `windowDays`,不另写切日。
- **验证**:`test/promoBlocks.test.ts` +5 条(三种偏移 / 没改不产生记录 / 同一天 / 坏时刻 / 接线),改前四红、反方向一条改前改后都绿;证伪 F1–F3 各红在点名处。实机(betting_test · 3910):积木台改结束日 → 审计日志 1440;/v2「我的」375 / 1440 签到后点刷新,彩金优惠 $0.00 → $1.00,再领返水后返水返佣 $0.00 → $25.00,与库里分录逐分一致;页面报错为空;夹具残留 0。`# tests` 9942 + 5 = 9947。数字与截图在战役目录 `verify/X22/`。
- **文件**:`src/lib/{promoBlocks,promoSpecDraft,playerUiV2Config}.ts` · `src/app/api/admin/promo-rules/[id]/route.ts` · `src/app/admin/settings/SettingsForm.tsx` · `test/promoBlocks.test.ts` · 战役目录 `closing-diff-P1.md`、`verify/X22/`。

## 2026-12-22 · 玩家页「预计返现」按真实结算期算,不发的那一期不报数、说明原因(B 档 · T2 · X21b · X21 验收返工)

- **影响**:周返现从周二开始、本周已亏 $1,000,活动页原来写「预计返现 $100.00」,而那一期实际发 0。现在这张卡不显示金额,改说「本期在活动开始前就已起算,不参与结算;从 {日期} 起累计。」;活动不足一个完整周期、或会在本期结束前截止的,各有一句。登录与否都看得到(电脑卡片、手机详情弹层;`/v2/offers` 点卡片进的就是这个页面)。**「预计返现」的基数从「最近 7 天」改为「本结算期起点至今」**:周一从零起算,不再带上周的亏损;按月结算的从本月 1 日算起(原来也只看 7 天,会少报)。卡片小字改为「按本期至今估算,以实际结算为准」。客服数据接口对不发的那一期不再给「预计可返」。**实际发多少钱一分没变**(发放侧零改动)。
- **做法**:`cashbackPeriods.currentPeriodTz`(新,由 `previousPeriodTz` 推出)· `promoPlayer.unsettledPeriodNote`(新,判据与定时结算同一句、同一对函数),命中时 `progress = null` + `stateNote` · 删 `estimateWindowStart` / `CUR_WINDOW_MS` · `PromotionsClient` 的 `stateNote` 渲染加上 `running`。
- **合入清单六条**:① 钱会不会重复发 —— 只动显示,不写任何数据。② 换租户 —— 不新增查询,时区取本租户行。③ 运营点得到吗 —— 无新能力 / 开关。④ 失败有信号吗 —— 本单补的就是这一条:「看起来正常但不发钱」的那一期现在明说。⑤ 字段有人读吗 —— 无新字段,沿用 `stateNote`,两端同一个组件渲染。⑥ 两套并存 —— 收掉一处:「本期」原来页面(最近 7 天)与结算(日历周期)各一套,现在同源。
- **续(D-748,同日第二个提交)**:再收三处「报了预计、实际不发」。① 要报名的周期返现,本期开始后才报名的,这一期不显示金额,改说「你在本期开始后才参与,本期不参与结算;从 {下一期首日} 起累计。」(活动截止前没有下一个完整周期的另有一句)。② 设了参与门槛、本期净亏没到的,累计照常显示,预计返现显示 $0.00,并说「本期净亏满 {金额} 才参与结算。」;恰好等于门槛算达到。③ 奖励是固定金额的周期返现,本期没有净亏时原来仍写着那个固定金额,现在显示 $0.00(只亏 1 分也照常显示固定金额,与结算一致)。前两处判断复用结算的 `periodCountsForEnrollment` / `applyMinBasis`,发放侧零改动。客服数据接口随之:①不给「预计可返」,②③给 $0.00。
- **已知不覆盖**(改动前就有):预计金额不看活动条件(`conditions`)与风控;风控档不向玩家透露。〔勘误 2026-12-22 · X23:「不看活动条件」已不成立 —— 能写明的玩家条件现在写在卡上、不符合时预计报 $0.00;不透露的条件一律不给预计金额。风控仍不看、不透露。〕另外四种不发也不反映在预计里:活动预算没配或已用完、总量上限剩余不够发这一笔、要人工审核的活动审核没通过、站点停用期间不结算。逐条出处见 `verify/X21b/summary.md` §8。〔补 2026-12-22 · X23(复验 C-2):时区东于 UTC+8 的站点,「从 X 起累计」按新加坡时间显示,比当地首日早一天;已接受。〕
- **守卫改期望**:`test/promoCapSpec.test.ts` 渲染条件由两态改三态;`test/serverClockDay.test.ts` 玩家页窗口那条由钉 `tzDayStartUtc` 改钉 `currentPeriodTz`。
- **E2E**:`e2e-promo-player.ts` 加逐日生命周期对拍(日 / 周 / 月 × +480 / 0,页面报不报数 ⇔ 结算发不发,报数那几期期末预计 = 实发)与验收原例重放;原夹具「一天前」的注单改为「此刻」(周一跑会落进上一期)。`e2e-promo-sweep-executor.ts` 收尾补清 `AnalyticsEvent`(原来每跑一次留 2 条孤儿行),回查范围扩到全部夹具租户。
- **文件**:`src/lib/{cashbackPeriods,promoPlayer}.ts` · `src/app/(promo)/promotions/PromotionsClient.tsx` · `test/{promoUnsettledNote(新),cashbackPeriods,promoCapSpec,serverClockDay}.test.ts` · `scripts/{e2e-promo-player,e2e-promo-sweep-executor}.ts` · `docs/{flows,knowledge-base-player}.md` · 战役目录 `verify/X21b/`。

## 2026-12-22 · 活动起止日按租户时区存 + 周期结算只发整期都在活动内的那几期(C 档 · T2 · X21)

- **影响**:积木台选「12/09 – 12/31」,现在按**租户时区**存成「12/09 00:00 / 2027-01-01 00:00」(原来按运营电脑的时区存「当天 0 点 / 当天 23:59:59.999」,三台电脑存出三个值)。于是「运营以为的最后一期」(最后一天 / 止于周日的最后一周 / 整月)定时结算与申请制**都发了**(原来两条路都不发,X17b Q3b)。开始一侧口径改为**按那一期的起点**判(PO D-736 题二 A):跨过活动开始的那一期整期不发 —— 周 / 月活动不从周一 / 1 日开始时第一期不发,积木台设置弹窗在周 / 月结算时多一句提示。玩家开始一侧文案分两句(O-2):活动还没开始 →「活动尚未开始,不能申请」;已开始、那一期在开始之前 →「这一期在活动开始之前,不能申请」。所有「按日」显示(积木台底栏 / 右栏 / 回读卡 / AI 确认清单 / 申请拒绝运营文案 / 后台列表「已到期」)都按租户时区切、结束日 = 结束时刻减 1ms 那天;玩家两页截止也减 1ms(+8 租户选 12/31 → 「截止 2026/12/31」「至 2026/12/31 23:59」;/v2 卡面倒计时不变)。开发库旧草稿不迁移,显示仍是同一天。
- **做法**:新纯模块 `promoWindowDays.ts`(`windowFromDays` / `windowDays`,只经 `tenantWallTime.wallToInstant` 与 `cashbackPeriods.tenantDayKey`)· `promoSweepExecutor` 那一句开始一侧喂 `batch.start`、跳过计 `outsideWindow`(不进 `DEGRADED_OF`)· `selfApplyQuote` 喂 `start` 并分 O-2 两句 · `applicationWindowRefusal` 喂 `bounds.start`、文案日期走 `windowDays` · `singaporeTime.sgEndShownAt`(新)· `promoBlocks.graphSummary` / `specReadback.readbackSpec` / `specConfirm.confirmItems` 收必填 `tzOffsetMin`,调用方(`BuilderRail` / `SpecReadback` / `AiBar` 取 `useAdminTime`;两份 AI 探针脚本取租户行)连带。`windowEnded` / `windowNotStarted` 本体未动。
- **合入清单六条**:① 钱会不会重复发 —— 不新增写入、不碰发钱锚与幂等键;结束一侧新存法让最后一期**多发一期**(本该发的),开始一侧让跨开始那一期**少发**(PO 选的口径)。② 换租户 —— 时区取本租户行(服务端)或 `useAdminTime`(后台,= 本租户 `config.timezone`),不新增查询。③ 运营点得到吗 —— 积木台起止选择器即入口,周 / 月提示在旁边;后台列表 / 回读卡显示的就是所选的日子。④ 失败有信号吗 —— 定时结算因时间窗跳过原来不计数,现在计 `outsideWindow`(正常态,不标黄)。⑤ 字段有人读吗 —— 无新字段 / 开关;`outsideWindow` 进汇总 JSON,运维在定时任务详情看到。⑥ 两套并存 —— 收掉三处:起止「怎么存」原来积木台 / AI / 种子各一套,积木台现在只经 `windowFromDays`(AI 那一套见「未做」);「按日显示」原来五处各切各的(截 ISO / `T.date` / `tenantDayKey`),现在都经 `windowDays`;「整期在活动内」两条路仍是同一对函数。刻意不同的一半:玩家两页按**新加坡时间**显示(PO D-673 / D-712),后台按租户时区,两者默认同为 UTC+8。
- **守卫改期望(写了勘误)**:`test/promoApplicationWindow.test.ts` ⑧(开始一侧边界由终点改起点;报价「活动今天 00:30 开始、申请昨天那一期」由「活动尚未开始」改「这一期在活动开始之前」)· ⑨(定时结算那一句开始一侧喂 `p.start`)· ⑪(三条源码守卫跟着改);`test/v2Offers.test.ts` 三处、`test/v2ClosingX13.test.ts` 四处结束时刻 01:30 → 01:29;`test/promoSgDate.test.ts` 新旧两页对拍改比结束半边;`test/promoRuleStatsGuards.test.ts` 回读卡 import 守卫由钉整行改钉「从共享外壳引了 fmtUsd」;其余改动的测试 / 脚本只是给 `readbackSpec` / `graphSummary` / `confirmItems` 补 `tzOffsetMin` 参数(传 0,期望值不变)。
- **验证**:新单测 `test/promoWindowDays.test.ts` 17 条(`# tests` 基点实跑 9923 + 17 = 9940,`not ok` 与基点相同 15 条 TODO);`scripts/e2e-promo-sweep-executor.ts` 扩 ⑧(真库:首尾两期 32 档 · 事件类首尾 · 申请四入口 vs 定时结算 4 时区 × 日周月 168 档),改前在旧存法 / 新存法上各红在点名档、改后全绿、夹具租户整删回查 0。证伪 F1–F4 各红在点名处。实机(betting_test · `next dev -p 3900` · 夹具 `x21fx-`):Asia/Shanghai / UTC / America/New_York 三种浏览器时区 × +480 / 0 两种租户选「12/09 – 12/31」保存,读库同租户逐字相同且等于 PRD 期望值,重开后选择器 / 底栏 / 右栏 / 回读卡都是 12/09 – 12/31;后台「已到期」提示 12-20;玩家两页 375 / 1440 截止 12/31;页面报错为空;夹具与无外键表残留 0。数字与截图在战役目录 `verify/X21/`。
- **AI 摆积木口径**(PRD §3.2,指挥官 D-743 选 A):PRD 原写带偏移 ISO 串(`+08:00`),既有 zod 不收 —— 改为提示词要求 Z 结尾的 UTC 串 + 口径句,知识卡按本租户时区用 `windowFromDays` 现算一组「今天 ~ 7 天后」实例(`promoSpecDraftService` 传 `tzOffsetMin`),骰子范例不再是 UTC 0 点;单测 +2(+480 / 0 实例逐字等于 `windowFromDays`),证伪 F5 / F6 各红一条。`# tests` 终数 9942。
- **未做**:`promoBlocks.diffGraphs` 仍显示原始 ISO 串(不在 PRD §3.4 表里)。
- **文件**:`src/lib/{promoWindowDays.ts(新),promoSweepExecutor,promoApplications,promoApplicationExec,promoBlocks,specReadback,specConfirm,singaporeTime,promoSpecDraft,promoSpecDraftService}.ts` · `src/lib/llm/prompts/specDraft.ts` · `src/app/admin/promo-rules/{PromoBuilder,PromoRulesClient,BuilderRail,SpecReadback,AiBar}.tsx` · `src/app/(promo)/promotions/PromotionsClient.tsx` · `src/components/v2/pages/offers/offersView.ts` · `test/promoWindowDays.test.ts`(新)及 12 个既有测试 · `scripts/{e2e-promo-sweep-executor,e2e-promo-readback-truth,ai-redline-probe,ai-quality-probe}.ts` · `docs/{flows,modules,knowledge-base-player,CHANGELOG}.md` · 旧 PRD 两行指针 · 战役目录 `verify/X21/`。

## 2026-12-21 · 申请制活动过了结束时间不再能申请、不再批了照发 —— 按「被申请的那一期」判,与定时结算同一句(C 档 · T2 · 战役外 · X17b)

- **影响**:「周期结算 + 玩家申请 + 运营审批」的活动(申请制)过了结束时间、状态仍是「生效中」时,原来报价 / 申请 / 提交审批 / 批准执行四步全部放行,批了钱就进玩家可提现余额(复现 `verify/X17/summary.md`)。现在四处都判:被申请的那一期不在活动时间内 → 玩家申请被拒(「活动已结束,不能再申请」/ 开始前「活动尚未开始,不能申请」)、运营点「批准发放」被拒(「活动已于 {结束日} 结束,这一期({周期})不在活动时间内,不发放」,单子仍待处理)、已提交的在执行时失败(申请单与审批单落「执行失败」并写原因,零发放)。窗口内的照常,金额逐分不变。PO 口径(D-724):按**被申请的那一期的终点**判,与定时结算逐字同一句;截止前提交、截止后才批的,只看那一期在不在窗口内;开始前那一侧也判;周期认不出 → 拒;不设开关;已发的不追回,在途单不做一次性处理;积木台最后一期问题不动(另开单)。
- **做法**:`promoRules.windowNotStarted`(新,`windowEnded` 的另一半)· `cashbackPeriods.periodBoundsOfKey`(新,周期键 → 起止,`previousPeriodTz` 的逆,认不出返回 null)· `promoApplicationExec.applicationWindowRefusal`(新,提交审批与审批执行共用的判定 + 运营文案)· `selfApplyQuote` 在算钱前判 · `submitApplicationApproval` 在送审批闸前判(规则查询多取 `spec`,解析不了也拒)· `executeApprovedApplication` 在风控复查 / 发放前判(租户时区那一次读取前移,判定与发放共用一个值)· `promoSweepExecutor` 时间窗那句改调同一对函数(行为不变)。不碰账本写入、`grantSweepAward`、审批闸通用代码、页面代码、schema。
- **合入清单六条**:① 钱会不会重复发 —— 只加拒绝,不新增写入、不碰发钱锚;执行失败走既有 `failApplication`(`status='SUBMITTED'` 条件更新)。② 换租户 —— 判定只用已按 `tenantId` 取出的活动与申请单,时区取本租户行,不新增查询。③ 运营点得到吗 —— 不新增能力;拒绝原因落在「活动审核」(报错提示 + 「说明」列)与「审批待办」(「结果说明」列 + 提交人通知)。④ 失败有信号吗 —— 四处拒绝都带原因且对人可见;定时结算因时间窗整条跳过仍不计数(PRD §10 接受,随 Q3b 那张单处理)。⑤ 字段有人读吗 —— 无新字段 / 开关。⑥ 两套并存 —— 收掉一处:「在不在活动时间内」原来只有定时结算一句字面比较,申请这条路不判;现在两条路调同一对函数、同一个时刻(那一期终点)。刻意不同的一半:玩家页下线卡片与报名接口按「此刻」判(展示面),发放面按「那一期」判(PRD §-1 Q4 已写明)。
- **验证**:`test/promoApplicationWindow.test.ts` 去掉 `PENDING_STAGE2`(改前新基线上四条红,`verify/X17b/guard-before-red.log`),原三条 todo 改成口径真测试,另加对拍 / fail-closed / 源码守卫,共 15 条;`test/cashbackPeriods.test.ts` 加反解往返 5 条;`scripts/e2e-promo-sweep-executor.ts` 加 ⑦(真库:申请 → 提交 → 批准 · 窗口内 / 截止恰为那一期终点 / 窗口外 / 开始前 · 存量在途 · 与定时结算对拍),连跑两遍绿,夹具租户整删回查 0。证伪 F1–F4 各红在点名处。实机(betting_test · `next dev -p 3860` · 夹具 `x17bfx-`):玩家页 375 / 1440 已截止那张卡不显示、接口返回「活动已结束,不能再申请」;「活动审核」点「批准发放」被拒并提示运营文案;「审批待办」批准后执行失败,「结果说明」与申请单「说明」列都是运营文案;零发放、零分录。
- **文件**:`src/lib/{promoRules,cashbackPeriods,promoApplications,promoApplicationExec,promoSweepExecutor}.ts` · `test/promoApplicationWindow.test.ts` · `test/cashbackPeriods.test.ts` · `scripts/e2e-promo-sweep-executor.ts` · `docs/flows.md` · `docs/knowledge-base-player.md` · 战役目录 `verify/X17b/`。
## 2026-12-21 · 新版玩家前端 /v2「我的 · 数据概览」:「返水返佣」「彩金优惠」两列接真实数字 · 三列箭头跳旧站对应页(C 档 · T2 · X16)

- **影响**:/v2「我的」页数据概览三列里原来写死「—」的两列现在有数,按今日 / 近 3 天 / 近 7 天(租户时区切日,与「实际盈亏」同一组窗口、同一个此刻)切换。「返水返佣」= 这段时间**进了钱包**的返水 / 返佣 / 推广佣金;「彩金优惠」= 这段时间**进了钱包**的活动现金、签到、VIP 现金礼金、周期返现、锁定奖金完成打码后转进钱包的那部分、每日奖励 —— 锁定奖金**发放时不算、转出时才算**,作废 / 过期 / 取消不算,只是计提(还没领)不算,不含返水(宽屏也补了「不含返水」小字)。后台手工调账、充值、派彩、提现退回、三方促销派奖都不进这两列(三方促销派奖仍在「实际盈亏」里)。取数失败两列六格显示「—」、服务端有日志,不编数、不显示 0;「隐藏金额」眼睛同样遮住两列。三列的箭头 / 标签点了**整页**跳旧站:实际盈亏 → `/account`、返水返佣 → `/rebate`、彩金优惠 → `/bonus`(旧页口径与 /v2 不一一对应,PRD §10 接受的风险)。不改 schema、不加索引、不加接口、不碰任何入账 / 发放代码。
- **做法**:归列表只有一份 —— 纯模块 `src/lib/playerRewardColumnsSpec.ts`(返水家族直接 import 后台已有的 `REBATE_CREDIT_REASONS`,不抄);读函数 `src/lib/playerRewardCredits.ts`:先在本租户内定位玩家的 USER 账户,再一条裸 SQL 按 reason 分组、三期用 `SUM … FILTER` 一次算完(结果十来行),时间边界一律 `::timestamptz AT TIME ZONE 'UTC'`,租户条件三处(定位账户 / 账户表 / 分录头)。页面服务端把三期窗口算一次,实际盈亏与两列共用。跳转地址常量在 `me/meLegacyLinks.ts` 一份,分派用 `window.location.assign`(同优惠卡跳 `/promotions` 的先例)。
- **合入清单六条**:① 钱不会多发 —— 本单只读,不写账本、不碰发放;② 不串租户 —— 三处租户条件 + 跨租户 E2E(同用户名两租户、换租户读为 0)+ 证伪 F1;③ 运营点得到 —— 无新配置项,两列口径跟随既有发放配置;④ 失败有信号 —— 取数失败「—」+ 服务端 `console.error` 点名两列;⑤ 无新字段 / 开关;⑥ 两套并存见下条。
- **两套并存(合入清单第 6 条,PRD §3.5)**:「返水到账」现在在**后台资金汇总**(`adminMemberFunds.rebateCreditedCents`)与**玩家 /v2** 各取一次数。**共用的口径(只有一份)**:返水家族 reason = `REBATE_CREDIT_REASONS`、「进钱包」= USER 账户分录,新纯模块 import 前者;**刻意不同**:后台按会员 ×(历史累计 / 今日)、只算返水、VIP 礼金按发放,玩家按两列 × 三期、礼金按进钱包 —— 后台看运营成本,玩家看自己拿到多少(D-712);**收敛条件**:PO 将来要后台也按「进钱包」展示两列时,把读函数改成收 `userIds[]` 的批量版供后台复用(形状同 `memberMoneyTotalsMany`),届时删 `rebateCreditedCents`。
- **守卫改期望(写了勘误)**:`test/v2Me.test.ts`「数据概览接线」原钉两列六格仍是「—」(等裁定时的占位),改为钉两列接 `playerRewardCredits` 且与实际盈亏同一组窗口;文件头一句「数据概览在等裁定」同改并写勘误。
- **验证**:新单测 `test/playerRewardColumns.test.ts`(纯模块 + 读函数源码钉)在模块不存在时整文件红;`test/v2MeColumns.test.ts`(显示 / 遮挡 / 两宽位置 / 跳转常量与分派);新 E2E `scripts/e2e-v2-me-columns.ts`(接进 `scripts/test-rewards.mjs`)按真实写入方逐类造数(R1–R13b + 充值 / 派彩 / 提现退回不变)、不数两次、跨租户、+480 / 0 / −300 三种偏移日界在 UTC 与 Asia/Kuala_Lumpur 两种会话下各跑一遍。证伪 F1(拆租户条件)/ F2(`bonus_convert` 改读 `BonusGrant.convertedCents`)/ F3(`REBATE_CREDIT_REASONS` 加假 reason)/ F3b(去掉 `AT TIME ZONE 'UTC'`)各红对应条。查询代价:一次性库 `betting_test_x16` 造终身 20 万条 USER 分录的玩家,5 次中位数 47.87 ms(10 条的玩家 1.89 ms),低于 100 ms 阈值,未加索引(跑完已删库)。实机(betting_test · 夹具 `x16lv-` · 375 / 1440):三期两列与后台「会员账变」按 reason 手加一致,三个箭头整页落地旧页,眼睛遮两列,页面报错为空。三绿:typecheck 0 · `# tests` 基线 9830 + 新增 44 = 9874,红只有已知 17 条 · docs:check 通过。数字与截图在 `docs/campaigns/2026-12-19-new-ui-v2/verify/X16/`。
- **文件**:`src/lib/{playerRewardColumnsSpec.ts,playerRewardCredits.ts}`(新)· `src/app/v2/me/page.tsx` · `src/components/v2/pages/me/{MePage.tsx,meView.ts,meLegacyLinks.ts(新)}` · `test/{playerRewardColumns,v2MeColumns}.test.ts`(新)· `test/v2Me.test.ts`(勘误)· `scripts/e2e-v2-me-columns.ts`(新)· `scripts/test-rewards.mjs`(一行)· `scripts/dbScriptScopes.ts`(登记新 E2E,守卫要求)· `docs/{modules.md,product-architecture.md,knowledge-base-player.md}` · `verify/X16/`。

## 2026-12-21 · 新版玩家前端 /v2 首批收口:设计规则写明 /v2 是例外区 · 收口小结 · 任务池七项 · 删一条走不到的首页样式(B 档 · T1 · 文档 / 规则 · T10)

- **影响**:玩家看不到任何变化(首页删掉的那条样式 X13 起已不命中任何元素)。对之后的开发会话:在 `src/app/v2/`、`src/components/v2/` 里干活时会自动读到玩家端设计规则,规则里写明 /v2 是例外区(按设计稿手写 CSS、选择器在 `.w2` 之下、不套 Aurora 的令牌 / Tailwind / 图标 / 弹窗条款),不会去把它「纠正」回 Aurora;`CLAUDE.md` 两处玩家端禁令补上 /v2 例外分句。PO 答 §7 Q11 全部按推荐(D-712),规则五处原文 PO 已过目、逐字照搬(含 9A「根布局继承来的 Google 字体除外」)。
- **做法**:`.claude/rules/frontend-aurora.md` 头部 `paths:` 加两行、第 30 行加一句、「营销小游戏」节后新增「新玩家前端 /v2」节;`CLAUDE.md` 第 113、129 行各改一行(总行数仍 198)。首页 `home.css` 删 `.w2 .awards>.f48`(原近期获奖空态那句话的样式,D-717),`test/v2Home.test.ts`「字号下限」逐条清单同批删那一行并写勘误(守卫退休判据 ①);`.w2 .awards .f46>.f48`(获奖卡游戏名单行截断)未动。
- **文档**:新建战役 `closing-summary.md`(D1–D7 与叫法 · Google 字体 · 「我的」VIP 礼金两边口径不同已知情接受 · 2-10 / 2-11 · 本战役已合任务与台账号)· `roadmap.md` 新增「新版玩家前端 /v2 · 首批收口遗留」七项 · `handover-deployment.md` 提交检查钩子「目前没装 + 装上后 worktree 内失效 + 修法」· `product-architecture.md` 新增 /v2 一条(首批收口)· `modules.md` 新增第 18 节(含 `src/lib/v2/` 子目录)· `data-model.md` 租户配置表补 `playerUiV2` 一行(原表里没有,已与 `playerUiV2Config.ts` 核对)。`closing-diff-P1.md` 第 9、17 条核对:已由 X12 / X13 更正过,未改。
- **验证**:`test/contextBudget.test.ts` 改前两条「反方向」红并点名 /v2 两目录,改后 54/54 绿;证伪 F1(删 `paths:` 里 `src/components/v2/**`)只红 components 那条并点名 `src/components/v2/…`,字节级备份恢复后 `cmp` 一致。实机 `next dev -p 3850` · betting_test · 夹具 `t10fx-`:无获奖 / 有获奖各 375 与 1440 截图,无获奖时整块不画、无空洞,获奖卡游戏名单行省略照旧(注入长名实测截断为一行),页面脚本报错为空。物证在战役目录 `verify/T10/`。
- **文件**:`.claude/rules/frontend-aurora.md` · `CLAUDE.md` · `src/components/v2/pages/home/home.css` · `test/v2Home.test.ts` · `docs/{roadmap,handover-deployment,product-architecture,modules,data-model,CHANGELOG}.md` · 战役目录 `closing-summary.md`(新)· `verify/T10/`。

## 2026-12-21 · 旧活动页 /promotions 的截止日期改按新加坡时间,与 /v2 优惠页对得上(B 档 · T1 · 战役外小单 · X15)

- **影响**:PO 答 §7 Q11 8② 选 A(D-712)。旧活动页卡片上「截止 YYYY/MM/DD」原来按 UTC 切日 —— 活动结束时刻落在新加坡时间每天 0–8 点(UTC 16:00–24:00)时,旧页比 /v2 早一天(closing-diff-P4 #5)。现在两页按同一个新加坡日期显示:例如结束于 UTC 12/22 17:30(新加坡 12/23 01:30)的活动,两页都写 12/23。卡面写法不变(只到日、不写时区),判定、布局、倒计时都没动。
- **做法**:新纯模块 `src/lib/singaporeTime.ts`(`SG_TZ_OFFSET_MIN = 480` · `sgDateTime` · `sgDay`,纯算术、不碰本地时区 API、客户端可引)。/v2 `offersView.ts` 的 `v2OfferSgTime` / `v2OfferSgDay` 改为转调它(导出名与行为不变,`V2_OFFER_TZ_OFFSET_MIN` 改为引同一个常量);旧页 `PromotionsClient.tsx` 的 `windowLabel` 改用 `sgDay`,并导出给单测直接调。
- **数同类**:旧页目录 `src/app/(promo)/promotions/**` 里显示活动时刻的只有 `windowLabel` 这一处。卡片上另一处日期「你已于 X 月 X 日参与本活动」(报名时刻,不是活动时刻)由读侧 `promoOptInSpec.enrolledNoteText` 按**租户时区**算,在本单不可改范围,未动,已写进回报。
- **两套并存(合入清单第 6 条)**:收掉一处 —— 「活动时刻按新加坡切日」原来只有 /v2 一份、旧页另按 UTC 切,现在只剩 `singaporeTime.ts` 一份。刻意不同的一半:`siteTime.ts` 按**租户配的时区**显示(ADR-42),活动时刻按 PO 定的固定新加坡时区,两者分开放;默认租户时区也是 UTC+8,所以只有租户改了时区时两者才不同。
- **验证**:新测试 `test/promoSgDate.test.ts` 4 条:改前 ①(UTC 17:30 → 12/23)、③(新旧两页同一刻同一天)、④(接线)红,② 边界另一侧(UTC 15:59 → 12/22)改前改后都绿;证伪 F1(共用函数偏移改 0)→ ① 与 /v2 的新加坡时区测试同时红。实机 `next dev` · betting_test · 夹具 `x15fx-`:两条活动结束于 UTC 12/22 17:30 / 15:59,375 与 1440 下旧页「截止 2026/12/23」「截止 2026/12/22」、/v2「2026/12/01-2026/12/23」「2026/12/01-2026/12/22」,两页一致。
- **文件**:`src/lib/singaporeTime.ts`(新)· `src/components/v2/pages/offers/offersView.ts` · `src/app/(promo)/promotions/PromotionsClient.tsx` · `test/promoSgDate.test.ts`(新)· `docs/modules.md` · 战役目录 `verify/X15/`。

## 2026-12-21 · 新版玩家前端 /v2:手机登录 / 注册照设计稿盖在首页上 +「记住密码」改「记住账号」(B 档 · 页面 + 外壳 · X12)

- **影响**:手机直接打开 `/v2/login`、`/v2/register` 不再是一张铺在空白页上的卡片、底栏还能点 —— 现在和设计稿一样:登录卡盖在首页上,背后看得到(模糊的)访客首页,灰遮罩连底栏一起盖住(底栏点不到、页面不滚),点遮罩或右上角「×」关闭;两种宽度的底栏 / 侧栏在这两页都选中「首页」。关闭去向改为「有站内上一页就退回去,否则回首页」(手机、宽屏同一个;原来去 `?next=`,从「我的」进来时会被「我的」的登录闸送回登录页,关不掉)。登录框的勾选项从「记住密码」改成「记住账号」(手机、宽屏两处,读屏名同步;行为本来就只记账号名,不变)。宽屏弹窗与表单提交、回跳白名单、防连点都没动;不动钱、不动接口、不动 `src/lib/`。推翻 D-678 ①(手机登录卡放 `#stage`)与 X9 #22(不画遮罩),依据 PO 答 §7 Q11 5①B · 5④B(D-712)。
- **做法**:外壳 `V2Surfaces` 新增手机登录浮层 `V2AuthCover`(画在 `#stage` 里、不 portal —— 服务端直出第一帧就有表单这一条保住;`pages/auth/auth.css` 把它做成 sticky 钉在一屏顶上、层级同 `#auth-layer`),外壳在它开着时锁底栏 / 滚动、给背后首页设 inert;`AuthMobile` 画回设计稿遮罩 `f163 auth-shade`、去掉为 `#stage` 摆位的行内样式;新 `AuthHomeBehind` 按外壳 `wide` 画背后首页(宽屏原 `HomeWideBackdrop`、手机 `HomeMobile behind`,横幅用页面同一份服务端取数,近期获奖不取、走首渲染空态);`HomeMobile` 只加可选 `behind`;登录 / 注册页把横幅交给 `V2AuthView`。底栏 `Dock` 与侧栏 `sideState` 改调同一份 `pages/auth/homeBehind.ts` 的 `v2NavActive`(名单只此一份,原 `PcFrame` 的 `WIDE_HOME_BEHIND` 并入)。
- **两套并存(合入清单第 6 条)**:登录浮层手机 / 宽屏两种挂法 —— 共用的一半:表单状态、提交、关闭去向、背后首页的取数都只有 `V2AuthView` / `AuthHomeBehind` 一份;刻意不同的一半:宽屏进 `#auth-layer`(portal),手机进 `#stage` 里的 `V2AuthCover`(为了服务端直出有表单);收敛条件:外壳的 `#auth-layer` 能在服务端直出内容时(例如改由布局按路由直接渲染登录层),手机改回 `#auth-layer`。底栏 / 侧栏选中态由两份(D-682「刻意不同」)收成一份。
- **验证**:新测试 `test/v2AuthCover.test.ts` 15 条,修前 11 条红、各点名,② 服务端直出有表单那两条修前即绿;证伪 F1(背后不画首页)/ F2(浮层挂载后才出表单)/ F3(底栏另写名单)/ F4(手机留「记住密码」)各红对应那条。按 D-712 改期望并写勘误的既有守卫:`v2Auth` 两条 · `v2Home` 一条 · `v2HandsOnX9` #22 · `v2Games` 两条。三绿:`# tests` 9804 + 15 = 9819;红 = 已知 17 条 + `test/v2Engine.test.ts`「底栏五个入口」一条(它钉着 Dock 里写 `v2DockActive(usePathname()`,该文件不在本单可写范围,原样上报;换成 `v2NavActive` 后整份全绿已验)。实机 375 / 1440 截图与读数在 `docs/campaigns/2026-12-19-new-ui-v2/verify/X12/`。
- **未做**:背后固定是首页(设计稿是「上一页,没有就首页」);手机背后首页的近期获奖不取数;从登录页切到注册页再关闭时,外壳把那次切换(router.replace)也算作「前进一步」,按代码推断直开登录 → 切注册 → 关闭会退出站外(未实机验证)—— 外壳计步的既有口径,本单未改。
- **文件**:`src/components/v2/common/{V2Surfaces.tsx,Dock.tsx}` · `src/components/v2/shell/PcFrame.tsx` · `src/components/v2/pages/auth/{V2AuthView,AuthMobile,AuthPc}.tsx` · `pages/auth/{AuthHomeBehind.tsx,homeBehind.ts,auth.css}`(新)· `pages/home/HomeMobile.tsx`(可选 prop)· `src/app/v2/(auth)/{login,register}/page.tsx` · `test/v2AuthCover.test.ts`(新)· `test/{v2Auth,v2Home,v2HandsOnX9,v2Games}.test.ts` · `v2-page-pattern.md` §4 / §5 · `closing-diff-P1.md` 第 8 / 9 / 10 / 16 条。
## 2026-12-21 · 新版玩家前端 /v2:收尾杂项 —— 「链游」叫法统一 · 近期获奖没数据不画 · 点获奖卡直接进游戏 · 优惠卡起止日期 · 后台开关说明补全 · 删走不到的「请先登录」· 眼睛读屏名(B 档 · 页面 · X13)

- **影响**:PO 答 §7 Q11「全部按推荐」(D-712)里落在 /v2 首页 / 「我的」/ 后台开关说明的几项。手机首页小入口「区块链」改叫「链游」,与大厅、宽屏侧栏一致(/v2 里再无「区块链」;优惠页筛选按钮仍用租户后台的分类名,不动);首页「近期获奖」点一张卡不再去「电子」大厅,而是**直接进那款游戏**,规则与大厅点游戏卡相同(访客先去登录、登录后回来进游戏;已登录直接进);后台「启用新版玩家前端」开关说明补一句「没有分类、或放在租户自建分类里的游戏,新版同样不显示」;「我的」页眼睛按钮读屏名改「隐藏金额 / 显示金额」(X9 起一按藏同屏所有金额)。首页「近期获奖」**有数据才出现**:取数前、租户没有获奖记录、取数失败时两端整块不画(标题也不画),下面的版块顶上来,「暂无近期获奖」「加载失败」两句话删除。优惠卡时间行照设计稿改成**起止日期**「2026/12/02-2027/01/16」(新加坡时区切日)+ 倒计时;没配开始时刻的活动沿用「截止 …」,没配结束的写「起始日-长期有效」;时区仍只在悬停 / 读屏。
- **做法**:获奖卡带上接口已有的游戏码(`gameCode`),动作 `award/<code>` 由首页注册;地址只有 `awards.ts` 的 `v2AwardHref` 一份,内部就是大厅的 `v2PlayLoginHref('slots', code)` —— 访客登录后回大厅 `?play=`、由大厅服务端只在本租户目录里查这款再进游戏;已登录时登录页服务端直接回 next,走同一条路。公共分派 `src/lib/v2/actions.ts` 删掉访客充值弹「请先登录」那一支(X9 起走不到,访客充值只由外壳 `v2GuestDepositHref` 一份处理),`test/v2Engine.test.ts` 那条按 D-706 #20 改期望并写勘误。优惠卡开始时刻:玩家活动读侧 `src/lib/promoPlayer.ts` 的 `PlayerPromotion` 只加一个与 `endsAt` 同源的 `startsAt`(`spec.window.startsAt`,指挥官批 8①B A),其余一字不动;`/api/promotions` 等读侧的 JSON 因此多一个字段,旧活动页不读它。
- **两套并存(合入清单第 6 条)**:收掉一处 —— X9 留下的「访客充值两份口径(外壳 + 公共分派里走不到的一支)」只剩外壳那份。新增无:获奖卡与大厅游戏卡共用 `v2PlayLoginHref`;刻意不同的一半是首页没有游戏目录(接口只给游戏码),已登录时不能像大厅那样直接用目录里的 `href`,而是多经一次登录页回跳(服务端重定向,玩家看不到中间页)。收敛条件:近期大奖接口给出游戏的 `href` 时,已登录可改为直接整页跳那一份。
- **守卫改期望(都写了勘误)**:`test/v2HandsOnX9.test.ts` #11(指挥官批准只改这一条:改为喂一条获奖数据再查「两宽同一个词」)· `test/v2Home.test.ts` 获奖空态三条(取数前照画 / 两句空态文案 / 暂停钮)。**留着的一处**:`home.css` 的 `.w2 .awards>.f48`(原空态那句话的样式)已不命中任何元素,它被 `v2Home`「字号下限」那条逐条钉住、不在本单可改范围,未删。T02c #4(宽屏优惠页外框)实测已由 D-682 / D-685 做掉,本单只复核。
- **验证**:新测试 `test/v2ClosingX13.test.ts` 22 条(①–⑧;报错以编号开头),修前各轮该红的都红、点名编号(⑧ 与 ② 的「有数据照画」、⑤ 宽屏接线修前就绿,写明);证伪 F1(只手机不画、宽屏照画 → ② 宽屏红)· F2(获奖地址改手写拼接 → ③ 接线红)· F3(优惠卡只显示截止 → ⑤ 红)· F4(恢复「请先登录」那一支 → ⑥ 与 `v2Engine` 改了期望那条红)。实机另有:无获奖首页 375 / 1440 获奖块不出现、版面无洞;优惠卡 375 / 1440 起止日期 + 倒计时。实机 `next dev` · betting_test · 夹具 `x13fx-`:375 / 1440 访客点获奖卡落地 `/v2/login?next=%2Fv2%2Fgames%2Fslots%3Fplay%3D<code>`,已登录点卡落地 `/games/dice`;后台说明 1440 / 1280 标签不折行、无横向溢出。
- **文件**:`src/components/v2/pages/home/{awards.ts,HomePage.tsx,HomeMobile.tsx,HomeWide.tsx}` · `src/components/v2/pages/offers/offersView.ts` · `src/lib/promoPlayer.ts`(只加 `startsAt`)· `src/components/v2/pages/me/MePage.tsx` · `src/app/admin/settings/SettingsForm.tsx` · `src/lib/v2/actions.ts` · `test/v2ClosingX13.test.ts`(新)· `test/{v2Engine,v2Home,v2HandsOnX9}.test.ts`(勘误)· 战役目录 `v2-page-pattern.md` · `closing-diff-{P1,P2,P4,T02c}.md` · `verify/X13/`。

## 2026-12-21 · 活动报名接口补截止检查:结束时间过了的活动不能再「参与」(B 档 · T2 · 战役外小单 · X14)

- **影响**:活动的结束时间一过,玩家页就把卡片下线了,但「参与活动」接口原来只看状态 —— 而没有任何进程会把到点的活动自动改成「已结束」,所以直接打接口仍能报上名(在一次性库上实测复现:结束一小时后报名成功、落了一行报名记录)。现在接口拒绝并提示「活动已结束,不能再参与」;结束前已报过名的人结束后再点也是这句,原来的报名记录不动。结束之前报名照旧。
- **做法**:`enrollSelf` 的核对抽成纯函数 `enrollSelfRefusal(rule, now)`(原三道核对逐字搬进去),加第④道「报名窗口已结束 → 拒绝」;截止判定**复用玩家页下线卡片的那一份** `windowEnded`:它原是 `promoPlayer.ts` 里的私有函数,原样搬到 `promoRules.ts` 导出(行为一字未改),玩家页与报名接口都从那里引 —— 卡片原定「只导出」,但 `promoOptIn` 引 `promoPlayer` 会与 `promoPlayer` 引 `promoOptIn` 成环,实测让充值一族模块初始化失败、4 个测试文件整文件加载不起来。口径:`endsAt < 此刻` 才算结束,截止那一毫秒仍能报 —— 与玩家页、发放侧(`endsAt < occurredAt` 才跳过)同一口径。
- **钱会不会因此多发**:只读追踪了报名表的全部消费方(表见 `verify/X14/summary.md`)。事件 / 进度 / 定时周期结算三条发放路径都另有时间窗闸,过期报名进不了发放;**申请制(周期结算 + 玩家申请)那条路径不看活动时间窗** —— 修前实测过期报名后两天的报价算出 $100 可申请(审核通过即发)。本单把「过期报名」这个入口关掉了,但申请制路径本身不判时间窗(截止前报过名的人截止后仍能申请后续周期)是发放代码的事,**未改,已上报 PO**。
- **两套并存(合入清单第 6 条)**:无新增。「活动是否已结束」只有 `promoRules.windowEnded` 一份,玩家页与报名接口共用;守卫钉接线(含「报名接口不许引 promoPlayer」防成环)。
- **验证**:新测试 `test/promoOptInDeadline.test.ts` 4 条,修前 ①②③ 红并点名「过期活动还能报名」「截止判定不是玩家页那一份」;证伪 F1(删截止判定)/ F2(比较改 `<=`)/ F3(接口另写一份比较)各红对应条。E2E `scripts/e2e-promo-opt-in.ts` 加第 ⑪ 组,在一次性库 `betting_test_x14` 上 11 组全绿(跑完已删库)。
- **文件**:`src/lib/promoOptIn.ts` · `src/lib/promoRules.ts`(`windowEnded` 搬入)· `src/lib/promoPlayer.ts`(删本地定义、改为引用)· `test/promoOptInDeadline.test.ts`(新)· `scripts/e2e-promo-opt-in.ts` · `docs/flows-promo-trigger.md` · `docs/knowledge-base-player.md` · `docs/campaigns/2026-12-19-new-ui-v2/verify/X14/summary.md`。

## 2026-12-21 · 新版玩家前端 /v2:收口前 PO 实机清单判「不接受」的玩家端七处(B 档 · 页面 · X9)

- **影响**:PO 实机清单(HS4,D-706)判「不接受」的 /v2 玩家端七处修完,玩家可见。宽屏首页在租户一条横幅都没配时不再留一块约 790×290 的空框,右侧「优惠活动」「APP下载」两张卡改成同一行等比铺满(推翻 D-670 P2 #11「留空框」);宽屏首页标题与手机统一叫「近期获奖」;手机访客点底栏「充值」不再只弹「请先登录」,而是与「我的」一样直接去登录,登录后回到点的那一页;手机直接打开 `/v2/login`、`/v2/register` 不再是上半屏整块灰遮罩(遮罩不画,卡片上方露出页面底色,关闭用卡片右上角「×」);「我的」页点眼睛「隐藏余额」时同屏所有金额一起藏(宽屏右上角余额、钱包余额、实际盈亏),再点一起显,离开页面或刷新即恢复显示(沿用改前,不记住);所有 /v2 页浏览器标签统一显示本租户品牌名(与首页 / 大厅同一份,原来优惠 / 我的 / 登录 / 注册只写「优惠」「登录」等);手机首页「APP 下载」卡不再画那块像缺二维码的空白方框。不动钱、不动接口、不动 `src/lib/`。
- **做法**:外壳 `common/shellActions.ts` 加两份口径 —— `v2GuestDepositHref`(访客点 `deposit` / `wallet-deposit` → `/v2/login?next=<当前页>`,外壳分派第一步判)、`v2MaskMoney` + `V2_BALANCE_MASK`(遮挡的点从 `me/meView.ts` 挪来);`V2Surfaces` 持有唯一一份 `balanceHidden`,「我的」页的眼睛切它,宽屏顶栏、钱包余额、实际盈亏、首页用户卡余额都经 `v2MaskMoney` 显示;`HomeBanner` 宽屏没有横幅返回 null,`HomeWide` 在这种状态下用行内样式把右栏两张卡改成一行(列宽 209:103 = 两卡高度反比、每张卡自己当尺寸容器,卡内 `cqw` 跟卡宽走 → 等比放大不变形);`AuthMobile` 去掉 `f163 auth-shade`;`HomeMobile` 去掉 `f75>f76>f77` 二维码位;四个页面删掉自己的 `metadata`,标题沿用根布局 `playerSiteMeta(本租户品牌名)`。
- **两套并存(合入清单第 6 条)**:有一处。访客充值的口径现在在外壳 `v2GuestDepositHref`;`src/lib/v2/actions.ts` 里 `v2ActionTarget('deposit', false)` 那一支(弹「请先登录」)仍在但走不到 —— 卡里不许碰 `src/lib/`。共用口径 = 外壳那份;刻意不同 = 无;收敛 = 允许改 `src/lib/v2/actions.ts` 时删那一支并改 `test/v2Engine.test.ts` 对应期望(回报 ③ 已问)。「隐藏余额」由「我的」页一份本地状态收成外壳一份,没有新增并存。
- **验证**:新测试 `test/v2HandsOnX9.test.ts` 14 条(七处各至少一条,报错以「#编号」开头),修前在派单提交 `ac07488` 的代码上 10 条红、各点名编号,另 4 条是「有横幅不变 / 默认不藏 / 根布局前提」类不退化断言,修前修后都绿;证伪 F1(顶栏余额不跟隐藏)/ F2(优惠页写回标题)/ F3(没横幅又画空框)/ F4(二维码框画回去)各只红对应那条(F3 另带红 `v2Home` 那条)。改了两条既有守卫:`v2Home`「没有横幅时留空框」按 D-706 改期望;`v2Home` 字号下限那条里右栏开标签 `<div class="pc-feature-rail">` 放开属性(没有横幅时它带收拢样式,规则照样命中,原写法红错了,守卫注释写明)。三绿:`# tests` 9770 + 14 = 9784,红只有已知 17 条。实机 375 / 1440 修前修后截图与读数在 `docs/campaigns/2026-12-19-new-ui-v2/verify/X9/`。
- **未做 / 留给 PO**:#22 取的是「不出遮罩」;设计稿做法(手机登录也做成盖在首页上的浮层、盖住底栏)要改 D-678 ① 钉住的守卫,回报 ③ 已问;`v2ActionTarget` 的访客充值旧分支见上。数同类只列不改,见 `verify/X9/readers.md`。
- **文件**:`src/components/v2/common/{shellActions.ts,V2Surfaces.tsx}` · `src/components/v2/shell/PcFrame.tsx` · `src/components/v2/pages/home/{HomeBanner,HomeWide,HomeMobile,HomePage}.tsx` · `home/useAwardsRail.ts`(注释)· `src/components/v2/pages/me/{MePage.tsx,meView.ts}` · `src/components/v2/pages/auth/AuthMobile.tsx` · `src/app/v2/{offers,me}/page.tsx` · `src/app/v2/(auth)/{login,register}/page.tsx` · `test/v2HandsOnX9.test.ts`(新)· `test/v2Home.test.ts` · `v2-page-pattern.md` §2 / §7。

## 2026-12-21 · 后台「资金托管」「营销预算」两页:保存一块不再冲掉同页别的块没保存的输入;画像奖金健康样本不足写「样本不足」(B 档 · 后台页面 · 只改前端回填时机 · X10)

- **影响**:运营在同一页改了几处、先存其中一处时,其余几处刚输入的值不再被悄悄换回旧值。修前实机复现三处:① 资金托管页任一分区保存成功 → 「最小充值金额」「待归集提醒阈值」(以及「启用网络」勾选)被换回服务端值(实测阈值填 4321 不存、先存最小充值 → 阈值变回空;最小充值填 9 不存、先存阈值 → 变回 7);② 审批闸开着时保存转成审批单 → 另外把「打款方式」「开放提现的网络」也换回(实测点成人工打款、勾一条提现网络都不存 → 调低最小充值转审批 → 两样都被换回);③ 营销预算表两行各填 11.00 / 22.00 只存第一行 → 第二行被清空。修后同样操作,三处都保住。
- **做法**:资金托管页(`CustodyForm`)五份本地草稿按分区回填:首次加载回填全部;任一保存成功(含转审批后的回读)只回填**被保存那一块**,别的分区只刷新状态与回显、不翻骨架屏。营销预算页(`RewardBudgetForm`)保存某一行后静默重读表格数据,草稿只回填那一行。**每个保存按钮提交的内容一个字节没变**,保存接口、服务端、审批流程、默认值都没动。
- **两套并存(合入清单第 6 条)**:与 T09d `SettingsForm` / X8 `MailForm` 的修法 —— 共用的一半是「即时动作 / 别的块保存后只静默换展示数据,该回填的只有首次加载与被保存那一块」;刻意不同的一半是那两页是 antd `Form`,用 `refillWanted` 闸住整表写,这两页的草稿是独立 state / 按行的表,按分区 / 按行写,不硬套开关;收敛条件:页面改成 antd `Form` 时改用那两页的写法。两个文件里各有注释说明。
- **验证**:新守卫 `test/adminDraftRefillScoped.test.ts` 4 条(托管保存壳 · 转审批回读 · 草稿只有 `refillSection` 一个写入口且每个按钮传自己的分区 · 预算行保存),在修前代码上 4 条全红、各点名哪一页哪一块;证伪 F1(托管保存壳加回整页重读 → 守卫红,实机最小充值 9 又被换回 7)· F2(预算行保存后重建全部行草稿 → 守卫红)。实机修前修后截图与原始日志在 `docs/campaigns/2026-12-19-new-ui-v2/verify/X10/`。
- **画像(指挥官裁定 A,依据 D-706)**:后台用户 360「奖金健康 · 因子明细」三项,终态不足 3 笔的玩家写「样本不足」(沿用服务层 `formatRaw` 已有那份文案),一笔锁定奖金都没有的仍写「无数据」;轴那一格「数据不足」与判据(`profileMetrics.ts:167-174`)一行不动。新增 `src/app/admin/users/profileFactorText.ts` + `test/profileFactorInsufficientText.test.ts`(2 条,输入走真的 `scoreDimension`),修前跑红、证伪 F3 改回一律「无数据」红;实机两张截图(2 笔终态 → 样本不足 · 零笔 → 无数据)。
- **文件**:`src/app/admin/config/CustodyForm.tsx` · `src/app/admin/config/RewardBudgetForm.tsx` · `src/app/admin/users/{Profile360Drawer.tsx,profileFactorText.ts(新)}` · `test/adminDraftRefillScoped.test.ts`(新)· `test/profileFactorInsufficientText.test.ts`(新)· `docs/campaigns/2026-12-19-new-ui-v2/verify/X10/`。

## 2026-12-21 · 新版玩家前端 /v2:搜索不出「原创 / 棋牌 / 加密指数」三类 + 后台开关说明补全(B 档 · 页面 · X11)

- **影响**:/v2 大厅本来就看不到这三类厅(P3 #1);现在 /v2 的搜索(手机搜索弹层、宽屏搜索框、宽屏「搜索游戏」弹层)也搜不出它们的游戏,不再出现「搜得到、点进去跳旧站」。后台「系统配置 · 站点基础 · 启用新版玩家前端」开关下的说明写明:这三类分类的游戏在新版不显示、要在新版露出请到「游戏上架」改分类;以及访问地址是「本站地址 + /v2」,页面打开后显示本站真实地址(如 `https://<本站域名>/v2`)。旧站搜索、`/api/games/browse` 的服务端口径、开关保存逻辑都没动。
- **做法**:「/v2 不显示哪些厅」只有一份口径 —— `hallMap.ts` 的 `V2_HALL_MAP`:露出的厅 = 映射里对上的那几个;大厅按它查厅 id(`hallIds`),搜索结果只留 `hallIds` 里的厅(`v2OnlyShownHalls`,弹层经 `v2SearchPanelItems`、宽屏搜索框经 `v2WideSearchPage`),后台说明里的厅名由 `config/page.tsx` 用 `v2HiddenHalls(BUILTIN_CATEGORIES)` 取好传下去。按「只留露出的厅」判,租户自建分类与无分类的游戏在 /v2 搜索里同样不出现(与大厅一致)。
- **接受的代价**:接口的搜索是全站搜、不能按厅过滤(本单不改服务端),所以在客户端滤:宽屏搜索框带关键字时改为一次取 120 条、滤后按条数分页、不再续取 —— 同一关键字命中超过 120 款时,滤后只在前 120 条里找(与手机搜索弹层原有口径一致,closing-diff-P3 #2)。
- **两套并存(合入清单第 6 条)**:无新增。大厅、搜索、后台说明三处共用 `V2_HALL_MAP` 一份;守卫钉着三处接线与「相关文件里不许手写三类厅名 / key」。
- **验证**:新测试 `test/v2HiddenHalls.test.ts` 14 条;修前在旧代码上 ①③ 红并点名「搜到了『原创』厅的游戏 dice」「说明里没有『棋牌』厅」;证伪 F1(搜索去掉过滤)/ F2(搜索改用手写三类名单)/ F3(说明删掉 /v2 地址)各红对应组。实机(`next dev` · betting_test · 夹具 `x11fx-`)375 / 1440 搜「骰子」(原创厅)无结果、搜改到电子的 Plinko 有结果;后台说明截图与实测值见 `docs/campaigns/2026-12-19-new-ui-v2/verify/X11/summary.md`。交接文档没有 /v2 开关一节、玩家知识库没有 /v2 的说法,两份均未改(已核)。
- **文件**:`src/components/v2/pages/games/{hallMap.ts,SearchPanel.tsx,GamesLobby.tsx}` · `src/app/admin/settings/SettingsForm.tsx` · `src/app/admin/config/{page.tsx,ConfigClient.tsx}` · `test/v2HiddenHalls.test.ts`(新)。

## 2026-12-21 · 新版玩家前端 /v2:外壳与页面细节十条(B 档 · 页面 · T09b)

- **影响**:走查(T09)筛出的十处「明显坏了 / 两宽不一致」修完,玩家可见。宽屏首页横幅不再被横向压扁(等比铺满,超出部分裁掉,同手机端);手机首页有横幅时最底下「APP下载」的「下载」按钮露在底栏之上、点得到;同一玩家在手机首页、手机「我的」、宽屏顶栏、宽屏「我的」头像是同一张;手机游戏大厅顶上不再画假手机状态栏「9:41 / 信号 / 电池」(框留着,同其他页);宽屏在首页 / 我的 / 优惠页点侧栏「搜索游戏」会进入游戏大厅并自动打开搜索面板;点优惠卡整页跳旧优惠页 `/promotions`(旧页带上旧站顶栏 / 底栏);新标签直接打开宽屏优惠页 / 我的,点「‹」回 /v2 首页而不是离站到空白页;任何页点侧栏「分享好友」都复制本站 /v2 地址并提示「已复制」;手机「我的 · 数据概览」进页默认选中「今日」;宽屏弹窗顶上不再有手机底部弹层的拖拽条。不动钱、不动接口。
- **做法**:外壳新增纯逻辑 `src/components/v2/common/shellActions.ts`(头像、搜游戏兜底、分享、返回判定各一份);`V2Surfaces` 分派里分享由外壳一处接(页面不许覆盖,「我的」页删掉自己那份)、`search` 没有页面接时兜底进 `/v2/games/slots?search=1`、记站内前进步数给页头「‹」用;大厅挂载时见到 `?search=1` 自动开面板并摘掉参数;优惠卡改 `window.location.assign`(与大厅进旧游戏页同一做法);样式三条:`home.css` 宽屏横幅 `object-fit:cover`、首页画面补底栏高,`shell.css` 按 `.pc-app` 一处去掉宽屏弹窗拖拽条。
- **两套并存(合入清单第 6 条)**:无新增。原先分享在「我的」页一份、侧栏没有接,现在只剩外壳一份;拖拽条有无只按外壳宽屏判定一处。
- **验证**:新测试 `test/v2ShellDetails.test.ts` 15 条(十条各至少一条,报错以「#编号」开头),修前在旧代码上 15 条全红、各点名编号;证伪 F1–F4 各只红对应那条。改了三条既有守卫的期望(`v2Home` home.css 规则清单加两条、`v2Offers` 点卡片改整页跳转、`v2Me` 分享改钉外壳接线)。实机 375 / 1440 修前修后截图在 `docs/campaigns/2026-12-19-new-ui-v2/verify/T09b/`。
- **未做 / 留给 PO**:走查 #17「375 点优惠卡没反应」修前实机复现不出(九次点击都到了 `/promotions`),抓到的是软跳转后旧优惠页缺旧站外壳,按此修;宽屏横幅取 cover(会裁左右),要不裁改 contain(留边)是一行样式。
- **文件**:`src/components/v2/common/{shellActions.ts(新),V2Surfaces.tsx}` · `src/components/v2/shell/{PcFrame.tsx,shell.css}` · `src/components/v2/pages/home/{HomeMobile.tsx,home.css}` · `src/components/v2/pages/games/GamesLobby.tsx` · `src/components/v2/pages/offers/OffersPage.tsx` · `src/components/v2/pages/me/MePage.tsx` · `test/v2ShellDetails.test.ts`(新)· `test/{v2Home,v2Me,v2Offers}.test.ts` · `v2-page-pattern.md` §2 / §7。

## 2026-12-21 · 全量回归里 10 条「战役前就红」的步骤修回绿:只改测试脚本与聚合器(A 档 · 测试 · X6)

- **影响**:**玩家与运营看到的行为一处没变**(一行产品代码没改);全量回归里那 10 条长期红的步骤(X5 分诊 `docs/campaigns/2026-12-19-new-ui-v2/verify/X5/triage.md`,判定都不是产品缺陷)修回绿,红的时候不再把真问题淹掉。D05 法币逐笔复核那条要改产品代码,不在本单(X7)。
- **做法**:① 回归聚合器(`scripts/test-rewards.mjs`、`scripts/test-http.mjs`)起测试实例时在**实例进程环境**里注入 `ALLOW_TESTNET_DEPOSITS=1`(实例是 `next start` = 生产运行时,测试网默认不准入账,而 HTTP E2E 全用测试网);**只进测试实例,不写 `.env` / `.env.example` / 部署配置 / 交接文档**,这个开关在生产是资损级的 · ② 两份脚本里测「六合彩整期冲正」(2026-09-22 已下线)的断言按守卫退休条款 ① 删除,换成反向断言「带原因发 `reverse` 也必须 400、期次不动」,聚合器步骤名同步 · ③ 历史开奖列表总数改为「导入行数 + 本租户已结算正式期次数」现数(2026-09-26 合并列表口径)· ④ 兄弟路径守卫的扫描窗口从「固定 3 行」改成「到这一格结束为止」并逐分支判(一行写完的格反而收窄;固定 4/5 行窗口放过的「另一分支手写」也抓得到)· ⑤ 返水明细夹具日期从写死 2026-07 改成相对此刻(锚日往前 65 天),断言一条没改。
- **验证**:一次性库 `betting_test_x6` 上改前 10 条全红、原文与 X5 分诊逐条一致;改后 10 条全绿。证伪 F1(去掉注入)5 条复红 · F2(路由临时接受 `reverse`)两条反向断言红 · F3(被扫那格改手写公式)守卫红并点名文件 · F4(夹具改回 2026-07)返水明细红同三条;物证摘要 `docs/campaigns/2026-12-19-new-ui-v2/verify/X6/summary.md`。
- **文件**:`scripts/test-rewards.mjs` · `scripts/test-http.mjs` · `scripts/e2e-reason-required-http.ts` · `scripts/e2e-lottery-draw-list.ts` · `scripts/e2e-lottery-history.ts` · `scripts/e2e-promo-siblings.ts` · `scripts/e2e-rebate-detail-feed.ts`。

## 2026-12-21 · 法币逐笔复核(D05)一轮的 40 分钟时限只按真实耗时算(B 档 / 对账服务层 · 不动钱 · X7)

- **影响**:**今天的玩家与运营看不出差别;修掉的是一处潜伏的「整轮一张单都不查、也不报错」。** 法币复核每轮最多跑 40 分钟,原先这 40 分钟从调用方传入的「业务时刻」起算,而逐单判是否到点用的却是真实时钟 —— 传入的若是过去时刻,这一轮一开跑就算「到点」,一张单都不向通道查,只在结论里写「本轮复核到达时间上限,下一轮接着查」。生产定时任务与历史回补传的都是这一轮开跑时的此刻,所以平时碰不到;能碰到它的是:测试脚本(D05 E2E 写死 2026-10-02,从 2026-10-02 02:40 UTC 起 ⑧ 段三条一直红)· 以及同一次定时任务心跳里排在前面的任务合计跑满 40 分钟的情形(这时 D05 定时轮与回补那一轮共用的「此刻」已过去 40 分钟,也会整轮不查)。现在时限从这一轮真正开跑那一刻按真实耗时算,与传入时刻脱钩。
- **核实(先于改代码)**:历史回补传给 D05 的是定时任务这次心跳的此刻,回补的那一天是另一个参数(`windowDate`),**不是过去时刻** —— 回补今天没有在静默不查单。物证:回补 E2E 经真实执行器入口回补 2026-08-04 那一天,通道桩按那张单的单号多收到 1 次查单、查单存证按「历史回补」落 1 行。详见 `docs/campaigns/2026-12-19-new-ui-v2/verify/X7/backfill-finding.md`。
- **做法**:判定抽成纯函数 `fiatRoundWithinTimeLimit(真实起点, 真实此刻, 上限)`(`src/lib/fiatReconSpec.ts`);查单预算记真实起点(`Date.now()`),`newFiatQueryBudget` 不再收业务时刻。业务时刻的其余用法(查哪些窗口、按哪天归属、轮转起点、结论行开始时刻)一个没动;取数范围、幂等锚、判定都没动。
- **验证**:D05 E2E 修前 ⑧e / ⑧f / ⑧i 三条红(原文与 X5 分诊 §3 一致),修后**不改断言**全绿、连跑两遍;脚本只把 4 处 `newFiatQueryBudget(时刻, n)` 改成 `newFiatQueryBudget(n)`(时钟注入方式)。回补 E2E 修前修后都绿。新单测 `test/fiatReconRoundClock.test.ts`(纯函数两个方向 + 边界 + 源码守卫:判超时只拿真实时钟)。证伪 F1(判超时改回按注入时刻起算 → E2E ⑧ 三条红 + 源码守卫红)/ F2(上限改 0 → 「没超 → 继续」红)。
- **文件**:`src/lib/fiatRecon.ts` · `src/lib/fiatReconSpec.ts` · `test/fiatReconRoundClock.test.ts`(新)· `scripts/e2e-fiat-recon-d05.ts`(只改时钟注入)· `docs/flows-recon.md` · `docs/campaigns/2026-12-19-new-ui-v2/verify/X7/`。

## 2026-12-20 · 玩家画像「奖金完成率 / 拿奖后复充」不再把周期结算现金当成锁定奖金(B 档 / 服务 · 后台展示 · X3)

- **影响**:**领过周期结算现金(亏损返现、救援金、累计存款阶梯的现金档)的玩家,奖金完成率回到只按锁定奖金算的值;小样本玩家可能从有分变回数据不足。** 此前每一笔这类现金在画像里都被当成一笔「打完码、已完成」的锁定奖金:完成率被抬高(实测 2 笔普通终态 + 2 笔现金返现 → 显示 75%,修后「数据不足」;再补 1 笔普通终态 → 修前 80%、修后 66.7%),终态笔数被凑过「≥3 笔才出分」门槛让整条「奖金健康」轴出分,复充比例的分母也多出这些笔(实测 60% → 100%)。默认配置下只影响后台用户 360 的「奖金健康」轴;租户若把这两个指标配进「价值」轴,价值档与按价值档圈人的活动会跟着变。已存的画像快照不回算;不动钱、不动玩家页。
- **做法**:`src/lib/profileMetrics.ts` 的完成率查询(补表别名 `g`)与复充查询都带上 X2 的共享行判定 `LOCKED_GRANT_ROWS`(`src/lib/promoGrantSql.ts`,口径同 D-688:`sourceType='cashback'` 且 `ruleId` 非空的占位行不是锁定奖金;对空值安全、`ruleId` 为空的存量不动)。画像不另写判别。「奖金依赖度」读账本到账(现金真到手),不动。
- **验证**:新 E2E `scripts/e2e-profile-cashback-placeholder.ts`(经 `runSweepExecutorForTenant` 真发两期现金 → 两行占位;① 2 笔普通终态仍是数据不足 ② 补 1 笔后完成率 6666 bps ③ 复充分母不含占位行 · 别的租户查不到),修前跑红 ①②③、修后全绿;证伪 F1(只拆完成率)/ F2(只拆复充)/ F3(判别漏空值)各红在自己的断言上;守卫 `test/profileCashbackPlaceholder.test.ts` 改了的每一处各一条。实机:后台用户 360 抽屉修前修后截图与数同类表在 `docs/campaigns/2026-12-19-new-ui-v2/verify/X3/`。
- **文件**:`src/lib/profileMetrics.ts` · `test/profileCashbackPlaceholder.test.ts` · `scripts/e2e-profile-cashback-placeholder.ts` · `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs`。指标说明文案(`profileMetricDefs.ts`「已到终态的锁定奖金中……」)与修后口径一致,不改。

## 2026-12-21 · 新版玩家前端 /v2:logo 与首页公告条换成本租户的(B 档 · 页面 + 读租户配置 · T09a)

- **影响**:**每个租户打开 /v2 看到的是自己的品牌,不再是设计稿那家站点的。** 此前 /v2 四处 logo 位(宽屏顶栏、宽屏登录弹窗头、手机首页顶栏、手机登录卡头)写死设计稿那家的 logo 素材(「W.CC 小梦想 大乐透 2U博千万」,`alt="W国际"`),首页公告条写死「欢迎光临W国际……」,所有租户的玩家都看到同一家。现在:配了宽版 logo 显示宽版;只配方版显示方版 + 品牌名;都没配显示品牌名文字;`#app` 的无障碍名称也是本租户品牌名。公告条显示本租户最新一条已发布公告(置顶优先),**只给已登录玩家**,访客或没有公告时整条不显示 —— 与旧首页同一个来源、同一个可见范围。宽屏首页设计稿没有公告位,不加。不动钱。
- **做法**:品牌在 /v2 服务端布局按域名取(`tenantBrandName` / `tenantLogoUrls`,与旧站根布局同一取法),经新的 `V2BrandProvider` 往下传,四处 logo 位都用同一个 `V2Logo` 画(`src/components/v2/common/V2Brand.tsx`;样式在 `shell.css`,颜色用设计稿根上的 `--teal`)。公告:`src/lib/homePage.ts` 新增导出 `loadHomeNotice`(`listPublishedAnnouncements` 第一条、已登录且会话租户 = 域名租户才取、包在同名 `block('公告')` 里),首页服务端经 `homeNotice.ts` 取后传给手机首页。设计稿口号随之不再渲染,`home.css` 里给口号抬字号的那条规则删除。
- **两套并存(合入清单第 6 条)**:公告的取法现在有两处 —— 旧首页 `loadHomePage` 里内联的「公告」块与 `/v2` 用的 `loadHomeNotice`。**共用的口径**:同一个读函数、第一条、只给已登录玩家;**刻意不同**:`loadHomeNotice` 多比一次会话租户与域名租户(/v2 外壳同一判据),且只取 1 行;**收敛条件**:下一次允许改 `loadHomePage` 函数体时让它改调 `loadHomeNotice`(本单任务卡只许新增导出)。在那之前 `test/v2Home.test.ts`「公告同一口径」钉着两处取法。
- **验证**:新守卫 `test/v2BrandLeak.test.ts`(/v2 源码与样式的字符串字面量 / JSX 文本里不许出现 `W国际`、`w.cc / w.co`、`小梦想`、`博千万`、`2U`、`logo.webp`、`910b0.webp`,注释豁免;扫描面前置断言)修前先跑红、点名 `PcFrame` / `AuthPc` / `AuthMobile` / `HomeMobile` / `V2Shell`;证伪 F1(logo 改回写死)/ F2(公告条改回写死)各红并点名那个文件。实机两租户(配 logo + 有公告 / 都没配)× 375 / 1440 × 访客 / 已登录 截图在 `docs/campaigns/2026-12-19-new-ui-v2/verify/T09a/`。
- **未做 / 留给 PO**:图片素材里的他牌标志不改(本单只管代码):大厅视讯轮播 `livebanner.webp` 印着 W.CC 标(走查第 14 条,PO 已定的素材);APP 下载卡的吉祥物 `f55e8.webp` 头上、胸前、手机与筹码上是同一家的方块标志;设计稿 logo 本体 `logo.webp` / `910b0.webp` 仍在素材目录(已无引用,`test/v2Assets.test.ts` 把 `logo.webp` 当「目录没塌」的代表性素材,删要连那条一起改)。新版公告条没有旧首页那颗「关闭」按钮(设计稿没有)。
- **文件**:`src/app/v2/layout.tsx` · `src/app/v2/page.tsx` · `src/components/v2/common/V2Brand.tsx`(新)· `src/components/v2/shell/{V2Shell,PcFrame}.tsx` · `src/components/v2/shell/shell.css` · `src/components/v2/pages/auth/{AuthPc,AuthMobile}.tsx` · `src/components/v2/pages/home/{HomeMobile,HomePage}.tsx` · `src/components/v2/pages/home/homeNotice.ts`(新)· `src/components/v2/pages/home/home.css` · `src/lib/homePage.ts`(只新增导出)· `test/v2BrandLeak.test.ts`(新)· `test/v2Home.test.ts` · `closing-diff-P1.md` 第 11 条 / `closing-diff-P2.md` 第 15 条勘误 + 第 19、20 条。

## 2026-12-21 · 后台两处逐笔记录不再列出周期结算现金的占位行(B 档 / 接口 · 后台列表 · X4)

- **影响**:**后台两处逐笔记录不再列出周期结算现金的占位行;这类现金请在交易记录里看。** 两处 = 「营销活动 → 数据」下钻抽屉里的「锁定奖金逐笔记录」与营销管理下的独立页「奖金发放记录」(PO D-693 Q5 A · D-696 Q8 A)。此前亏损返现 / 救援金 / 累计存款阶梯每发一笔现金,两处列表都多出一条「已转入」的奖金(金额 = 现金额):抽屉上方锁定总览 0 笔、下面列表却有 1 条,与抽屉脚注「现金发放不产生奖金行」矛盾。修后列表与页脚「共 N 条」同步少掉这些行;按规则名搜也搜不到它们。旧 Campaign 时代没有 `ruleId` 的 `sourceType='cashback'` 行照常列出(不补存量)。不动钱、不动写入侧;**玩家奖金中心历史与 AI 客服奖金查询不动**(Q5 A)。
- **做法**:判别与报表同一条(D-688 / X2):`src/lib/promoGrantSql.ts` 在 `LOCKED_GRANT_ROWS`(SQL 片段,口径源)旁新增等价的 Prisma 写法 `LOCKED_GRANT_WHERE`,注释写明两套并存的理由与靠哪条测试保持一致;列表接口 `src/app/api/admin/bonus-grants/route.ts` 的共享 `where` 用 `AND` 并上它(列表、总数、搜索同一个 `where`)。撤销接口 `[id]` 不改:按 id 打到占位行会被现有状态闸以「已结算」拒绝(`verify/X4/readers.md` 第 3 项)。
- **验证**:新 HTTP E2E `scripts/e2e-admin-bonus-list-placeholder.ts`(经 `runSweepExecutorForTenant` 真发:下钻 / 独立页都不含占位行且总数 = 条数 · 普通锁定奖金、`sourceType` 为空的锁定奖金、旧时代那行都在 · 搜「亏损返现」只出旧时代那行、按现金档规则名搜不出占位行 · 未登录 401 / 无权限 403 / 别的租户看不到 · 两种写法六组合真值表一致),接进 `test-rewards.mjs` 的 HTTP 段;修前跑红 3 条(①②④′),修后两遍全绿;证伪 F1(总数不带片段)/ F2(漏 ruleId 为空)/ F3(漏 sourceType 为空)各红在自己的断言上。守卫 `test/adminBonusListPlaceholder.test.ts`。实机:两页修前修后截图在 `docs/campaigns/2026-12-19-new-ui-v2/verify/X4/`。抽屉脚注已核,修后与列表一致,不改。
- **文件**:`src/lib/promoGrantSql.ts` · `src/app/api/admin/bonus-grants/route.ts` · `test/adminBonusListPlaceholder.test.ts` · `scripts/e2e-admin-bonus-list-placeholder.ts` · `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs`。`docs/flows.md` 已核:没有「发放记录含现金返现」之类说法,不改。

## 2026-12-20 · 活动数据下钻 / 活动 ROI:周期结算发出的现金只计一次(B 档 / 服务 · 后台报表 · X2)

- **影响**:**报表里周期结算现金类活动(亏损返现、救援金、累计存款阶梯的现金档)的花费会变小,回到实际值。** 此前同一笔现金在「活动数据」下钻与「活动 ROI」里锁定侧、现金侧各记一次:一笔 $35 的现金返现,这条活动显示「名义发放 $35 · 实际成本 $35 · 现金发放 $35」,按「实际成本 + 现金」算的花费是 $70、排序也按 $70。修后锁定侧为 0、只剩现金 $35;ROI 概览的「名义发放」「实际成本」「发放笔数 / 已完成」与「每日奖金发放」趋势同步变小。不动钱、不动玩家页。
- **根因与做法**:现金档在同一事务里写 `RewardGrant`(现金侧)+ 一条占位 `BonusGrant`(`sourceType='cashback'`、`COMPLETED`,#231 的幂等锚),报表的锁定侧查询把占位行当成锁定奖金。口径沿用 D-688 修法 A 的同一条判别(占位行不是锁定奖金,花费只记在现金侧):`src/lib/promoGrantSql.ts` 新增共享行判定 `LOCKED_GRANT_ROWS`(`sourceType` 为空 **或** 不等于 `'cashback'` **或** `ruleId` 为空),下钻的锁定聚合 / 锁定趋势、ROI 的规则行 / 每日发放趋势四处都带上。`ruleId` 为空那一支 = 不补存量:旧 Campaign 时代的 `sourceType='cashback'` 行原样计入。ROI「覆盖玩家」刻意不带(数人不数钱,带上反而漏人)。
- **验证**:新 E2E `scripts/e2e-promo-report-single-count.ts`(经 `runSweepExecutorForTenant` 真发:实验现金 7% 在下钻与 ROI 各只计一次 · 对照锁定 10% 与 `sourceType` 为空的锁定奖金照常计入 · `ruleId` 为空的存量占位行照旧 · 同期重跑不变 · 别的租户查不到),修前跑红 4 条、修后全绿;证伪 F1(拆下钻)/ F2(拆 ROI)/ F3(漏空值)各红在自己的断言上;守卫 `test/promoReportSingleCount.test.ts` 改了的每一处各一条。实机:后台「活动数据」抽屉与「活动 ROI」修前修后截图在 `docs/campaigns/2026-12-19-new-ui-v2/verify/X2/`。数同类表 `verify/X2/readers.md`。
- **未做 / 接受的风险**:① 下钻抽屉里「锁定奖金逐笔记录」仍把占位行列成一条「已转入」(列表接口在 `src/app/`,本单不碰),与上方修后为 0 的锁定总览、与抽屉脚注「现金发放不产生奖金行」不一致;② 画像「奖金完成率 / 拿奖后复充」把占位行算成一笔已完成奖金,玩家奖金中心历史与 AI 客服奖金查询把它列成一条已完成奖金 —— 两件按卡「遇到即停」交 PO 定范围(X2 回报第 ③ 段)。
- **文件**:`src/lib/promoGrantSql.ts` · `src/lib/promoRuleStats.ts` · `src/lib/tenantReports.ts` · `test/promoReportSingleCount.test.ts` · `scripts/e2e-promo-report-single-count.ts` · `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs`。`docs/flows.md` 已核:没有「锁定侧 + 现金侧 = 花费」的说法,不改。

## 2026-12-19 · 亏损返现「同一笔现金只扣一次」:周期结算发出的现金,下一期净亏不再被扣两次(C 档 / 服务 · 真金 · X1)

- **影响**:上一期从任一条周期结算类活动领到**现金**的玩家(亏损返现、救援金、累计存款阶梯的现金档),下一期按净亏算的返现 / 救援金**变大,回到应得** —— 此前这笔现金被扣了两次,少发额 ≈ 返现比例 × 上期领到的现金(实测 7% × 3500 = 245),被多扣到 0 或门槛以下的整笔不发。申请制报价、后台试算、玩家活动页「预计可得」同步变大,后台今日输赢榜上这些玩家的「净赢」变小。**上线即生效、不设开关**(PO 2026-12-19,D-688);预算吃紧的活动可能更早撞到预算闸(fail-closed,计数 `rejected`)。已少发的存量不在本单:PO 定先在生产只读跑 PRD §6.2 ① 看量级再定补不补(起算 2026-09-18)。
- **根因与做法**:现金档在同一事务里写 `RewardGrant`(`creditCash.grant`)+ 占位 `BonusGrant`(`COMPLETED` / `sourceType='cashback'`,#231 的锚),净亏 ②a、②b 各命中一行。修法 A:只改 `cashback.netLossByUser` ②b 那条查询,加「`sourceType` 为空**或**不等于 `'cashback'`」(对空值安全);写入侧(占位行与幂等锚)一行不动,对已写进库的占位行同样生效。`flows.md`「现金与锁定分两条查、互不重叠」那句按 PRD 改写并加勘误,消费方清单按 X1 复现留档校正。
- **验证**:新 E2E `scripts/e2e-cashback-single-deduct.ts`(经 `runSweepExecutorForTenant` 真发:对照锁定 10% / 实验现金 7% 各扣 1 倍 · 同期重跑不变 · `sourceType` 为空与已打完码的锁定奖金仍扣 · 人工调额与 EXPIRED / CANCELLED 不扣 · 下一期真结算实发 6405)接进 `test:rewards`;`test/netLossDeduction.test.ts` ④′ 改写(断言排除且带空值分支)、新增 ④″(全部 `grantLockedBonus(` 调用点不许传 `sourceType: 'cashback'`,钉住修法 A 的标记前提)。PRD §8 四条证伪均红且点名被拆项(还原修复 → 实验组被扣 2 倍、实发 6160;漏空值分支;排除所有 COMPLETED;调用点改传 cashback)。
- **未做**:活动 ROI 报表 / 下钻对同一笔现金重复计(PO 定另开单 X2)· 存量补发。
- **文件**:`src/lib/cashback.ts` · `src/lib/promoGrantCore.ts`(只注释)· `test/netLossDeduction.test.ts` · `scripts/e2e-cashback-single-deduct.ts` · `scripts/dbScriptScopes.ts` · `scripts/test-rewards.mjs` · `docs/flows.md` · PRD `docs/prd/2026-12-19-cashback-double-deduct.md`。

## 2026-10-11 · 三方真人局和局退本不计流水:一局派彩正好等于下注,不计打码 / 返水 / VIP 经验 / 推广佣金(C 档 / 库结构 + 服务 · 客户问题 2)

- **影响**:游戏商类型为真人的三方游戏(真人百家乐、真人 21 点等)里,一局**派彩总额正好等于下注总额**(押庄 / 押闲遇和局本金原样退回)的,这一局不计打码进度、返水(实时与日结)、VIP 经验(含周期礼金门槛)、推广佣金与活动出款流水;玩家与后台的「有效投注」、账户总览「我的数据」同步不含。**默认生效、没有开关**(PO 审稿定)。押「和」本身中了的局、电子游戏赢 1 倍(那是真赢)照算。注单状态显示不变(三方局仍只说「已结算」)。上线前已结算的局不回溯。
- **推翻**:PO 2026-09-10「三方和局只认对方标记、不许拿派彩等于本金去猜」(只对真人类推翻,电子游戏仍不猜;冻结的 `feature-baseline-asia.md` 已加勘误行)与 2026-10-07「不开发、打九折」(路线图那一节已加勘误,九折建议撤掉)。
- **做法**:整局结算事件(实时完结 / 补漏 / 输局补计都经同一个出口发)由新订阅者 `push-void` 在**派彩提交之后**单独处理 —— 锁这一局、按当下的行重算两个总额 → 判定 → 写认定记录 `ProviderRoundPushVoid`(唯一键含玩家;写进去才往下)→ 同事务经共用冲正件冲掉实时几样。第一版把认定放在派彩事务里,端到端实测慢库上派彩超时、玩家那局没付钱,当场改成现在这样;结算出口的聚合抽成 `providerRoundTotals` 让事件与认定同一口径。日结那几样每天从原始下注重算、冲正管不到,所以按认定记录在原注那一天扣(与扣撤单同形)。实时返水订阅者计提前查记录(计提异步,可能晚于认定)。认定后又被取消:不重复冲,日结只扣一次。**账本零副作用**。
- **验证**:新守卫 `test/pushVoid.test.ts` 14 条(判定边界含电子游戏 1 倍 / 类别读不到 / 庄 + 和组合 · 生效类别与 EliteHubz 真人场映射同源 · 取消后只扣一次 · 八个落点逐处各一条 · 全仓只有订阅者调认定 · 先锁后算 · 按当下的行判);判定与落点 ③–⑧ 的证伪沿用第一版,改写后的落点 ① ①′ ② 与共用合计另证伪 8 处,均红且点名那一处;`test/vipXpCoef.test.ts` 那条「冲正经验额只由 vipXpDelta 算」放宽成允许前面挂一层「已认定 → 跳过」(证伪:换成别的公式照样红),并把新落点加进逐处清单;`test/providerLandings.ts` 冲正路径登记 `pushVoid.ts`。服务层 E2E `scripts/e2e-elitehubz.ts` 新增 ㉑ 七组,测试库全绿(含「派彩后、认定前被取消」;把认定改回用事件快照判,㉑⑦ 当场红)。
- **接受的风险**:见 PRD §10 —— 押庄同时押和的局、龙虎退一半的局认不出(照算);对冲局(庄闲对押闲赢、轮盘红黑对押)会被当成退本不计;打码进度先涨后退;认定后又被重新结算不撤销认定。
- **文件**:`prisma/schema.prisma` · `src/lib/` 新 `pushVoidSpec.ts` · `pushVoid.ts` · `pushVoidRead.ts`,`providerRoundTotals.ts`,改 `providerRoundSettled.ts` · `rebateAccrual.ts` · `vipRewards.ts` · `playerStats.ts` · `promoWithdrawalHolds.ts` · `promoSubscribers.ts` · `reporting.ts` · `src/integrations/elitehubz/wallet.ts` · 测试 `test/pushVoid.test.ts` · `test/providerTxnNet.test.ts` · `test/vipXpCoef.test.ts` · `test/providerLandings.ts` · `scripts/e2e-elitehubz.ts` · 文档 PRD · `flows.md` · `data-model.md` · `product-architecture.md` · `knowledge-base-player.md` · `roadmap.md` · `inventory/feature-baseline-asia.md`。

## 2026-10-07 · 重置密码后「多久不能提现」按后台设置说,不再写死 24 小时(B 档 / 玩家端 + 接口 + 邮件)

- **影响**:玩家重置密码时,重置页提交前的提醒(手机、电脑各一处)、重置成功提示、重置邮件这四处,原来都写死「24 小时内暂时不能提现」。现在按租户后台「资金管理 → 提现规则 → 重置密码后冷静期」的设置说(设成 48 就写 48 小时);设成 0(关闭)时这四处都不再提「不能提现」。真正拦提现的规则、提现被拒时的那句话(一直按真实时长、带开放时刻)都没变。与客户问题 3 的答复「时长可以在后台调整」对上了。
- **为什么**:2026-10-03 回答客户问题 3 时查出(路线图「重置密码后 24 小时写死」那一行,已移出);客户照答复去调时长,玩家看到的会与实际不符。PO 2026-10-07 定按 B 档做(本来按层数算 C 档,只换文案、不碰资金规则)。
- **口径**:那一句只有一个生成函数 `passwordResetSpec.resetCooldownNotice(hours)`,四处都调它;时长一律经 `parseWithdrawalConfig` 取(与提现闸同一份解析,没配时就是默认 24)。重置页是服务端从租户配置取时长传给客户端组件,首渲染两边一致。
- **验证**:新守卫 `test/resetCooldownCopy.test.ts` 5 条(那一句的生成 · 四个落点逐处各一条:读设置、不许写死小时数、关闭时不渲染),6 处证伪均红且点名那一处。
- **实机(betting_test,demo 站点,`next dev`,临时重置链接)**:没配冷静期时重置页写「密码重置后 24 小时内暂时不能提现」(默认值);改成 48 后电脑(1440 宽)与手机(500 宽)两版都写「48 小时」;改成 0 后两版都不再提「不能提现」,前后句子照常衔接。控制台只有开发环境缺站点图标(404)与未登录访客的埋点接口(401),每一页都有,与本次无关。设置已还原成「没配」,临时重置链接已删。成功提示与邮件走同一个生成函数,未单独实机(要真重置一次密码 / 要真发邮件),由守卫逐处钉住。
- **文件**:`src/lib/passwordResetSpec.ts` · `src/lib/passwordReset.ts` · `src/app/api/auth/reset-password/route.ts` · `src/app/reset-password/page.tsx` · `ResetClient.tsx` · `test/resetCooldownCopy.test.ts` · `docs/roadmap.md`。

## 2026-10-07 · 「游戏方未实现动词」记下是哪家游戏商发来的:用预留金方式的游戏商能被认出来再下架(B 档 / 服务状况 + 告警)

- **影响**:EliteHubz 发来我方不支持的回调(典型是预留金方式:Reserve / ReserveBet / Release reserve)时,后台「服务状况」页「游戏方未实现动词」那一行现在写出是哪家游戏商,形如「deduct#10(Reserve 预留金)· 游戏商 EVOG ×2」;告警正文多写这一次的游戏码。预留金那三种的告警直接给处置:我方不做预留金方式,用它的游戏商先下架(「游戏管理 → 游戏上架」按厂商筛选后批量下架)。其余被拒类型的处置不变(与对方确认)。回对方的码、资金处理一个都没改。
- **为什么**:PO 2026-10-07 定「不做预留金方式,用它的游戏商先下架」。用哪种方式由游戏商定,而对方接口文档 v1.20.2 没写哪些游戏商用、游戏列表也没有这一项,原来的计数只记类型(`deduct#10`),所以认不出该下架哪家。PO 选方案 A:让系统记下来,撞上一次就知道(真人游戏目前几乎没流量,第一个撞上的玩家那一注会失败)。
- **口径**:计数键 `action#Type@厂商码`,厂商码**只取对方必填字段 `ProviderCode`**、不从游戏码前缀猜(猜错会让运营去下架一家没出事的游戏商);认不出(非字符串 / 有空格符号 / 超过 24 位)就不带,退回原来的 `action#Type`,计数键集合有界。游戏码只进告警正文,不进计数键。告警按「供应商 + 计数键」节流,所以两家游戏商各自第一次都会告警。
- **验证**:`test/providerUnsupported.test.ts` 新增 6 条(带厂商与怪值不收 · 按厂商分开节流 · 页面人话名 · 告警正文与预留金下架指引、Gift 不被一刀切 · 两处记录点的接线 + 不许从游戏码猜),7 处证伪均红且点名那一处;一条旧断言按新显示格式更新(原始代号仍在最前);`test/elitehubz.test.ts` 那条「default 仍落计数」原来连参数写法一起钉死,改成只认调用本身(守的事没变,删掉那次记录照样红 —— 已证伪),新参数的接线由新守卫逐处钉。服务层 E2E `scripts/e2e-elitehubz.ts` 加 ⑫′:带 `ProviderCode` 的预留金扣款 906 拒、余额不动、计数键 `deduct#10@E2ERSV` +1。
- **实机(betting_test,租户侧「服务状况」页,1440 宽,`next dev`)**:写入一条模拟记录(EVOG 预留金 ×2、PRGM 预留金下注 ×1)后,「游戏方未实现动词」卡片标黄,写出「deduct#10(Reserve 预留金)· 游戏商 EVOG ×2、deduct#12(ReserveBet 预留金下注)· 游戏商 PRGM ×1」,控制台零报错。**实机当场修了一处**:卡片末尾的处置原来固定写「请与对方确认口径」,与告警已改成的「先下架」打架 —— 改成近 24 小时内出现预留金一族时写下架指引(只有 Gift 之类时仍写「与对方确认」),新增守卫并证伪。模拟记录、临时后台会话已删。服务层 E2E:`e2e-elitehubz` 57 组、`e2e-wallet-fund-gates` 35 组全过;把 906 分支的 `ehWho` 去掉后 ⑫′ 当场红。
- **新旧两种计数键并存(合入清单第 6 条)**:改之前记下的键不带厂商(`deduct#10`),之后的带(`deduct#10@EVOG`),同一行里会同时出现。共用的只有 `verbLabel` 一处;旧键说不出是哪家,只能当「有过、不知道是谁」看;不迁移存量(研发阶段、量极小),它们随 24 小时窗口自然不再标黄,历史累计仍保留。
- **文件**:`src/lib/providerUnsupportedSpec.ts` · `src/lib/providerUnsupported.ts` · `src/app/api/integrations/elitehubz/wallet/[action]/route.ts` · `test/providerUnsupported.test.ts` · `scripts/e2e-elitehubz.ts` · `docs/integrations.md` · `docs/roadmap.md`。

## 2026-10-05 · 玩家头像菜单加「修改密码」:点一下直接打开修改登录密码(B 档 / 玩家端 · 客户问题 3)

- **影响**:电脑端点头像弹出的菜单里,「安全中心」下面新加一项「修改密码」,点进去落在安全中心并直接弹出「修改登录密码」,不用再在页面里找。关掉弹窗后地址里的参数已去掉,刷新不会再弹。其余五项顺序不动。手机端「我的 → 安全 → 登录密码」仍是进安全中心再点那一行(没改,要不要也直达是另一个决定)。
- **做法**:菜单项落点 `/account/security?open=password`;安全中心页在服务端读参数(只认 `password`,其余一律忽略)交给客户端,客户端挂载后才打开并用 `history.replaceState` 去掉参数 —— 首渲染弹层仍是关着的,服务端与浏览器一致,不触发水合重画。
- **守卫**:新 `test/changePasswordEntry.test.ts` 三条,逐段钉接线(菜单项紧跟安全中心且带参数 · 页面按白名单取参数并交给客户端 · 客户端挂载后打开、打开的是登录密码那一个、并去掉参数),4 处证伪均红且点名那一处。`test/overlayStacking.test.ts`「头像下拉的项与顺序」那条按 PO 本次决定把新项加进清单(它红得对:清单是产品定过的,这次是新的产品决定覆盖它)。
- **实机(betting_test,1440 宽,`next dev`)**:头像菜单六项顺序对、「修改密码」在「安全中心」下面;点进去落到安全中心并直接弹出「修改登录密码」,地址里的参数已去掉;关掉再刷新不再弹;无水合报错。**实机当场修了一处**:电脑端下拉的图标是按落点查一张 emoji 表(`PcNavClient` 的 `MENU_EMOJI`),新项不在表里就退回线性图标,显示成一个像放大镜的线稿、和其余五项对不齐 —— 已补 🔑(与安全中心页「登录密码」那一行同一个),并在 `test/pcShell.test.ts` ⑦ 加守卫:共用菜单的**每一项**都必须在这张表里有图标(删掉 🔑 证伪,红且点名那一项)。控制台另有一条「菜单收起时焦点还在被点的那一项上」的无障碍提示,点原有的「交易记录」也一样出现,是这个下拉原本就有的,本次没碰。
- **文档**:`docs/knowledge-base-player.md` §2.1 补了「在哪改密码」的指路(电脑 / 手机两种说法,不指方位)。
- **文件**:`src/components/aurora/UserMenu.tsx` · `src/components/aurora/pc/PcNavClient.tsx` · `src/app/(member)/account/security/page.tsx` · `SecurityClient.tsx` · `test/changePasswordEntry.test.ts` · `test/overlayStacking.test.ts` · `test/pcShell.test.ts` · `docs/knowledge-base-player.md`。

## 2026-10-05 · 新增后台「游戏报表」:按场馆 → 子游戏看 RTP 与抽佣率;场馆加「场馆费率」(C 档 / 后台 + 库结构 · 客户问题 6)

- **影响**:左侧菜单「统计报表 → 游戏报表」(`/admin/game-report`,「查看报表」权限)。选一段日期(默认最近 7 天、最长 92 天),按场馆分组、点开看子游戏,列投注人数、笔数、投注额、派彩、平台输赢、RTP、场馆费、返水、推广佣金、净收益、抽佣率,最上面一行全站合计,可导出 CSV(写审计「导出游戏报表」;RTP 与抽佣率在 CSV 里是纯数字、百分号写在表头 —— 实机当场撞到带 `%` 的负数被注入防护加了引号前缀)。抽佣率 =(平台输赢 − 场馆费 − 返水 − 推广佣金)÷ 投注额,活动奖金不扣(PO 10-03 定的口径;客户确认仍在途)。「游戏管理 → 场馆」每行新加「场馆费率(游戏商收取)」,编辑里填、列表里显示,只给这张报表估算场馆费,不影响返水和任何发放;改动写审计(含改前的值)。
- **口径**:一注的投注与派彩都算在**下注那天**(站点时区)—— 三方按局折叠(与注单页同一个折叠键),一局按最早一笔下注定日,跨午夜派彩跟着下注那天走;六合彩只算有效注(状态取自 `lotteryValidBet` 全集表,不手写)、子游戏按玩法;营销小游戏单独一组(不进场馆,无场馆费 / 返水 / 佣金),与经营报表、资金毛利桥口径一致;没归属场馆的游戏进「未归属场馆」。场馆费逐款 = 费率 × 平台输赢(向零取整,输了钱为负),场馆一行 = 子游戏之和;未填费率标「未填」按 0、合计行标出。返水用**计提额**、佣金用**日结额**,按记账时的场馆归组、再按当天投注额摊到子游戏(余数给投注最大的一款,逐分不丢);当天没投注的、停用 / 删除场馆名下的、场馆拆分前的旧返水与佣金各自单列,全站合计一分不丢。
- **库结构**:`RebateVenue.feeRateBps Int?`(新增可空列)· `LotteryBet @@index([tenantId, createdAt])`(新增索引)。都是新增,`db push` 非破坏,发布流水线的数据库那一步会自动对齐。
- **验证**:三绿。新增 `test/gameReport.test.ts`(11 条):摊分恰好不丢 · 场馆费向零取整与正负 · 各行之和 / 各组之和 · 人数去重 · 每一笔成本有落点 · 日期上限 · CSV 同列同序带 BOM · 每条裸 SQL 带租户条件 · 三方净额只用 `sqlSignedAmount` 且按局折叠、按下注那一笔定日 · 六合彩不手写状态 · 接口 / 导出 / 首屏都调同一个 `gameReport`、导出先审计 · 「场馆费率」只被场馆页与本报表读;12 处证伪均红且点名那一处。服务层 E2E `scripts/e2e-game-report.ts` 已进聚合器并在测试库跑通(跨午夜那局、撤单、未开奖、小游戏、停用 / 删除 / 旧口径成本、跨租户;把「按最早一笔下注定日」改成按最后一笔时当场红)。浏览器实机:1920 一屏放下 12 列、1350 横滑且名称列钉左;场馆页填 12.5% 后报表场馆费即刻变化、审计留改前值;换日期、空态、导出、只有「查看用户」的操作员看不到菜单且被弹回;`next dev` 控制台零报错。
- **接受的风险**:见 PRD §10 —— 客户未确认抽佣率口径 · 费率与游戏归属按当前配置重算历史 · 返水 / 佣金按「场馆 × 天」投注额摊(不按玩家实际玩的游戏)· 与用户列表 / 资金毛利桥在跨午夜局上口径不同(别顺手统一)· 92 天大区间待压测。
- **文件**:`prisma/schema.prisma`;`src/lib/` 新 `gameReportSpec.ts` · `gameReport.ts` · `gameReportCsv.ts`,改 `venues.ts` · `permissions.ts` · `auditActionLabels.ts`;接口新 `api/admin/game-report/route.ts` · `export/route.ts`,改 `api/admin/venues/route.ts`;页面新 `admin/game-report/`,改 `admin/venues/VenuesClient.tsx` · `AdminShell.tsx`(图标);测试 `test/gameReport.test.ts` · `test/adminFirstPaint.test.ts`(已直出登记)· `scripts/e2e-game-report.ts`(+ 聚合器 · `dbScriptScopes`);文档 `product-architecture.md` · `data-model.md` · `change-map.md`(「场馆费率」两个意思区分)· `modules.md` · `prd/2026-09-19-minigames-wheel-chohan.md`(含小游戏的读方指针)· 路由计数

## 2026-10-04 · 用户列表直接显示资金:打开列表就看到充值 / 提款 / 返水 / 投注 / 礼金 / 输赢(C 档 / 后台 · 客户问题 1 返工)

- **影响**:10-03 那版把资金汇总放进了点开才有的用户详情,PO 复看指出客户的重点是「不习惯、复杂」,要**打开列表就看到**。现在「用户管理 → 用户列表」的列序是:用户名(钉左,VIP 并进这一格)· 余额 · 充值 / 提款 / 返水 / 总投注 / 有效投注 / VIP 礼金 / 平台输赢(每格上行「历」历史累计、下行「今」今日,站点时区 0 点起)· 状态 · 联系方式(打码邮箱 / Telegram)· 注册时间 · 操作(钉右)。1920 屏不横滑看全资金,1350 屏首屏看到余额、充值、提款。上级、资金保护、风险、客户等级、画像、最后登录 IP / 时间、最后登录位置七列**收进用户详情「概览」**(风险那一格点了打开风险画像,接替原列表那一列的入口;最后登录 IP·时间·国家合成一格),一样不丢;筛选条件全部保留。用户详情里资金汇总挪到「概览」最上面(10-03 那版放在基本信息下面,1440×900 要往下滑)。
- **口径单源**:资金七列另走新接口 `GET /api/admin/users/funds?ids=`(一次一页、上限 100,先按会话租户收窄 id),列表先出、资金随后填;取数中显示「…」、取不到显示「—」并在表上方提示「资金数据加载失败」+ 重试,**不画成 $0.00**。单个会员的取数(`memberMoneyTotals` / `effectiveBetCents` / 详情资金汇总)全部改成调批量版(`memberMoneyTotalsMany` / `effectiveBetCentsMany` / `memberFundsColumns`),**实现只剩一份**,列表与详情结构上恒等;`aggregateDailyTurnover` 与 `refundsByOriginalBetDay` 加按一批人取。列表行数据删掉已无人读的价值档 / 流失分字段(详情实时算,按价值档筛与按流失分排序照旧)。
- **推翻与留痕**:PRD `2026-10-03-member-funds-and-ledger` §3.1 的归属 · admin-design「不刻意隐藏列」在用户列表这一页 · 瘦身纪律「Telegram 不许回列表」· 四份旧 PRD「列表能看到某一列」的目标(tenant-user-list / advanced-scoring / elitehubz-production-readiness / churn-score-batch),各加了勘误指针;admin-design 两处规则文本按 PO 过目的原文改,PO 当轮授权提交。
- **验证**:三绿。新增 `test/userListFunds.test.ts`(9 条);守卫跟着撤列走的按退休条款 ① 改钉新落点:`tenantUserList`(上级 / 最后登录与两句措辞搬到详情)· `fundsHold` ④a(资金保护搬到详情那一格)· `churnScoreExport`(「列表说每 6 小时刷新」退休,「未经训练」搬到详情)· `customerTierReaders`(详情登记为读者)· `adminDesign` 样板间(认得 `FUNDS_ROWS` 生成的七列、禁回流名单加七列去掉 Telegram、七样落点逐条断言);跟着代码挪的:`lotteryValidBet` SITES · `memberLedger` · `memberCenter` · `providerTxnNet`。18 处证伪均红且点名那一处;另有一处初版没红 ——「丢掉过期回包」只钉了一处而代码里成功 / 失败两条路各有一处,删掉一处照样绿,已拆成两条路各钉一条并各证伪一次。服务层 E2E `e2e-member-funds` 加 ④:一批人一次取 = 各自的详情资金汇总、人与人不串、无流水全 0、别的租户算不到。
- **文件**:`src/lib/` `memberMoneyTotals.ts` · `playerStats.ts` · `rebateAccrual.ts` · `adminMemberFunds.ts` · `memberFundsSpec.ts` · `adminUserList.ts`;接口新 `api/admin/users/funds/route.ts`;页面 `admin/users/UsersManager.tsx` · `Profile360Drawer.tsx`;测试见上 + `scripts/e2e-member-funds.ts`;文档 `product-architecture.md` · `flows.md` · `handover-deployment.md` · `compliance.md` · `inventory/overview-2026-09-10.html`(路由计数)· 五份旧 PRD 勘误指针 · `.claude/rules/admin-design.md`

## 2026-10-03 · 用户详情加「资金汇总」、拆成两个页签;新增后台「会员账变」页(C 档 / 后台 · 客户问题 1、4)

- **影响**:客户说「用户详情显示不够完善也有点复杂」「会员账变记录在哪」。
  ① **用户详情**(用户列表点用户名)拆成「概览」「画像与明细」两个页签,默认概览:基本信息 + **资金汇总**(充值 / 提款 / 返水 / 总投注 / 有效投注 / VIP 礼金 / 平台输赢,各分历史累计与今日,今日按站点时区 0 点起)+ 当前余额 + 「查看账变」直达 + 出款条件;原来那一长串画像原样搬进第二个页签,一项不删。基本信息新增「邮箱」:默认打码,点「查看」显示完整并写一条审计「查看会员完整邮箱」(先落审计再返回,写不进去不给)。
  ② **会员账变**(新页):资金管理 → 会员账变,紧挨交易记录。按会员看余额的每一笔变动,列 时间 / 类型 / 变动金额 / 变动前余额 / 变动后余额 / 关联单号 / 状态 / 备注;类型筛选与玩家端「交易记录」同一组;时间默认最近 30 天;导出 CSV(上限 2 万行,超限拒绝不截断,写审计「导出会员账变」)。权限沿用「查看交易」—— 「财务」模板有它、没有「查看用户」,所以选人框是这一页自己的接口(只按用户名 / 玩家编号找,不按邮箱)。
  ③ **风险画像**的「累计提现」改成只算已完成(原来把审核中的也算进去、还漏了打款中),「累计流水」改名「总投注」并算上三方(原来读 `wageredPoints`,三方一笔不算)。算分不用这两个数,分数不变。
  ④ 流水类型补「打款失败退回」(原来显示「调整」),玩家端同步;知识库 §6.7 同批。PRD 写的是「出款失败退回」,实现时改成与玩家收到的通知同一个词「打款」。
- **口径单源**:钱的那几项抽成 `memberMoneyTotals`,玩家端「我的数据 · 累计」、资金汇总、风险画像三处读同一份(平台输赢恒为玩家端净输赢的相反数);有效投注抽成 `playerStats.effectiveBetCents`。返水「已到账」只认会员余额账户上的 `rebate_claim`(现行唯一入账)与三种存量入账,计提未领的算「待领取」—— 07-13 起计提不入账,算进去会和待领取重复。类型分组(`ledgerCategorySpec`)、单号格(`walletRefCell`)从玩家端搬进纯层两端共用,玩家端行为不变。
- **刻意的设计**:风险画像不能直接引 `playerStats`(引用链 rebateAccrual → … → promoExecutor 会绕回 riskProfile),所以共用核心不含有效投注,有效投注由要它的两处各自加。账变页**要先选会员**(每行余额要从该会员第一笔累加),这是对 admin-design「进页即加载」的有意偏离(PRD §10)。
- **验证**:三绿;新增 `test/memberLedger.test.ts`(21 条,含「先选会员」是有意偏离的那一条),八处各证伪过一次(时间条件挪进窗口函数 / 风险画像改回 wageredPoints / 查看邮箱先返回后审计 / 返水混进礼金 / 概览拿掉资金汇总 / 玩家端累计不走核心 / 核心净额手抄 / 提现含审核中),均红且点名那一处。`test/memberCenter.test.ts`、`test/providerTxnNet.test.ts` 两条守卫跟着代码搬到 `memberMoneyTotals.ts`,另补接线断言。新增服务层 E2E `scripts/e2e-member-funds.ts` 已进聚合器,在测试库上跑通。
- **实机**(测试库 + 独立租户夹具,1350 / 1920 两档,开发构建控制台零报错):资金汇总各项与夹具逐项对得上;查看邮箱写审计;画像页签原样;账变每行变动前余额 = 上一行变动后余额、末行 = 当前余额;五个类型档、日期筛选、空态、选人框、导出 CSV(带 BOM,写审计)都走过;只有「查看用户」的操作员看不到「查看账变」和菜单项,直接输地址被弹回无权限页、接口 403。实机当场修了一处:提现单号(36 位)在单号格里折成两行、行高不齐 —— 改成与交易记录页一样截断显示、复制全串。
- **文件**:`src/lib/` 新 `memberMoneyTotals.ts` · `memberFundsSpec.ts` · `adminMemberFunds.ts` · `adminMemberLedger.ts` · `ledgerCategorySpec.ts` · `ledgerNoteSpec.ts` · `memberLedgerSpec.ts` · `memberLedgerCsv.ts` · `walletRefCell.ts`;改 `playerStats.ts` · `riskProfile.ts` · `ledger.ts` · `adminUserList.ts` · `auditActionLabels.ts` · `permissions.ts`;接口新 `admin/users/[id]/funds-summary` · `admin/users/[id]/email` · `admin/member-ledger`(+ `export` · `members`),改 `wallet/history`;页面新 `admin/member-ledger/`、`admin/users/MemberFundsSummary.tsx`,改 `Profile360Drawer.tsx` · `UsersManager.tsx` · `users/page.tsx` · `AdminShell.tsx` · `(member)/wallet/WalletClient.tsx`(单号格改为再导出);测试 / E2E 见上;文档 `product-architecture.md` · `roadmap.md`(关掉三行、补记客服入口重复)· `knowledge-base-player.md` · PRD 本份定稿日期 · `prd/2026-07-13-hk-lottery.md` 指针

## 2026-10-03 · 找回密码不再让玩家去找客服要「一次性重置码」—— 客服早已给不出(B 档 / 玩家文案)

- **影响**:「客服协助重置密码」2026-09-22 已按 PO 决定下线(D-409),而找回页、重置页和统一失败话术还在说「客服核实身份后会给你一个一次性重置码」,重置页还留着一个「客服给你的一次性码」输入框 —— 玩家照着去问,客服给不出。现在:找回页兜底改为「以上方式都不可用?目前没有其他找回渠道。不确定自己设置过哪一种,可以联系在线客服帮你确认」(没接在线客服的租户说「本站客服」);电脑端那颗链接改为「不确定设置过哪种?问在线客服」;邮件未开通时的提示不再说「联系客服协助处理」;两步验证 / 支付密码验证失败的统一话术改为「……可以联系客服帮你确认」;重置页删掉手输码的框,不带链接打开时直接提示「请从重置邮件里的链接打开本页,或先在「找回密码」验证身份」。口径与 AI 客服知识库 §3 已有的「客服无法代为找回密码」一致,知识库不用改。
- **防回退**:`test/passwordReset.test.ts` 新增一条,找回页 / 重置页 / 统一失败话术**逐处**不许再出现「一次性码 / 重置码 / 协助找回 / 协助处理」,重置页不许再有可改 token 的输入,不带 token 必须指路;五个方向各证伪过一次(放回旧说法即红,且点名的正是那一处)。
- **两端刻意不同**:手机底部那段兜底写全了「目前没有其他找回渠道」,电脑端只有一颗「不确定设置过哪种?问在线客服」的链接(原型那一行只放链接,改前两端也是这样分的)。共用的口径只有一条 —— 客服只帮确认设置过哪种、不代为找回;要统一就往手机那句统一,别把手机改短。
- **没做的**:「客服协助重置」没有登记进退役机制登记表 —— 那几个说法还出现在 `.claude/rules/frontend-aurora.md` 与在途战役文档里,登记会红在别人的文件上;已记进 roadmap 任务池。
- **文件**:`src/app/forgot-password/ForgotClient.tsx` · `src/app/reset-password/ResetClient.tsx` · `src/app/reset-password/page.tsx`(注释)· `src/lib/passwordResetSpec.ts` · `test/passwordReset.test.ts` · `docs/roadmap.md`
