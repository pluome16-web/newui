import { newAddressWait } from '../src/components/wallet/withdrawView';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import type { Tenant } from '@prisma/client';
import {
  addressCooldownVerdict, addressCoolingState, addressOpenAt, addressKey,
  addressCooldownMessage, addressCoolingLabel, isAutoRecordedLabel,
  AUTO_RECORDED_ADDRESS_LABEL, ADDRESS_RECORD_FAILED_MESSAGE,
} from '../src/lib/withdrawalCooldownSpec';
import {
  WITHDRAWAL_DEFAULTS, ADDRESS_COOLDOWN_HOURS_DEFAULT, parseWithdrawalConfig,
} from '../src/lib/withdrawalConfigSpec';
import { regionFrom, fnBody } from './sliceAt';
import { blankComments } from './riskEvalSites';

// 新收款地址冷静期(2026-09-20 T53,PRD `docs/prd/2026-09-20-withdrawal-address-controls.md` §3.1)。
//
// ── 这份文件钉什么 ─────────────────────────────────────────────────────────
// 这道闸改之前**零守卫**,而且它当时基本不生效(默认 0 + 嵌在默认关着的白名单里)。
// 现在它默认开、硬挡,所以下面四类各自钉:
//   ① **口径**:纯层判定喂真实数据形状跑一遍(不 grep 源码,纪律 ②ˣ);
//   ② **默认值**:「该键未写 → 24」与「显式 0 → 关闭」是两件不同的事,各一条;
//   ③ **位置与接线**:判定只在 `assertWithdrawalLimits` 一处、闸序、写只在非事务那次;
//   ④ **没被顺手搬走的那半**:路由对 `assertWithdrawableTo` 的调用仍在(白名单成员资格)。
//
// ④ 是 PRD 自审抓到的坑:那个函数在全仓只有一个调用点,照「冷静期搬走了所以删调用」做,
// 会让**白名单整条消失**,而 typecheck 与其余单测一条都不会红。

const H = 3_600_000;
const T0 = new Date('2026-09-20T00:00:00.000Z');
const at = (ms: number) => new Date(T0.getTime() + ms);

const read = (p: string) => readFileSync(p, 'utf8');
const LIB_WD = 'src/lib/withdrawals.ts';
const LIB_ADDR = 'src/lib/withdrawalAddresses.ts';
const ROUTE_WD = 'src/app/api/wallet/withdraw/route.ts';
const ROUTE_ADDR = 'src/app/api/wallet/addresses/route.ts';
const UI_BOOK = 'src/components/wallet/AddressBookManager.tsx';
// 两套外观共用的话(2026-12-24 v2-features T06 从 UI_BOOK 搬出来,新版 /v2/addresses 也用它)。
const UI_BOOK_TEXT = 'src/components/wallet/addressBookPresentation.ts';
const UI_FORM = 'src/components/wallet/WithdrawForm.tsx';
// 提现的取数搬进了新旧两页共用的流程(2026-12-24 v2-features T08)。
const UI_FLOW = 'src/components/wallet/withdrawFlow.ts';
const UI_V2 = 'src/components/v2/pages/withdraw/WithdrawPage.tsx';

// ── ① 口径:纯层判定 ───────────────────────────────────────────────────────

test('① 关闭:0 / 负数 / 非有限数一律放行(负数也当关闭,与密码重置冷静期同一写法)', () => {
  for (const hours of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    const v = addressCooldownVerdict({ cooldownHours: hours, acknowledged: false, bookCreatedAt: null, now: T0 });
    assert.equal(v.action, 'allow', `cooldownHours=${hours} 应当关闭冷静期`);
    assert.equal(v.openAt, null);
  }
});

test('① 已认可的地址直接放行 —— 即使地址簿里那一行是刚刚才建的', () => {
  const v = addressCooldownVerdict({ cooldownHours: 24, acknowledged: true, bookCreatedAt: T0, now: at(1000) });
  assert.equal(v.action, 'allow', '「在未失败提现里用过」是放行判据,不是「绑得够久」');
});

test('① 地址簿里没有这一行 → record(先写一行再拒),开放时刻按「现在」估', () => {
  const v = addressCooldownVerdict({ cooldownHours: 24, acknowledged: false, bookCreatedAt: null, now: T0 });
  assert.equal(v.action, 'record');
  assert.equal(v.openAt?.getTime(), T0.getTime() + 24 * H);
});

test('① 有行但没到点 → block,开放时刻按**那一行的 createdAt** 算(不是按此刻)', () => {
  const created = at(-5 * H);
  const v = addressCooldownVerdict({ cooldownHours: 24, acknowledged: false, bookCreatedAt: created, now: T0 });
  assert.equal(v.action, 'block');
  assert.equal(v.openAt?.getTime(), created.getTime() + 24 * H,
    '开放时刻锚在「第一次提到它那一刻」,所以同一玩家反复提,这个时刻不许往后挪');
});

test('① 边界:恰好到点即放行(`>=`),差一毫秒仍拒', () => {
  const created = at(-24 * H);
  assert.equal(addressCooldownVerdict({ cooldownHours: 24, acknowledged: false, bookCreatedAt: created, now: T0 }).action, 'allow');
  assert.equal(addressCooldownVerdict({ cooldownHours: 24, acknowledged: false, bookCreatedAt: created, now: at(-1) }).action, 'block');
});

test('① 反复问同一个地址,开放时刻恒定 —— 这正是「先写后拒」要保住的性质', () => {
  const created = at(-3 * H);
  const a = addressCooldownVerdict({ cooldownHours: 24, acknowledged: false, bookCreatedAt: created, now: T0 });
  const b = addressCooldownVerdict({ cooldownHours: 24, acknowledged: false, bookCreatedAt: created, now: at(6 * H) });
  assert.equal(a.openAt?.getTime(), b.openAt?.getTime(),
    '同一行两次判出不同的开放时刻 —— 玩家会看到「什么时候可以」每次都变');
});

test('① `addressOpenAt` 只有这一条算法(小时 × 3600000)', () => {
  assert.equal(addressOpenAt(T0, 24).getTime(), T0.getTime() + 24 * H);
  assert.equal(addressOpenAt(T0, 0.5).getTime(), T0.getTime() + 1_800_000, '小数小时也要算对(租户可以填 1)');
});

test('① 地址簿那一行的三态:冷静期中 / 已认可 / 已过期', () => {
  const cooling = addressCoolingState({ cooldownHours: 24, acknowledged: false, createdAt: at(-1 * H), now: T0 });
  assert.equal(cooling.cooling, true);
  assert.equal(cooling.openAt?.getTime(), T0.getTime() + 23 * H);
  assert.equal(addressCoolingState({ cooldownHours: 24, acknowledged: true, createdAt: at(-1 * H), now: T0 }).cooling, false,
    '已认可的地址不该画「冷静期中」');
  assert.equal(addressCoolingState({ cooldownHours: 24, acknowledged: false, createdAt: at(-99 * H), now: T0 }).cooling, false);
  assert.equal(addressCoolingState({ cooldownHours: 0, acknowledged: false, createdAt: T0, now: T0 }).cooling, false,
    '租户关了冷静期,地址簿里不许还画着标记');
});

test('① 地址键:EVM 不分大小写,TRON 精确比', () => {
  assert.equal(addressKey('EVM', '0xAbCd'), addressKey('EVM', '0xabcd'));
  assert.equal(addressKey('EVM', ' 0xAbCd '), addressKey('EVM', '0xabcd'), '两侧空白要去掉');
  assert.notEqual(addressKey('TRON', 'TAbc'), addressKey('TRON', 'Tabc'), 'base58 大小写有意义');
  assert.notEqual(addressKey('EVM', '0xab'), addressKey('TRON', '0xab'), '不同链族不是同一个地址');
});

test('① 拒绝话术:带小时数 + **具体开放时刻**,按租户时区,不指方位、不写 markdown 记号', () => {
  const msg = addressCooldownMessage(new Date('2026-09-21T02:30:00.000Z'), 480, 24);
  assert.match(msg, /24 小时/, '没说等多久');
  assert.match(msg, /9 月 21 日 10:30/, 'UTC+8 的租户应当看到 10:30 —— 不许拿服务器时区说时刻');
  assert.doesNotMatch(msg, /\*\*|`/, '玩家端与站内信都不解析 markdown,记号会原样显示出来');
  assert.doesNotMatch(msg, /右下角|左上角|右上角|左下角|上方|下方/, '玩家文案不许指方位(FP-04):方位随屏宽变');
  assert.doesNotMatch(msg, /小时后才能提现到它,预计\s*$/, '话术里必须真的接上一个时刻');
});

test('① 地址簿标记与拒绝话术共用同一个时刻写法', () => {
  const openAt = new Date('2026-09-21T02:30:00.000Z');
  assert.match(addressCoolingLabel(openAt, 480), /9 月 21 日 10:30/);
  assert.match(addressCoolingLabel(openAt, 480), /冷静期中/);
  assert.doesNotMatch(addressCoolingLabel(openAt, 480), /\*\*|`/);
});

test('① fail-closed 的那句话说得出下一步,且不写 markdown', () => {
  assert.match(ADDRESS_RECORD_FAILED_MESSAGE, /客服|重试/, '写不进地址簿时只说「失败」,玩家只能反复试');
  assert.doesNotMatch(ADDRESS_RECORD_FAILED_MESSAGE, /\*\*|`/);
  assert.ok(AUTO_RECORDED_ADDRESS_LABEL.length > 0 && !/\*\*/.test(AUTO_RECORDED_ADDRESS_LABEL));
});

// ── ② 默认值:「未配置」与「显式 0」是两件事 ─────────────────────────────────

test('② 默认 24 小时(PO 2026-09-20 定),且只有一份常量', () => {
  assert.equal(ADDRESS_COOLDOWN_HOURS_DEFAULT, 24);
  assert.equal(WITHDRAWAL_DEFAULTS.addressCooldownHours, ADDRESS_COOLDOWN_HOURS_DEFAULT,
    '默认值表与常量对不上 —— 抄一份必漂');
});

test('② 该键**未写**的租户:默认 24 生效(不断言库里有几家这样的租户)', () => {
  assert.equal(parseWithdrawalConfig({}).addressCooldownHours, 24, '整个 config 为空 → 默认生效');
  assert.equal(parseWithdrawalConfig({ withdrawal: {} }).addressCooldownHours, 24, '有 withdrawal 块但没这个键 → 默认生效');
  assert.equal(parseWithdrawalConfig({ withdrawal: { minUsd: 5 } }).addressCooldownHours, 24);
  assert.equal(parseWithdrawalConfig(null).addressCooldownHours, 24);
});

test('② 租户**显式写 0**:保持关闭(这是与上一条完全相反的一档,不许被默认值吃掉)', () => {
  assert.equal(parseWithdrawalConfig({ withdrawal: { addressCooldownHours: 0 } }).addressCooldownHours, 0);
  assert.equal(parseWithdrawalConfig({ withdrawal: { addressCooldownHours: 48 } }).addressCooldownHours, 48);
  // 脏值按「没配」处理 —— 绝不静默变成关闭(那是往松的方向失败)
  assert.equal(parseWithdrawalConfig({ withdrawal: { addressCooldownHours: -1 } }).addressCooldownHours, 24);
  assert.equal(parseWithdrawalConfig({ withdrawal: { addressCooldownHours: '0' } }).addressCooldownHours, 24);
});

test('② 两档接起来看:未配置的租户会挡人,显式 0 的租户不挡人', () => {
  const gate = (config: unknown) => addressCooldownVerdict({
    cooldownHours: parseWithdrawalConfig(config).addressCooldownHours,
    acknowledged: false, bookCreatedAt: null, now: T0,
  }).action;
  assert.equal(gate({}), 'record', '没配过冷静期的租户,新地址第一次提现要被拦下');
  assert.equal(gate({ withdrawal: { addressCooldownHours: 0 } }), 'allow', '显式关掉的租户不许被拦');
});

// ── ③ 判定位置 · 闸序 · 写的时机 ───────────────────────────────────────────

test('③ 冷静期判定只长在 `assertWithdrawalLimits` 里(拦提现的判定只许加在一处)', () => {
  const body = fnBody(read(LIB_WD), 'assertWithdrawalLimits', '冷静期判定位置');
  assert.match(body, /addressCooldownVerdict\(/, '冷静期判定没接进提现闸 —— 别处写一道的话,漏接的路径会静默放行');
  assert.match(body, /throw new WithdrawalError\(addressCooldownMessage\(/,
    '拦住了但没用带开放时刻的文案 —— 玩家不知道什么时候能提');
  assert.doesNotMatch(blankComments(body), /getTime\(\)\s*\+[^\n]*addressCooldownHours|addressCooldownHours\s*\*\s*3[_ ]?600[_ ]?000/,
    '提现闸里自己算了一遍冷静期 —— 口径必须只有纯层 `withdrawalCooldownSpec` 那一份');
});

test('③ `assertWithdrawableTo` 里已经没有冷静期那一段了(搬走,不是抄一份)', () => {
  const body = regionFrom(read(LIB_ADDR), 'export async function assertWithdrawableTo', '\n}\n', '冷静期已搬离白名单');
  assert.doesNotMatch(body, /addressCooldownHours/, '白名单函数里还在读冷静期配置 —— 两套口径');
  assert.doesNotMatch(body, /冷静期/, '白名单函数里还在判冷静期');
  assert.match(body, /不在你的提现白名单中/, '成员资格那句话没了 —— 搬的是冷静期,不是白名单');
});

test('③ **路由对 `assertWithdrawableTo` 的调用仍在** —— 它是这个函数在全仓唯一的调用点', () => {
  // PRD 自审抓到的坑:照「冷静期搬走了所以删调用」做,白名单整条消失(开了白名单的租户,
  // 玩家能提到任何地址),而 typecheck 与其余单测一条都不会红。
  const route = blankComments(read(ROUTE_WD));
  assert.match(route, /await assertWithdrawableTo\(tenant, user\.id, fam, toAddress\)/,
    '提现路由不再调 `assertWithdrawableTo` —— 白名单成员资格这道闸整条没了');
  assert.match(route, /if \(wlReason\) return jsonError\(wlReason\)/, '调了但没按它的结论拒绝');
});

test('③ 冷静期与白名单**脱钩**:那一段里不许出现 whitelistOnly', () => {
  const body = fnBody(read(LIB_WD), 'assertWithdrawalLimits', '冷静期脱钩');
  assert.doesNotMatch(body, /whitelistOnly/,
    '冷静期又被挂回白名单开关上 —— 白名单默认关,挂回去等于这道闸对绝大多数租户不存在');
});

test('③ 闸序:单笔限额 → 新地址冷静期 → 日限额(PRD §3.1)', () => {
  const body = blankComments(fnBody(read(LIB_WD), 'assertWithdrawalLimits', '闸序'));
  const iPerTx = body.indexOf('perTxLimitVerdict(');
  const iCool = body.indexOf('addressCooldownVerdict(');
  const iDaily = body.indexOf('dailyLimitVerdict(');
  assert.ok(iPerTx >= 0 && iCool >= 0 && iDaily >= 0, `三道闸没都找到:${iPerTx}/${iCool}/${iDaily}`);
  assert.ok(iPerTx < iCool, '冷静期排到了单笔限额前面 —— 金额本身不合法时应当先说金额');
  assert.ok(iCool < iDaily, '冷静期排到了日限额后面 —— 与 PRD 定的闸序不一致(T51 的黑名单要插在冷静期之前)');
});

test('③ **写地址簿只发生在「不在事务里」的那一次**(事务内那次只读)', () => {
  const body = blankComments(fnBody(read(LIB_WD), 'assertWithdrawalLimits', '先写后拒的时机'));
  assert.match(body, /const canRecord = !args\.client;/,
    '「能不能写」不再由「有没有事务 client」决定 —— 写进提现事务的话,任何回滚都会把起算时刻抹掉');
  assert.match(body, /v\.action === 'record' && canRecord/,
    '写那一步没有被 `canRecord` 守着');
  assert.match(body, /addressOpenAt\(createdAt, cfg\.addressCooldownHours\)/,
    '写完没有按库里那一行真实的 createdAt 重算开放时刻');
});

test('③ 写地址簿的函数**结构上收不了事务 client**(不是靠调用方记得不传)', () => {
  const body = regionFrom(read(LIB_ADDR), 'export async function recordFirstWithdrawalAddress', '\n}\n', '自动记入只用 base prisma');
  assert.doesNotMatch(body, /client/, '自动记入的函数一旦能收 client,下一个人就会在事务里调它');
  assert.match(body, /skipDuplicates: true/,
    '并发 / 重复提交同一新地址要靠唯一键幂等,不许 create() 再捕获唯一冲突');
  assert.match(body, /prisma\.withdrawalAddress\.findUnique/,
    '写完没有回读那一行 —— 并发时开放时刻会按自己的 now 算,与对方报的不一样');
});

test('③ 路由:冷静期的预检点排在**支付密码校验之后**(没过密码的请求不许把地址记进去)', () => {
  const route = blankComments(read(ROUTE_WD));
  const iPwd = route.indexOf('clearPaymentFailures(user)');
  const iGate = route.indexOf('assertWithdrawalLimits({');
  assert.ok(iPwd >= 0 && iGate >= 0, `锚点没找到:${iPwd}/${iGate}`);
  assert.ok(iPwd < iGate,
    '闸序被挪了:支付密码还没验就会把收款地址自动记进地址簿 —— 会话被盗者可以借此把冷静期先跑起来');
  assert.match(route, /assertWithdrawalLimits\(\{ tenant, userId: user\.id, amountCents: usdCents, family: fam, address: toAddress \}\)/,
    '路由预检没把本笔的链族与地址传进去 —— 冷静期那一段整段不判');
});

// ── ④ 类型层:`family` / `address` 必填 ────────────────────────────────────

type LimitArgs = Parameters<typeof import('../src/lib/withdrawals').assertWithdrawalLimits>[0];

// **这两行就是守卫本体。** 参数一旦改回可选,`@ts-expect-error` 会变成「多余的指令」而让
// `npm run typecheck` 红 —— 两个方向都钉住:漏传编译不过 · 改成可选也编译不过。
// @ts-expect-error `family` / `address` 是必填的:缺了它们冷静期会被静默跳过(第二份 fail-open)
const _missingAddressArgs: LimitArgs = { tenant: {} as Tenant, userId: 'u', amountCents: 1n };

test('④ `assertWithdrawalLimits` 的 family / address 必填(缺参编译不过)', () => {
  // 运行期这条只是把上面那个类型断言「用掉」;真正的判定发生在 typecheck。
  assert.equal(typeof _missingAddressArgs, 'object');
  const full: LimitArgs = { tenant: {} as Tenant, userId: 'u', amountCents: 1n, family: 'EVM', address: '0x1' };
  assert.equal(full.family, 'EVM');
  // null 是**合法但要写出来**的一档:没有链上收款地址的单子(旧法币单 / 只验别的闸的夹具)。
  const none: LimitArgs = { tenant: {} as Tenant, userId: 'u', amountCents: 1n, family: null, address: null };
  assert.equal(none.address, null);
});

test('④ `requestWithdrawal` 事务内那次把本笔的链族与地址带了进去', () => {
  const body = blankComments(fnBody(read(LIB_WD), 'requestWithdrawal', '事务内复检带地址'));
  assert.match(body, /family: args\.network \? familyOf\(args\.network\) : null/,
    '事务内复检没带链族 —— 冷静期在权威那一次整段不判');
  assert.match(body, /address: args\.toAddress \?\? null/, '事务内复检没带地址');
  assert.match(body, /client: tx/, '事务内那次必须传 tx —— 传了才不会写地址簿');
});

// ── ⑤ 地址簿列表:口径只有一份,且玩家真能看到标记 ─────────────────────────

test('⑤ 列表接口下发冷静期状态,且「已认可」是**一次查出来**的(不逐行查)', () => {
  const lib = blankComments(read(LIB_ADDR));
  const body = regionFrom(lib, 'export async function listAddressBook', null, '地址簿列表');
  assert.match(body, /acknowledgedAddressKeys\(\{/, '列表没取「已认可」集合 —— 提过的地址会一直挂着「冷静期中」');
  assert.match(body, /addresses: rows\.map\(\(r\) => r\.address\)/, '不是一次把整份地址喂进去');
  assert.doesNotMatch(body, /for \([\s\S]{0,200}await /, '在循环里 await —— 地址簿有 N 行就是 N 次往返');
  assert.match(body, /addressCoolingState\(/, '列表没用纯层那一份判定,自己算了一遍');
  assert.match(body, /addressCoolingLabel\(/, '开放时刻没在服务端按租户时区格式化');
  const route = blankComments(read(ROUTE_ADDR));
  assert.match(route, /listAddressBook\(tenant, user\.id\)/, '列表接口没换成带冷静期状态的那个');
});

test('⑤ 地址簿页面把「冷静期中」画出来(自动记入的与手动绑定的同一个标记)', () => {
  // **先把注释挖掉**:下面那条负向断言扫的正是一句被推翻的旧说法,而勘误注释里会原样
  // 引用它(纪律 ②ʸ:扫描器分不出「主张」和「对主张的引用」)。
  const ui = blankComments(read(UI_BOOK));
  assert.match(ui, /a\.cooling && a\.coolingLabel/,
    '地址簿没画冷静期标记 —— 玩家看到一个地址躺在那里,提的时候才被拒');
  assert.match(ui, /\{a\.coolingLabel\}/, '标记那一格没把服务端给的整句渲染出去');
  assert.doesNotMatch(ui, /addressCooldownHours|getTime\(\) \+/,
    '玩家端自己算了一遍开放时刻 —— 与拒绝话术必然漂');
  // 删除确认的说明按新定义改写:判据从「绑了多久」换成「有没有成功提到过它」
  assert.match(ui, /\{removeNote\(whitelistOnly\)\}/, '删除确认没用那份共用的说明');
  const text = blankComments(read(UI_BOOK_TEXT));
  assert.match(text, /已经用它提现过的地址[\s\S]{0,60}仍可直接提现/, '删除确认还在按旧定义解释冷静期');
  assert.doesNotMatch(ui + text, /重新添加还要重新过冷静期/,
    '旧说法只对一半:已经提过的地址删了再加回来仍然直接可用');
});

// ── ⑥ T2 走查(2026-09-21,#25 #26 #27 #28)手机地址簿与提现页读法 ────────────
//
// 先证明测量工具是对的(任务单要求「一条,不多写」):「来源说明不当名字」的判定
// 函数、以及冷静期标记的显示分支,**两个方向都断**(是来源说明 / 不是;
// 冷静期中 / 已可用)—— 与纪律 ②ˣ「判定口径要抽成能真跑的纯函数」同一个理由:
// grep 源码证明不了此刻的判定值,必须喂真实输入跑一遍。

test('⑥ isAutoRecordedLabel:测量工具本身两个方向都对', () => {
  assert.equal(isAutoRecordedLabel(AUTO_RECORDED_ADDRESS_LABEL), true, '自动记入那句固定文案没被认出来 —— 会被当成名字显示');
  assert.equal(isAutoRecordedLabel('我的欧易'), false, '玩家自己起的名字被误判成了来源说明 —— 名字会被藏起来');
  assert.equal(isAutoRecordedLabel(null), false, 'null 不是来源说明');
  assert.equal(isAutoRecordedLabel(undefined), false, 'undefined 不是来源说明');
});

test('⑥ 拒绝话术补了「已记入地址簿」那句(#25),不动判定与闸序', () => {
  const msg = addressCooldownMessage(new Date('2026-09-21T02:30:00.000Z'), 480, 24);
  assert.match(msg, /已记入你的地址簿/, '没说清这个地址已经进了地址簿');
  assert.match(msg, /提现页选它/, '没说下一步在哪操作');
  // 这条只改字面量:上面 ① 那条「带小时数 + 具体开放时刻」的断言原样仍需成立,
  // 不重复写一遍 —— 这里只钉新增的半句。
});

test('⑥ 地址簿:冷静期状态独占一行,不与地址 / 操作按钮抢宽度(#26)', () => {
  const ui = blankComments(read(UI_BOOK));
  // 勘误(2026-09-21 NFGG):原来这条钉的是**容器的那串 class**(「不许是 flex flex-wrap items-center …」),
  // 而它真正要防的是 2026-09-20 走查 #26 的那个缺陷:**冷静期那句话与家族标签 / 地址 / 按钮挤在同一行**,
  // 手机上被压到折四行还看不清。设计稿「收款地址」的行是「左链标 | 中间一列 | 右操作」,
  // 冷静期在中间那一列里**自己占一行** —— 缺陷不存在了,而按 class 串写的断言照样会红
  // (纪律 ②ᵈ:红得不对就修守卫,不是改代码去躲)。
  // 现在钉的是那个事实本身:状态是 block 级、跟在地址后面,不是与地址同一行的 inline 元素。
  const idx = ui.indexOf('a.cooling && a.coolingLabel');
  assert.ok(idx > 0, '找不到冷静期那一段 —— 守卫已失去目标');
  const seg = ui.slice(idx, idx + 400);
  assert.match(seg, /className="[^"]*\bblock\b[^"]*"/, '冷静期状态不是独占一行(block)—— 它会被挤进地址那一行');
  assert.match(seg, /data-cooling="1"/, '冷静期那一行丢了标记 —— E2E 与实机核对都靠它认');
});


test('⑥ 地址簿:来源说明不当名字,两个分支都要断(#28②)', () => {
  const ui = blankComments(read(UI_BOOK));
  assert.match(ui, /isAutoRecordedLabel\(a\.label\)/, '地址簿没用纯层判定 —— 自己判了一遍或者没判');
  const idx = ui.indexOf('isAutoRecordedLabel(a.label)');
  assert.ok(idx > 0, '找不到判定调用点');
  const after = ui.slice(idx, idx + 400);
  // 正向(是来源说明 → 小标签):三元表达式的「真」分支必须是那个小标签,不是把 label 当名字。
  assert.match(after, /\?\s*<span[^>]*>自动记入<\/span>/,
    '是来源说明时没有渲染成小标签 —— 那句固定文案会被当成名字显示出来');
  // 反向(不是来源说明 → 名字):「假」分支必须落回 <b>{a.label}</b>,玩家自己起的名字不能被藏起来。
  assert.match(after, /:\s*<b[^>]*>\{a\.label\}<\/b>/,
    '不是来源说明时没有把 label 当名字显示 —— 玩家自己起的名字被吞掉了');
});

test('⑥ 提现页选择按钮:冷静期中的地址带标记,两个方向都要断(#27)', () => {
  const form = blankComments(read(UI_FORM));
  assert.match(form, /a\.cooling && a\.coolingLabel/, '选择按钮没有画冷静期标记');
  assert.match(form, /\{a\.coolingLabel\}/, '标记没把服务端给的整句(服务端按租户时区格式化好的)渲染出去');
  // 反向:标记紧邻着的判断必须是 `a.cooling && a.coolingLabel &&`,不许脱离判断变成恒渲染
  // (那样「已可用」的地址也会一直显示"冷静期中")。
  const idx = form.indexOf('{a.coolingLabel}');
  assert.ok(idx > 0, '找不到标记渲染点');
  const before = form.slice(Math.max(0, idx - 200), idx);
  assert.match(before, /a\.cooling\s*&&\s*a\.coolingLabel\s*&&/, '标记脱离了 a.cooling 判断 —— 变成了恒渲染');
  // 更狠的反向(T2 F2 证伪当场撞到):`if (false && overBetLimit(...))` 那一类坑 ——
  // 只要 `a.cooling && a.coolingLabel &&` 这串子串还在源码里,上面两条正向/反向断言就
  // 照样为真,哪怕它前面被接了一个 `false &&` 短路成恒不渲染。判据必须钉住
  // 「JSX 表达式的开括号 `{` 紧跟着的就是这句判断本身」,不许中间夹着别的短路前缀。
  const condIdx = form.indexOf('a.cooling && a.coolingLabel &&');
  assert.ok(condIdx > 0, '找不到条件本身');
  const rightBeforeCond = form.slice(Math.max(0, condIdx - 20), condIdx);
  assert.match(rightBeforeCond, /\{\s*$/,
    '条件前面必须紧跟 JSX 表达式的开括号 {,不许被别的判断短路(如 `{false && a.cooling && ...}`)包住而恒不渲染');
});

test('⑥ 提现页选择按钮:来源说明不当名字,与地址簿共用同一个判据(#28②)', () => {
  const form = blankComments(read(UI_FORM));
  assert.match(form, /isAutoRecordedLabel\(a\.label\)/, '选择按钮没用纯层判定 —— 自己拿字符串比了一遍,或者没判');
});

test('⑥ 提现页:事前提示只在冷静期开启时出现,数字读接口不写死(#27)', () => {
  const form = blankComments(read(UI_FORM));
  // 正向:提示按 cooldownHours > 0 判要不要出现,小时数是那个 state 变量插值。
  // 2026-12-24(T08):那句话搬进 `withdrawView.ts` 的 `newAddressWait`,新旧两页同一句;两页都按共用流程取回来的小时数判。
  for (const [f, src] of [[UI_FORM, form], [UI_V2, blankComments(read(UI_V2))]] as const) {
    assert.match(src, /const wait = (s\.)?cooldownHours && (s\.)?cooldownHours > 0 \? newAddressWait\((s\.)?cooldownHours\) : null;/, `${f}:事前提示没有按 cooldownHours>0 判要不要出现`);
    assert.match(src, /\{wait (&& \(|\? <p)/, `${f}:提示没按 wait 判要不要画`);
    assert.match(src, /\{wait\.before\}<b[^>]*>\{wait\.hours\}<\/b>\{wait\.after\}/, `${f}:没画共用的那句`);
    assert.doesNotMatch(src, /24\s*小时/, `${f}:把小时数写死了`);
  }
  assert.match(form, /\bcooldownHours \} = s;/, '那个变量不是共用流程取回来的');
  assert.deepEqual(newAddressWait(7), { before: '首次使用的新收款地址需等待一段时间后才能提现(', hours: '7 小时', after: '); 已经提现成功过的老地址不受影响。' });
  // 反向:不许把默认 24 写死进这句提示(那是密码重置冷静期同款的坑 —— 与接口下发的值可能不一致)。
  assert.doesNotMatch(form, /等待\s*24\s*小时后才能提现\(/, '事前提示把小时数写死了,没有读接口下发的值');
});

test('⑥ 提现页:0(关闭)与"没读到"分开处理,不用 ?? 吃掉显式 0(#27)', () => {
  const flow = blankComments(read(UI_FLOW));
  assert.match(flow, /cooldownHours: typeof r\.data\.addressCooldownHours === 'number' \? r\.data\.addressCooldownHours : null,/,
    '没有把 0(租户显式关闭)与 null(没读到)分开处理 —— 关闭冷静期的租户会被反着提醒');
});

test('⑥ 成功提示改用 --au-up 令牌,不再走 Alert 的淡绿底淡绿字(#28①)', () => {
  const book = blankComments(read(UI_BOOK));
  assert.match(book, /color-mix\(in srgb, var\(--au-up\) 16%, transparent\)/, '地址簿成功提示没有换成高对比度令牌写法');
  assert.doesNotMatch(book, /setMsg\('✅/, '成功提示还在走 Alert(裸十六进制、低对比度)那条老路');
  const form = blankComments(read(UI_FORM));
  assert.match(form, /color-mix\(in srgb, var\(--au-up\) 16%, transparent\)/, '提现成功提示没有换成高对比度令牌写法');
  assert.doesNotMatch(form, /✅/, '提现成功提示还在走 Alert(裸十六进制、低对比度)那条老路');
  assert.match(form, /\{s\.done && \([\s\S]{0,320}\{doneLine\(s\.done\)\}/, '成功句没画在那个高对比度盒子里');
});

test('⑥ 「地址已添加」在新地址仍在冷静期时补一句说明,状态从服务端现查(#28①)', () => {
  const book = blankComments(read(UI_BOOK));
  assert.match(book, /addedRow\?\.cooling && addedRow\.coolingLabel/,
    '"地址已添加"没有按刚添加那一行的冷静期状态补说明');
  // 反向:不许自己算开放时刻 —— 与地址簿列表 · 拒绝话术同一份口径。
  assert.doesNotMatch(book, /addedRow[\s\S]{0,80}getTime\(\)\s*\+/, '成功提示自己算了一遍开放时刻');
});
