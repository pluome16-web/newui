import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';

// 全仓「唯一落点」登记表(2026-09-11 战役「开发速度优化」T09 · G2 并表)。
//
// 形态是同一个:**写法 X 只许出现在这几个文件里 / 一处都不许有**。此前 21 个测试各自把 `src/`
// 读一遍、各写各的前置断言(有的没写),同一件事写在 26 处。现在一行一个事实,全仓只列一次文件、
// 每个文件只读一次;报错点名是哪一行、来自哪个功能(那边留了指针注释)。
// PRD `docs/prd/2026-09-11-guard-merge-g1g2g3.md` §3.2;逐条对照(含留在原处的 15 条及理由)见战役目录。
//
// ── 为什么另起一张,不并进已有的登记表 ────────────────────────────────────────
// `scripts/rawSqlTenantScopes.mjs` 一行是「一条裸 SQL + 它靠哪道闸隔离」,`scaleGuard` 的 `ACCEPTED` 是
// 「接受的规模债」—— 键都不是「写法 → 允许的文件」。硬塞进去 = 一张表两种行,读表的人要先判断这一行是哪种。
//
// ── 三条不许动的口径 ──────────────────────────────────────────────────────────
// ① **每行保留原站点的去注释方式**(`STRIPPERS` 逐字搬):统一成一种会改变判定 ——
//    例:tronRate 故意删掉任意位置的 `//`(它的检出记号不含 URL),别的行则要放过 URL 里的 `//`。
// ② **精确模式保留**:`exactly` 行的价值是「少一处也红」,退化成「至多」= 删掉一个合法调用点零信号。
// ③ **行不带自己的过滤正则,只能指向一个命名扫描面**:D-149 判死的形态(某一行的过滤正则被改窄,
//    另起的那份前置断言不跟)在结构上消失;剩下「指错扫描面」由每行的 `known` 接住。
//
// ── 扫描面塌了:只红一条,依赖它的行跳过 ──────────────────────────────────────
// 与 `test/handover.test.ts` 同一口径:根因只报一次,整套仍然是红的。

const ROOT = join(__dirname, '..');

// ── ① 命名扫描面:过滤正则只写在这里 ──────────────────────────────────────────
// 合并的只是「逐字不同、匹配集合相同」的正则(`.*\.ts` 与 `.+\.ts`、`\.tsx?` 与 `\.(ts|tsx)`)。
// `min` 取原各站点下界里最严的那个;`known` 每个分支至少一个。
interface Scan { re: RegExp; min: number; known: string[] }
const SCANS: Record<string, Scan> = {
  'src.ts': { re: /^src\/.*\.ts$/, min: 201, known: ['src/lib/roundNo.ts'] },
  'src.ts+tsx': { re: /^src\/.*\.(ts|tsx)$/, min: 301, known: ['src/lib/gamePlane.ts', 'src/app/admin/venues/VenuesClient.tsx'] },
  'src.app+lib.ts': { re: /^src\/(app|lib)\/.*\.ts$/, min: 201, known: ['src/lib/session.ts', 'src/app/api/account/sessions/revoke/route.ts'] },
  'admin.tsx': { re: /^src\/app\/admin\/.*\.tsx$/, min: 30, known: ['src/app/admin/deposits/DepositsClient.tsx'] },
  'src+scripts': { re: /^(src|scripts)\/.*\.(ts|tsx)$/, min: 100, known: ['src/lib/tenantTimezone.ts', 'src/app/admin/venues/VenuesClient.tsx', 'scripts/materialize-venues.ts'] },
};

// ── ② 去注释方式:逐字搬原站点的 helper,每种注明来自哪几个测试 ──────────────────
const STRIPPERS: Record<string, (s: string) => string> = {
  // authHardening / betTriggerScope / fundsHardening / vipXpCoef:块注释 + 行注释(`:` 后面的 `//` 不算,放过 URL)
  blockNoUrl: (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1'),
  // ehRefreshTokenClockKeys / negativeBalanceHold / roundNoWiring / regressionCoverage / venuePage:块注释 + 以 // 开头的整行
  blockDropSlashLines: (raw) => raw.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n'),
  // gameVendorLevel ⑩ / wagerLiveConfig ④ / withdrawEntry:再加以 * 开头的整行
  blockDropSlashStarLines: (src) => src.replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n'),
  // ehDemoChannel / providerIntegration:以 // 开头的整行 + 行尾注释(前面要有空白)
  blockDropSlashLinesAndTrailing: (src) => src.replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).map((l) => l.replace(/\s\/\/.*$/, '')).join('\n'),
  // fundsHold:块注释 + 以 // 开头的行清空(行本身留着)
  fundsHold: (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, ''),
  // tronRate:任意位置的 `//` 到行尾都删 —— 故意的:它的检出记号不含 `//`(URL 一进来就被切成 `https:`)
  blockAndAnySlash: (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, ''),
  // clientIpSpec / serverClockDay:只滤以 // * /* 开头的行,不删块注释
  lineStartOnly: (src) => src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n'),
  // memberCenter:先删 JSX 注释 `{/* … */}`,再删块注释,再删以 // 开头的整行
  jsxBlockDropSlashLines: (s) => s.replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n').filter((l) => !l.trim().startsWith('//')).join('\n'),
  // walletGuards:只留非空、且不以 // * /* 开头的行
  nonEmptyCodeLines: (s) => s.split('\n')
    .filter((l) => { const t = l.trim(); return t && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*'); }).join('\n'),
  // fundsHardening 色表 / providerBetOrder:原站点不去注释
  none: (s) => s,
};

// ── ③ 登记表:一行一个事实 ────────────────────────────────────────────────────
interface Site {
  id: string;
  what: string;
  scan: string;
  strip: string;
  pattern: RegExp;
  /** only = 名单外不许出现(名单 = 豁免);exactly = 命中集合必须恰好等于名单(少一处也红) */
  mode: 'only' | 'exactly';
  allowed: string[];
  /** 不参与判定的文件(定义处 / 判定本体) */
  exclude?: string[];
  /** 必须在本行扫描面里的已知实例 —— 原站点有前置断言的逐字搬来,没有的用它的定义处补 */
  known: string[];
  /** 正向对照:去注释之后仍然扫得到活代码,否则「零残留」可能是被滤空了 */
  probe?: { re: RegExp; min: number; why: string };
  why: string;
  from: string;
}

const EH_ROUTE = 'src/app/api/integrations/elitehubz/wallet/[action]/route.ts';
const EH_CLIENT = 'src/integrations/elitehubz/client.ts';

const SITES: Site[] = [
  { id: 'G2-01', what: 'IP 维度的限流不许把 clientIp 拼进 key', scan: 'src.ts', strip: 'blockNoUrl',
    pattern: /persistentRateLimit\(\s*`[^`]*\$\{[^}]*clientIp\(/, mode: 'only', allowed: ['src/lib/rateLimit.ts'],
    known: ['src/lib/rateLimit.ts'], from: 'authHardening ⑤',
    why: '把 clientIp 拼进了限流 key —— 取不到 IP 时会把所有人塞进同一个桶' },
  { id: 'G2-02', what: '「踢掉除当前外全部」只有一份实现', scan: 'src.app+lib.ts', strip: 'blockNoUrl',
    pattern: /session\.deleteMany\(\s*\{\s*where:\s*\{[^}]*id:\s*\{\s*not:/, mode: 'only', allowed: ['src/lib/session.ts'],
    known: ['src/lib/session.ts', 'src/app/api/account/sessions/revoke/route.ts'], from: 'authHardening ⑪(T08 · S-05)',
    why: '又内联写了一遍「除当前外全部」—— 漏掉 `id: { not: … }` 的那一处会把玩家自己登出' },
  { id: 'G2-03', what: '`bet.settled` 的 emit 源恰好是自研引擎与六合彩', scan: 'src.ts+tsx', strip: 'blockNoUrl',
    // 勘误(2026-09-18,战役「六合彩结算吞吐」T04):原判据只认 `AnalyticsEvents.betSettled(` 一种写法;六合彩结算批改走
    // 批量出口 `betSettledMany(`(同一个载荷构造、同一个校验与扇出)之后,只认单条写法会把「六合彩仍在发」误判成「少了」,
    // 反过来别处新接批量出口也看不见。发 bet.settled 的地方仍恰好是这两处 —— 两种写法都算 emit 源。
    pattern: /AnalyticsEvents\.betSettled\(|\bbetSettledMany\(/, mode: 'exactly', allowed: ['src/games/engine.ts', 'src/lib/lottery.ts'],
    exclude: ['src/lib/analyticsEvents.ts'],
    known: ['src/games/engine.ts', 'src/app/admin/promo-rules/PromoRulesClient.tsx'], from: 'betTriggerScope(T02)',
    why: '发 bet.settled 的地方变了 —— 投注类活动的覆盖面跟着变了,后台那句「只对自研游戏与六合彩生效」要重写' },
  { id: 'G2-04', what: '全仓不许再有第二处内联解析转发头', scan: 'src.ts+tsx', strip: 'lineStartOnly',
    pattern: /get\(\s*['"]x-forwarded-for['"]\s*\)|get\(\s*['"]fly-client-ip['"]\s*\)|get\(\s*['"]x-real-ip['"]\s*\)/i,
    mode: 'only', allowed: ['src/lib/clientIp.ts', 'src/lib/clientIpSpec.ts'],
    known: [EH_ROUTE], from: 'clientIpSpec「接线:全仓不许再有第二处内联解析转发头」',
    why: '自己解析转发头 —— 取哪一跳按部署形态定,各写一份必然在换拓扑时漂' },
  { id: 'G2-05', what: 'ELITEHUBZ_DEMO 在 src/ 里只有判定模块在读', scan: 'src.ts+tsx', strip: 'blockDropSlashLinesAndTrailing',
    pattern: /process\.env\.ELITEHUBZ_DEMO\b|env\.ELITEHUBZ_DEMO\b|env\[['"]ELITEHUBZ_DEMO['"]\]/,
    mode: 'exactly', allowed: ['src/lib/ehDemoSpec.ts'],
    known: [EH_CLIENT, 'src/lib/ehDemoSpec.ts'], from: 'ehDemoChannel ①',
    why: 'ELITEHUBZ_DEMO 的读方必须只剩判定模块(部署清单里那条是登记,不是读)' },
  { id: 'G2-06', what: '`ehApiKeySecondary` 只许出现在定义处与入站验签处', scan: 'src.ts+tsx', strip: 'blockDropSlashLines',
    pattern: /ehApiKeySecondary/, mode: 'exactly', allowed: [EH_ROUTE, EH_CLIENT],
    known: [EH_ROUTE, EH_CLIENT], from: 'ehRefreshTokenClockKeys「出站只用主密钥」',
    why: '副密钥出现在了不该出现的地方 —— 出站只许用主密钥,两把都用的表现是间歇性 907' },
  { id: 'G2-07', what: '后台页不许再自己写状态色表', scan: 'admin.tsx', strip: 'none',
    pattern: /const (STATUS|RECON): Record<string, \{ label: string; color: string \}>/, mode: 'only', allowed: [],
    known: ['src/app/admin/deposits/DepositsClient.tsx'], from: 'fundsHardening「第三张色表已删」',
    why: '又自己写了状态色表 —— 同状态全后台同色同文案,只走 STATUS_TAGS' },
  { id: 'G2-08', what: '出款四处一律读单据上钉住的币,不读当前配置', scan: 'src.ts+tsx', strip: 'blockNoUrl',
    pattern: /payoutToken\??\.(contract|decimals)/, mode: 'exactly', allowed: ['src/app/api/wallet/withdraw/route.ts'],
    known: ['src/app/api/wallet/withdraw/route.ts', 'src/app/admin/withdrawals/WithdrawalsManager.tsx'], from: 'fundsHardening「出款四处」(T08)',
    why: '读当前配置里出款代币合约/小数位的文件变了 —— 出款路径必须读单据上钉住的值' },
  { id: 'G2-09', what: '判定层 `evaluateFundsHold` 只有 `fundsHold.ts` 一个调用方', scan: 'src+scripts', strip: 'fundsHold',
    pattern: /\bevaluateFundsHold\s*\(/, mode: 'exactly', allowed: ['src/lib/fundsHold.ts'], exclude: ['src/lib/fundsHoldSpec.ts'],
    known: ['src/lib/fundsHold.ts', 'src/lib/fundsHoldSpec.ts'], from: 'fundsHold ⑦',
    why: '判定被调用了不止一处 —— 「各判一遍」的失败形态是后台按新口径显示、提现按旧口径拒绝' },
  { id: 'G2-10', what: '旧的按层枚举已删且不许被接回去', scan: 'src.ts+tsx', strip: 'blockDropSlashStarLines',
    pattern: /\b(rebateRowKeys|REBATE_LAYERS|planeKeysOfRow|RebateRowKey|gamesWithOwnRebate|gameOwnRebate)\b/, mode: 'only', allowed: [],
    known: ['src/lib/gamePlane.ts', 'src/app/admin/venues/VenuesClient.tsx'], from: 'gameVendorLevel ⑩(T08 · S-09)',
    why: '又接回了旧的按层枚举 —— 返水的行只能来自场馆表(PRD §3.6)' },
  { id: 'G2-11', what: '资金保护态的读方一个没多、一个没少', scan: 'src.ts+tsx', strip: 'blockDropSlashLines',
    pattern: /\bfundsHoldOf\s*\(/, mode: 'exactly',
    // 2026-09-19 PO 定(选项 A):本站自研游戏与六合彩下注也拦,读方加 engine / lottery 两处。
    // 2026-09-19 营销小游戏引擎同一道闸(与 playGame 对齐,test/minigames.test.ts 闸对齐守卫钉着)。
    allowed: ['src/games/engine.ts', 'src/games/minigames/engine.ts', 'src/integrations/cryptogame/wallet.ts', 'src/integrations/elitehubz/wallet.ts', 'src/lib/lottery.ts', 'src/lib/withdrawals.ts'],
    exclude: ['src/lib/fundsHold.ts'],
    known: ['src/lib/fundsHold.ts', 'src/lib/withdrawals.ts'], from: 'negativeBalanceHold ⑥',
    why: '拒绝面变了 —— 多一个读方就是多一套「禁下注/禁提现」判定;少一个则是玩家那条路悄悄放开了' },
  { id: 'G2-12', what: '往 ProviderBetOrder 写数据的恰好是两个拉单文件', scan: 'src.ts+tsx', strip: 'none',
    pattern: /providerBetOrder\.(create|createMany|upsert)\(/, mode: 'exactly',
    allowed: ['src/lib/cryptogameOrders.ts', 'src/lib/elitehubzOrders.ts'],
    known: ['src/lib/cryptogameOrders.ts', 'src/app/admin/users/Profile360Drawer.tsx'], from: 'providerBetOrder「覆盖面不对称」(T08)',
    why: '往 ProviderBetOrder 写数据的文件变了 —— 同步 ORDER_COVERAGE_NOTE、Profile360Drawer 的空态文案' },
  { id: 'G2-13', what: '`.providerIntegration.` 只出现在唯一读写模块', scan: 'src.ts+tsx', strip: 'blockDropSlashLinesAndTrailing',
    pattern: /\.providerIntegration\./, mode: 'only', allowed: ['src/lib/providerIntegration.ts'],
    known: ['src/lib/providerIntegration.ts'], from: 'providerIntegration「结构」',
    why: '绕过唯一写入口直接碰表' },
  { id: 'G2-14', what: '决定钱数的纯函数不许在别处再写一份', scan: 'src.ts', strip: 'blockDropSlashLines',
    pattern: /export function (computeWithdrawalFee|payoutBaseUnits|usdCentsFromBaseUnits)\b/, mode: 'only', allowed: ['src/lib/fundsMath.ts'],
    known: ['src/lib/fundsMath.ts', 'src/lib/withdrawals.ts'], from: 'regressionCoverage「决定钱数的纯函数」(T08 · S-14)',
    why: '又各写了一份金额换算 —— 两份必然漂,而漂的是钱数' },
  { id: 'G2-15', what: '分配层不许 roundNo.create(只许 createMany + skipDuplicates)', scan: 'src.ts', strip: 'blockDropSlashLines',
    pattern: /roundNo\.create\(/, mode: 'only', allowed: [],
    known: ['src/lib/roundNo.ts'], from: 'roundNoWiring「分配层不许 create」',
    why: '用了 roundNo.create( —— 事务里撞唯一约束会把整个下注事务标成 ABORT(ADR-21 约束 1)' },
  { id: 'G2-16', what: '测试用的注入口生产代码一处都不许调', scan: 'src.ts', strip: 'blockDropSlashLines',
    pattern: /_setRoundNoDepsForTest/, mode: 'only', allowed: ['src/lib/roundNo.ts'],
    known: ['src/lib/roundNo.ts'], from: 'roundNoWiring「测试用的注入口」(T08 · S-18)',
    why: '生产代码调了只给测试用的注入口' },
  { id: 'G2-17', what: '取不到租户时区时的兜底只许有一个值', scan: 'src.ts+tsx', strip: 'lineStartOnly',
    pattern: /(?:tenantTzOffsetMin\([^)]*\)|tzOffsetFromConfig\([^)]*\))\s*(?::|\?\?)\s*(-?\d+)/, mode: 'only', allowed: ['src/lib/tenant.ts'],
    known: ['src/lib/promoExecutor.ts', 'src/lib/tenant.ts'], from: 'serverClockDay「兜底只许有一个值」',
    why: '兜底写了裸数字,应为 DEFAULT_TZ_OFFSET_MIN —— 两个默认值 = 同一租户两把尺子' },
  { id: 'G2-18', what: '除建租户外,全仓不许有第二处写 config.timezone', scan: 'src+scripts', strip: 'lineStartOnly',
    pattern: /(?:cfg|config)\.timezone\s*=(?!=)|delete\s+(?:cfg|config)\.timezone/, mode: 'only', allowed: ['src/app/api/admin/tenants/route.ts'],
    known: ['src/lib/tenantTimezone.ts'], from: 'serverClockDay「不许有第二处写 config.timezone」',
    why: '在写 config.timezone,而时区只能在建租户时写一次' },
  { id: 'G2-19', what: '直接打 TronGrid 的文件清单钉死', scan: 'src.ts', strip: 'blockAndAnySlash',
    pattern: /TRONGRID_API_KEY|TRONGRID_URL|triggerconstantcontract/i, mode: 'exactly',
    // 2026-09-11 payout-disputed:出款确认读链从 payoutWatcher 抽进 payoutChainCheck(监听与「核实已打款 / 标记已付」共用),
    // 同一批请求换了个文件,频率没变(监听 15 秒一轮 + 运营手点)—— 与原来 payoutWatcher 同一理由不过 tronThrottle。
    // 2026-09-26 T7a(战役「对账优化」):链上独立取数·TRON 同源新增了一处直打 TronGrid 的文件 ——
    // `chainEvidence.ts` **确实过 tronThrottle**(逐代币翻页调用前、取链头前各调一次),
    // 与 chainWatcher 共用同一进程内节流闸(同一账号同一限额,独立代码路径但共享闸门,
    // 否则两边各按自己的节奏发请求照样叠加撞 429)。列进允许清单是因为它是"新增的直打文件"
    // 本身,不是因为它绕开了节流。
    // 2026-09-27 T8a 第②段(战役「对账优化」):D01 判定层的点查兜底(`cryptoRecon.ts` 的
    // `defaultPointQuery`)同样打 `gettransactioninfobyid`——低频(每单一次,不是批量翻页),
    // 但打的是同一个 TronGrid 账号同一限额,**同样过 `tronThrottle`**,与 chainEvidence.ts 同一理由。
    // 2026-09-28 T8d(战役「对账优化」):D04 地址余额筛查的冻结查询(`cryptoBalanceScreen.ts` 的 `tronConstantBool`,
    // `triggerconstantcontract` 调 `isBlackListed`)——每天一轮、每轮有读预算,**同样过 `tronThrottle`**;
    // 余额读复用 `solvency.defaultBalanceFetcher`(本来就在清单里、本来就过闸)。
    allowed: ['src/integrations/chainWatcher.ts', 'src/lib/deploymentConfig.ts',
      'src/lib/depositRescan.ts', 'src/lib/networkSpec.ts', 'src/lib/networks.ts', 'src/lib/payoutChainCheck.ts', 'src/lib/payoutProbe.ts', 'src/lib/solvency.ts',
      'src/lib/chainEvidence.ts', 'src/lib/cryptoRecon.ts', 'src/lib/cryptoBalanceScreen.ts'],
    exclude: ['src/lib/tronRate.ts'],
    known: ['src/lib/tronRate.ts'], from: 'tronRate(T02)',
    why: '打 TronGrid 的文件变了 —— 新增的那个要么过 tronThrottle,要么显式说明为什么不过(当初 429 就是悄悄多一处来的)' },
  { id: 'G2-20', what: '存量 config.gamePlane 零写入方', scan: 'src.ts+tsx', strip: 'blockDropSlashLines',
    pattern: /(cfg|config)\.gamePlane\s*=|gamePlane:\s*(gp|\{)/, mode: 'only', allowed: [],
    known: ['src/app/api/admin/tenant/route.ts', 'src/app/admin/venues/VenuesClient.tsx'], from: 'venuePage ②(T08 · S-20)',
    why: '又开始写 config.gamePlane 了 —— 它是物化对照的取值源,自 T13 起只读' },
  { id: 'G2-21', what: '除解析层外不许再读 xpBps 去算钱', scan: 'src.ts+tsx', strip: 'blockNoUrl',
    pattern: /xpBps/, mode: 'only', allowed: ['src/lib/gamePlane.ts'],
    known: ['src/lib/gamePlane.ts', 'src/app/admin/game-plane/GamePlaneForm.tsx'], from: 'vipXpCoef ④(T08 · S-21)',
    why: 'xpBps 又被别处读起来了 —— 那个旋钮已经删除,再读它就是两套口径在打架' },
  { id: 'G2-22', what: 'v1 五层解析那一支在 src 里零残留', scan: 'src.ts+tsx', strip: 'blockDropSlashStarLines',
    pattern: /\bresolveWagerBpsFromScope\b|\bresolveWagerContrib\b|\bAnyWagerScope\b/, mode: 'only', allowed: [],
    known: ['src/lib/bonus.ts'], from: 'wagerLiveConfig ④',
    probe: { re: /\bwagerContribOf\b/, min: 3,
      why: '滤注释滤过头了 —— 活着的判定函数应有定义处 + 推进侧 + 玩家读侧三处,扫不到说明这一行等于恒绿' },
    why: '老格式兼容还有残留' },
  { id: 'G2-23', what: 'cookie 的 Secure 不许再用旧判据 NODE_ENV', scan: 'src.ts+tsx', strip: 'nonEmptyCodeLines',
    pattern: /secure:\s*process\.env\.NODE_ENV|const secure = process\.env\.NODE_ENV/, mode: 'only', allowed: [],
    known: ['src/lib/session.ts', 'src/middleware.ts'], from: 'walletGuards「每一处种 cookie」③',
    why: '在用被取代的旧判据 NODE_ENV===\'production\' 判 cookie 的 Secure —— 那张 cookie 在明文站会被静默丢弃' },
  { id: 'G2-24', what: '「暂未开放提现」这句话只有一处出处', scan: 'src.ts+tsx', strip: 'blockDropSlashStarLines',
    pattern: /本站暂未开放提现/, mode: 'only', allowed: ['src/lib/withdrawNotice.ts'],
    known: ['src/components/wallet/WithdrawForm.tsx', 'src/app/api/wallet/withdraw/route.ts'], from: 'withdrawEntry(T02)',
    why: '手写了「暂未开放提现」文案 —— 用 WITHDRAW_CLOSED_MSG(同一句话在两处 = 两处会各改各的)' },
  // ── 以下两行是 PRD 定稿后复核「留在原处」时并进来的:它们留下的理由不成立(见战役目录对照表)──
  { id: 'G2-25', what: '来源这一档不许再叫「自研」(整个字面量就是这两个字)', scan: 'src.ts+tsx', strip: 'blockDropSlashStarLines',
    pattern: /(['"`])自研\1|>自研</, mode: 'only', allowed: ['src/lib/venues.ts'],
    known: ['src/lib/venues.ts', 'src/app/admin/venues/VenuesClient.tsx'], from: 'gameVendorLevel ⑧(T08 · S-10)',
    why: '还把来源这一档叫「自研」(2026-09-08 起叫「平台」)—— 6 处各写一遍,漏一处就是两页两个叫法' },
  // 原判据是「同一行里既有 AiSupport 又有 `.open`」;下面这条正则与它等价(两种先后顺序各一支,`[^\n]` 不跨行)。
  { id: 'G2-26', what: '玩家端不许直调 AiSupport.open(客服调起动作只有一份)', scan: 'src.ts+tsx', strip: 'jsxBlockDropSlashLines',
    pattern: /AiSupport[^\n]*\.open\b|\.open\b[^\n]*AiSupport/, mode: 'only',
    allowed: ['src/lib/openSupport.ts', 'src/components/aurora/SupportWidget.tsx'],
    known: ['src/components/aurora/SupportEntry.tsx'], from: 'memberCenter「客服调起动作只有一份」',
    why: '绕开了 openSupport() 直接碰 AiSupport —— 调起动作各写一份,开通判定与参数迟早漂开' },
];

// ── 共享遍历:全仓只列一次、每个文件只读一次 ───────────────────────────────────
const ALL = repoFiles(/./);
const SCAN_FILES: Record<string, string[]> = {};
const SCAN_ERR: Record<string, string | undefined> = {};
for (const [name, s] of Object.entries(SCANS)) {
  const files = ALL.filter((f) => s.re.test(f));
  SCAN_FILES[name] = files;
  // 两种塌法**都要说出来**:只报数量的话,「塌了一侧」时读的人不知道是哪一侧(证伪实测:
  // 去掉 `.ts` 分支后数量先不够,原写法只报了数量,缺的已知实例一个都没点名)。
  const lost = s.known.filter((k) => !files.includes(k));
  const why = [
    files.length < s.min ? `只扫到 ${files.length} 个文件(下限 ${s.min})` : '',
    lost.length ? `缺已知实例 ${lost.join(', ')}(正则的某个分支没了,或文件改名)` : '',
  ].filter(Boolean);
  SCAN_ERR[name] = why.length ? `扫描面「${name}」塌了:${why.join(';')} —— 依赖它的行全在空转` : undefined;
}
const RAW = new Map<string, string>();
const STRIPPED = new Map<string, string>();
function codeOf(f: string, strip: string): string {
  const key = `${strip}\0${f}`;
  let v = STRIPPED.get(key);
  if (v === undefined) {
    let raw = RAW.get(f);
    if (raw === undefined) { raw = readFileSync(join(ROOT, f), 'utf8'); RAW.set(f, raw); }
    v = STRIPPERS[strip](raw);
    STRIPPED.set(key, v);
  }
  return v;
}

// ── 前置 ─────────────────────────────────────────────────────────────────────
test('前置 · 登记表没塌:不少于 26 行、编号不重复、扫描面与去注释方式都登记过、每行有已知实例', () => {
  assert.ok(SITES.length >= 26, `SITES 只有 ${SITES.length} 行(并表时是 26)—— 表被清了或被截断,守卫在空转`);
  assert.equal(new Set(SITES.map((s) => s.id)).size, SITES.length, '编号重复 —— 报错会点错行');
  for (const s of SITES) {
    assert.ok(SCANS[s.scan], `${s.id} 指向未登记的扫描面「${s.scan}」`);
    assert.ok(STRIPPERS[s.strip], `${s.id} 指向未登记的去注释方式「${s.strip}」`);
    assert.ok(s.known.length >= 1, `${s.id} 没有已知实例 —— 指错扫描面时这一行不会红`);
    assert.ok(!s.pattern.global && !s.pattern.sticky, `${s.id} 的正则带 g/y 标志 —— .test() 会带状态,逐文件判定会随机漏`);
    if (s.mode === 'exactly') assert.ok(s.allowed.length >= 1, `${s.id} 是精确模式却没有名单`);
  }
});

for (const name of Object.keys(SCANS)) {
  test(`前置 · 扫描面「${name}」没塌`, () => {
    assert.ok(!SCAN_ERR[name], SCAN_ERR[name]);
  });
}

// ── 每行一条 ─────────────────────────────────────────────────────────────────
for (const s of SITES) {
  const skip = SCAN_ERR[s.scan] ? `扫描面「${s.scan}」塌了 —— 根因见「前置 · 扫描面「${s.scan}」没塌」那一条` : false;
  test(`${s.id} · ${s.what} · 来自 ${s.from}`, { skip }, () => {
    const files = SCAN_FILES[s.scan];
    const inScan = new Set(files);
    // 已知实例、名单、排除项都必须落在这一行的扫描面里:不在 = 这一行指错了扫描面、文件改名了,或豁免已经是死的
    for (const k of [...s.known, ...s.allowed, ...(s.exclude ?? [])]) {
      assert.ok(inScan.has(k), `${s.id}(来自 ${s.from}):${k} 不在扫描面「${s.scan}」里 —— 这一行指错了扫描面、文件改名了,或这条豁免已经是死的`);
    }
    if (s.probe) {
      const alive = files.filter((f) => s.probe!.re.test(codeOf(f, s.strip))).length;
      assert.ok(alive >= s.probe.min, `${s.id}:正向对照只扫到 ${alive} 处(下限 ${s.probe.min})—— ${s.probe.why}`);
    }
    const skipSet = new Set([...(s.exclude ?? []), ...(s.mode === 'only' ? s.allowed : [])]);
    const hits = files.filter((f) => !skipSet.has(f) && s.pattern.test(codeOf(f, s.strip))).sort();
    if (s.mode === 'only') {
      assert.deepEqual(hits, [], `${s.id}(来自 ${s.from}):这些文件 ${hits.join(', ')} —— ${s.why}`);
    } else {
      const want = [...s.allowed].sort();
      const extra = hits.filter((f) => !want.includes(f));
      const missing = want.filter((f) => !hits.includes(f));
      assert.deepEqual(hits, want, `${s.id}(来自 ${s.from}):多了 [${extra.join(', ')}] · 少了 [${missing.join(', ')}] —— ${s.why}`);
    }
  });
}
