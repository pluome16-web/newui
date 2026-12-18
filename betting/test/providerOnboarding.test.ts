import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import { repoFiles } from './scanFiles';
import {
  PROVIDER_LANDINGS, providerConsts, providerKeys, landingOf, noneReason, stripComments,
} from './providerLandings';

/**
 * **接一家新供应商要动哪几处 —— 总守卫**(task-14,2026-09-04)。
 *
 * ## 它守的是什么(以及不守什么)
 *
 * 接入面已经有一批「每个 `*_PROVIDER` 常量都必须在这张表里」的动态枚举守卫,
 * 散在各自的测试文件里。**本文件不把它们重写一遍** —— 重复造守卫比缺守卫更糟,
 * 两份判据会漂。本文件守的是**跨表的事实**:
 *
 * ① `docs/integrations.md` 那份《接一家新供应商要动哪几处》清单,与下面的 `STEPS` **条目数相等、
 *    逐条逐字相等** —— 光写文档不算数,文档漂了会红;
 * ② 每一条登记的守卫**真的还在**(文件在、那条 `test()` 在);
 * ③ 每一条守卫**仍然是动态枚举**,没有退回「按厂商各写一份」——
 *    那正是盘点 #15 的病:标题写「三个下注入口」而只扫了两家,第四家漏加时全绿;
 * ④ **反方向**:仓库里凡是按供应商动态枚举的守卫,都必须出现在清单里 ——
 *    新写一道而不进清单的话,清单就从「全的」悄悄退化成「我记得的那些」;
 * ⑤ 四处**没有别的守卫在管**的落点(常量本身 / 落点登记 / 钱包回调路由 / 回归脚本)。
 *
 * ## 正确性怎么证明
 *
 * 往 `src/lib/providerGames.ts` 加一个假的 `export const QUARTUS_PROVIDER = 'quartus'`、
 * (⚠️ **别用 `'fourth'` 这个值** —— `providerRegistry` / `providerIntegrationSpec` 的几条用例
 * 拿它当「未登记供应商」的占位名,撞名会混进几条与本次证伪无关的红)
 * 别的什么都不做 → 清单里每一行都会有一条守卫红;**逐行补登记,红的条数逐条掉到 0**。
 * 那个循环就是「清单是全的」的证明,不是「我记得差不多是这些」。
 */

interface StepGuard {
  /** 守卫所在的测试文件(相对仓库根)。 */
  file: string;
  /** 那条 `test()` 的标题,**逐字**。改标题要回来改这里 —— 这是有意的:守卫消失过四次(纪律 ②ᵇ)。 */
  title: string;
}

interface Step {
  n: number;
  /** 与 `docs/integrations.md` 清单表第二列**逐字相等**。 */
  where: string;
  guards: StepGuard[];
}

const HERE = 'test/providerOnboarding.test.ts';

const STEPS: Step[] = [
  { n: 1, where: '`src/lib/providerGames.ts` 的 `*_PROVIDER` 常量',
    guards: [{ file: HERE, title: '①【清单 1】*_PROVIDER 常量:可枚举、值唯一、不许悄悄变少' }] },
  { n: 2, where: '`src/lib/providerCapabilities.ts` 的 `PROVIDER_CAPS`',
    guards: [{ file: 'test/providerCapabilities.test.ts', title: '**providerGames 里每个 *_PROVIDER 常量都必须在能力表里**(漏登记 = 走兜底,静默)' }] },
  { n: 3, where: '`src/integrations/providerRegistry.ts` 的 `PROVIDER_ADAPTERS`',
    guards: [
      { file: 'test/providerRegistry.test.ts', title: '**providerGames 里每个 *_PROVIDER 常量都在 PROVIDER_ADAPTERS 里**(漏登记 = 启动报「暂不支持」)' },
      // 分发结果的快照契约:登记表里多一家,这条就会红并要求把新那家的聚合器类名写进去 ——
      // 「登记了」和「分发到对的类上」是两件事,第二件只有快照能钉。
      { file: 'test/providerRegistry.test.ts', title: '**各家的启动适配器与原 switch 逐家相同**,且每次调用新建实例' },
    ] },
  { n: 4, where: '`src/lib/providerIntegrationSpec.ts` 的 `PROVIDER_FIELDS`',
    guards: [{ file: 'test/providerIntegrationSpec.test.ts', title: '**providerGames 里每个 *_PROVIDER 常量都在 PROVIDER_FIELDS 里**(动态枚举 · 逐个断言 · 不用 some)' }] },
  { n: 5, where: '`src/lib/providerIntegrationSpec.ts` 的 `OUTBOUND_CLASS`',
    guards: [
      { file: 'test/providerIntegrationSpec.test.ts', title: '**providerGames 里每个 *_PROVIDER 常量都在 OUTBOUND_CLASS 里有一段**(空对象也算,缺一段是「忘了想」)' },
      { file: 'test/schedulerOutbound.test.ts', title: '**每个 `<provider>-*` 任务都挂了 provider,且挂的就是前缀那一家**(动态枚举 · 逐个断言)' },
    ] },
  { n: 6, where: '`src/lib/providerConsoleSpec.ts` 的 `PROBE_SCOPE_OF`',
    guards: [{ file: 'test/providerConsole.test.ts', title: '探针档位:每个登记过的供应商都有一档(逐个断言),且每档都有文案' }] },
  { n: 7, where: '`src/lib/providerProbeSpec.ts` 的 `PROVIDER_PROBES`',
    guards: [{ file: 'test/providerProbe.test.ts', title: '**providerGames 里每个 *_PROVIDER 常量都在拨测登记表里**(加第四家常量不登记 → 这条红)' }] },
  { n: 8, where: '`src/lib/providerUnsupportedSpec.ts` 的 `UNSUPPORTED_SINKS`',
    guards: [{ file: 'test/providerUnsupported.test.ts', title: '**providerGames 里每个 *_PROVIDER 常量都在拒收登记表里**(加下一家常量不登记 → 这条红)' }] },
  { n: 9, where: '`test/providerLandings.ts` 的 `PROVIDER_LANDINGS`',
    guards: [{ file: HERE, title: '②【清单 9】每个 *_PROVIDER 常量都必须有落点登记,且登记里不许有多余的键' }] },
  { n: 10, where: '无缝钱包实现 + 单笔上限接线',
    guards: [
      { file: 'test/betLimits.test.ts', title: '每一家的无缝钱包都接了单笔上限,且真的会拒绝(按落点登记动态枚举)' },
      // 2026-09-15(战役「三方游戏修复」T01,裁决 D-256):钱包里的资金检查按落点表逐家要求 ——
      // 入账步骤逐项表态作废检查 / 无锚阈值检查、扣款判资金保护态。接一家新钱包漏挂任一道都会红。
      { file: 'test/walletFundGates.test.ts', title: '① 入账登记表与两家钱包源码逐项一致(作废检查 / 无锚阈值检查按表态,方向约束表态)' },
      { file: 'test/fundsHold.test.ts', title: '②③ 每家三方扣款都判保护态:幂等短路之后 · 回本家「不可用 / 冻结」那一档 · 不落低余额信号' },
      // 2026-09-19(战役「风控与审计整改」T12):钱包里每个直接记账的导出函数都要进资金入口登记表、八道闸各自表态;
      // 这条按供应商动态枚举,说得出是哪一家的哪个下注入口没登记(反向那条 C1 只说「没登记」,不认得供应商)。
      { file: 'test/fundsEntrances.test.ts', title: 'B6 三方钱包下注入口登记:PROVIDER_LANDINGS 里每家的每个下注入口都在资金入口登记表里,且挂了下注风控与单笔上限' },
    ] },
  { n: 11, where: '钱包回调的 API 路由',
    guards: [
      { file: HERE, title: '③【清单 11】每家的钱包回调路由真实存在;没有钱包的那家两处都要写 none' },
      // 2026-09-15(T01,D-256):回调路由进门之前的每条拒绝分支都经入站拒绝计数出口,按常量逐家要求登记。
      { file: 'test/providerInboundReject.test.ts', title: '**每个 *_PROVIDER 常量都在入站拒绝登记表里,且路由文件与「未实现动词」那张表是同一个**' },
    ] },
  { n: 12, where: '跟随对方目录的同步(打/清 `missingSince` 时间锚)',
    guards: [{ file: 'test/gameState.test.ts', title: '⑰ 状态链路必须有主动信号 —— 两条同步路径同口径,异常水位进降级判据' }] },
  { n: 13, where: '种子目录表(运行时常量 ↔ `prisma/seed.ts`)',
    guards: [
      { file: 'test/seedCatalogSync.test.ts', title: '每家登记的种子表都与运行时目录逐款一致(按落点登记动态枚举)' },
      { file: 'test/upstreamCatalogSync.test.ts', title: '有上游目录的那几家,种子表不覆盖已同步的名称(按落点登记动态枚举)' },
    ] },
  // 2026-09-04(盘点 #1):这一处从「要冲返佣」升级为「要走共用冲正件」——
  // 只数「冲没冲返佣」的话,少撤别的下游(实撞:返水)照样全绿。
  { n: 14, where: '「这一注不算数了」的路径要走共用冲正件(打码/经验/返佣/返水四样逐样表态)',
    guards: [{ file: 'test/referralReversal.test.ts', title: '**每条「这一注不算数了」的路径都必须走共用冲正件**(三方按落点登记动态枚举)' }] },
  { n: 15, where: '至少一个跑这家接入面的回归脚本',
    guards: [{ file: HERE, title: '④【清单 15】每家都登记了回归脚本,脚本真实存在且真的提到这一家' }] },
  { n: 16, where: '运营文案里点名这一家',
    guards: [{ file: 'test/betTriggerScope.test.ts', title: '这句话逐家点名三方供应商(按落点登记的 copyName 动态枚举)' }] },
];

const DOC = 'docs/integrations.md';
const read = (f: string) => readFileSync(f, 'utf8');

// ── 清单 ↔ 守卫:跨表事实 ────────────────────────────────────────────────────

test('清单与守卫条目数相等,且「要动的地方」逐条逐字相等(文档漂了会红)', () => {
  const table = regionFrom(read(DOC),
    '| # | 要动的地方 | 漏了会怎样(全都不报错) | 会红的守卫 |',
    '**没有的那一处怎么写。**',
    '接一家新供应商清单表');
  const rows = [...table.matchAll(/^\|\s*(\d+)\s*\|\s*(.+?)\s*\|\s*(.+?)\s*\|\s*(.+?)\s*\|\s*$/gm)];
  assert.ok(rows.length >= 10, `前置断言:清单表只解出 ${rows.length} 行,解析口径塌了(不是「清单变短了」)`);
  assert.equal(rows.length, STEPS.length,
    `《接一家新供应商要动哪几处》有 ${rows.length} 条,而 STEPS 有 ${STEPS.length} 条 —— ` +
    '两边必须一一对应,否则清单里会有没人守的条目、或守卫守着清单上没写的东西');
  for (const [i, s] of STEPS.entries()) {
    assert.equal(Number(rows[i][1]), s.n, `清单第 ${i + 1} 行的编号是 ${rows[i][1]},STEPS 是 ${s.n}`);
    assert.equal(rows[i][2], s.where,
      `清单第 ${s.n} 条的「要动的地方」与 STEPS 不一致:\n  文档:${rows[i][2]}\n  守卫:${s.where}`);
    // 最后一列必须点名这一条的守卫文件 —— 否则文档会指着一个早已改名的文件
    for (const g of s.guards) {
      assert.ok(rows[i][4].includes(g.file),
        `清单第 ${s.n} 条的「会红的守卫」没写 ${g.file}(实际写的是:${rows[i][4]})`);
    }
  }
});

test('每条登记的守卫都还在(文件在、那条 test 在)—— 守卫消失过四次,这次要有东西会红', () => {
  let checked = 0;
  for (const s of STEPS) {
    assert.ok(s.guards.length >= 1, `清单第 ${s.n} 条没有任何守卫 —— 那它就只是一句话`);
    for (const g of s.guards) {
      assert.ok(existsSync(g.file), `清单第 ${s.n} 条指着的守卫文件 ${g.file} 不存在`);
      // 找不到锚点会由 regionFrom 直接断言失败,并说清是哪个标题丢了(纪律 ②ᵃ)
      regionFrom(read(g.file), `test('${g.title}'`, null, `清单第 ${s.n} 条的守卫(${g.file})`);
      checked++;
    }
  }
  assert.ok(checked >= 17, `前置断言:只核到 ${checked} 条守卫,STEPS 塌了`);
});

test('每条登记的守卫仍然是动态枚举 —— 不许退回「按厂商各写一份」', () => {
  // 盘点 #15 的病:守卫按厂商各写一份 = 每加一家都要有人记得去加一条,而忘了的表现是全绿。
  // 判据钉「这段代码从枚举源取供应商」,而不是「它提到了三家的名字」。
  const MARKERS = [
    'providerConsts(', 'providerKeys(', 'PROVIDER_LANDINGS', 'landingOf(',
    'Object.keys(PROVIDER_FIELDS)', 'Object.entries(PROVIDER_ADAPTERS)',
    "matchAll(/export const \\w*_PROVIDER",
  ];
  let checked = 0;
  for (const s of STEPS) {
    for (const g of s.guards) {
      const src = read(g.file);
      const from = regionFrom(src, `test('${g.title}'`, null, `清单第 ${s.n} 条的守卫(${g.file})`);
      // 切到下一条 test 为止;没有下一条就到文件末尾
      const next = from.indexOf('\ntest(');
      const body = stripComments(next > 0 ? from.slice(0, next) : from);
      assert.ok(MARKERS.some((m) => body.includes(m)),
        `清单第 ${s.n} 条的守卫(${g.file} · ${g.title.slice(0, 30)}…)里没有任何动态枚举的痕迹 —— ` +
        '它可能被改回了写死三家的清单,那样第四家漏加时它照样全绿');
      checked++;
    }
  }
  assert.ok(checked >= 17, `前置断言:只核到 ${checked} 条守卫,STEPS 塌了`);
});

test('反方向:仓库里凡是按供应商动态枚举的守卫,都必须出现在清单里', () => {
  // 只有正方向的话,新写一道守卫而不进清单,清单就从「全的」悄悄退化成「我记得的那些」。
  const files = repoFiles(/^test\/.*\.test\.ts$/);
  assert.ok(files.length >= 100, `前置断言:只扫到 ${files.length} 个测试文件,扫描面塌了`);
  // 本批新文件必须在扫描面里(纪律 ②ᶻ″:按 git 跟踪状态取集合对新代码是瞎的)
  assert.ok(files.includes(HERE), `扫描面里没有本批新增的 ${HERE} —— repoFiles 又只列已跟踪文件了`);

  const listed = new Set(STEPS.flatMap((s) => s.guards.map((g) => g.file)));
  // 判据是「引了**供应商专属**的东西」,不是「引了这个文件」(2026-09-05 收窄)。
  // `providerLandings` 里还住着一个通用的 `stripComments` —— 只引它的守卫
  // (奖励分块那条)与供应商没有任何关系,按文件名判会把它误报进这张清单,
  // 而**红在正确的代码上比不扫更糟:它会被人关掉**(纪律「构建 = 会成功」那行的口径 a)。
  // 真正会枚举供应商的守卫,必然引下面这些名字之一,或者自己扫 `*_PROVIDER` 常量。
  // ⚠️ **第一条的 `\\w\*` 是故意的,别"修"它**:它匹配的是别的守卫**源码里那段正则的字面文本**,
  // 不是常量声明本身。改成 `\w*` 之后命中数从 12 掉到 6(2026-09-05 当场踩到),
  // 而掉下去的六个全是真的供应商守卫 —— 前置断言 `hits >= 8` 就是为此存在的。
  const DETECT = [/export const \\w\*_PROVIDER/, /\b(providerKeys|providerConsts|PROVIDER_LANDINGS|landingOf|noneReason)\b[^\n]*from '\.\/providerLandings'/];
  let hits = 0;
  for (const f of files) {
    if (f === HERE) continue; // 扫全仓的守卫要排除自己 —— 断言文本里就写着被扫的那些名字
    const src = read(f);
    if (!DETECT.some((re) => re.test(src))) continue;
    hits++;
    assert.ok(listed.has(f),
      `${f} 按供应商动态枚举,却没有出现在《接一家新供应商要动哪几处》里 —— ` +
      '清单要么补上它,要么说明为什么它不算「接一家要动的地方」');
  }
  assert.ok(hits >= 8, `前置断言:只识别出 ${hits} 个动态枚举的守卫文件,检测口径塌了`);
});

// ── 清单里由本文件直接守的四条 ────────────────────────────────────────────────

test('①【清单 1】*_PROVIDER 常量:可枚举、值唯一、不许悄悄变少', () => {
  const consts = providerConsts(); // 内含「扫到 ≥3 个」的前置断言
  const seen = new Map<string, string>();
  for (const c of consts) {
    assert.match(c.value, /^[a-z][a-z0-9]{2,}$/,
      `${c.name} 的值「${c.value}」不像供应商键(小写字母数字、至少三位)—— 它会成为幂等锚与各表的键`);
    const prev = seen.get(c.value);
    assert.ok(!prev, `${c.name} 与 ${prev} 的值都是「${c.value}」—— 两家共用一个键,登记表会互相覆盖`);
    seen.set(c.value, c.name);
  }
});

test('②【清单 9】每个 *_PROVIDER 常量都必须有落点登记,且登记里不许有多余的键', () => {
  for (const p of providerKeys()) landingOf(p); // 缺登记时 landingOf 自己会说清该去改哪儿
  const keys = new Set(providerKeys());
  for (const k of Object.keys(PROVIDER_LANDINGS)) {
    assert.ok(keys.has(k),
      `PROVIDER_LANDINGS 里的「${k}」在 providerGames.ts 里没有对应的 *_PROVIDER 常量 —— ` +
      '键拼错了,或那家已经下架而登记没跟(留着的话下面几条守卫会去核一个不存在的供应商)');
  }
});

test('③【清单 11】每家的钱包回调路由真实存在;没有钱包的那家两处都要写 none', () => {
  for (const p of providerKeys()) {
    const l = landingOf(p);
    const noWallet = noneReason(l.wallet, `${p} 的 wallet`);
    const noRoute = noneReason(l.walletRoute, `${p} 的 walletRoute`);
    // 两处必须同进同退:只写一半的形态是「钱包实现在、路由没接」,对方回调 404 而我方毫无察觉
    assert.equal(Boolean(noWallet), Boolean(noRoute),
      `${p}:wallet 与 walletRoute 一个写了落点、一个写了 none —— ` +
      '钱包实现在而路由没接(或反过来)是静默故障:对方回调 404,我方这边什么都不会发生');
    if (noRoute) continue;
    const route = l.walletRoute as string;
    assert.ok(existsSync(route), `${p} 登记的钱包回调路由 ${route} 不存在 —— 路由改名了,登记要跟`);
    const src = stripComments(read(route));
    assert.ok(src.length > 200, `${p} 的钱包回调路由 ${route} 剥完注释内容过短 —— 守卫会空转`);
    assert.match(src, /export (async function|const) (POST|GET)/,
      `${p} 登记的 ${route} 不是一个真的路由文件(没有 POST/GET 导出)`);
  }
});

test('④【清单 15】每家都登记了回归脚本,脚本真实存在且真的提到这一家', () => {
  for (const p of providerKeys()) {
    const l = landingOf(p);
    if (noneReason(l.e2e, `${p} 的 e2e`)) continue;
    const script = l.e2e as string;
    // 「指着不存在文件的『已测』比写『未测』更糟」——纪律 ②ᵇ,本项目已实撞四次
    assert.ok(existsSync(script), `${p} 登记的回归脚本 ${script} 不存在 —— 脚本删了/改名了,而登记还写着它跑过`);
    const src = stripComments(read(script));
    const betFn = typeof l.betFn === 'string' ? l.betFn : null;
    const wallet = typeof l.wallet === 'string' ? l.wallet.replace(/^src\//, '@/') : null;
    const hit = src.includes(p) || (betFn ? src.includes(betFn) : false) || (wallet ? src.includes(wallet) : false);
    assert.ok(hit,
      `${p} 登记的回归脚本 ${script} 里既没出现供应商键、也没出现它的钱包模块或下注函数 —— ` +
      '这条登记只是看起来有覆盖');
  }
});
