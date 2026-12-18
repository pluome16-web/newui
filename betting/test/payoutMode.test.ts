import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// 只 import 纯模块。`withdrawals.ts` 带 `server-only`,import 它会让**整个测试文件**
// 当场中止(不是这一条红,是全都不跑)—— 上一轮资金数学零覆盖正是栽在这。
import { parsePayoutMode } from '../src/lib/fundsMath';
import { WITHDRAWAL_DEFAULTS, parseWithdrawalConfig } from '../src/lib/withdrawalConfigSpec';

// 出款打款方式(M1 人工 / M2 自动签名器)的守卫。2026-08-11。
//
// **它防的不是打款本身,是「红灯的含义」。** 两条打款路本来都在:M2 跑签名器、
// M1 运营手动打款回填哈希。此前系统里没有任何地方记着租户选了哪条,于是服务状况页
// 只能按「没收到签名器心跳」一律判红 —— 走 M1 的租户那张卡永远红着。
// 长期红着的牌等于没有牌:运营学会忽略它之后,M2 租户的签名器真挂了也没人看。
//
// 所以这里钉三件事,**每一件对应一个真实消费方**(少一个就是假配置面:
// 字段在、开关在、没人读,表现为后台显示正常而行为完全没变):
//   ① 服务状况页:M1 下不判红;
//   ② 派单接口:M1 下拒绝给签名器派单(否则人工与签名器可能各打一次);
//   ③ Tron 可用性:M1 下不再要求 payout secret。

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');
/** 剥注释 —— 下面几条负向断言禁的写法,源码注释里正解释着它们为什么被换掉(纪律 ②ʸ)。 */
const code = (src: string) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n')
    .filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

const HEALTH = 'src/lib/serviceHealth.ts';
const CLAIM = 'src/app/api/internal/payouts/route.ts';
const WD = 'src/lib/withdrawals.ts';
// 2026-09-02:打款方式的控件从「提现规则」页搬到了**资金托管 · 提现**,
// 写入方也从 tenant PUT 换成了 custody PUT 的 setPayoutMode ——
// 「谁来打款」和「在哪条链上打、用哪个币」是同一件事的两个面,原先散在两页。
const FORM = 'src/app/admin/config/CustodyForm.tsx';
const CUSTODY_API = 'src/app/api/admin/custody/route.ts';
const REGISTRY = 'src/lib/deploymentConfig.ts';

// ── 口径:默认必须是自动 ─────────────────────────────────────────────────

test('默认打款方式 = 自动,且一切认不出的值都落回自动', () => {
  // 方向是刻意的、不对称的:误判成 AUTO 最坏是多红一格(看得见、改得动);
  // 误判成 MANUAL 会让平台拒绝给一个**正在正常工作的签名器**派单,
  // 而那一侧的表现只是「出款忽然不动了」。
  for (const junk of [undefined, null, '', 'manual', 'Manual', 'M1', 'MANUAL ', 0, 1, true, {}, []]) {
    assert.equal(parsePayoutMode(junk), 'AUTO', `payoutMode=${JSON.stringify(junk)} 应落回 AUTO`);
  }
  assert.equal(parsePayoutMode('MANUAL'), 'MANUAL');
});

test('withdrawalConfig 用的就是这个纯函数,默认常量也是 AUTO', () => {
  const src = code(read(WD));
  // 解析本体 2026-09-19(T13a)搬进纯层 `parseWithdrawalConfig`:原来钉的源码行 `payoutMode: parsePayoutMode(w.payoutMode)`
  // 随之搬走。这里改成直接喂值(比 grep 强,纪律 ②ˣ)—— 认得 MANUAL、认不出的一律 AUTO,
  // 并钉 `withdrawalConfig` 仍是调它、没另写一份。
  assert.equal(parseWithdrawalConfig({ withdrawal: { payoutMode: 'MANUAL' } }).payoutMode, 'MANUAL',
    '配置解析没读 payoutMode —— 租户选了人工打款也不生效');
  for (const junk of [undefined, null, '', 'manual', 0, true, {}]) {
    assert.equal(parseWithdrawalConfig({ withdrawal: { payoutMode: junk } }).payoutMode, 'AUTO',
      `payoutMode=${JSON.stringify(junk)} 应落回 AUTO(与 parsePayoutMode 同口径)`);
  }
  assert.match(src, /return parseWithdrawalConfig\(tenant\?\.config\)/,
    'withdrawalConfig 没有走纯层的 parseWithdrawalConfig —— 各写一遍必然漂移');
  // 默认值 2026-08-31 搬进纯层,单测引得动了 —— 直接**比值**,不再 grep 源码
  // (grep 只能证明这个符号出现过,证明不了它此刻等于什么,纪律 ②ˣ)。
  assert.equal(WITHDRAWAL_DEFAULTS.payoutMode, 'AUTO', 'WITHDRAWAL_DEFAULTS 的默认值不是 AUTO');
  // 判定收在一处:三个消费方都调 isManualPayout,不许各写各的 === 'MANUAL'。
  assert.ok(/export function isManualPayout/.test(src), '缺少统一判定 isManualPayout');
});

// ── ① 服务状况页:M1 不判红 ─────────────────────────────────────────────

test('服务状况:人工打款时不去拿签名器心跳(拿了就必然判红)', () => {
  const src = code(read(HEALTH));
  // 钉的是**取心跳这一步被模式挡住**,而不是标签文案 —— 文案会改,行为不该改。
  // 租户视图与平台总览两处各有一份,少改一处 = 一边不红一边还红。
  const calls = src.match(/hasPayout && !manual \? heartbeat\(`signer:/g) ?? [];
  assert.equal(calls.length, 2, '租户服务状况页 + 平台租户矩阵,两处都要按模式挡住心跳查询');
  // 负向:不许还剩下不看模式就取心跳的写法。
  assert.ok(!/hasPayout \? heartbeat\(`signer:/.test(src), '还有一处没接模式,该处的签名器卡片在人工模式下仍会永远红着');
});

test('服务状况:人工模式下那张卡不再教人去跑签名器', () => {
  const src = code(read(HEALTH));
  // 「照着卡片去修一个本来就不该跑的东西」是这类误报的第二重伤害。
  // 2026-09-02:「谁来跑」从命令字符串里提成了 `runBy` 字段,所以人工模式不再靠
  // 写一句 `(人工打款,无需常驻进程)` 来表达,而是 **command 留空 + runBy: 'none'**。
  // **意图一个字没变**(M1 下不许出现签名器命令),锚点跟着搬。
  assert.ok(/command: manual \? '' : 'npm run payout:signer'/.test(src),
    '人工模式下 command 仍是 npm run payout:signer —— 运营会照着去拉起一个不该跑的进程');
  assert.ok(/runBy: manual \? 'none' : 'tenant'/.test(src),
    '人工模式没有标成 none —— 卡片会把它当成一个该常驻的进程');
  assert.ok(/人工打款模式（M1）|人工打款模式\(M1\)/.test(src), '人工模式缺少说明文案');
});

test('平台租户矩阵把 manualPayout 透出去了(不透出 = 平台侧仍旧看到红)', () => {
  const src = code(read(HEALTH));
  assert.ok(/manualPayout: boolean/.test(src), 'TenantRow 缺 manualPayout 字段');
  assert.ok(/manualPayout: manual/.test(src), 'TenantRow 没有真的把模式填进去');
  const client = code(read('src/app/admin/services/ServicesClient.tsx'));
  assert.ok(/r\.manualPayout/.test(client), '平台服务状况页没有读 manualPayout —— 那一列仍会显示红色状态标签');
});

// ── ② 派单接口:M1 拒绝派单,但仍收回报 ────────────────────────────────

test('派单接口:人工模式下拒绝给签名器派单(否则人工与签名器可能各打一次)', () => {
  const src = code(read(CLAIM));
  assert.ok(/isManualPayout\(tenant\)/.test(src), '派单接口没有读打款方式');
  // 判据要钉「拦在领单之前」:领单会给这笔挂 10 分钟排他锁,晚一步拦就已经锁上了。
  const gate = src.indexOf('isManualPayout(tenant)');
  const claim = src.indexOf('claimQueuedPayouts(');
  assert.ok(gate > 0 && claim > gate, '人工模式的闸必须在 claimQueuedPayouts 之前,否则单子已被锁走');
});

test('派单接口:回报通道不许被这道闸挡住(在飞的那笔必须能报回 txHash)', () => {
  const src = code(read(CLAIM));
  const post = src.slice(src.indexOf('export async function POST'));
  assert.ok(!/isManualPayout/.test(post),
    'POST 也被挡住了 —— 切模式那一刻链上已打出去的单会永远卡在待打款,运营再打一次就是真的双付');
  assert.ok(/markPayoutSent\(/.test(post) && /releasePayoutClaim\(/.test(post), 'POST 的两条回报路径应保持可用');
});

// ── ③ Tron 可用性:M1 不再要求 payout secret ──────────────────────────

test('Tron:人工打款时不再要求签名器密钥(那道闸问的是「有没有人能签」)', () => {
  const src = code(read(WD));
  assert.ok(/isManualPayout\(tenant\) \|\| !!tenantPayoutSecret\(tenant\)/.test(src),
    'Tron 可用性仍只看 payout secret —— 人工打款的租户 EVM 能提、Tron 不能提,而玩家看不出原因');
  // 握手校验这一半不许被顺手放开:它问的是「这条链的收款配置对不对」,与谁来签无关。
  assert.ok(/isFamilyVerified\(tenant, 'TRON'\)/.test(src), 'Tron 握手校验被删了 —— 这一半和打款方式无关,不该跟着放开');
});

// ── 配置面:入口 + zod + 清单三件必须同批在 ───────────────────────────

test('运营改得到:后台有打款方式选择,且 zod 声明了这个键', () => {
  const form = code(read(FORM));
  assert.ok(/payoutMode/.test(form) && /Radio\.Group/.test(form), '资金托管 · 提现没有打款方式的选择控件');
  assert.ok(/value: 'MANUAL'/.test(form) && /value: 'AUTO'/.test(form), '两个选项要都在');
  // zod 未声明的键会被**静默剥掉** —— 表单照常提交、接口照常成功、值被丢弃
  //(2026-08-06 提现白名单就是这么静默失效的)。
  const api = code(read(CUSTODY_API));
  assert.ok(/action: z\.literal\('setPayoutMode'\), mode: z\.enum\(\['AUTO', 'MANUAL'\]\)/.test(api),
    'custody PUT 的 zod 没声明 setPayoutMode —— 运营点了保存,值会被静默丢掉');
  assert.ok(/if \(d\.action === 'setPayoutMode'\)/.test(api), 'zod 声明了但没有对应的写入分支');
  // **只能有一个写入方**。提现规则页整份提交 `withdrawal`,不剔掉这个键的话,
  // 那一页一保存就把这里刚配的值按它加载时的旧值写回去,而两边都显示"保存成功"。
  const rules = code(read('src/app/admin/withdrawals/WithdrawalRulesForm.tsx'));
  assert.match(rules, /payoutNetworks: _n, payoutMode: _m, \.\.\.rest/,
    '提现规则页的提交体没剔掉 payoutMode/payoutNetworks —— 它会把资金托管页配的值按旧值覆盖回去');
});

test('配置清单登记了打款方式(清单是「运维去哪找」的唯一事实源)', () => {
  const src = code(read(REGISTRY));
  assert.ok(/key: 'withdrawal\.payoutMode'/.test(src), 'deploymentConfig 未登记 withdrawal.payoutMode');
  assert.ok(/withdrawal\.payoutMode'[^}]*href: '\/admin\/custody'/.test(src),
    '清单里这一项没有指向真正能改它的页面 —— 运维会点过去然后找不到输入框(2026-08-10 最小充值金额就是这么错的)');
});

// ── 2026-09-02:签名器那一段只在「自动打款」下出现 ────────────────────────────
// 用户:「自动打款才需要配置提现网络。手动打款不需要配置这些。」
// 落地时分了两半 —— 见下面两条守卫各自的理由。
test('人工打款时不显示签名器配置(藏,不是删)', () => {
  const custody = read('src/app/admin/config/CustodyForm.tsx');
  assert.match(custody, /payoutMode === 'MANUAL' \? \(/,
    '签名器那一段没有按打款方式分叉 —— 人工打款的租户会以为自己还得配签名器');
  assert.match(custody, /人工打款不需要配签名器/, '藏起来了但没说为什么藏');
  // **只藏不删**:改回自动打款要原样出现,已保存的密钥也还在
  //(平台只回 payoutSecretSet 这个布尔值,藏起来不等于清掉了)。
  assert.ok(custody.includes('<Title level={5}>M2 自动出款签名(可选)</Title>'),
    '签名器那一段被删掉了 —— 应该只是不显示');
});

test('「开放提现的网络」两种打款方式都要配', () => {
  // ⚠️ 这一条是**故意不跟着打款方式收起来**的,与上面那条相反,理由不同:
  // 它决定的是**玩家在提现页能选到哪几条链**(availablePayoutNetworks 读它,
  // 不看 payoutMode),不是"签名器往哪打"。人工打款下不配的话,玩家看到的是
  // 「暂未开放提现」、连表单都没有 —— 2026-08-10 实撞过一次。
  const wd = read('src/lib/withdrawals.ts');
  const fn = wd.slice(wd.indexOf('export function availablePayoutNetworks'));
  assert.ok(!/payoutMode/.test(fn.slice(0, fn.indexOf('\n}'))),
    'availablePayoutNetworks 开始看 payoutMode 了 —— 那就要重新决定这一节还要不要按模式收起来');

  const custody = read('src/app/admin/config/CustodyForm.tsx');
  const i = custody.indexOf('<Title level={5}>开放提现的网络</Title>');
  assert.ok(i > 0, '资金托管里没有这一节');
  // 这一节不许被 payoutMode 的分叉包住(包住 = 人工打款下配不了 = 玩家提不了现)
  assert.ok(!/payoutMode === 'AUTO' && \(/.test(custody.slice(i - 400, i)),
    '「开放提现的网络」被按打款方式藏起来了 —— 人工打款的租户会配不了,玩家提不了现');
  assert.match(custody, /两种打款方式都要配这一项/, '没把"两种模式都要配"说出来');
});
