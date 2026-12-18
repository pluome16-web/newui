import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import { regionFrom, fnBody } from './sliceAt';
import { providerKeys, landingOf, noneReason, betFnsOf } from './providerLandings';
import { evaluateFundsHold, type FundsHoldReason } from '../src/lib/fundsHoldSpec';

// 「资金保护态」这条链的守卫(T08,PRD `2026-09-05-elitehubz-production-readiness` §3.3)。
//
// ── 为什么每个读方各钉一条,不合并 ──────────────────────────────────────────
// 这条链的读方:提现入口 / 每家三方扣款 / 本站下注(自研游戏、六合彩,2026-09-19 起)/ 后台+玩家端展示,
// **少一个这条链就是断的**。写成「任一文件命中即通过」的话,删掉其中一处照样绿 ——
// 而那正是「后台显示已冻结、玩家照样能提」的形态(纪律 ②⁷:
// 一条断言盖多个同类落点,守的就从「每一处」悄悄变成了「还剩至少一处」)。
//
// 判定层自己的行为断言在 `test/fundsHoldSpec.test.ts`;这里钉的是**接线**
// (纪律 ②⁗:纯函数守卫不覆盖接线,函数写对、接错地方,故障形态一模一样)。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 去掉行注释与块注释:守卫要看的是代码,不是解释代码的话(纪律 ②′)。 */
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

// ── 读方 ①:提现入口 ────────────────────────────────────────────────────────

test('① 提现入口判保护态,且拒绝抛 `WithdrawalError`(不是裸 Error)', () => {
  const body = regionFrom(
    strip(read('src/lib/withdrawals.ts')),
    'export async function requestWithdrawal(',
    'export async function approveWithdrawal(',
    '① 提现入口',
  );
  assert.match(body, /await fundsHoldOf\(/,
    'requestWithdrawal 里没有那道闸 —— 冻结标记写下去了、提现照样能提,'
    + '而后台显示「已冻结」、告警也发了:看起来正常而实际不设防');
  // 拒绝**必须**是 DomainError 子类:裸 Error → HTTP 500 +「服务器错误,请稍后重试」,
  // 真原因被吞掉,还把一批正常拒绝灌进监控面的服务器错误率。
  assert.match(body, /if \(await fundsHoldOf\([^)]*\)\) throw new WithdrawalError\(/,
    '保护态的拒绝没有抛 WithdrawalError —— 玩家会看到「服务器错误」而不是原因');
  // 位置:必须在建单事务**之前**(闸放在事务里也对,但那时它已经排在别的动作后面)。
  assert.ok(body.indexOf('fundsHoldOf(') < body.indexOf('prisma.$transaction'),
    '那道闸排在了建单事务之后 —— 提现单已经建出来才拒,冻结的钱要靠冲正退回去');
});

// ── 读方 ②③:每一家三方钱包的扣款(从 `PROVIDER_LANDINGS` 循环)──────────────
//
// 2026-09-15(战役「三方游戏修复」T01 · 盘点 #26 前半):原来是 ② EliteHubz / ③ cryptogame **按文件名手写两条**,
// 第三家接入不挂这道闸也不红。现在逐家循环,且**每家回什么码**由下面这张表逐家表态 ——
// 表里缺一家同样红(不许「没登记就跳过」)。两家的码与理由原样搬过来,一个字没改:
//   · EliteHubz 回 202(玩家不可用):回 -1/500 的话对方只知道「我方出错了」会一直重试,而真原因对谁都不可见;
//   · cryptogame 回 1011(账户冻结):对方处置正是「终止会话并提示联系客服」。别回 1001(会把玩家指去充值,
//     而充值解不开这种冻结)、别回 1002(会直接把他踢出会话)。
const HOLD_REJECT: Record<string, { throwShape: RegExp; label: string }> = {
  elitehubz: { throwShape: /if \(await fundsHoldOf\([^)]*\)\) \{\s*throw new EhWalletError\(EhCode\.PLAYER_INACTIVE/, label: '202 玩家不可用' },
  cryptogame: { throwShape: /if \(await fundsHoldOf\([^)]*\)\) \{\s*throw new CgWalletError\(CgError\.ACCOUNT_FROZEN/, label: '1011 账户冻结' },
};

test('②③ 每家三方扣款都判保护态:幂等短路之后 · 回本家「不可用 / 冻结」那一档 · 不落低余额信号', () => {
  let checked = 0;
  for (const p of providerKeys()) {
    const l = landingOf(p);
    if (noneReason(l.wallet, `${p} 的 wallet`)) continue;
    const expect = HOLD_REJECT[p];
    assert.ok(expect, `${p} 没在 HOLD_REJECT 里表态保护态回什么码 —— 新接的一家,扣款挂没挂这道闸没人核过`);
    // **逐下注入口**(2026-09-15 T07 起):一家可以不止一个下注入口(EliteHubz 的 BetNSettle),只钉 `betFn` 的话第二个入口没人查。
    for (const fn of betFnsOf(p, l)) {
      const body = fnBody(strip(read(l.wallet as string)), fn, `②③ ${p}.${fn} 下注入口`);
      const gate = body.indexOf('fundsHoldOf(');
      assert.ok(gate >= 0, `${p}:${fn} 里没有那道闸 —— 挂着保护态的玩家在三方厅照样下注`);
      // **幂等短路之后**(与上限闸、停用闸同一口径):运营中途挂上保护态时,
      // 一笔已受理的注重投仍要回首次结果,否则我方报错而对方已成局,两边永久分叉。
      const idem = body.indexOf('findOwnTx(');
      assert.ok(idem >= 0, `${p}.${fn}:下注函数里找不到幂等锚 findOwnTx( —— 守卫失去参照物`);
      assert.ok(gate > idem, `${p}.${fn}:那道闸排在了幂等短路之前 —— 已受理的注重投会突然开始报错,与对方永久分叉`);
      assert.match(body, expect.throwShape, `${p}.${fn}:保护态没有回 ${expect.label}`);
      // ⚠️ **不许顺手落低余额信号**:它会让玩家页面退全屏 + 弹充值,而充值解不开这种冻结。
      const tail = body.slice(gate, gate + 400);
      assert.doesNotMatch(tail, /recordLowBalance/,
        `${p}.${fn}:保护态那道闸旁边落了低余额信号 —— 玩家会看到「去充值」的弹窗,而他充多少都还是被拒`);
      checked += 1;
    }
  }
  // 下限不写等号:cryptogame 1 + EliteHubz 2
  assert.ok(checked >= 3, `前置断言:只核到 ${checked} 个下注入口,落点登记塌了 —— 不是「三方少了几家」`);
  // 反向:表里不许有死条目(常量删了表要跟)
  const live = new Set(providerKeys());
  for (const k of Object.keys(HOLD_REJECT)) assert.ok(live.has(k), `HOLD_REJECT 里的 ${k} 不是在册供应商 —— 死条目`);
});

// ── 读方 ②′:本站自己的下注(自研游戏 / 六合彩)──────────────────────────────
//
// 2026-09-19 PO 定(选项 A):保护态原来只拦提现与三方下注,玩家页面、拒绝原文、AI 客服知识库却都说
// 「提现与下注都不可用」。缺口落在「来历不明入账」那一档 —— 余额是正的,放它在本站游戏下注,
// 那笔钱会变成流水、再变成推荐人可提走的佣金(推广日结与返水共用同一份流水汇总,含自研局与六合彩)。
// **逐条各钉一条**(纪律 ②⁷);行为侧由 `scripts/e2e-funds-hold-bets.ts` 两条路径各走一遍(纪律 ②ˣ)。
const OWN_BET_PATHS: { label: string; file: string; fn: string; domainError: string }[] = [
  { label: '自研游戏', file: 'src/games/engine.ts', fn: 'playGame', domainError: 'GameError' },
  { label: '六合彩', file: 'src/lib/lottery.ts', fn: 'placeBets', domainError: 'LotteryError' },
];

for (const p of OWN_BET_PATHS) {
  test(`②′ ${p.label}下注判保护态:事务内 · 紧跟账户状态闸 · 记账之前 · 拒绝透得出原文`, () => {
    const body = fnBody(strip(read(p.file)), p.fn, `②′ ${p.label} ${p.fn}`);
    const gate = body.indexOf('fundsHoldOf(');
    assert.ok(gate >= 0, `${p.file}#${p.fn} 里没有那道闸 —— 挂着保护态的玩家在${p.label}照样下注,而玩家页面说「下注暂不可用」`);
    assert.match(body, /if \(await fundsHoldOf\(tx, args\.userId\)\) throw new BetGateError\(FUNDS_HOLD_PLAYER_MESSAGE\)/,
      `${p.label}:闸的形状不对 —— 必须读事务客户端 tx、命中即抛 BetGateError 并用那句统一的玩家原文`);
    // 事务内:getCurrentUser 在事务外读状态,运营中途挂上保护态时,事务外那一眼是旧的(与 assertUserActive 同一条 TOCTOU 口径)。
    const tx = body.indexOf('prisma.$transaction(');
    assert.ok(tx >= 0 && gate > tx, `${p.label}:那道闸不在下注事务里 —— 请求中途挂上的保护态拦不住`);
    const active = body.indexOf('assertUserActive(');
    assert.ok(active >= 0 && gate > active, `${p.label}:那道闸没排在 assertUserActive 之后 —— 守卫失去参照物,或位置挪了`);
    const post = body.indexOf('postJournal(');
    assert.ok(post >= 0 && gate < post, `${p.label}:那道闸排在了记账之后 —— 钱已经扣了才拒`);
    // BetGateError 必须被翻成本路径的 DomainError 子类,否则接口层当未预期异常 → HTTP 500「服务器错误」,原因被吞。
    assert.match(body, new RegExp(`if \\(e instanceof BetGateError\\) throw new ${p.domainError}\\(e\\.message\\)`),
      `${p.label}:BetGateError 没被翻成 ${p.domainError} —— 玩家会看到「服务器错误」而不是「账户处于资金保护中」`);
  });
}

// 反向(与上面那张表无关):凡是在下注事务里查了账户状态(`assertUserActive`)的函数,**必须同时查保护态**。
// 今天 `assertUserActive` 的调用方全是下注入口(自研 / 六合彩 / 两家三方,共五个函数);新加一条下注路径照抄
// 账户状态闸却漏了保护态,这里会点名。真有一个不是下注的调用方要加进来,在这里加一张登记表并写明理由,别改判据。
test('②″ 反向:调了 assertUserActive( 的每个导出函数都调了 fundsHoldOf(', () => {
  const callers: string[] = [];
  for (const f of repoFiles(/^src\/.*\.tsx?$/)) {
    const src = strip(read(f));
    if (!src.includes('assertUserActive(') || f === 'src/lib/betGate.ts') continue;
    // 按「导出函数」切段(不用 fnBody:它对短函数有长度下限,而这里要扫文件里的每一个导出函数)
    const starts = [...src.matchAll(/export async function (\w+)/g)];
    for (const [k, m] of starts.entries()) {
      const body = src.slice(m.index, starts[k + 1]?.index ?? src.length);
      if (!body.includes('assertUserActive(')) continue;
      const key = `${f}#${m[1]}`;
      callers.push(key);
      assert.ok(body.includes('fundsHoldOf('),
        `${key} 查了账户状态却没查资金保护态 —— 挂着保护态的玩家从这条路照样能下注`);
    }
  }
  // 前置断言:扫描面塌了(改名 / 挪目录)会让这条恒真。今天是五个(自研 1 + 六合彩 1 + cryptogame 1 + EliteHubz 2),下限不写等号
  assert.ok(callers.length >= 4, `前置断言:只找到 ${callers.length} 个调用方(${callers.join(', ')}),扫描面塌了`);
  for (const must of ['src/games/engine.ts#playGame', 'src/lib/lottery.ts#placeBets']) {
    assert.ok(callers.includes(must), `前置断言:${must} 不在扫描结果里 —— 本批的代表性落点没被扫到`);
  }
});

// ── 读方 ④:后台看得见 + 能解除 ─────────────────────────────────────────────

test('④a 后台看得见谁被冻着:用户详情「资金保护」一格,走状态标签注册表', () => {
  // 勘误(2026-10-04,PRD user-list-funds §3.3):原钉「用户列表有『资金保护』这一列」。PO 当日定把这一列收进用户详情
  // (列表只留资金相关),所以按守卫退休条款 ① 改钉它现在的落点 —— 详情「概览」那一格,守的事不变:运营看得见、配色走注册表、没挂时有占位。
  // 列表不许再回流这一列由 `adminDesign.test.ts` 样板间的禁回流名单钉着。
  const src = read('src/app/admin/users/Profile360Drawer.tsx');
  const cell = regionFrom(src, "key: 'fundsHold', label: '资金保护'", "key: 'status'", '资金保护一格');
  assert.match(cell, /fundsHoldStatusKey\(user\.fundsHoldReason\)/,
    '这一格没走 `fundsHoldStatusKey` —— 页面自配色/自拼文案的话,同一状态在两处长得不一样');
  // 没挂时**渲染占位**,不是整个消失:一格里元素的数量随数据变,行高就逐行不同
  //(后台规范「整页看着乱」的头号根因)。
  assert.match(cell, /: <Text type="secondary">—<\/Text>/,
    '没挂保护态时那一格整个空了 —— 要渲染「—」占位');
  // 读侧真的把它吐出来了(接口不给的话,页面那一列恒为空而代码看起来完全正常)。
  assert.match(read('src/lib/adminUserList.ts'), /fundsHoldReason: u\.fundsHoldReason/,
    '列表读侧没有把 fundsHoldReason 放进响应体 —— 那一列恒空,零报错');
});

test('④b 后台详情抽屉能解除:二次确认 + 原因必填 + 服务端校验 + 写审计', () => {
  const drawer = read('src/app/admin/users/Profile360Drawer.tsx');
  assert.match(drawer, /action: 'releaseFundsHold'/, '抽屉里没有解除入口 —— 无锚入账那一档永不自动解除,没有它就永远解不开');
  // **顺序承重**:antd 会把 `span` 夹到当前行剩余的列数上,所以这一格必须紧跟在同样
  // `span: 2` 的「玩家编号」之后 —— 排在只占一列的「状态」后面时会被静默夹成 1 列,
  // 和状态挤在同一行(不报错、不警告,实机截图才看得见)。
  {
    const at = (k: string) => drawer.indexOf(`key: '${k}'`);
    assert.ok(at('no') >= 0 && at('fundsHold') >= 0 && at('status') >= 0, '抽屉里少了这三格中的某一格');
    assert.ok(at('no') < at('fundsHold') && at('fundsHold') < at('status'),
      '「资金保护」这一格没有紧跟在 span:2 的「玩家编号」之后 —— `span: 2` 会被 antd 夹成 1 列,'
      + '和别人挤在同一行,而 typecheck 与单测都看不见');
  }
  assert.match(drawer, /okButtonProps=\{\{ danger: true, disabled: !holdNote\.trim\(\) \}\}/,
    '解除弹窗没有「原因空就不给点」—— 这是不可逆动作,后台弹层选型表要求二次确认 + 原因必填');
  // **真正的校验在服务端**:前端禁用只是省一次往返(直接打接口就绕过去了)。
  const svc = regionFrom(strip(read('src/lib/fundsHold.ts')),
    'export async function releaseFundsHold(', null, '④b 解除服务层');
  assert.match(svc, /const note = args\.note\.trim\(\);\s*if \(!note\) throw new FundsHoldError\(/,
    '服务端没有校验原因非空(含纯空白)—— 只在前端拦等于没拦,而事后追责唯一能问的就是它');
  assert.match(svc, /action: 'user\.funds_hold\.release'/, '人工解除没有写审计 —— 放行了谁、为什么,事后查不出来');
  assert.match(svc, /tenantId: args\.tenantId/, '解除没有带租户作用域 —— 跨租户能解别人家的玩家');
  // 权限:`users.manage`,不是 `users.view`(能查看 ≠ 能放行)。
  const route = strip(read('src/app/api/admin/users/route.ts'));
  const post = regionFrom(route, 'export async function POST(', null, '④b 解除接口');
  assert.match(post, /adminScope\('users\.manage'/,
    '解除走的不是 users.manage —— 只读运营点得动一个能放钱走的按钮');
  // zod 定义在模块级(POST 之外),所以这条扫整份路由,不扫 POST 那一段。
  assert.match(route, /z\.literal\('releaseFundsHold'\)[^\n]*note: z\.string\(\)\.trim\(\)\.min\(1/,
    '接口没有把原因收成必填 —— 前端那个禁用按钮直接打接口就绕过去了');
});

test('④c 玩家账户页有一行状态,说清提现与下注不可用', () => {
  const page = read('src/app/(member)/account/page.tsx');
  // **连开头那个 `{` 一起钉**:只匹配 `user.fundsHoldReason &&` 的话,
  // 有人在前面加一个 `false &&` 把它关掉,守卫照样绿(证伪当场撞到)。
  assert.match(page, /\{user\.fundsHoldReason && \(/,
    '玩家账户页没有那一行、或那一行的渲染条件被改掉了 —— '
    + '玩家只会在提现页和游戏里各撞一次墙,而账户页看起来一切正常');
  assert.match(page, /账户处于资金保护中/, '那一行没说清账户处于什么状态');
  assert.match(page, /提现与下注暂不可用/, '那一行没说清哪两件事做不了 —— 玩家会反复去试');
  // 玩家端不许写裸十六进制(Aurora 规范)。
  const block = regionFrom(page, 'user.fundsHoldReason &&', '移动端的用户卡', '④c 玩家状态行');
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,8}\b/, '玩家状态行写了裸色值 —— 颜色一律走 `--au-*` 令牌');
  assert.match(block, /var\(--au-/, '玩家状态行没有用 `--au-*` 令牌');
});

// ── 文案:不许指方位(FP-04)────────────────────────────────────────────────

test('⑤ 保护态的玩家文案说得出入口的名字,且不出现方位词', () => {
  const spec = read('src/lib/fundsHold.ts');
  assert.match(spec, /FUNDS_HOLD_PLAYER_MESSAGE[\s\S]{0,200}?联系在线客服/,
    '共用文案没说「联系在线客服」—— 拒绝了却不告诉玩家下一步找谁');
  // **方位在这个项目里是随屏宽变的量,而服务端不知道屏宽**:客服悬浮球在 <1024px
  // 被摁住,移动端右下角根本没有那个按钮。这条把整条链上的玩家可见文案一起扫了。
  const targets = [
    'src/lib/fundsHold.ts',
    'src/app/(member)/account/page.tsx',
    'src/app/admin/users/Profile360Drawer.tsx',
  ];
  // 扫的是**代码里的文案**,不扫注释 —— 本文件与 `fundsHold.ts` 的注释里正解释着
  // 「移动端右下角没有那个按钮」,连注释一起扫的话守卫会红在一段解释它自己的话上
  //(纪律 ②ʸ:扫描器分不出「主张」和「对主张的引用」)。
  for (const f of targets) {
    for (const dir of ['右下角', '左下角', '右上角', '左上角']) {
      assert.ok(!strip(read(f)).includes(dir),
        `${f} 里出现了方位词「${dir}」—— 方位随屏宽变,而这些文案由服务端产出,说不出一个对所有屏宽都成立的方位`);
    }
  }
});

// ── 单口:那三列的写动作只在 fundsHold.ts ───────────────────────────────────

test('⑥ `fundsHoldReason/At/By` 的**落库写动作**只出现在 `fundsHold.ts`', () => {
  // 判据只看**真正落库的那几段**(`data: { … }`),照 `identitySpec` 的既有写法。
  // 整份文件扫字段名的话会红在两处完全正确的代码上:`select: { fundsHoldAt: true }`
  // 这类查询形状,以及后台页把列表行的那三格清成 null 的 **React state 更新** ——
  // 而「红在正确的代码上比不扫更糟」,它会被人关掉。
  const COLS = /\bfundsHold(?:Reason|At|By)\s*:/;
  const writesOf = (src: string) => [...strip(src).matchAll(/data:\s*\{([^{}]*)\}/g)]
    .map((m) => m[1]).filter((w) => COLS.test(w));

  const files = repoFiles(/^(src|scripts)\/.*\.tsx?$/);
  assert.ok(files.length >= 200, `扫描面只有 ${files.length} 个文件 —— 守卫在空转`);
  assert.ok(files.includes('src/lib/fundsHold.ts'),
    '本批新文件不在扫描面里 —— 按 git 跟踪状态取集合的老坑(纪律 ②ᶻ″)');

  // **正向对照**:检测器在唯一的写入口上必须真的命中。少了这一条,
  // 哪天 `data: {}` 的形状变了(嵌套、换行、改名),下面那条会变成恒真的空扫描。
  assert.ok(writesOf(read('src/lib/fundsHold.ts')).length >= 3,
    '检测器在 `fundsHold.ts` 自己身上都没命中 —— 它已经扫不到落库写了,下面那条断言是恒真的');

  // 豁免**逐条写清理由**,不用注释豁免(注释豁免随手可加 = 等于没有守卫)。
  // 每条都要指向一个真实存在的文件,否则改名之后豁免会静默扩大成「那个文件随便写」。
  // 2026-09-06(T22):`scripts/e2e-elitehubz.ts` 的豁免**已删除**。它当初存在的理由是
  // 「生产侧没有写 `negative_balance` 的路径,㉖ 只能靠夹具直接写库造初始状态」——
  // 写方补上之后 ㉖ 改走真路径(下注 → 派彩 → 对方取消整局),豁免就不该继续留着:
  // 留着的话,哪天真路径断了,㉖ 会用夹具写出来的假初始状态继续全绿。
  const EXEMPT: Record<string, string> = {
    'src/lib/fundsHold.ts': '唯一的写入口,本守卫要求的就是它',
  };
  for (const f of Object.keys(EXEMPT)) {
    assert.ok(files.includes(f), `豁免指向一个不存在的文件 ${f} —— 改名之后豁免会静默扩大`);
  }

  const offenders: string[] = [];
  for (const f of files) {
    if (EXEMPT[f]) continue;
    for (const w of writesOf(read(f))) offenders.push(`${f}: ${w.trim().slice(0, 70)}`);
  }
  assert.deepEqual(offenders, [],
    '有人绕过 `fundsHold.ts` 直接把那三列写进库 —— 绕过它的形态是'
    + '「后台显示已解除,而提现还在被拒」,两边代码单看都对');
});

// ⑦「判定层 `evaluateFundsHold` 只有 `fundsHold.ts` 一个调用方」已并进 test/singleSiteRegistry.test.ts G2-09
// (2026-09-11 T09,精确模式)。原站点没有自己的前置断言(靠兄弟测试),并表后那一行有了自己的已知实例。

// ── 抵平自动解除:三条入账路径逐条钉 ────────────────────────────────────────

test('⑧ 三条入账路径**各自**调了自动解除,且都在事务里', () => {
  const src = strip(read('src/lib/deposits.ts'));
  // 三条路各切一段单独断言 —— 合成「文件里出现过 clearFundsHoldOnCredit」的话,
  // 漏掉其中一条照样绿,而漏掉的那条上的玩家会永远冻着(纪律 ②⁷)。
  const paths: [string, string, string][] = [
    ['确认到账入账', 'export async function confirmCryptoDeposit(', 'export async function creditCryptoTransfer('],
    ['扫链入账', 'export async function creditCryptoTransfer(', 'async function noteIfDuplicateArrival('],
    ['法币入账', 'export async function creditFiatDeposit(', 'export async function reverseDeposit('],
  ];
  for (const [label, start, end] of paths) {
    const body = regionFrom(src, start, end, `⑧ ${label}`);
    assert.match(body, /await clearFundsHoldOnCredit\(tx, \{/,
      `${label}这条路没调自动解除(或没传事务客户端)—— 走这条路充值的玩家把欠款还清了也永远解不开,`
      + '而另外两条路的玩家好好的,零报错');
  }
});

test('⑨ 自动解除只解除、绝不挂上,且 `unanchored_credit` 不被它解开', () => {
  const svc = regionFrom(strip(read('src/lib/fundsHold.ts')),
    'export async function clearFundsHoldOnCredit(', 'export async function releaseFundsHold(',
    '⑨ 自动解除');
  // 没挂保护态就短路 —— 「进保护态」不是入账路径的职责(那是扣款侧的事)。
  assert.match(svc, /if \(!current\) return null;/,
    '入账路径没有短路掉「没挂保护态」的人 —— 纯层的进入分支会在这里可达,'
    + '于是一笔没充够的充值反而会把玩家冻上');
  assert.match(svc, /if \(verdict\.next !== 'clear'\) return null;/,
    '入账路径没有只认 clear 裁决');
  // `unanchored_credit` 永不自动解除 —— 这条由**纯层**保证,这里用行为再钉一次:
  // 只钉源码的话,纯层哪天改了口径这里不会响(纪律 ②ˣ:grep 证明不了符号此刻指什么)。
  for (const balance of [0n, 1n, 100_000n]) {
    assert.equal(
      evaluateFundsHold({
        balanceCents: balance, negativeBalanceThresholdCents: 0n,
        currentReason: 'unanchored_credit', event: 'credit',
      }).next,
      'unchanged',
      `充到余额 ${balance} 分之后,无锚入账那一档被自动解开了 —— `
      + '玩家充一笔钱就能把「对方凭空发的钱要人工看」这件事冲掉',
    );
  }
});

test('⑩ 非空原因下,裁决与阈值无关(钉住自动解除那里传的 0n 不是兜底)', () => {
  // `clearFundsHoldOnCredit` 给纯层传 `negativeBalanceThresholdCents: 0n`,理由是
  // 阈值只参与「进保护态」那一支、而那一支要求 `currentReason === null`(已被短路掉)。
  // 这条把那个理由变成会红的东西:纯层哪天让阈值参与到非空原因的裁决里,这里当场红。
  const reasons: FundsHoldReason[] = ['negative_balance', 'unanchored_credit'];
  const thresholds = [0n, -1n, -10_000n, -1_000_000n];
  const balances = [-500_000n, -1n, 0n, 1n, 500_000n];
  for (const currentReason of reasons) {
    for (const balanceCents of balances) {
      const base = evaluateFundsHold({
        balanceCents, negativeBalanceThresholdCents: 0n, currentReason, event: 'credit',
      });
      for (const t of thresholds) {
        assert.deepEqual(
          evaluateFundsHold({ balanceCents, negativeBalanceThresholdCents: t, currentReason, event: 'credit' }),
          base,
          `原因=${currentReason} 余额=${balanceCents} 时,阈值 ${t} 改变了裁决 —— `
          + '`clearFundsHoldOnCredit` 传的 0n 从"证明不参与"变成了"兜底",那里必须改成取真阈值',
        );
      }
    }
  }
});
