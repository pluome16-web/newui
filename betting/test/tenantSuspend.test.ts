import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// 2026-08-03 盘点查出的两条「文档说做完了、实际不是」,都是**静默 + 涉及资金**。
// 这一份钉的是它们的判定点还在不在 —— 两条都在事务/认证的关键路径上,
// 而它们失效时**不报错、界面正常、只是钱或权限错了**。

const src = (rel: string) => readFileSync(join(__dirname, '..', 'src', rel), 'utf8');
/** 去注释 —— 注释里往往就写着被扫的那个名字,不滤会让守卫恒真(纪律 ②′)。 */
const code = (rel: string) => src(rel).split('\n')
  .filter((l) => { const t = l.trim(); return t && !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*'); })
  .join('\n');

test('**租户被暂停,已登录的玩家也当未登录** —— 否则暂停只挡新访客,32 个接口照常动钱', () => {
  // 盘点实测:`resolveTenant()` 与 `adminHost` 只挡按域名进来的**新访客**,
  // 而 `getCurrentUser` 原来只看 `user.status`。于是租户暂停后,下注/提现/领返水
  // 全都照常可用,**而平台以为已经停了**。
  const auth = code('lib/auth.ts');
  const fn = auth.slice(auth.indexOf('export async function getCurrentUser'), auth.indexOf('export async function requireUser'));
  assert.ok(fn.length > 100, 'getCurrentUser 函数体没切到 —— 守卫可能在扫空字符串');

  // ① 必须把租户状态查出来(不查就无从判断)
  assert.match(fn, /status:\s*true/, '查询没带上租户状态字段');

  // ② 必须真的据它返回 null。
  // **不能只匹配 `status !== 'ACTIVE'`** —— 证伪实测:那个模式会命中上面
  // `user.status !== 'ACTIVE') return null` 那一行(玩家状态),于是把租户闸整个删掉
  // 守卫照样绿(纪律 ②ˣ:字符串还在,但它指的是另一个东西)。
  // 改钉**位置关系**:先从 tenant 解构出 status,其后才有那句判定。
  const destructure = fn.indexOf('} = user.tenant');
  assert.ok(destructure > 0, '没有从租户对象里取出状态 —— 租户闸不存在');
  const afterDestructure = fn.slice(destructure);
  assert.match(afterDestructure, /status !== 'ACTIVE'\)\s*return null/,
    '取了租户状态却没有据它拒绝 —— 查出来不用等于没查');
  // ③ 判定必须在**这一个函数**里,而不是散到各路由:漏一个路由就是一个洞
  const routeLevel = /tenant\.status/.test(code('app/api/wallet/withdraw/route.ts'));
  assert.ok(!routeLevel, '租户状态判定散到了路由层 —— 133 个路由漏一个就是一个洞,闸要留在唯一入口');
});

test('**加密提现没有出款网络时不许放行** —— 会标成「已完成」而链上一分没打', () => {
  // 盘点实测:自动放行那条路早就防住了(`network == null → PENDING` + 注释),
  // 而**人工放行这条漏了** —— 同一个判断只做了一半。
  // 后果:账本扣了钱、界面显示已到账、链上没动、零信号。
  const w = code('lib/withdrawals.ts');
  const approve = w.slice(w.indexOf('export async function approveWithdrawal'), w.indexOf('export async function rejectWithdrawal'));
  assert.ok(approve.length > 200, 'approveWithdrawal 函数体没切到');

  // 判据必须取**这笔单子记的出款币种**,不能取账本币种 ——
  // `txRow.currency` 对提现恒为 USD,拿它判断永远不命中(我第一版就写错了)
  assert.match(approve, /meta\.payoutCurrency/,
    '没有读这笔单子的出款币种 —— 用账本币种判断的话这道闸永远不会命中');
  assert.match(approve, /DEPOSIT_CURRENCIES\.includes/, '没有对照加密币白名单');
  assert.match(approve, /throw new WithdrawalError/, '命中了却没有真的拒绝');

  // 且必须排在状态翻转**之前** —— 翻完再拒等于已经标成已完成了
  const gate = approve.indexOf('DEPOSIT_CURRENCIES.includes');
  const flip = approve.indexOf('updateMany');
  assert.ok(gate > 0 && flip > gate, '闸排在了状态翻转之后 —— 单子已经变「已完成」才拒绝');

  // 自动放行那条路的闸也要还在(两条路径必须都防,这正是上次漏掉的那一半)
  assert.match(w, /network == null\) return 'PENDING'/,
    '自动放行路径的同一道闸没了 —— 两条路径要么都防,要么迟早又只剩一半');
});

test('**高危接口必须有限流** —— 盘点查出只覆盖 8/133,而文档标着 ✅', () => {
  // 分两类,少任一类的后果不同:
  //   · 爆破面(改密码 / 支付密码 / 2FA):没有限流 = 可以无限次猜
  //   · 资金面(充值建单 / 下注):没有限流 = 可以刷垃圾单、压垮库
  // **这份清单是「已经接上的不许掉」,不是「全站都要有」** —— 后台写接口有审计
  // 且是内部人,本轮有意不接(见 CHANGELOG)。
  const MUST_HAVE = [
    'auth/login', 'auth/register', 'admin/auth/login',       // 登录注册(原有)
    'wallet/withdraw', 'wallet/addresses', 'internal/payouts', // 出款面(原有)
    'account/password', 'account/payment-password',           // 改密面(2026-08-03 补)
    'account/2fa/enable', 'account/2fa/disable',              // 二次验证(同上)
    'wallet/deposit', 'games/[game]/play', 'lottery/bet',     // 资金面(同上)
  ];
  for (const route of MUST_HAVE) {
    const p = join(__dirname, '..', 'src', 'app', 'api', route, 'route.ts');
    const body = readFileSync(p, 'utf8');
    assert.match(body, /persistentRateLimit|ipRateLimit|rateLimit\(/, `${route} 没有限流 —— 这条路径可以被无限次打`);
    // 且必须真的据它拒绝。**这条只钉到「文件里有 429」为止**,不钉连接方式 ——
    // 实测同一件事这个仓库有三种写法:`!rl.ok`、`!wr.ok`、自封装的 `await throttled(...)`,
    // 还有单行与多行两种 if 形态。钉住其中任一种,都会在别人换个写法时红,
    // 而闸其实还在(与「充值入口钉成 openWallet」同型 —— 钉落点,不钉机制)。
    //
    // **这条守卫的保证范围要说清楚**:它能抓住「新路由忘了加限流」和「限流被整个删掉」,
    // 抓不住「调了但没据它拒绝」。后者要靠真发请求的 HTTP 用例,
    // 而那属于「故障 = 无」那个已接受的维度,本轮不补。
    assert.match(body, /429/,
      `${route} 有限流调用但全文没有 429 —— 调用在、拒绝不在`);
  }
});
