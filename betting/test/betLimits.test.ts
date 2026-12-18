import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { overBetLimit, DEFAULT_MAX_BET_CENTS } from '../src/lib/gameLimits';
import { PROVIDER_LANDINGS, providerKeys, landingOf, noneReason, stripComments, betFnsOf, type Landed } from './providerLandings';
import { exportedFnBody } from './providerCreditSteps';
import { regionFrom, fnBody } from './sliceAt';

// 单笔投注上限:**自研引擎 + 每一家三方钱包共用一把尺子**(2026-07-27;2026-09-04 task-14 起三方按落点登记动态枚举)。
//
// 背景:这道护栏 2026-07-18 上线时只接在自研游戏引擎上,三方供应商的下注回调
// 完全不校验 —— 玩家在三方厅里想下多大下多大,只受余额限制。而游戏方 2026-07-25 明确
// 「pilot 阶段服务端不强制限额,超限由平台侧风控处理」,球在我们这边:漏一个入口,
// 这个租户的敞口护栏就等于不存在,而且后台上还显示着一个像模像样的配置值。

// ── 纯判定 ──────────────────────────────────────────────────────────────────
test('等于上限放行,超过一分即拒', () => {
  const cap = 500_000n; // $5,000
  assert.equal(overBetLimit(500_000n, cap), false, '正好等于上限应放行');
  assert.equal(overBetLimit(500_001n, cap), true);
  assert.equal(overBetLimit(1n, cap), false);
});

test('上限为 0 = 租户显式选择不限', () => {
  assert.equal(overBetLimit(999_999_999_999n, 0n), false);
});

test('平台默认值仍是 $5,000', () => {
  // 改这个数会改变**所有未配置租户**的敞口,不该顺手改
  assert.equal(DEFAULT_MAX_BET_CENTS, 500_000n);
});

// ── 接线:纯函数对了但接错地方,故障形态一模一样 ────────────────────────────
const strip = (raw: string) =>
  raw.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

const ENTRIES = [
  { file: 'src/games/engine.ts', label: '自研游戏引擎' },
];

test('自研游戏引擎接了单笔上限,且真的会拒绝', () => {
  for (const e of ENTRIES) {
    const src = strip(readFileSync(e.file, 'utf8'));
    assert.ok(src.length > 1000, `${e.file} 剥完注释内容过短 —— 守卫会空转`);
    assert.match(src, /loadGameLimits\(/, `${e.label}没有读租户配置的上限`);
    assertRefuses(src, e.label);
  }
});

// **不能只断言 `overBetLimit(` 出现过** —— 2026-07-27 证伪实测:把调用改成
// `if (false && overBetLimit(...))`,只匹配函数名的守卫照样全绿。
// 判据要钉「判定直接构成 if 条件」+「命中后真的抛错」,两者缺一都是判了不拒。
function assertRefuses(src: string, label: string) {
  const m = src.match(/if \(overBetLimit\([^)]*\)\) \{([\s\S]{0,300}?)\}/);
  assert.ok(m,
    `**${label}没有以 \`if (overBetLimit(...))\` 的形式拒绝超限投注** —— ` +
    '该租户在这条路径上没有敞口护栏,而后台仍显示着一个配置值');
  assert.match(m[1], /throw /,
    `${label}判了超限却没有拒绝 —— 比不判更糟(看起来有护栏)`);
}

// ── 三方钱包:**按落点登记动态枚举,不写死家数**(task-14)────────────────────
//
// 盘点 #15 实证:这条守卫原来的标题写着「三个下注入口」,而 ENTRIES 里只有两家 ——
// EliteHubz 靠 `test/elitehubz.test.ts` 另一条兜着,**下一家漏加时全绿**。
// 守卫按厂商各写一份 = 每加一家都要有人记得回来加一条,而忘了的表现是绿的。
//
// ⚠️ 下面几条前置断言的下限**跟着在册家数走**,不是一个永远不动的数:
// 2026-09-04 我方直连的「PP 电子」整家退役(那是个内置模拟器),三家 → 两家,
// 于是 家数 3→2 · 资金动词 7→6(每家 1 下注 + 2 派彩/冲正)· 派彩动词 5→4。
// **改这些数之前先确认是「产品决定少了一家」而不是「登记表塌了」** —— 两者在这里长得一模一样。
// ⚠️ **标题不许改**:它被 `test/providerOnboarding.test.ts` 的接入清单第 10 条当锚点登记着
//(那份清单与 `docs/integrations.md` 的表格逐字同步)。函数体 2026-09-15 T07 起改成逐入口枚举。
test('每一家的无缝钱包都接了单笔上限,且真的会拒绝(按落点登记动态枚举)', () => {
  // **逐入口**(2026-09-15 T07 起):一家可以有第二个下注入口(EliteHubz 的 BetNSettle 一次回调下注 + 派彩)。
  // 只核「这份钱包文件里出现过上限校验」的话,第二个入口不挂也照样绿 —— 而那正是「有一处漏了」的形态。
  let checked = 0;
  for (const p of providerKeys()) {
    const l = landingOf(p);
    if (noneReason(l.wallet, `${p} 的 wallet`)) continue;
    const file = l.wallet as string;
    const src = strip(readFileSync(file, 'utf8'));
    assert.ok(src.length > 1000, `${file} 剥完注释内容过短 —— 守卫会空转`);
    for (const fn of betFnsOf(p, l)) {
      const body = fnBody(src, fn, `${p} 无缝钱包的下注入口 ${fn}`);
      assert.match(body, /loadGameLimits\(/, `${p}.${fn}(${file})没有读租户配置的上限`);
      assertRefuses(body, `${p}.${fn}(${file})`);
      checked += 1;
    }
  }
  // 下限不写等号:cryptogame 1 + EliteHubz 2(ehDeduct / ehBetNSettle)
  assert.ok(checked >= 3, `前置断言:只核到 ${checked} 个下注入口,落点登记塌了 —— 不是「三方少了几家」`);
});

test('每个下注入口的上限校验都在幂等短路之后(按落点登记逐入口枚举)', () => {
  // 顺序错了会出一个很隐蔽的故障:运营中途调低上限时,一笔**已经受理过**的注在重投时
  // 突然开始报错,而游戏方那边这注早已成局 —— 两边状态永久分叉。
  let checked = 0;
  for (const p of providerKeys()) {
    const l = landingOf(p);
    if (noneReason(l.wallet, `${p} 的 wallet`)) continue;
    const file = l.wallet as string;
    const src = strip(readFileSync(file, 'utf8'));
    for (const fn of betFnsOf(p, l)) {
      const bet = regionFrom(src, `export async function ${fn}`, null, `${p} 无缝钱包的下注函数 ${fn}`);
      const idem = bet.indexOf('existing');
      const limit = bet.indexOf('overBetLimit(');
      assert.ok(idem >= 0 && limit >= 0,
        `${file} 的 ${fn} 里找不到幂等短路或上限校验 —— 守卫会空转`);
      assert.ok(idem < limit,
        `${file}:${fn} 的上限校验跑在幂等短路之前 —— 调低上限后,已受理的注重投会变成失败,与游戏方状态分叉`);
      checked += 1;
    }
  }
  assert.ok(checked >= 3, `前置断言:只核到 ${checked} 个下注入口,落点登记塌了`);
});

// ── 反向:钱包里的下注入口**全都登记了吗**(判据与登记无关,T07 起)──────────────
//
// 上面三条都是「按登记逐个核源码」—— 漏登记一个入口时它们一条都不会红,而漏掉的那个入口
// 没有单笔上限、没有冻结 / 保护态 / 停用检查,玩家在那条路上想下多大下多大。
// 所以再钉一条**用别的原理算出来的事实**:函数体里发了下注事件(`betPlaced(`)= 这是一个开新局的入口。
// 每条下注路径都必须发它(返水锚由它推导),所以这个判据既抓得住新入口,也不会误伤派彩 / 退款。

interface BetEntryLanding { wallet: Landed; betFn: Landed; otherBetFns: string[] }

function betEntryViolations(
  landings: Record<string, BetEntryLanding>, read: (f: string) => string,
): { checkedEntries: number; violations: string[] } {
  const violations: string[] = [];
  let checkedEntries = 0;
  for (const [p, l] of Object.entries(landings)) {
    if (typeof l.wallet !== 'string') continue;
    const src = stripComments(read(l.wallet));
    const registered = new Set([...(typeof l.betFn === 'string' ? [l.betFn] : []), ...l.otherBetFns]);
    for (const m of src.matchAll(/export async function (\w+)\(/g)) {
      const body = exportedFnBody(src, m[1]);
      if (!body || !/\bbetPlaced\(/.test(body)) continue;
      checkedEntries += 1;
      if (!registered.has(m[1])) {
        violations.push(
          `${p}.${m[1]}:函数体里发了下注事件(betPlaced(),是一条下注路径,却没登记进 PROVIDER_LANDINGS 的 betFn / otherBetFns —— `
          + '单笔上限、冻结、资金保护态、租户停用、幂等顺序那几条守卫对它一个都不查',
        );
      }
    }
    for (const fn of registered) {
      const body = exportedFnBody(src, fn);
      if (!body || !/\bbetPlaced\(/.test(body)) {
        violations.push(`${p}.${fn}:登记为下注入口,函数体里却没有发下注事件 —— 登记指向一个不是下注入口的函数(改名了?)`);
      }
    }
  }
  return { checkedEntries, violations };
}

test('每个下注入口都登记在落点表里(反向,判据与登记无关)', () => {
  const res = betEntryViolations(PROVIDER_LANDINGS, (f) => readFileSync(f, 'utf8'));
  assert.ok(res.checkedEntries >= 3,
    `前置断言:只从钱包源码里认出 ${res.checkedEntries} 个下注入口(两家应有 3 个)—— 判据塌了(下注事件改名了?)`);
  assert.deepEqual(res.violations, [], `下注入口登记不全:\n  ${res.violations.join('\n  ')}`);
});

test('反向检查器本身会红:假供应商有两个下注入口、只登记一个(fixture)', () => {
  // 纪律 ②′:先证明测量工具是对的 —— 不然「全都登记了」这条断言可能只是恒真。
  const fakeSrc = `
export async function fpBet(body: Record<string, unknown>) {
  const existing = await findOwnTx(a, b, c);
  await AnalyticsEvents.betPlaced(tx, { betCents: 1 });
  return 'padding padding padding padding padding padding padding padding padding padding padding padding padding';
}
export async function fpBetAndSettle(body: Record<string, unknown>) {
  const existing = await findOwnTx(a, b, c);
  await AnalyticsEvents.betPlaced(tx, { betCents: 2 });
  return 'padding padding padding padding padding padding padding padding padding padding padding padding padding';
}`;
  const res = betEntryViolations(
    { fakepay: { wallet: 'fake/wallet.ts', betFn: 'fpBet', otherBetFns: [] } }, () => fakeSrc,
  );
  assert.equal(res.checkedEntries, 2, '检查器没从假钱包里认出两个下注入口 —— 判据失效');
  assert.ok(res.violations.some((v) => v.includes('fakepay.fpBetAndSettle')),
    `检查器没点名未登记的第二个下注入口:${res.violations.join(' | ')}`);
  // 反过来:两个都登记了就不许报
  const clean = betEntryViolations(
    { fakepay: { wallet: 'fake/wallet.ts', betFn: 'fpBet', otherBetFns: ['fpBetAndSettle'] } }, () => fakeSrc,
  );
  assert.deepEqual(clean.violations, [], '两个入口都登记了却仍然报违规 —— 检查器会红在正确的代码上');
});

test('金额展示不许用浮点', () => {
  // 金额一律 BigInt 分,展示走 money.ts。`Number(x) / 100` 在大额时会丢精度,
  // 而这里的字符串是**直接给玩家看的拒绝原因**。
  const src = strip(readFileSync('src/games/engine.ts', 'utf8'));
  assert.ok(!/Number\(limits\.[a-zA-Z]+\)\s*\/\s*100/.test(src),
    '引擎的限额提示又用回了浮点换算,应走 fromMinorUnits');
});

// ── 可玩性闸的位置:两个方向都要对(task-16 / 盘点 #3,🔴 资金)────────────────
//
// 「平台停用一款游戏」这道闸(后台真有这个按钮)此前在 cryptogame 与 EliteHubz 上放错了
// 两个位置,**两个都是资金后果**:
//   · 挂到了**派彩**上 —— 运营对一款正有人在玩的游戏点「停用」,停用前开的那一局玩家
//     赢的钱进不来,对方拿到拒绝后重试或标坏账,两边状态永久分叉,
//     **而我方账目看起来完全正常**(玩家余额一分不动,没有任何报错);
//   · 挂在**幂等短路之前** —— 已受理的注重投也被拒,同样分叉(与单笔上限同一条口径)。
// 已退役的直连 PP 一直是对的形状(`walletWin` 不查可玩性),所以这不是新规矩,是把各家拉齐。
//
// 三条守卫**按落点登记逐家断言,不许 `some` 合并** —— 合并之后删掉其中一家照样绿,
// 而那正是「有一家漏了」的形态(纪律 ②⁷)。

/** 一家的钱包源码 + 它登记的闸名;`{none}` 的跳过。 */
function walletOf(p: string): { file: string; src: string; gate: string; landing: ReturnType<typeof landingOf> } | null {
  const l = landingOf(p);
  if (noneReason(l.wallet, `${p} 的 wallet`)) return null;
  const file = l.wallet as string;
  assert.ok(typeof l.openGateFn === 'string',
    `${p} 登记了钱包却没登记可玩性闸函数名(openGateFn)—— 守卫不知道该找哪个词`);
  const gate = l.openGateFn as string;
  const src = stripComments(readFileSync(file, 'utf8'));
  assert.ok(src.length > 1000, `${file} 剥完注释内容过短 —— 守卫会空转`);
  // 前置断言(纪律 ②ˣ):闸改名时要红在「这个名字在钱包里根本不存在」上,
  // 而不是安静地扫一个不存在的词,然后三条断言全绿。
  assert.ok(src.includes(`${gate}(`),
    `${file} 里找不到登记的可玩性闸 \`${gate}(\` —— 改名了就回 test/providerLandings.ts 改登记,别让守卫扫空气`);
  return { file, src, gate, landing: l };
}

/**
 * **幂等短路之前只许调用这几样**(白名单,2026-09-15 T01 · 盘点 #5 起)。
 *
 * ⚠️ 勘误:这里原来是一张**黑名单**(`statefulGates`:可玩性闸 / 上架 / 上限 / 租户停用),判据写的是
 * 「同一笔已受理的交易重投时会不会突然开始拒」—— 判据是对的,**形状是错的**:黑名单只列得出写的人当时想到的闸,
 * 09-03 第一次修时没列「玩家状态」,于是 `resolvePlayer(…, { requireActive: true })` 一直排在幂等之前,
 * 冻结检查打断已受理注的重投(盘点 #5,同一类第二次)。黑名单第二次漏项就是证据 —— 换成白名单,第三次写不出来:
 * 名单外的任何调用出现在幂等之前即红,新加的闸默认就在名单外。
 *
 * 名单里每一项都是「参数校验 / 身份解析 / 纯串处理」—— 重投多少次结论都一样,永远不会把已受理的交易变成失败。
 */
const PRE_IDEM_ALLOWED = new Set([
  'String', 'Number', // 取字段
  'str', // EliteHubz 取字段
  'resolvePlayer', // 身份解析(查无此人重投结论不变);**判状态**那半不许在这里 —— 见下面 requireActive 那条
  'parseGameCode', 'ehTxRef', // 纯串处理(幂等锚要用它算出来)
  'cgToCents', 'ehToCents', // 金额串解析(认不出重投也认不出)
  'ehRefundCtx', // 退款族的上下文准备(身份 + 局解析);内部不许判玩家状态,单独钉
  // 重开局 Type 判定(2026-09-15 T01 · 契约对照 K-05):纯函数、只看请求体里那个数 —— 属参数校验,
  // 重投时结论不变(同一个请求体)。它**不计数**:15 那一档的计数排在幂等之后,重投不重复计。
  'ehReopenTypeVerdict',
  'ehResettle', // `ehWin` 按 Type 3 分流过去,`ehResettle` 自己带完整的幂等短路
]);
/** 成员调用白名单(`对象.方法`)。 */
const PRE_IDEM_ALLOWED_MEMBER = new Set(['console.log']);
/**
 * 只许**派彩 / 冲正**这一侧排在幂等之前的调用。结算币种:盘点 #5 同形低危,本单只挪了**下注入口**
 * (PO 拍板范围;派彩侧改了结算币种后重投被拒的风险接受,写在 `verify/t01/恒定量.md`)。
 */
const PRE_IDEM_ALLOWED_PAYOUT_ONLY = new Set(['assertCurrency']);
const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'typeof', 'await', 'function']);

/** 一段源码里「幂等之前」的全部调用,返回名单外的那些(带上是哪一种)。 */
function callsOutsideAllowList(before: string, allowPayoutOnly: boolean): string[] {
  const out: string[] = [];
  for (const m of before.matchAll(/(^|[^\w$.])(new\s+)?([A-Za-z_$][\w$]*)\s*\(/g)) {
    const name = m[3];
    if (KEYWORDS.has(name)) continue;
    if (m[2]) { if (!/Error$/.test(name)) out.push(`new ${name}(`); continue; } // 只许构造错误对象
    if (PRE_IDEM_ALLOWED.has(name)) continue;
    if (allowPayoutOnly && PRE_IDEM_ALLOWED_PAYOUT_ONLY.has(name)) continue;
    out.push(`${name}(`);
  }
  for (const m of before.matchAll(/([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)\s*\(/g)) {
    const name = `${m[1]}.${m[2]}`;
    if (!PRE_IDEM_ALLOWED_MEMBER.has(name)) out.push(`${name}(`);
  }
  return out;
}

/** 从 `if(` 那个左括号的位置起,取平衡括号内的条件文本(正则数不对嵌套括号,如 `if (isFoo(x))`)。 */
function condAt(src: string, openParenIdx: number): string {
  let depth = 0;
  const start = openParenIdx;
  for (let i = openParenIdx; i < src.length; i++) {
    if (src[i] === '(') depth++;
    else if (src[i] === ')') { depth--; if (depth === 0) return src.slice(start + 1, i); }
  }
  return src.slice(start + 1, start + 200);
}

/**
 * **内联判状态**检测(N3,2026-09-15 战役「三方游戏修复」T05 · D-263/D-267)。
 *
 * `callsOutsideAllowList` 只扫"函数调用"这一种形状 —— T01 关卡验收证伪时在幂等短路之前插了
 * 一句 `if (user.status !== 'ACTIVE') throw new XxxError(...)`:不调用任何白名单外的函数,
 * 直接访问 `user.` 字段判断,白名单守卫全绿,因为它不在"函数调用"这个检测范围内。
 *
 * 判据:幂等短路之前的 `if (...)` 条件里,只要引用了 `user.` / `player.` / `account.` 这类
 * **运行时对象的属性**,一律不许出现 —— 这类判断本质上就是在读"此刻的状态"(封号/停用/余额…),
 * 与白名单里"参数校验 / 身份解析"的性质不同,重投时结论可能变。**不要求通用静态分析**
 * (`docs/product-goals.md` 第七节的过度设计边界),只堵这一个具体证伪场景:
 * `if (!roundId)` 这类不读运行时状态的纯参数校验不受影响(条件里没有 `user.`/`player.`/`account.`)。
 */
function inlineStateChecksOutsideAllowList(before: string): string[] {
  const out: string[] = [];
  for (const m of before.matchAll(/\bif\s*\(/g)) {
    const cond = condAt(before, m.index! + m[0].length - 1);
    if (/\b(user|player|account)\s*\.\s*[A-Za-z_$][\w$]*/.test(cond)) {
      out.push(`if (${cond.trim().replace(/\s+/g, ' ').slice(0, 60)})`);
    }
  }
  return out;
}

test('每个下注入口都还挂着可玩性闸,且排在幂等短路之后(逐入口)', () => {
  let checked = 0;
  for (const p of providerKeys()) {
    const w = walletOf(p);
    if (!w) continue;
    for (const fn of betFnsOf(p, w.landing)) {
      const bet = fnBody(w.src, fn, `${p} 无缝钱包的下注函数 ${fn}`);
      const idem = bet.indexOf('findOwnTx(');
      const gate = bet.indexOf(`${w.gate}(`);
      assert.ok(idem >= 0, `${w.file}:${fn} 里找不到幂等锚 findOwnTx( —— 守卫会空转`);
      assert.ok(gate >= 0,
        `${w.file}:${fn} 不再调可玩性闸 \`${w.gate}\` —— 平台「停用」这款游戏之后玩家还能继续开新局`);
      assert.ok(idem < gate,
        `${w.file}:${fn} 的可玩性闸跑在幂等短路之前 —— 运营停用后,已受理的注重投会变成失败,与游戏方状态分叉`);
      checked += 1;
    }
  }
  assert.ok(checked >= 3, `前置断言:只核到 ${checked} 个下注入口,落点登记塌了`);
});

test('幂等短路之前只许参数校验与身份解析 —— 白名单外的任何调用都不许有(盘点 #5 起由黑名单换成白名单)', () => {
  let checked = 0;
  for (const p of providerKeys()) {
    const w = walletOf(p);
    if (!w) continue;
    const betFns = betFnsOf(p, w.landing);
    const fns = [...betFns, ...w.landing.payoutFns];
    assert.ok(fns.length >= 2, `${p} 登记的资金动词只有 ${fns.length} 个 —— 守卫会空转`);
    for (const fn of fns) {
      const body = fnBody(w.src, fn, `${p} 无缝钱包的 ${fn}`);
      const idem = body.indexOf('findOwnTx(');
      assert.ok(idem >= 0, `${w.file}:${fn} 里找不到幂等锚 findOwnTx( —— 这条资金路径没有幂等短路`);
      // 从函数签名之后切到幂等锚:签名本身(`export async function xxx(`)不算调用
      const before = body.slice(body.indexOf('{'), idem);
      const outside = callsOutsideAllowList(before, !betFns.includes(fn));
      assert.deepEqual(outside, [],
        `${w.file}:${fn} 在幂等短路**之前**调了白名单之外的 ${outside.join('、')} —— ` +
        '白名单外的调用默认按「会因当下状态而拒」处理:排在锚之前意味着一笔**已受理**的交易重投时会突然失败,' +
        '而对方那边这笔早已成局,两边状态永久分叉,且我方账目看起来完全正常。' +
        '真是参数校验 / 身份解析的话,加进 PRE_IDEM_ALLOWED 并写清为什么重投结论不变');
      // 内联判状态(N3):不调用任何函数、直接读 user./player./account. 字段分支,
      // 白名单函数扫描抓不到这种形状(2026-09-15 T01 关卡验收证伪时实撞,见上面函数注释)。
      const inlineState = inlineStateChecksOutsideAllowList(before);
      assert.deepEqual(inlineState, [],
        `${w.file}:${fn} 在幂等短路**之前**直接读运行时状态字段分支(${inlineState.join('、')})—— ` +
        '同一类风险:已受理的交易重投时可能因为此刻的状态突然被拒,而对方那边早已成局。' +
        '判状态挪到幂等锚之后(与 requireActive 同一条判据)');
      // 身份解析那一项是白名单里唯一「能顺手判状态」的:判状态那半单独钉死
      assert.doesNotMatch(before, /requireActive:\s*true/,
        `${w.file}:${fn} 在幂等短路之前用 requireActive: true 解析玩家 —— 运营中途封号时,已受理的注重投会被拒(盘点 #5)`);
      checked += 1;
    }
    // 下注入口:判状态挪到了幂等之后,**且真的还在判**(只钉「之前没有」的话,删掉整个判定照样绿)。
    // **逐入口**:合成「至少有一个入口还在判」的话,第二个入口删掉照样绿(纪律 ②⁷)。
    for (const fn of betFns) {
      const bet = fnBody(w.src, fn, `${p} 下注入口 ${fn}`);
      const after = bet.slice(bet.indexOf('findOwnTx('));
      assert.match(after, /\b[a-z]+AssertActive\(user\)/,
        `${w.file}:${fn} 在幂等短路之后不再判玩家状态 —— 被冻结的玩家可以照常开新注`);
    }
  }
  // 下限不写等号:cryptogame 3(1 下注 + 2 派彩/冲正)+ EliteHubz 7(2 下注 + 5 派彩/冲正)
  assert.ok(checked >= 7, `前置断言:只核到 ${checked} 个资金动词(两家应有 10 个),落点登记塌了`);
  // 白名单里的上下文准备函数内部不在上面的扫描面里 —— 它唯一可能判状态的地方单独钉
  const ctx = regionFrom(stripComments(readFileSync('src/integrations/elitehubz/wallet.ts', 'utf8')),
    'async function ehRefundCtx(', '\n}', 'ehRefundCtx 不判玩家状态');
  assert.doesNotMatch(ctx, /requireActive:\s*true/, 'ehRefundCtx 用 requireActive: true 解析玩家 —— 它排在退款族三个动词的幂等之前');
  // 数同类(纪律①):内联判状态的风险与 requireActive 同源,这个单独区域同样要钉(N3)。
  assert.deepEqual(inlineStateChecksOutsideAllowList(ctx), [],
    'ehRefundCtx 里直接读 user./player./account. 字段分支 —— 它排在退款族三个动词的幂等之前,同样的风险');
});

test('派彩 / 结算完成 / 冲正路径一次都不许查可玩性 —— 钱是玩家赢的', () => {
  let checked = 0;
  for (const p of providerKeys()) {
    const w = walletOf(p);
    if (!w) continue;
    for (const fn of w.landing.payoutFns) {
      const body = fnBody(w.src, fn, `${p} 无缝钱包的 ${fn}`);
      for (const g of [`${w.gate}(`, 'isGameAvailable(']) {
        assert.ok(!body.includes(g),
          `${w.file}:${fn}(钱进玩家口袋的路径)调了可玩性闸 \`${g}\` —— ` +
          '运营停用一款正有人在玩的游戏时,那一局玩家赢的钱会进不来,而账目看起来完全正常');
      }
      // 第二道,**用另一个原理算**(纪律「守卫与被验对象同源 = 断言恒真」):
      // 上面那条只认登记的闸名,绕开它的写法是在函数里就地 `getProviderGame` + 判 `.enabled`。
      // 这两个词在各家钱包里目前**只**出现在停用闸自己体内,所以派彩段里出现即违规。
      for (const g of ['getProviderGame(', '.enabled']) {
        assert.ok(!body.includes(g),
          `${w.file}:${fn} 里出现了 \`${g}\` —— 就地翻目录判停用与调闸是同一件事,同样会拦住玩家赢的钱`);
      }
      checked += 1;
    }
  }
  assert.ok(checked >= 4, `前置断言:只核到 ${checked} 个派彩/冲正动词(两家应有 4 个),落点登记塌了`);
});
