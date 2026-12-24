import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';

// 提现**入口**的守卫(2026-08-10 实机撞出来的两件事)。
//
// ① 租户没开放出款网络时,玩家端出现过一张**没有收款地址输入框**的提现表单。
//    提交能成功,余额被冻,而单子在后台既批不了(approveWithdrawal 有闸)也只能拒。
//    用户原话:「提现页面没有输入提现地址的地方。这提现到哪里了?」
//    根因:2026-08-03 只在**出口**(批准)装了闸,**入口**(玩家表单 + POST)没装。
//
// ② 浏览器把「文本框 + 密码框」认成登录表单,把保存的用户名塞进**提现金额**框、
//    把密码塞进支付密码格。金额框当时一个防护属性都没有。
//
// 两件事都是 typecheck / 单测 / 服务层 E2E 全绿也看不见的 —— 一个在渲染分支里,
// 一个在浏览器行为里。所以这里钉的是**源码里那几处必须在**,而不是函数返回值。

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');
/**
 * 剥注释。这一条不是可选的:下面每条负向断言禁的那句话,**本轮的源码注释里都原样写着**
 * (解释为什么删掉它)。不剥的话四条守卫当场全红,而红的原因与代码质量无关 ——
 * 纪律 ②ʸ「扫描器分不出主张和对主张的引用」,这次栽在自己新写的守卫上。
 */
const code = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n')
    .filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

const FORM = 'src/components/wallet/WithdrawForm.tsx';
// 2026-12-24(v2-features T08):流程与话从 FORM 搬进新旧两页共用的这两个文件,新版页面同样要守。
const FLOW = 'src/components/wallet/withdrawFlow.ts';
const VIEW = 'src/components/wallet/withdrawView.ts';
const V2_PAGE = 'src/components/v2/pages/withdraw/WithdrawPage.tsx';
const ROUTE = 'src/app/api/wallet/withdraw/route.ts';
const NOTICE = 'src/lib/withdrawNotice.ts';

// ── ① 没有出款网络 = 不许有可提交的提现表单 ──────────────────────────────

test('没开放出款网络时,玩家端提现页说「暂未开放」,而不是给一张没有地址栏的表单', () => {
  // 判据钉在**渲染分支**上:必须存在「已加载 && 网络为空 → 走另一支」这个形状。
  assert.match(code(read(VIEW)), /closed: s\.loaded && s\.networks\.length === 0,/, '「没开放」不是按「已加载 && 网络为空」判的');
  for (const [f, branch] of [[FORM, /\{closed \? \(/], [V2_PAGE, /if \(withdrawFacts\(s\)\.closed\) \{\s*return/]] as const) {
    assert.match(code(read(f)), branch,
      `${f} 没有「没网络就不出表单」这一支 —— 玩家会拿到一张提交后必然卡住的表单`);
    assert.match(code(read(f)), /(\{|=\{)WITHDRAW_CLOSED_MSG\}/,
      `${f} 没用共用的「暂未开放」文案 —— 页面与接口各说一句话,玩家截图来问时对不上`);
  }
  // 「还没查回来」必须与「查回来是空的」分开,否则加载头一帧会闪一下「暂未开放」。
  assert.match(code(read(FLOW)), /loaded: true, networks,/,
    '拿到网络列表后没置 loaded —— 那条分支永远走不到,等于没修');
});

test('提现表单里不许再出现「按到账币种提现」的旧分支(它永远走不到头)', () => {
  const src = code(read(FLOW));
  // 旧分支的指纹:一个只让玩家选币种、不收地址的输入面。
  for (const f of [FORM, V2_PAGE]) assert.doesNotMatch(code(read(f)), /到账币种/,
    `${f}:「到账币种」这一支回来了 —— 它建出的单子 network=null,批准时必被拒,只能人工退回`);
  // 只禁「往请求体里塞」这一种写法 —— 成功提示里读 `d.payoutCurrency`(接口回给的
  // 到账币种)是正当的,一刀切会误伤。
  // 正向:提交时必须带链与地址,两个都要。
  const body = regionFrom(src, 'const body = {', '};', '提现提交体');
  assert.match(body, /network: s\.network/, '提交体没带提现网络');
  assert.match(body, /toAddress: s\.address\.trim\(\)/, '提交体没带收款地址');
  assert.doesNotMatch(src.replace(/payoutCurrency: string;/, ''), /payoutCurrency/,
    '流程又开始往请求里塞 payoutCurrency —— 那是旧的无地址提现路径');
});

test('提现接口:没开放出款网络就直接拒,不许建单', () => {
  const src = code(read(ROUTE));
  const post = regionFrom(src, 'export async function POST', null, '提现 POST');
  assert.match(post, /nets\.length === 0\) return jsonError\(WITHDRAW_CLOSED_MSG\)/,
    '接口没有「一条网络都没开放就拒」的闸 —— 玩家的钱会被冻在一张批不了的单子上');
  // 反向:旧的「只给币种就受理」分支不许回来。
  assert.doesNotMatch(post, /payoutCurrency = parsed\.data\.payoutCurrency/,
    '无地址提现分支回来了');
  assert.doesNotMatch(src, /payoutCurrency: z\.string\(\)/,
    'zod 里又收 payoutCurrency —— 入参放开了,分支迟早跟着回来');
});

test('「暂未开放提现」这句话只有一处出处,且它能被客户端打包', () => {
  const notice = read(NOTICE);
  assert.match(notice, /export const WITHDRAW_CLOSED_MSG/, '文案常量不在了');
  // 它被玩家端(客户端组件)引用,所以不许有任何 import —— 引一个服务端模块进来,
  // 打包会在**构建**时才炸(见 clientBundleSafety 那次生产停机)。
  assert.doesNotMatch(notice, /^\s*import\s/m,
    'withdrawNotice.ts 引了别的模块 —— 它要被客户端打包,依赖链上任何 node: 都会让构建失败');

  // 「别处不许再手写这句话」已并进 test/singleSiteRegistry.test.ts G2-24(2026-09-11 T09;
  // T02 的两个已知实例 —— 表单与接口,各占 .tsx / .ts 一侧 —— 一并搬过去)。
});

test('后台:一条出款网络都没勾时要有常驻警示(否则运营看不出玩家提不了现)', () => {
  // 2026-09-02:这个设置从「提现规则」页搬到了**资金托管 · 提现**
  //(它是托管形状的设置,而且同一个设置不许有两个配置面)。
  // **意图一个字没变** —— 「配置没做完」必须有一个运营看得见的信号;锚点跟着搬。
  const src = read('src/app/admin/config/CustodyForm.tsx');
  assert.match(src, /payoutNets\.length === 0 && \(\s*<Alert/,
    '没勾任何出款网络时没有警示 —— 这是「配置没做完」唯一能被运营看见的地方');
  assert.match(src, /玩家提不了现/, '警示没说清后果 —— 运营只会以为是个可选项');
});

// ── ② 浏览器自动填充 ────────────────────────────────────────────────────

test('提现金额框必须挡掉自动填充(实机被填成了用户名)', () => {
  const src = code(read(FORM));
  const amount = regionFrom(src, '<Label>提现金额(USD)</Label>', '<div className="mt-2', '提现金额输入框');
  for (const attr of ['autoComplete="off"', 'data-1p-ignore', 'data-lpignore="true"', 'data-form-type="other"']) {
    assert.ok(amount.includes(attr), `提现金额框缺 ${attr} —— 浏览器会把保存的用户名填进去`);
  }
  assert.match(src, /<form onSubmit=\{withdraw\}[^>]*autoComplete="off"/,
    'form 上没有 autoComplete="off" —— 少了第一道');
  const v2 = code(read(V2_PAGE));
  for (const name of ['withdraw-amount', 'payout-address', 'new-payout-address']) {
    const tag = regionFrom(v2, `name="${name}"`, '/>', `新版的 ${name}`);
    for (const attr of ['autoComplete="off"', 'data-1p-ignore', 'data-lpignore="true"', 'data-form-type="other"']) assert.ok(tag.includes(attr), `新版 ${name} 缺 ${attr}`);
  }
});

test('支付密码格用 new-password 挡填充(off 对密码框会被 Chrome 忽略)', () => {
  const src = code(read('src/components/ui/PinInput.tsx'));
  assert.match(src, /autoComplete="new-password"/,
    'PinInput 还在用 autoComplete="off" —— Chrome 对密码框明确忽略它,保存的登录密码照样会被填进来');
  assert.doesNotMatch(src, /autoComplete="off"/,
    'PinInput 里还留着 autoComplete="off" —— 两种写法并存必然有人抄错的那一份');
});

test('提现表单里**每一个**支付密码输入点都走 PinInput(这个文件里有两个)', () => {
  // ②⁷:passwordReset 那条守卫只断言「本文件出现过 <PinInput>」,而本文件有
  // 「提现授权」和「绑定收款地址」两个密码输入点 —— 漏掉一个照样绿(实测:
  // 绑定地址那处一直是个普通密码框)。所以这里按**个数**钉。
  const src = code(read(FORM));
  const pinCount = (src.match(/<PinInput\b/g) ?? []).length;
  assert.equal(pinCount, 2, `提现表单里的 PinInput 应有 2 处(提现授权 + 绑定收款地址),实际 ${pinCount}`);
  assert.doesNotMatch(src, /<input[^>]*type="password"/,
    '提现表单里又出现了手搓的密码框 —— 粘贴/退格/数字键盘的坑会再错一遍');
  const v2 = code(read(V2_PAGE)); // 新版同样两处:提款授权 + 就地添加地址
  assert.equal((v2.match(/<PinInput\b/g) ?? []).length, 2, '新版提款页里的 PinInput 应有 2 处');
  assert.doesNotMatch(v2, /type="password"/, '新版提款页里出现了手搓的密码框');
});

// ── ③ 充值侧:两个「钱到了但进不来」的补救入口(2026-08-10 盘点补)────────────
// 这两条本来该在 test/depositEntry 里,但它们与上面同属「资金入口的可达性」,
// 且都是同一次盘点查出来的,放在一起省得下一个人只找到一半。

test('运营能在后台点到「手工补记」—— 不是只有 curl 能调', () => {
  const client = code(read('src/app/admin/deposits/DepositsClient.tsx'));
  assert.match(client, /<ManualCreditModal\b/, '充值订单页没有渲染补记入口 —— 接口在、运营点不到');
  const modal = code(read('src/app/admin/deposits/ManualCreditModal.tsx'));
  assert.match(modal, /'\/api\/admin\/deposits\/manual-credit'/, '补记弹窗没有真的调那个接口');
  // 这条路径凭手输数据凭空生成余额,链上零凭据 —— 界面必须在按下去之前就说清楚。
  assert.match(modal, /没有链上凭据/, '补记入口没有警示 —— 运营会把它当成一个普通按钮');
  assert.match(modal, /modal\.confirm\(/, '动钱且不可逆的操作缺二次确认(后台规范·弹层选型)');
});

test('玩家能自助找回迟到的充值 —— 常规扫链的游标不会倒回去', () => {
  // 地址是永久的而扫链只往前走:超过监听窗口后转入的钱**永不入账且零记录**。
  // 三处落点各钉一条(②⁷:合并成一条的话,少一处照样绿)。
  // 流程抽进共用件(v2-features T07):请求地址在 `depositFlow.ts` / `lib/v2/api.ts`,按钮在两套外观里各有(旧站手机、电脑各一颗)。
  assert.match(code(read('src/components/wallet/depositFlow.ts')), /'\/api\/wallet\/deposit\/rescan'/, '旧站充值没有「已转账帮我查」的调用');
  assert.match(code(read('src/lib/v2/api.ts')), /'\/api\/wallet\/deposit\/rescan'/, '新版充值没有「已转账帮我查」的调用');
  assert.equal(code(read('src/components/wallet/DepositForm.tsx')).split('flow.rescan()').length - 1, 2, '旧站手机 / 电脑少了一颗「已转账帮我查」');
  assert.equal(code(read('src/components/v2/pages/deposit/DepositPage.tsx')).split('flow.rescan()').length - 1, 1, '新版少了「已转账帮我查」');
  assert.ok(existsSync(join(ROOT, 'src/app/api/wallet/deposit/rescan/route.ts')), '自助查询接口不在了');
  assert.ok(existsSync(join(ROOT, 'src/lib/depositRescan.ts')), '回溯扫描服务不在了');

  const svc = code(read('src/lib/depositRescan.ts'));
  // 回溯扫描找到的每一笔仍要走入账函数 —— 绕过它就绕过了幂等锚与重组守卫。
  assert.match(svc, /creditCryptoTransfer\(/, '回溯扫描自己写了入账逻辑 —— 幂等/确认数/最小额会各错一遍');
  // 归属校验必须在服务层,不能只在路由 —— 下一个调用点会忘。
  assert.match(svc, /地址不属于当前账户/, '回溯扫描没有地址归属校验 —— 谁都能扫别人的地址');

  const route = code(read('src/app/api/wallet/deposit/rescan/route.ts'));
  assert.match(route, /persistentRateLimit\(`deprescan:\$\{user\.id\}`/,
    '自助查询没有按**用户**限流 —— 按 IP 限会让同一个 NAT 后面的玩家互相挤掉');
});

// ── ④ 「钱的去向要有人能解释」的四条(2026-08-11 批)──────────────────────
// 共同形态:系统知道发生了什么,而**没有任何东西把它说给人听**。
// 四条各自钉一条(②⁷:合并成一条的话,少一处照样绿)。

test('驳回提现必须填原因,且校验在**服务端** —— 只在前端拦等于没拦', () => {
  const svc = code(read('src/lib/withdrawals.ts'));
  const region = regionFrom(svc, 'export async function rejectWithdrawal', 'export async function markPayoutSent', '驳回提现');
  assert.match(region, /if \(!rejectNote\) throw new WithdrawalError\(/,
    '服务端没有拦空原因 —— 与「调整余额原因必须服务端校验非空」同一条判据');
  assert.match(region, /\(args\.reason \?\? ''\)\.trim\(\)/, '没有 trim —— 纯空白会被当成填了');
  // 前端那一半也要在(运营该在按下之前就知道),但它不是承重的那道。
  const ui = code(read('src/app/admin/withdrawals/WithdrawalsManager.tsx'));
  assert.match(ui, /required: true, whitespace: true/, '驳回弹窗没把原因标成必填');
});

test('出款确认查出的原因要写到单子上 —— 而不是只进那个没人读的 errors 数组', () => {
  const w = code(read('src/integrations/payoutWatcher.ts'));
  assert.match(w, /payoutCheckNote/, '确认失败的原因没有落到单子上');
  // 不许写进 payoutError 列 —— 那一列的语义是「已失败」,混用会读出假终态。
  const note = regionFrom(w, 'async function noteCheckIssue', 'export async function confirmPayoutsOnce', '出款确认留痕');
  assert.doesNotMatch(note, /payoutError/, '把未终态的诊断写进了「已失败」那一列');
  // 内容没变不写库(2026-09-11 payout-disputed §3.7):每 15 秒写一次会刷新 updatedAt,
  // 对账页「已广播超 30 分钟」按它算 —— 有诊断话的单子永远算不满时长,从卡单线上消失。
  assert.match(note, /if \(meta\.payoutCheckNote === note\) return;/, '诊断话没变也照写 —— 对账页的卡单线又会把它藏起来');
  // 「一条转账被两笔提现争用」= 疑似重复打款。2026-09-11 起它**一次性转为存疑**,告警在转存疑时
  // 只建一条;原来每轮在 noteCheckIssue 里建一条,本机九天攒了 23,604 条。
  assert.doesNotMatch(note, /riskFlag\.create/, '告警又回到每轮都会跑的 noteCheckIssue 里 —— 同一单每 15 秒一条');
  const one = regionFrom(w, 'export async function checkOnePayout', 'async function reportStalledPayouts', '出款确认·单笔');
  assert.match(one, /await markPayoutDisputed\(r\.id, /, '所有对得上的转账都被占用时没有转存疑 —— 回到每 15 秒重试一次');
  const wd = code(read('src/lib/withdrawals.ts'));
  const mark = regionFrom(wd, 'export async function markPayoutDisputed', 'async function loadDisputed', '转存疑');
  assert.match(mark, /riskFlag\.findFirst\([\s\S]*?status: 'OPEN'[\s\S]*?if \(!open\) \{[\s\S]*?riskFlag\.create/, '转存疑时的告警没有先去重');
  // 运营看得见:对账页的卡单行要渲染它。
  // 2026-09-27(T29「资金监控页」,战役「对账优化」):卡单行的渲染落点已搬到新页
  // `/admin/reconciliation/monitor`,守卫跟着搬。
  const ui = code(read('src/app/admin/reconciliation/monitor/MonitorClient.tsx'));
  assert.match(ui, /t\.note/, '资金监控页没有渲染卡单原因 —— 写了还是没人读');
});

test('低于最小充值额要留痕 —— 钱到了地址却零记录是最坏形态', () => {
  const dep = code(read('src/lib/deposits.ts'));
  const region = regionFrom(dep, "if (usdCents < minCents)", 'const human =', '最小额分支');
  assert.match(region, /depositOrder\.create/, '低于最小额仍然直接返回 —— 玩家和运营都看不到这笔钱');
  assert.match(region, /skipped: 'below_min'/, '留痕没写明原因,运营看到一条 FAILED 也不知道为什么');
  // 灰尘不留痕:公链骚扰转账逐笔建单会把订单页刷满,真信号被埋掉。
  assert.match(region, /usdCents >= 1n/, '没有灰尘下限 —— 订单页会被骚扰转账刷满');
});

test('没有热地址时充值扫描显示「无需扫描」,不是「已停止」', () => {
  const h = code(read('src/lib/serviceHealth.ts'));
  const region = regionFrom(h, 'async function depositScanHealth', 'export async function tenantServiceHealth', '充值扫描健康');
  assert.match(region, /watchUntil: \{ gt: new Date\(\) \}/, '判据没看热地址数 —— 玩家不活跃的租户会长期假红');
  assert.match(region, /if \(hot === 0\) return NA;/, '热地址为 0 时没有返回「无需扫描」');
  // 反向:进程真死了仍要有人喊 —— 那是平台级心跳卡片的职责,别把它也一起静音。
  assert.match(h, /heartbeat\('watch:lastTick'\)/, '平台级扫链心跳没了 —— 那才是「进程死没死」的答案');
});

// ── 2026-09-02:先选网络,再看币(与充值页同一个形状)────────────────────────
test('提现是两步:先选网络,再显示这条链出什么币', () => {
  const form = readFileSync(FORM, 'utf8');
  assert.match(form, /<Label>提现网络<\/Label>/, '没有「提现网络」这一步');
  assert.match(form, /<Label>提现币种<\/Label>/, '没有「提现币种」这一步');
  // 网络按钮上**不再拼币种** —— 拼在一起时按钮长短不一,而且币看着像可以换
  const seg = regionFrom(form, '<Label>提现网络</Label>', '</div>', '提现网络那一段');
  assert.ok(!/\{n\.token\}/.test(seg), '网络按钮上又把币种拼回去了 —— 那正是这次要拆开的东西');
  // 币是**平台按链定死的**,这句必须写在界面上,否则玩家会以为自己选错了地方
  // 勘误(2026-09-23,PO 定电脑端严格照原型):原来钉的是「{链名} 上只出这一种币 —— 你会收到 X,换币请换一条链」,
  // 那一句只长在电脑端的「提现币种」块里(`hidden lg:block`),改为原型原文「这条链只提 X,换币请换一条链」。
  // 要守的事没变:界面上必须说清出款币由链定死、换币只能换链 —— 所以两半(只提这一种 · 换币请换链)都钉。
  assert.match(form, /这条链只提 \{selectedNet\.token\},换币请换一条链/, '没说清这条链的出款币不能换');
  // 币从选中的那条链带出来,不另存一份 —— 另存的形态是换链之后币没跟着换
  assert.match(code(read(VIEW)), /net: s\.networks\.find\(\(n\) => n\.network === s\.network\) \?\? null,/,
    '出款币不是从选中的链带出来的');
  assert.match(form, /const \{ closed, net: selectedNet, family: fam, needSetup \} = withdrawFacts\(s\);/, '旧站的出款币没走共用的推导');
  const v2 = code(read(V2_PAGE));
  assert.match(v2, /const \{ net, needSetup \} = withdrawFacts\(s\);/, '新版的出款币没走共用的推导');
  assert.match(v2, /这条链只提 \{net\.token\},换币请换一条链/, '新版没说清这条链的出款币不能换');
});
