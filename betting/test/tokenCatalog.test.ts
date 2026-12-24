import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';

// 平台代币目录(2026-09-02,乙 + 丙)。
//
// 能自助加币 = ① 有地方填 ② 填完当场去链上核。**没有 ② 的 ① 是个假配置面** ——
// 合约地址填错一位:充值侧那个币永远收不到(扫链查一个不存在的合约,钱落在我方地址上
// 而系统连日志都不会去拉),出款侧会把别的资产发出去。两种后果都不报错。

const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\/[^\n]*/g, '');
const API = strip(readFileSync('src/app/api/platform/tokens/route.ts', 'utf8'));
const REG = strip(readFileSync('src/lib/tokenRegistry.ts', 'utf8'));
const SPEC = strip(readFileSync('src/lib/tokenRegistrySpec.ts', 'utf8'));
const NET = strip(readFileSync('src/lib/networks.ts', 'utf8'));
const WATCH = strip(readFileSync('src/integrations/chainWatcher.ts', 'utf8'));
const CUSTODY = strip(readFileSync('src/lib/custody.ts', 'utf8'));

test('没核过的行不进运行时快照 —— 但「停用」那种例外', () => {
  // 核验保护的是「放进来」,不是「关掉」:关掉一个币不会让任何没核过的合约进入资金路径。
  // 而如果关停也要先过链上核验,第三方节点挂着的时候**就关不掉** —— 那正是最需要能关掉的时刻。
  assert.match(REG, /where: \{ OR: \[\{ NOT: \{ verifiedAt: null \} \}, \{ depositEnabled: false \}, \{ isPayout: true \}\] \}/,
    '快照的取行条件变了 —— 三类必须都在:已核过的、停用的、指定出款代币的');
});

test('库里读不到时退回代码里的出厂默认,而不是"没有币"', () => {
  // 空 =「这条链一个币都没配」,和「这条链没开」长得一模一样 —— F1 那个静默形态。
  assert.match(SPEC, /if \(rows\.length === 0\) return factory;/, '读不到时没有退回出厂默认');
  // 接线:networkConfig 真的把出厂默认喂进去了(纯函数测试不覆盖接线)
  assert.match(REG, /mergeTokenRows\(factory, snapshot\?\.get\(network\) \?\? \[\]\)/, '快照没接到判定层');
});

test('库里的行是**合进**出厂默认的,不是替换掉', () => {
  // 替换的后果:运维给以太坊加第 4 个币,USDT/USDC/DAI 当场从生效列表里消失,
  // 扫链随之停扫 —— **一次「加个币」就触发 F1 那个静默形态**。
  assert.match(SPEC, /export function mergeTokenRows\(factory: TokenConfig\[\], rows: readonly RegRow\[\]\)/,
    '不再是合并语义');
  assert.match(NET, /const tokens = mergeTokens\(network, base\.tokens\);/, 'networkConfig 没走合并');
  // 出厂默认里的币,库里没提到它就必须原样留着
  assert.match(SPEC, /factory\.forEach\(\(t, i\) => \{/, '没有以出厂默认为基底遍历');
});

test('出款代币由 isPayout 显式承载,并翻译回数组第一位', () => {
  // 全仓口径是「tokens[0] 就是 payoutToken」,而**表是没有顺序的**。
  // 这条语义在从代码搬进表时最容易丢 —— 丢了就等于丢掉「提现只走 USDT」。
  assert.match(SPEC, /const payout = out\.findIndex\(\(x\) => x\.payout\);/, '合并时没有处理 isPayout');
  assert.match(NET, /payoutToken: tokens\[0\] \?\? null/, '出款代币没有跟着合并后的第一位走');
  assert.match(API, /updateMany\(\{ where: \{ network, isPayout: true \}, data: \{ isPayout: false \} \}\)/,
    '设为出款代币时没有把同链上原来那个取消 —— 一条链会出现两个出款代币');
});

// ── 丙:租户勾选只减展示,不减扫链 ────────────────────────────────
test('扫链用的是平台目录,不看租户勾选', () => {
  // 反过来做的后果:租户取消勾选 USDC,玩家仍可能转 USDC 过来(地址是同一个,
  // 链上没人拦得住),而我们不扫 = 钱到了我方地址却零记录(F1 那个形态)。
  assert.ok(!/tenantVisibleTokens/.test(WATCH),
    '扫链看了租户勾选 —— 没勾的币转过来就会静默消失');
  assert.match(WATCH, /cfg\.tokens/, '扫链没有按平台目录的全部币扫');
});

test('租户勾空了退回全部,不是"一个都不收"', () => {
  assert.match(CUSTODY, /return kept\.length > 0 \? kept : all;/,
    '勾选被过滤空之后返回了空列表 —— 那和「没开这条链」长得一模一样');
  assert.match(CUSTODY, /if \(!picked \|\| picked\.length === 0\) return all;/, '没勾选时没有退回全部');
});

test('界面必须说清「取消勾选不等于收不到」', () => {
  const form = readFileSync('src/app/admin/config/CustodyForm.tsx', 'utf8');
  assert.match(form, /取消勾选币种不会让那个币「收不到」/, '托管页没说清这个开关的边界');
  assert.match(form, /不减少「我们认什么」/, '没说清「只减推荐、不减认账」');
});

// ── 界面合并:先勾链、再勾这条链下的币(2026-09-02 用户要求)────────────────
test('链与币种在同一块里,币种缩进在链下面,且只在链启用时出现', () => {
  const form = readFileSync('src/app/admin/config/CustodyForm.tsx', 'utf8');
  assert.match(form, /<Title level=\{5\}>启用充值网络与展示币种<\/Title>/, '两块没有合并');
  // 只有一个标题:旧的两个标题都不该再出现,否则就是"合并了但旧的还在"
  assert.ok(!/<Title level=\{5\}>启用充值网络<\/Title>/.test(form), '旧的「启用充值网络」标题还在');
  assert.ok(!/<Title level=\{5\}>充值页展示哪些币种<\/Title>/.test(form), '旧的「展示哪些币种」标题还在');
  assert.match(form, /\{on && \(/, '币种没有按「链已启用」来显示 —— 链都没开,谈不上展示哪几个币');
  assert.match(form, /marginLeft: 24/, '币种没有缩进在链下面');
});

test('单币种的链仍然要列出来并说明,不能静默省略', () => {
  // 2026-09-02 用户实拍:「启用充值网络」勾着 Arbitrum One,而下面那一节找不到它
  //(它只剩 USDC 一个币,被 `tokens.length > 1` 过滤掉了)。
  // 本意是「只有一个币没什么可选」——判断没错,错的是**让它静默消失**:
  // 缺席与故障长得一模一样。界面合并之后这条守卫的锚点跟着搬,意图不变。
  const form = readFileSync('src/app/admin/config/CustodyForm.tsx', 'utf8');
  assert.match(form, /只有 \{c\.tokens\[0\] \?\? '—'\} 一种币,没得选/, '单币种的链又被省略了');
});

test('一个保存按钮,后端一次原子写', () => {
  // 分两个按钮最容易「改了三条链只存了一条」;分两次写会出现「链开了但币种没存上」,
  // 而且两次各抢一次行锁,后一次会覆盖前一次读到的快照(盘点 #2 那个形态)。
  const form = readFileSync('src/app/admin/config/CustodyForm.tsx', 'utf8');
  assert.match(form, /action: 'setDepositChains'/, '前端没走合并动作');
  assert.ok(!/action: 'setEnabled'/.test(form), '还在用旧的 setEnabled');
  assert.ok(!/action: 'setVisibleTokens'/.test(form), '还在用旧的 setVisibleTokens');

  const lib = strip(readFileSync('src/lib/custody.ts', 'utf8'));
  const fn = lib.slice(lib.indexOf('export async function setDepositChains'));
  assert.ok(fn.length > 200, '前置断言:没截到 setDepositChains');
  // 一次 patchCustody 里同时写 enabled 与 tokens —— 两次 patch 就不是原子的了
  const body = fn.slice(0, fn.indexOf('\n}'));
  assert.equal((body.match(/patchCustody\(/g) ?? []).length, 1, 'setDepositChains 里不止一次 patch,不是原子写');
  assert.match(body, /c\.enabled = clean;/, '没写 enabled');
  assert.match(body, /c\.tokens = next;/, '没写 tokens');
});

test('未启用的链上的币种偏好要清掉', () => {
  // 留着它只会在下次开这条链时冒出一份谁也不记得设过的旧偏好。
  const lib = strip(readFileSync('src/lib/custody.ts', 'utf8'));
  const fn = lib.slice(lib.indexOf('export async function setDepositChains'));
  assert.match(fn, /for \(const n of clean\)/, '没有只保留已启用链的币种偏好');
});

// ── 合并的**行为**测试(不是 grep):判定在无 IO 的 spec 层,可以直接喂数据 ──────
import { mergeTokenRows, type RegRow } from '../src/lib/tokenRegistrySpec';
import type { TokenConfig } from '../src/lib/networks';

const FACTORY: TokenConfig[] = [
  { symbol: 'USDT', standard: 'ERC20', contract: '0xUSDT', decimals: 6, depositEnabled: true },
  { symbol: 'USDC', standard: 'ERC20', contract: '0xUSDC', decimals: 6, depositEnabled: true },
  { symbol: 'DAI', standard: 'ERC20', contract: '0xDAI', decimals: 18, depositEnabled: true },
];
const row = (o: Partial<RegRow> & { symbol: string }): RegRow => ({
  contract: '0xNEW', decimals: 6, sortOrder: 100, isPayout: false, depositEnabled: true, ...o,
});

test('库里没有行 → 原样返回出厂默认', () => {
  assert.deepEqual(mergeTokenRows(FACTORY, []), FACTORY);
});

test('加一个币不会挤掉出厂默认的那几个', () => {
  // 这条是本次改造最要紧的一条:替换语义下,加第 4 个币会让前三个当场消失、
  // 扫链停扫 —— 一次「加个币」就触发 F1。
  const out = mergeTokenRows(FACTORY, [row({ symbol: 'PYUSD', contract: '0xPY' })]);
  assert.deepEqual(out.map((t) => t.symbol), ['USDT', 'USDC', 'DAI', 'PYUSD']);
});

test('同名的库行覆盖合约与小数位,位置不变', () => {
  const out = mergeTokenRows(FACTORY, [row({ symbol: 'USDC', contract: '0xFIXED', decimals: 8, sortOrder: 1 })]);
  const usdc = out.find((t) => t.symbol === 'USDC')!;
  assert.equal(usdc.contract, '0xFIXED');
  assert.equal(usdc.decimals, 8);
  assert.equal(out.length, 3, '覆盖不该增删条目');
});

test('停用一个币,它**仍然留在列表里**,只是标成不可充值', () => {
  // ⚠️ 这条是这一层最容易被改坏的:停用的语义是「玩家选不到」,**不是「我们不认」**。
  // 从列表里删掉 = 扫链不再扫它 = 老玩家转过来的钱静默消失(F1 那个形态)。
  // 充值地址是永久且公开的,停用之后照样会有人转。
  const off = mergeTokenRows(FACTORY, [row({ symbol: 'DAI', depositEnabled: false })]);
  assert.deepEqual(off.map((t) => t.symbol), ['USDT', 'USDC', 'DAI'], '停用把币从列表里删掉了 —— 那会让扫链停扫');
  assert.equal(off.find((t) => t.symbol === 'DAI')?.depositEnabled, false, 'DAI 没被标成不可充值');
  assert.equal(off.find((t) => t.symbol === 'USDT')?.depositEnabled, true, '别的币被连累了');
  // 而"库里没有这一行"= 回到出厂默认,一律可充值
  assert.ok(mergeTokenRows(FACTORY, []).every((t) => t.depositEnabled), '出厂默认应当一律可充值');
});

test('isPayout 决定谁是第一个 —— 表没有顺序,这条语义只能在这里翻译', () => {
  const out = mergeTokenRows(FACTORY, [row({ symbol: 'DAI', isPayout: true, contract: '0xDAI', decimals: 18 })]);
  assert.equal(out[0].symbol, 'DAI', '标了 isPayout 的没有排到第一位 —— 提现会走错币');
  // 没有任何行标 isPayout 时,保持出厂默认的第一个
  assert.equal(mergeTokenRows(FACTORY, [row({ symbol: 'USDC', sortOrder: 5 })])[0].symbol, 'USDT');
});

test('库里独有且停用的币也进列表 —— 同样是「不推荐但仍认账」', () => {
  // 它可能是「以前收过、现在不推荐了」的币:地址上还可能有人转过来,得继续认。
  const out = mergeTokenRows(FACTORY, [row({ symbol: 'PYUSD', depositEnabled: false })]);
  assert.deepEqual(out.map((t) => t.symbol), ['USDT', 'USDC', 'DAI', 'PYUSD']);
  assert.equal(out.find((t) => t.symbol === 'PYUSD')?.depositEnabled, false);
});

test('把「不推荐」变成「玩家看不到」的是展示层,不是这一层', () => {
  // 分层承重:判定层只标记,过滤在 `tenantVisibleTokens`。
  // 合在一起写的话,「不再展示」和「不再入账」就绑死了 —— 而它们必须分开。
  const custody = strip(readFileSync('src/lib/custody.ts', 'utf8'));
  assert.match(custody, /\.filter\(\(t\) => t\.depositEnabled\)/,
    '展示层没有按 depositEnabled 过滤 —— 停用的币还会出现在充值页上');
  const watcher = strip(readFileSync('src/integrations/chainWatcher.ts', 'utf8'));
  assert.ok(!/depositEnabled/.test(watcher),
    '扫链看了 depositEnabled —— 停用之后转过来的钱会静默消失(F1)');
});

// ── 目录页:一链一币一行 + 合约地址(2026-09-02 用户要求)────────────────
test('目录页按币逐行展示,且每行都有合约地址', () => {
  const page = strip(readFileSync('src/app/platform/tokens/TokenCatalogClient.tsx', 'utf8'));
  // 按链聚合成一个词看着紧凑,但**合约地址是这张表最该盯的东西**,挤在一格里没法逐个核。
  assert.match(page, /const tokenRows: TokenRow\[\] = nets\.flatMap\(\(n\) => n\.effective\.map\(/,
    '不再按币展开成行');
  // **只截逐币那张表**:下面「目录里的行」那张也有同名列,不收敛的话守卫会匹配到它
  //(证伪时抓到的 —— 把逐币表的合约列删掉,守卫照样绿)。
  const seg = page.slice(page.indexOf('const tokenCols'), page.indexOf('const cols'));
  assert.ok(seg.length > 300, `前置断言:截出 ${seg.length} 字符,范围不对`);
  assert.match(seg, /title: '合约地址'/, '逐币表里没有合约地址这一列');
  assert.match(seg, /copyable=\{\{ text: r\.contract \}\}/, '合约地址不可复制 —— 运维要拿它去链上核');
});

test('Tron 收 USDT 与 USDD,提现仍走 USDT(2026-09-02 用户拍板)', async () => {
  const { networkConfig } = await import('../src/lib/networks');
  const tron = networkConfig('TRON' as never);
  // 顺序承重:第一个 = 提现用的币。USDD 排在后面,提现不会变成 USDD。
  assert.deepEqual(tron.tokens.map((t) => t.symbol), ['USDT', 'USDD'],
    'Tron 的币种范围变了 —— 用户拍板的是 USDT + USDD,不收 USDC');
  assert.equal(tron.payoutToken?.symbol, 'USDT', 'Tron 的提现代币不再是 USDT');
  // USDD 是 18 位(链上读回来的),而 TRC20 上绝大多数是 6 位 —— 这一位单独钉一次
  assert.equal(tron.tokens.find((t) => t.symbol === 'USDD')?.decimals, 18,
    'USDD 的小数位不是 18 —— 取错金额差一万亿倍');
});

// ── 界面口径:登记的币都能充值,「提现」是其中一个的额外能力 ────────────────
test('不许再用「出款」这个只标一个币的写法 —— 它读起来像「这个币只用于出款」', () => {
  // 原来币种旁边挂一个金色「出款」标,反而让人以为**另外那些不能充值**。
  const page = readFileSync('src/app/platform/tokens/TokenCatalogClient.tsx', 'utf8');
  const seg = page.slice(page.indexOf('const tokenCols'), page.indexOf('const cols'));
  assert.ok(seg.length > 300, `前置断言:截出 ${seg.length} 字符,范围不对`);
  assert.ok(!/<Tag color="gold">出款<\/Tag>/.test(seg), '又挂回了单独的「出款」标');
  assert.match(seg, /title: '充值'/, '没有「充值」这一列');
  assert.match(seg, /title: '提现'/, '没有「提现」这一列');
});

test('「提现」是每链单选,不是开关', () => {
  // 2026-09-02:原来这一列是「支持 / —」两个标签,现在改成单选 ——
  // **每条链只有一个提现代币**,做成开关就会出现「两个都开」「一个都不开」
  // 这两种系统撑不住的状态。单选天然表达互斥,也天然分得出「是/不是」。
  const page = readFileSync('src/app/platform/tokens/TokenCatalogClient.tsx', 'utf8');
  assert.match(page, /<Radio\s+checked=\{r\.isPayout\}/, '提现列不是单选');
  const api = strip(readFileSync('src/app/api/platform/tokens/route.ts', 'utf8'));
  // 2026-09-02 第二轮 #5:清旧 + 设新包进了一个事务(真正的唯一性由库上的
  // 部分唯一索引 `ChainToken_one_payout_per_network` 保证,见 fundsHardening 那条)。
  assert.match(api, /await tx\.chainToken\.updateMany\(\{ where: \{ network, isPayout: true \}, data: \{ isPayout: false \} \}\);/,
    '换提现代币时没有把同链上原来那个取消 —— 一条链会出现两个提现代币');
  assert.match(api, /isPayout: z\.literal\(true\)\.optional\(\)/,
    'isPayout 接受 false —— 「一条链没有提现代币」是系统撑不住的状态');
});

test('卡片说明必须先讲清两件事:充值可开关、以及关掉的边界', () => {
  // 2026-09-02:原来那句「表里的币全都能充值」在加了开关之后**不再成立**,
  // 所以这条守卫的断言跟着换 —— 守卫钉的是「说清楚了没有」,不是某一句话。
  const page = readFileSync('src/app/platform/tokens/TokenCatalogClient.tsx', 'utf8');
  assert.match(page, /<b>「充值」是开关<\/b>/, '没说清这一列是可开关的');
  assert.match(page, /关掉 = 玩家在充值页选不到它/, '没说清关掉到底关了什么');
  // 「真要不认一个币只能改代码」也要说 —— 否则运维会以为关掉就等于下架了
  assert.match(page, /真要让系统多认或不认一个币只能改代码/,
    '没说清「关掉」与「真正下架」的区别');
});

test('Arbitrum One 只收 USDC(2026-09-02 用户拍板)', async () => {
  const { networkConfig } = await import('../src/lib/networks');
  const arb = networkConfig('ARBITRUM' as never);
  assert.deepEqual(arb.tokens.map((t) => t.symbol), ['USDC'], 'Arbitrum One 上又出现了 USDC 以外的币');
  // 连带后果钉住:这条链的提现走 USDC,不是 USDT。
  // 「提现只 USDT」那条口径在这条链上**不成立** —— 写在这里,免得下一个人按老口径去改。
  assert.equal(arb.payoutToken?.symbol, 'USDC');
});

test('USDD 用的是在用的那个合约,不是废弃的旧版', async () => {
  const { networkConfig } = await import('../src/lib/networks');
  const usdd = networkConfig('TRON' as never).tokens.find((t) => t.symbol === 'USDD');
  assert.ok(usdd, 'Tron 上没有 USDD 了');
  assert.equal(usdd.contract, 'TXDk8mbtRbXeYuMNS83CfKPaYYT8XWv9Hz',
    'USDD 合约不是在用的那个 —— 旧版 TPYmHEhy… 流通量只有 711 万,配它等于玩家转过来我们不扫');
  assert.equal(usdd.decimals, 18);
});

// ── 关闭某个币种的充值(2026-09-02 用户要求)────────────────────────────
test('关停走专用接口,**不经过链上核验**', () => {
  // 核验保护的是「放进来」,不是「关掉」。关停也要先过核验的话,
  // 第三方节点挂着时就关不掉 —— 那正是最需要能关掉的时刻。
  const api = strip(readFileSync('src/app/api/platform/tokens/route.ts', 'utf8'));
  assert.match(api, /export async function PATCH\(req: Request\)/, '没有专用的开关接口');
  const seg = api.slice(api.indexOf('export async function PATCH'), api.indexOf('export async function DELETE'));
  assert.ok(seg.length > 300, `前置断言:截出 ${seg.length} 字符,范围不对`);
  assert.ok(!/verifyTokenOnChain/.test(seg), '开关也去跑链上核验了 —— 节点挂了就关不掉');
});

test('不许停用出款代币 —— 停了那条链就发不出款', () => {
  const api = strip(readFileSync('src/app/api/platform/tokens/route.ts', 'utf8'));
  assert.match(api, /d\.depositEnabled === false && cfg\.payoutToken\?\.symbol === d\.symbol/,
    '可以停用出款代币了 —— 提现路径只认它,停了这条链就发不出款');
});

test('关停要留审计痕迹', () => {
  const api = strip(readFileSync('src/app/api/platform/tokens/route.ts', 'utf8'));
  assert.match(api, /'platform\.token\.enable' : 'platform\.token\.disable'/, '开关没有写审计');
});

test('界面必须说清「关掉不等于不认它」', () => {
  const page = readFileSync('src/app/platform/tokens/TokenCatalogClient.tsx', 'utf8');
  assert.match(page, /链上照扫、转过来仍会入账/, '卡片说明没讲清关停的边界');
  assert.match(page, /链上照扫、转过来仍会入账(?:[\s\S]{0,200})地址是永久的/,
    '关掉时的提示没把「老玩家还会转」说出来');
});

test('托管页每个写动作都必须回完整 view —— 回别的会把页面顶空', () => {
  // 2026-09-02 用户实拍:「充值页展示哪些币种」点保存之后**整页数据消失**。
  // 原因是前端 `put()` 无条件 `setView(json.data)`,而我那个新动作回的是 `{saved:true}`
  // —— view 被这个对象顶掉,所有字段渲染成空。刷新能恢复(GET 回的是完整 view),
  // 所以不是数据损坏,是**界面当场塌掉**,而它看起来像数据丢了。
  //
  // 钉的是**契约**:这个 PUT 里每一条成功返回都要带上 `viewFor(`。
  const api = strip(readFileSync('src/app/api/admin/custody/route.ts', 'utf8'));
  const put = api.slice(api.indexOf('export async function PUT'));
  assert.ok(put.length > 500, `前置断言:截出 ${put.length} 字符,范围不对`);
  const returns = put.match(/return jsonOk\([^\n]*/g) ?? [];
  assert.ok(returns.length >= 8, `前置断言:只找到 ${returns.length} 条成功返回,正则失配了`);
  const bad = returns.filter((r) => !r.includes('viewFor('));
  assert.deepEqual(bad, [],
    '这些成功返回没有带完整 view,前端 setView 之后页面会塌:\n' + bad.join('\n'));

  // 前端那半边也钉住:它确实是无条件 setView(所以上面那条才是承重的)
  const form = strip(readFileSync('src/app/admin/config/CustodyForm.tsx', 'utf8'));
  assert.match(form, /setView\(json\.data\);/, 'put() 不再无条件 setView —— 上面那条守卫的前提变了,一起重审');
});

test('平台关掉的币,租户端不可勾选(但要列出来并写明是平台关的)', () => {
  // 2026-09-02 用户实拍:平台把以太坊的 USDC 关了,玩家端已经不显示它,
  // 而租户后台那份勾选清单**还在给 USDC** —— 一个勾了也不生效的选项。
  //
  // 修法不是「静默去掉」:这一轮已经栽过两次「缺席与故障长得一模一样」。
  // 列出来、置灰、写明是平台关的。
  const api = strip(readFileSync('src/app/api/admin/custody/route.ts', 'utf8'));
  assert.match(api, /offTokens: c\.tokens\.filter\(\(t\) => !t\.depositEnabled\)\.map\(\(t\) => t\.symbol\)/,
    '托管接口没告诉前端哪些币被平台关了');

  const form = readFileSync('src/app/admin/config/CustodyForm.tsx', 'utf8');
  assert.match(form, /c\.offTokens\.includes\(t\)/, '前端没有按 offTokens 置灰');
  assert.match(form, /平台已关闭充值/, '置灰了但没说是谁关的');
  assert.match(form, /disabled: true/, '平台关掉的币仍然可以勾选');
});

test('玩家端「选择网络」按钮只显示网络名', () => {
  // 2026-09-02 用户要求:币种在选完链之后的「选择币种」那一步逐个列出并可核对合约,
  // 挤在按钮上既读不清、又让按钮长短不一。
  const form = strip(readFileSync('src/components/wallet/DepositForm.tsx', 'utf8'));
  const seg = form.slice(form.indexOf('选择网络'), form.indexOf('选择币种'));
  assert.ok(seg.length > 100, `前置断言:截出 ${seg.length} 字符,范围不对`);
  assert.ok(!/\{n\.label\} · \{n\.token\}/.test(seg), '网络按钮上又挂回了币种');
  assert.match(seg, /\{n\.label\}\{n\.isTestnet/, '按钮上不再是「网络名 + 测试网标记」');
  // 测试网 label 本身带「(测试网)」,不判重会显示成「… (测试网) (测试)」
  assert.match(seg, /!n\.label\.includes\('测试'\)/, '测试网标记没有判重,会重复显示');
});

test('快照没加载过时会自己去加载 —— 不能只靠外部心跳驱动的定时任务', () => {
  // 2026-09-02 实撞:重启之后平台关掉的 USDC 又出现在租户勾选清单里。
  // 原因是快照只由 5 分钟的定时任务填,而那个任务由**外部扫链心跳进程**驱动;
  // 心跳没起来时,代币目录**永远不生效** —— 库里写着关,读的地方全按出厂默认放行。
  assert.match(REG, /if \(snapshot === null && loading === null\)/, '冷启动时不会自己加载');
  assert.match(REG, /loading = refreshTokenRegistry\(\)\.catch\(\(\) => \{\}\)/,
    '加载失败会抛进读路径 —— 一次库抖动就能中断充值页');
  assert.match(REG, /\.finally\(\(\) => \{ loading = null; \}\)/, '加载完没有释放,之后再也不会重试');
});

// ── 关链前必须确认(2026-09-02 实撞后补)────────────────────────────────
test('保存会关掉已启用的链时,先弹确认并列出是哪几条', () => {
  // 成因:这个按钮**同时写两件事**(启用哪些链 / 展示哪些币),所以「我只是想改个币种」
  // 也会把本地那份启用列表一并写回去 —— 本地状态若不完整(另一个标签页刚改过、
  // 首次加载失败),就会静默关掉几条链。而关掉链 = 那条链停止扫链。
  const form = readFileSync('src/app/admin/config/CustodyForm.tsx', 'utf8');
  assert.match(form, /const willDisable = \(view\?\.enabled \?\? \[\]\)\.filter\(\(n\) => !enabled\.includes\(n\)\);/,
    '没有比对「服务端当前值 vs 将要提交的值」');
  assert.match(form, /modal\.confirm\(\{/, '会关链时没有弹确认');
  assert.match(form, /将关闭:/, '确认框没有列出是哪几条链');
});

test('比的是服务端当前值,不是本地状态', () => {
  // 静默关闭的成因恰恰是**本地状态与服务端不一致** —— 拿本地跟本地比等于没比。
  const form = readFileSync('src/app/admin/config/CustodyForm.tsx', 'utf8');
  const seg = form.slice(form.indexOf('async function saveChains'), form.indexOf('modal.confirm'));
  assert.match(seg, /view\?\.enabled/, '比对的基准不是服务端值');
});

test('确认框要说清后果:停扫 = 钱不会入账且零记录', () => {
  const form = readFileSync('src/app/admin/config/CustodyForm.tsx', 'utf8');
  assert.match(form, /不再扫链/, '没说关闭之后会停止扫链');
  assert.match(form, /不会入账、也不会留下任何记录/, '没说清后果的严重程度');
  assert.match(form, /充值地址是<b>永久且公开<\/b>的/, '没说清「为什么停用之后还会有人转过来」');
});

test('只拦「关」,不拦「开」', () => {
  // 开一条链不会让任何钱消失,拦它只会让人学会无脑点确认 —— 那会把这道闸磨钝。
  const form = readFileSync('src/app/admin/config/CustodyForm.tsx', 'utf8');
  assert.match(form, /if \(willDisable\.length === 0\) \{[\s\S]{0,160}?return;/,
    '不关链时也走了确认 —— 无谓的确认会把这道闸磨钝');
});

// ── 覆盖记录不是币:开回来要清行,标签要三态(2026-09-02 用户实拍)────────────
test('把停用的币开回来时,那条「纯粹为了关」的行要删掉', () => {
  // 实拍现象:目录里躺着一条 ETHEREUM/USDC「启用着、未核对、因此不生效」的僵尸行,
  // 而 USDC 是**内置币** —— 页面上看起来像「内置的币怎么会未核对、还能删」。
  // 成因:每次「关」就地建一行,每次「开」只翻标志位、不清行。
  const api = strip(readFileSync('src/app/api/platform/tokens/route.ts', 'utf8'));
  // 判据里 `!existing.isPayout` 那一半也要钉住:这一行可能还兼着「这条链用它出款」,
  // 漏掉的形态是运营把充值开回来、**出款代币静默退回出厂默认**(2026-09-02 补)。
  assert.match(api, /if \(d\.depositEnabled && existing && existing\.verifiedAt === null && !existing\.isPayout\)/,
    '开回来时没有清掉停用行,或清行时没有放过承载出款代币的那一行');
  assert.match(api, /await prisma\.chainToken\.delete\(\{ where: \{ id: existing\.id \} \}\);/,
    '判出来了但没真的删');
  // 判据必须是 verifiedAt === null:未核对的行只可能由停用路径建出来
  //(登记/编辑那条路一定写 verifiedAt),拿别的条件判会误删真正的覆盖行。
  const seg = api.slice(api.indexOf('export async function PATCH'), api.indexOf('export async function DELETE'));
  assert.ok(!/existing\.sortOrder === 100/.test(seg), '拿 sortOrder 当判据 —— 会误删用户手设的覆盖行');
});

test('不再展示「覆盖记录」那张表(用户要求:别做那么复杂)', () => {
  // 那张表暴露的是**内部实现**(库里有没有覆盖行),而运营要回答的只是
  // 「这个币收不收、这条链提现用哪个」。它带来的困惑大于信息量 —— 用户实拍过一次。
  // 只看代码,不看注释 —— 注释里提到「覆盖记录」是在讲为什么删掉它(纪律 ②ʸ)
  const page = strip(readFileSync('src/app/platform/tokens/TokenCatalogClient.tsx', 'utf8'));
  assert.ok(!/目录里的覆盖记录/.test(page), '「覆盖记录」那张表又回来了');
  assert.ok(!/未核对 · 不生效/.test(page), '还在展示「未核对」这种内部状态');
});

test('不许再出现已经改名掉的 `enabled` 字段名', () => {
  // 2026-09-02 实撞:字段从 enabled 改成 depositEnabled 之后,表格仍读 `enabled`
  // —— 取到 undefined,于是**每一行都显示「否」**,而库里是 true。
  // 字段改名漏掉的地方**不会报错,只会静默说谎**,而它说的是「这个币还收不收钱」。
  const page = readFileSync('src/app/platform/tokens/TokenCatalogClient.tsx', 'utf8');
  assert.ok(!/dataIndex: 'enabled'/.test(page), '还在读已经改名掉的 enabled 字段');
  assert.ok(!/name="enabled"/.test(page), '表单字段名没跟着改名 —— 提交上去会被后端忽略');
  // 「充值」那一列现在是开关,直接绑 r.depositEnabled(不再走 dataIndex)
  assert.match(page, /checked=\{r\.depositEnabled\}/, '充值开关没有绑到 depositEnabled');
});

// ── 出款网络:一个设置只有一个配置面(2026-09-02 用户要求搬到资金托管)──────────
test('「开放提现的网络」只在资金托管 · 提现里配,提现规则页只留指路', () => {
  // 同一个设置做两个配置面是这个项目明令不做的:两处不一致时,没人说得清哪一处算数。
  const custody = readFileSync('src/app/admin/config/CustodyForm.tsx', 'utf8');
  assert.match(custody, /<Title level=\{5\}>开放提现的网络<\/Title>/, '资金托管里没有这一节');
  assert.match(custody, /action: 'setPayoutNetworks'/, '没有走保存动作');

  const rules = readFileSync('src/app/admin/withdrawals/WithdrawalRulesForm.tsx', 'utf8');
  assert.ok(!/payoutNetworks: v as string\[\]/.test(rules), '提现规则页还留着控件 —— 两个配置面');
  assert.ok(!/const PAYOUT_NETS = \[/.test(rules), '还留着手写的网络清单 —— 平台加链时它会旧');
  assert.match(rules, /出款网络与打款方式在「资金托管 · 提现」/, '搬走了但没留指路 —— 运营会以为功能没了');
});

test('每条链的提现币种是显示,不是选择', () => {
  // 出款代币由平台定(每链至多一个)。租户这一侧只决定「在哪几条链上开放提现」——
  // 两件事混在一个控件里会让人以为币也能改。
  const custody = readFileSync('src/app/admin/config/CustodyForm.tsx', 'utf8');
  assert.match(custody, /提现用 \{c\.payoutToken\}/, '没显示这条链用哪个币出款');
  assert.match(custody, /每条链用哪个币出款是平台定的/, '没说清币种不归租户选');
  // 平台没定出款代币的链要置灰并说明,不能静默省略
  assert.match(custody, /平台未给这条链指定出款代币,开不了/, '发不出款的链没有说明');
  assert.match(custody, /disabled=\{noToken\}/, '发不出款的链仍可勾选');
});

// 「一条出款网络都没开」的常驻警示由 `test/withdrawEntry.test.ts` 那条守着
//(2026-08-10 实机换来的);搬家时它的锚点跟着搬到了 CustodyForm —— 这里不重复钉。

// ── 2026-09-02:代币目录只剩「开 / 关 + 选出款币」──────────────────────────────
// 用户:「不需要把功能做那么复杂,就是一个启用和不启用。」
// 「登记代币」那条路能自助加币不发版,代价是平台后台里多了一个**填合约地址的输入框**;
// 填错一位的后果是充值侧永远收不到、出款侧把别的资产发出去。既然不用它,就不该留着。
test('代币目录没有任何写合约的入口', () => {
  const page = strip(readFileSync('src/app/platform/tokens/TokenCatalogClient.tsx', 'utf8'));
  // 输入类控件一个都不许有 —— 这一页只有开关和单选
  for (const c of ['<Input', '<InputNumber', '<Select', '<Modal', '<Form']) {
    assert.ok(!page.includes(c), `代币目录又出现了 ${c} —— 这一页不该有任何输入框`);
  }
  assert.ok(!/登记代币/.test(page), '「登记代币」按钮回来了');
  assert.ok(!/>刷新</.test(page), '「刷新」按钮回来了 —— 每次开关后都会自动重取,它只是噪音');

  const api = strip(readFileSync('src/app/api/platform/tokens/route.ts', 'utf8'));
  // 光删按钮不删接口 = 入口还在,只是页面上看不见
  assert.ok(!/export async function POST/.test(api), '登记接口还在 —— 按钮删了但入口没删');
  assert.ok(!/export async function DELETE/.test(api), '删除接口还在 —— 现在建不出可删的行了');
  assert.ok(!/verifyTokenOnChain/.test(api), '链上核验还挂着 —— 它只服务于登记那一步');
});

test('合约地址只有一个来源:代码里的链登记表', () => {
  // 目录的库行只承载两件事(能不能充值、这条链用哪个币出款),合约与小数位
  // **一律照抄出厂值**。哪天有人让库行带上别的合约,这条会红。
  const api = strip(readFileSync('src/app/api/platform/tokens/route.ts', 'utf8'));
  const creates = api.match(/create: \{[^}]*\}/g) ?? [];
  assert.ok(creates.length >= 2, `没找到建行的地方(只找到 ${creates.length} 处),扫描面塌了`);
  for (const c of creates) {
    assert.ok(/contract: token\.contract/.test(c) && /decimals: token\.decimals/.test(c),
      `建行时的合约/小数位不是照抄出厂值:${c}`);
  }
});

// ── 2026-09-02 第二轮盘点:#3 / #9 / #11 ─────────────────────────────────────

test('#3 充值页那句"唯一的防线"用的是入账口径,不是推荐口径', () => {
  // 推荐清单(租户勾的 ∩ 平台开着的)比入账清单短。拿推荐清单写那句
  // 「转成这几种以外的币,这笔钱不会到账、系统里不会留下任何记录」的话,
  // 玩家转了一个我们其实会收的币时,页面在**撒谎**。防线说假话比没有防线更糟。
  const api = strip(readFileSync('src/app/api/wallet/deposit/route.ts', 'utf8'));
  assert.match(api, /creditedTokens: c\.tokens\.map\(\(t\) => t\.symbol\)/,
    '接口没有单独下发"我们实际认哪几个币" —— 前端只能拿推荐清单去写那句话');
  // 【锚点更新 v2-features T07】那句话抽进 `depositView.tsx`、形状在 `depositFlow.ts`。话本身渲染出来验:`test/depositWarning.test.ts`。
  const warn = regionFrom(strip(readFileSync('src/components/wallet/depositView.tsx', 'utf8')), 'export function wrongTransferText', '\n}', '转错币警告');
  assert.match(warn, /只认 \{phraseOf\(a\.creditedTokens/, '警告文案还在用推荐清单');
  assert.match(warn, /a\.creditedTokens\.filter\(Boolean\)\.length > 1/, '「这几种以外 / 别的币」的单复数判断还在用推荐清单');
  assert.ok(!/a\.tokens/.test(warn), '警告文案里又混进了推荐清单');
  // 旧站手机那句短的、电脑端那一段是自己的说法,币种同样只许取入账清单
  const form = strip(readFileSync('src/components/wallet/DepositForm.tsx', 'utf8'));
  assert.match(form, /只转 \{cryptoAddr\.label\} 上的 \{phraseOf\(cryptoAddr\.creditedTokens/, '手机那句短警告还在用推荐清单');
  assert.match(form, /只认 \{phraseOf\(addr\.creditedTokens/, '电脑端那段警告还在用推荐清单');
  // **必填,不许有兜底** —— 兜底回推荐清单的话,接口漏了这个字段时页面会静默说回谎话
  assert.match(strip(readFileSync('src/components/wallet/depositFlow.ts', 'utf8')), /creditedTokens: string\[\] \}/, 'creditedTokens 又变成可选的了');
});

test('#9 单币种的链也要说清"平台把它关了"', () => {
  const custody = readFileSync('src/app/admin/config/CustodyForm.tsx', 'utf8');
  assert.match(custody, /c\.tokens\[0\] && c\.offTokens\.includes\(c\.tokens\[0\]\)/,
    '单币种分支不看 offTokens —— 同一个页面两个分支对同一件事一个说得清一个说不出');
  assert.match(custody, /平台已关闭它的充值/, '关了却没说是谁关的');
});

test('#11 出款网络与打款方式只有一个写入口', () => {
  const tenantApi = strip(readFileSync('src/app/api/admin/tenant/route.ts', 'utf8'));
  const w = regionFrom(tenantApi, 'withdrawal: z', '.partial()', 'tenant PUT 的提现 zod');
  for (const k of ['payoutNetworks', 'payoutMode']) {
    assert.ok(!new RegExp(`${k}:\\s*z\\.`).test(w),
      `${k} 又回到 tenant PUT 的 zod 里 —— 那是一条没有界面、也不写 custody 审计的旁路写入口`);
  }
  // 正面:唯一的写入方在 custody
  const custodyApi = strip(readFileSync('src/app/api/admin/custody/route.ts', 'utf8'));
  assert.match(custodyApi, /action: z\.literal\('setPayoutNetworks'\)/, 'custody 那一侧的写入口没了');
  assert.match(custodyApi, /action: z\.literal\('setPayoutMode'\)/, 'custody 那一侧的写入口没了');
});

test('#6 目录快照没有一个没人读的状态函数', () => {
  const reg = readFileSync('src/lib/tokenRegistry.ts', 'utf8');
  assert.ok(!/export function tokenRegistryState/.test(reg),
    'tokenRegistryState 又回来了 —— 2026-09-02 用户拍板删掉它(没有消费方)。'
    + '真要再看见快照状态,先给它接一个页面,不要再造一个没人读的 accessor');
});
