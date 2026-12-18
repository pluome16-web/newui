import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordWagering } from '../src/lib/bonus';
import { WAGER_FULL_BPS, wagerContribOf, type WagerScopeV2 } from '../src/lib/wagerVenueSpec';

// 打码贡献改「实时读配置」(战役 2026-09-09,PRD `2026-09-09-wagering-live-config`)。
//
// 缘起是 PO 的一次实机:15:54 配好系数 → 15:55 发奖金 → **15:57 配打码贡献**,晚了
// 1 分 41 秒,于是那笔奖金**永远**按旧值算,而界面上完全看不出来。改法是推进侧不再读
// 发放时冻结在奖金上的快照,改读**租户当前配置**(由调用方在打开下注事务之前解析好传入)。
//
// 这个文件钉四类东西:
//  ① 🔴 **三档取数各一条,不许合并** —— 三档在返回值上一模一样(都可能是 100%);
//  ② 🔴 **逐笔算** —— 同一次下注的循环里两种来源并存,提到循环外会把 `null` 那档吃掉;
//  ③ **历史不动** —— 改配置后已有进度与已写的流水逐位不变(PO 定的原则,本战役最承重的一条);
//  ④ **老格式兼容真的删干净了**,且**没有误删**撞名的与仍有活消费方的;
//  ⑤ 🔴 **四个下注调用点各自真的把当前配置传下去了**(T02 接线)——**四条,不许合并**:
//     合成一条 `some(…)` 的话,删掉其中一个通道的接线照样绿,而那条通道的玩家
//     从此恒按 100% 打码(奖金比应有的更容易打完,钱往外),别的通道完全正常。

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
const BONUS = 'src/lib/bonus.ts';

// ── 假事务:让断言落在**行为**上,而不是 grep 源码 ──────────────────────────────
//
// `recordWagering` 除奖金行外不发任何查询,所以喂一个假 tx 就能整段跑起来 ——
// 这比 grep 强的地方在于:把 `contribBps` 提到循环外、把进度改成重算,**源码守卫都抓不到**
// (符号还在、拼写还对),而这里的数会当场变。
interface FakeGrant {
  id: string; wageringRequiredCents: bigint; wageringProgressCents: bigint;
  wageringGameScope: unknown; expiresAt?: Date;
}
interface Captured {
  /** 逐笔奖金的进度写入(奖金 id → 写进去的值)。 */
  updates: Array<{ id: string; progress: bigint }>;
  /** 逐笔流水行(WagerEntry 的 INSERT 参数)。 */
  entries: Array<{ grantId: string; progressCents: bigint; consumed: bigint; contribBps: number }>;
  /** 锁那一条 SQL 的原文 —— 用来钉「只捞 ACTIVE」。 */
  lockSql: string;
  warns: string[];
}

function fakeTx(grants: FakeGrant[], cap: Captured) {
  const rows = grants.map((g) => ({
    ...g,
    tenantId: 'T', userId: 'U', currency: 'USD', amountCents: 10_000n, maxConvertCents: null,
    campaignId: null, sourceType: 'manual', status: 'ACTIVE',
    expiresAt: g.expiresAt ?? new Date(Date.now() + 86_400_000),
  }));
  return {
    $queryRaw: (strings: TemplateStringsArray) => {
      cap.lockSql = strings.join('?');
      return Promise.resolve(rows.map((r) => ({ id: r.id })));
    },
    $executeRaw: (_s: TemplateStringsArray, ...v: unknown[]) => {
      // 参数序:id, tenantId, userId, refKey, grantId, progressCents, stakeConsumedCents, contribBps
      cap.entries.push({
        grantId: v[4] as string, progressCents: v[5] as bigint,
        consumed: v[6] as bigint, contribBps: v[7] as number,
      });
      return Promise.resolve(1);
    },
    bonusGrant: {
      findMany: () => Promise.resolve(rows),
      update: (a: { where: { id: string }; data: { wageringProgressCents: bigint } }) => {
        cap.updates.push({ id: a.where.id, progress: a.data.wageringProgressCents });
        return Promise.resolve(rows.find((r) => r.id === a.where.id));
      },
    },
  };
}

/** 跑一笔注,回收捕获。`config` 就是 `recordWagering` 那个必填属性。 */
async function bet(a: {
  grants: FakeGrant[]; amount: bigint; gameCode: string;
  venueKey: string | null | undefined; config: WagerScopeV2 | undefined;
}): Promise<Captured> {
  const cap: Captured = { updates: [], entries: [], lockSql: '', warns: [] };
  const orig = console.warn;
  console.warn = (...m: unknown[]) => { cap.warns.push(m.join(' ')); };
  try {
    await recordWagering(fakeTx(a.grants, cap) as never, {
      tenantId: 'T', userId: 'U', amountCents: a.amount, refKey: `ref:${a.gameCode}`,
      gameCode: a.gameCode, venueKey: a.venueKey, wagerConfig: a.config,
    });
  } finally { console.warn = orig; }
  return cap;
}

/** 一份「这款游戏被排除、这一行只算 50%」的当前配置。 */
const CFG: WagerScopeV2 = { v: 2, venues: { egame: 5000 }, excluded: ['gold'] };

// ══ ① 三档取数:各一条,不许合并 ═══════════════════════════════════════════════
//
// 🔴 三档的**返回值一模一样**(都可能是 100%),合并掉就再也分不出来。
// 所以三条断言各自挑一个**能显出差异**的输入(纪律 ②⁶:「走到了」不等于「能显出差异」),
// 并且各断言 `source` —— 那是唯一能把三档分开的东西。

test('① 档一:快照 `null` 恒 100%,一个字都不读配置(活动里选的「全部游戏」)', () => {
  // 挑的输入是**被当前配置排除掉的那款游戏**:一刀切读配置的话这里会是 0。
  const r = wagerContribOf({ grantScope: null, config: CFG, gameCode: 'gold', venueKey: 'egame' });
  assert.equal(r.bps, WAGER_FULL_BPS,
    '`null` 快照被接进了配置读取 —— 活动承诺「全部游戏都算」的在途奖金当场被套上排除名单与场馆比例,'
    + '而那是玩家接受奖金时看到的条件(PRD §3.3b)');
  assert.equal(r.source, 'grantAllGames');
  // 连场馆归属都不看:未归属(null)在另外两档里是 0%,这一档仍是 100%。
  assert.equal(wagerContribOf({ grantScope: null, config: CFG, gameCode: 'slot1', venueKey: null }).bps, WAGER_FULL_BPS);
});

test('① 档二:非 `null` 快照一律读**当前配置**(快照里写什么都不看)', () => {
  // 快照说这一行 0%,当前配置说 50% —— 必须听配置的,那正是本战役的目的。
  const frozen = { v: 2 as const, venues: { egame: 0 } };
  const r = wagerContribOf({ grantScope: frozen, config: CFG, gameCode: 'slot1', venueKey: 'egame' });
  assert.equal(r.bps, 5000, '还在读那笔奖金发放时冻结的快照 —— 运营改完配置无法验证(PO 实机撞到的就是这个)');
  assert.equal(r.source, 'liveConfig');
  // 老格式(无 `v` 的五层快照)也走这一档:PO 拍板「不管老格式」(§3.3b″)。
  const legacy = { default: 8000, groups: { egame: 5000 } };
  assert.equal(wagerContribOf({ grantScope: legacy, config: CFG, gameCode: 'gold', venueKey: 'egame' }).bps, 0,
    '老格式快照还在被单独解析 —— v1 那条路已经删了');
  assert.equal(wagerContribOf({ grantScope: legacy, config: CFG, gameCode: 'slot1', venueKey: 'egame' }).source, 'liveConfig');
});

test('① 档三:配置取不到 → 100%,而且**必须能与前两档分开**', () => {
  const r = wagerContribOf({ grantScope: { v: 2 as const }, config: undefined, gameCode: 'gold', venueKey: null });
  assert.equal(r.bps, WAGER_FULL_BPS,
    '按 0 算的话一次抖动就让那段时间的打码永久不推进(流水已写、退不回来),而故障恢复后没有东西回来补');
  assert.equal(r.source, 'configUnavailable',
    '「配置取不到」与另外两种 100% 合并了 —— 三档在返回值上不可分,标签是唯一能把它们分开的东西(PRD §3.3d)');
  // 三档的 `source` 两两不同 —— 合并任意两档这里就红。
  const s = [
    wagerContribOf({ grantScope: null, config: CFG, gameCode: 'x', venueKey: 'egame' }).source,
    wagerContribOf({ grantScope: { v: 2 as const }, config: CFG, gameCode: 'x', venueKey: 'egame' }).source,
    r.source,
  ];
  assert.equal(new Set(s).size, 3, `三档的来源标签重了:${s.join(' / ')}`);
});

test('① 档三的**可观测信号**:推进侧真的喊了一声,且不写库、不逐笔刷屏', async () => {
  const cap = await bet({
    grants: [
      { id: 'g1', wageringRequiredCents: 10_000n, wageringProgressCents: 0n, wageringGameScope: { v: 2 } },
      { id: 'g2', wageringRequiredCents: 10_000n, wageringProgressCents: 0n, wageringGameScope: { v: 2 } },
    ],
    amount: 1000n, gameCode: 'slot1', venueKey: 'egame', config: undefined,
  });
  assert.equal(cap.warns.length, 1,
    cap.warns.length === 0
      ? '「配置取不到」这一档完全静默 —— 它与另外两种 100% 在结果上不可分,没有信号就永远查不出来'
      : '逐笔奖金各喊一声 —— 一笔注可能推进多笔奖金,那会把日志刷成噪音');
  assert.match(cap.warns[0], /打码配置/, '信号没说清是什么事');
  assert.match(cap.warns[0], /ref:slot1/, '信号里没有锚 —— 出事时对不上是哪一笔注');
});

// ══ ② 逐笔算:两种来源在**同一次下注**里并存 ══════════════════════════════════
//
// 🔴 这条防的是一个看起来完全合理的优化:「反正都读当前配置了,把 `contribBps` 提到
// 循环外算一次」。它会把 `null` 那一档吃掉 —— 一笔承诺「全部游戏都算」的奖金开始被
// 排除名单卡住,**不报错**(PRD §3.3c′)。
//
// ⚠️ 这条**必须是行为断言**:提到循环外之后符号还在、拼写还对,任何 grep 都抓不到。

test('② 同一次下注、同一个玩家:两种来源的奖金**各拿各的**比例', async () => {
  const cap = await bet({
    grants: [
      // 先建的先吃(FIFO)。这一笔跟随配置,而这款游戏在配置的排除名单里 → 0%,跳过顺延。
      { id: 'live', wageringRequiredCents: 10_000n, wageringProgressCents: 0n, wageringGameScope: { v: 2 } },
      // 后一笔的快照是 `null` —— 活动里选了「全部游戏」,同一款游戏对它仍是 100%。
      { id: 'all', wageringRequiredCents: 10_000n, wageringProgressCents: 0n, wageringGameScope: null },
    ],
    amount: 1000n, gameCode: 'gold', venueKey: 'egame', config: CFG,
  });
  const byGrant = new Map(cap.entries.map((e) => [e.grantId, e]));
  assert.equal(byGrant.get('all')?.contribBps, WAGER_FULL_BPS,
    '「全部游戏」那笔没拿到 100% —— `contribBps` 被提到循环外、按配置算了一次给所有奖金用');
  assert.equal(byGrant.get('all')?.progressCents, 1000n, '100% 推进应当吃满这一注的 1000');
  assert.equal(byGrant.has('live'), false,
    '跟随配置的那笔在排除名单里,应当 0% 跳过、不建流水行 —— 建了说明它拿到了别人那一档的比例');
  assert.equal(cap.updates.length, 1, '只有「全部游戏」那笔该被推进');
});

test('② 反过来:跟随配置的那笔按配置走,不受同一次下注里另一笔的影响', async () => {
  const cap = await bet({
    grants: [
      { id: 'live', wageringRequiredCents: 10_000n, wageringProgressCents: 0n, wageringGameScope: { v: 2 } },
      { id: 'all', wageringRequiredCents: 10_000n, wageringProgressCents: 0n, wageringGameScope: null },
    ],
    amount: 1000n, gameCode: 'slot1', venueKey: 'egame', config: CFG,
  });
  const byGrant = new Map(cap.entries.map((e) => [e.grantId, e]));
  assert.equal(byGrant.get('live')?.contribBps, 5000, '跟随配置那笔没按当前配置的 50% 算');
  assert.equal(byGrant.get('live')?.progressCents, 500n, '1000 × 50% = 500');
  // 50% 只消费掉 1000 原值中的 1000(500 ÷ 50%),所以后面那笔一分不剩 —— 它不该有流水行。
  assert.equal(byGrant.has('all'), false, 'FIFO 顺延算错了:第一笔已经把原值吃完');
});

// ══ ③ 历史不动(PO 定的原则)══════════════════════════════════════════════════
//
// 本战役最承重的一条:改配置**只影响下一笔**。它由既有结构自然成立(进度是累加器 +
// 每笔当场写 `WagerEntry`),**没有任何代码在保证它** —— 所以这条断言就是它唯一的载体。

test('③ 改配置后:已有进度与已写的流水**逐位不变**,只有下一笔按新值', async () => {
  const grant = { id: 'g', wageringRequiredCents: 100_000n, wageringProgressCents: 0n, wageringGameScope: { v: 2 } };
  // 第一笔:配置说 50%。
  const first = await bet({ grants: [grant], amount: 1000n, gameCode: 'slot1', venueKey: 'egame', config: CFG });
  assert.equal(first.updates[0].progress, 500n);
  assert.deepEqual(
    { p: first.entries[0].progressCents, b: first.entries[0].contribBps },
    { p: 500n, b: 5000 },
  );
  const frozenEntry = { ...first.entries[0] };

  // 运营改配置:这一行改成 100%。已有的那 500 与那行流水**不许动**。
  const after: WagerScopeV2 = { v: 2, venues: { egame: WAGER_FULL_BPS }, excluded: ['gold'] };
  const second = await bet({
    grants: [{ ...grant, wageringProgressCents: first.updates[0].progress }],
    amount: 1000n, gameCode: 'slot1', venueKey: 'egame', config: after,
  });
  assert.deepEqual(second.entries[0], { ...frozenEntry, progressCents: 1000n, consumed: 1000n, contribBps: WAGER_FULL_BPS },
    '第二笔的流水行不是「新配置 × 本笔」—— 要么口径错了,要么它去动了历史');
  assert.equal(second.updates[0].progress, 1500n,
    '进度不是累加器了(500 + 1000)—— 有人把它改成了按新配置重算历史,玩家的进度会当场跳变');
  // 第一笔那行流水的值,在第二笔跑完之后仍然逐位相同(冲正靠它原样退回)。
  assert.deepEqual(first.entries[0], frozenEntry, '已写的流水被回头改了 —— 冲正会退错金额');
});

test('③ 锁只捞 ACTIVE:已完成/已过期的奖金根本进不来(防将来放宽)', async () => {
  const cap = await bet({
    grants: [{ id: 'g', wageringRequiredCents: 10_000n, wageringProgressCents: 0n, wageringGameScope: null }],
    amount: 100n, gameCode: 'slot1', venueKey: 'egame', config: CFG,
  });
  assert.match(cap.lockSql, /status = /, '锁那条 SQL 不再按状态过滤');
  assert.match(cap.lockSql, /FOR UPDATE/, '锁没了 —— 并发下注会把同一笔奖金转真金多次');
  const bonus = read(BONUS);
  assert.match(bonus, /status = 'ACTIVE'/,
    'COMPLETED / EXPIRED 被放进了推进循环 —— 改配置会让已完成的奖金被重新判定(PO 拍板:不会)');
});

// ══ ④ 老格式兼容删干净了,且没有误删 ═══════════════════════════════════════════

// ④「v1 五层解析那一支:`src` 里零残留」已并进 test/singleSiteRegistry.test.ts G2-22(2026-09-11 T09)。
// 「滤注释之后仍然能扫到活代码」那条正向对照(数 `wagerContribOf`:定义处 + 推进侧 + 玩家读侧,至少三处)
// 原样搬成了那一行的 `probe` —— 它的来历:勘误(2026-09-09,同战役 T03)把原来数的 `resolveWagerBpsV2` 换成了它。

test('④ 没有误删之一:`gamePlaneKeys` 仍在,三个活消费方各自还够得着', () => {
  // 它不属于 v1 打码那一支 —— 删了会带塌「生效值总览」与存量物化。
  assert.match(read('src/lib/gameCategories.ts'), /export async function gamePlaneKeys/, '本体被删了');
  for (const [f, label] of [
    ['src/app/api/admin/game-plane/effective/route.ts', '生效值总览的归属原因'],
    ['scripts/materialize-venues.ts', '存量物化'],
  ] as const) {
    assert.match(read(f), /gamePlaneKeys\(/, `${label}(${f})够不着 gamePlaneKeys 了`);
  }
});

// (这里原来有一条「④ 没有误删之二:`BonusPanel` 里那个撞名的 `WagerScope` 一个字没动」——
//  2026-09-11 PO 定删奖金中心的打码范围,那个接口随之**有意**删除;反方向由
//  `test/venueNameVendorOnly.test.ts` 钉着「那一块不许回来」。)

test('④ 写入侧仍在冻结快照(停读不停写)—— 五个发放点一个都不许停', () => {
  // 停写的后果比停读大:`null` 与非 `null` 的**区分本身**就靠这一列,停写等于把
  // 「全游戏 100%」与「跟随配置」两档合并掉(PRD §3.5)。
  for (const [f, re] of [
    ['src/lib/rewards.ts', /wageringGameScope/],
    ['src/lib/promoExecutor.ts', /promoWagerScope\(/],
  // ⚠️ 周期结算那条路的发钱代码 2026-09-18(批 3)搬进了 `promoGrantCore.ts`(人工审核要求
  // 「批准后发的那一笔」与「定时结算发的那一笔」是同一段代码)。断言内容一字未改,只换了文件。
    ['src/lib/promoGrantCore.ts', /promoWagerScope\(/],
    ['src/lib/promoInvocationExecutor.ts', /promoWagerScope\(/],
    ['src/lib/vipRewards.ts', /wagerScopeSnapshot\(tenant\)/],
  ] as const) {
    assert.match(read(f), re, `${f} 不再冻结打码范围 —— 「全部游戏」那一档会与「跟随配置」合并`);
  }
});

test('④ 取值路径上不再解析那份冻结快照(只判 null / 非 null)', () => {
  // 一半读快照、一半读实时是本 PRD 点名的风险③:两处代码单看都对。
  //
  // ⚠️ **勘误(2026-09-09,同战役 T03)**:本条原来切的是 `wagerContribOf` 的函数体,断言里面
  // 有 `a.grantScope == null`。三档判定已经搬进 `wagerContribSourceOf` —— 搬的理由是它多了
  // **第二个消费方**(玩家展示侧 `wagerScopeView.describeWagerScope`,2026-09-11 已随打码范围删除),两边各写一遍的形态是
  // 「玩家看到的规则与实际推进不符」。所以这条现在钉**两件事**:判定本体仍在,且
  // `wagerContribOf` 真的走它(纪律 ②⁴:纯函数守卫不覆盖接线,写对函数接错地方故障形态一样)。
  const spec = read('src/lib/wagerVenueSpec.ts');
  const cut = (name: string) => {
    const body = spec.slice(spec.indexOf(`export function ${name}(`));
    const fn = body.slice(0, body.indexOf('\n}\n') + 3);
    assert.ok(fn.length > 50, `切不出 ${name} 的函数体 —— 这条断言在空转(纪律 ②ᵃ)`);
    return fn;
  };
  const decide = cut('wagerContribSourceOf');
  assert.match(decide, /grantScope == null/, '三档判定里没有「快照是不是 null」这一档');
  assert.match(cut('wagerContribOf'), /wagerContribSourceOf\(a\.grantScope, a\.config\)/,
    '推进侧不走那个共用判定了 —— 展示侧还走着,两边会悄悄分叉');
  for (const kw of ['venues', 'excluded', 'coef', 'groups', 'default']) {
    assert.ok(!new RegExp(`grantScope\\.${kw}`).test(decide + cut('wagerContribOf')),
      `判定又去读快照里的 \`${kw}\` 了 —— 那份快照已经没有消费方`);
  }
});

test('④ 配置参数是**必填属性**:漏传编译不过', () => {
  // 这一条真正的守卫是下面那句 `@ts-expect-error`(`npm run typecheck` 覆盖 test/):
  // 参数一旦变成可选,那句 expect-error 会因为"没有错误可期待"而让 tsc 直接红。
  // 运行时这里只是走一遍,证明它确实是同一个函数。
  const sig = read(BONUS).slice(read(BONUS).indexOf('export async function recordWagering('));
  assert.match(sig.slice(0, 2000), /wagerConfig: WagerScopeV2 \| undefined;/,
    '配置参数不是必填属性了 —— 漏传的形态是那条下注通道的打码贡献恒按 100% 算,而别的通道正常');
});

// 编译期断言:漏传 `wagerConfig` 必须报错。**不放进 test 体里**(那样它只是死代码),
// 放在模块顶层由 tsc 检查;`@ts-expect-error` 在"没有错误"时自己会红。
async function _wagerConfigIsRequired(tx: Parameters<typeof recordWagering>[0]) {
  // @ts-expect-error 漏传 wagerConfig 必须编译不过(PRD §4 的「证伪:漏传 → 编译不过」)
  await recordWagering(tx, {
    tenantId: 'T', userId: 'U', amountCents: 1n, refKey: 'r', gameCode: 'g', venueKey: undefined,
  });
}
void _wagerConfigIsRequired;

// ══ ⑤ 四个下注调用点的接线(T02)══════════════════════════════════════════════
//
// 🔴 **为什么这一节必须是四条独立断言**:漏一个的形态是那条下注通道的打码贡献恒按
// 100% 算,而别的通道正常 —— 静默、只在某一类游戏上出现,而且方向是**钱往外**
// (在途奖金比应有的更容易打完)。合并成「至少有一处传了」的守卫,删掉其中一处照样绿
// (纪律 ②⁷,本仓库证伪实测过)。
//
// ⚠️ 每条钉三样,少一样都留一个安静的失败形态:
//  (a) **调用里传的是变量**(`wagerConfig` 简写属性)—— 写死 `wagerConfig: undefined`
//      照样能匹配「出现过 wagerConfig」,而那正是 T02 之前的占位状态;
//  (b) **配置来自 `liveWagerConfig(…)`** —— 直接写 `wagerScopeV2Of(tenant?.config)` 的话,
//      拿不到租户行时会产出**空快照**而不是 `undefined`,于是「配置取不到」那一档
//      被换成了「按场馆算」→ 未归属的游戏 **0%**,方向正好相反且返回值上看不出来;
//  (c) **解析在打开下注事务之前** —— `recordWagering` 除奖金行外不发任何查询,
//      而那条硬约束防的是「一次查库失败回滚一笔真实下注」(PRD §3.3e)。

/** 只留代码行:注释里会写着被钉的那些名字,不滤的话断言会被自己的说明喂饱(纪律 ②ʸ)。 */
const codeOnly = (src: string) => src
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

//
// ⚠️ `fn` 是**这条通道那个函数的起点锚**,(c) 那条必须在它之后才判 —— 只用
// `indexOf('$transaction(')` 扫整份文件的话,`lottery.ts` 会命中前面 `reviewDraw` 里
// 那个完全无关的事务,于是一条**接线完全正确**的代码被判成「放进事务里了」
// (写这条守卫时当场撞到:红在正确的代码上比不扫更糟,它会被人关掉)。
const WIRED_SITES: Array<{ file: string; label: string; from: string; fn: string }> = [
  { file: 'src/games/engine.ts', label: '自研游戏引擎', from: 'liveWagerConfig(args.tenant)', fn: 'export async function playGame(' },
  { file: 'src/lib/lottery.ts', label: '六合彩结算', from: 'liveWagerConfig(tenant)', fn: 'export async function settleDraw(' },
  { file: 'src/integrations/cryptogame/wallet.ts', label: '三方 · cryptogame', from: 'liveWagerConfig(tenant)', fn: 'export async function cgBet(' },
  { file: 'src/integrations/elitehubz/wallet.ts', label: '三方 · elitehubz', from: 'liveWagerConfig(tenant)', fn: 'export async function ehDeduct(' },
];

for (const { file, label, from, fn } of WIRED_SITES) {
  test(`⑤ 下注点「${label}」把**当前配置**传进了推进侧,且在事务之前解析`, () => {
    const whole = codeOnly(read(file));
    // 锚取不到就直接失败,不许切出空串继续跑(纪律 ②ᵃ:负向断言在空串上恒真)。
    const iFn = whole.indexOf(fn);
    assert.ok(iFn >= 0, `${label} 的函数锚 \`${fn}\` 找不到了 —— 这条守卫的取数塌了,不是产品对了`);
    const src = whole.slice(iFn);
    // (a) 传的是变量,不是写死的 undefined。`[\s\S]{0,260}?` 而不是 `[^}]*`:refKey 是模板串,里面就有 `}`。
    assert.match(src, /recordWagering\(tx, \{[\s\S]{0,260}?wagerConfig\s*[,}]/,
      `${label} 没把解析好的 wagerConfig 变量传下去(写死 undefined 也算)——`
      + '这条通道的打码贡献恒按 100% 算,在途奖金比应有的更容易打完,而别的通道正常');
    // (b) 配置来自读侧单源。
    assert.ok(src.includes(`const wagerConfig = ${from};`),
      `${label} 没用 \`${from}\` 取配置 —— 自己写 \`wagerScopeV2Of(tenant?.config)\` 的话,`
      + '拿不到租户行时产出的是**空快照**(未归属 → 0%),而不是「配置取不到」那一档(100% + warn)');
    // (c) 事务之前。
    const iCfg = src.indexOf('const wagerConfig =');
    const iTx = src.indexOf('$transaction(');
    assert.ok(iCfg >= 0 && iTx >= 0 && iCfg < iTx,
      `${label} 把配置解析放进了下注事务 —— 本函数除奖金行外不许再发查询,`
      + '一次查库失败绝不能回滚一笔真实下注(PRD §3.3e)');
  });
}

test('⑤ 读侧只有一份实现:`liveWagerConfig` 的 `null` 分支不许被谁复制一遍', () => {
  // 四处各写一遍的话,只要有一处写成 `wagerScopeV2Of(tenant?.config)`,「配置取不到」
  // 那一档就被静默换成「空快照」(未归属 0%)—— 而两种写法在返回值上都是"有一份配置"。
  const gp = codeOnly(read('src/lib/gamePlane.ts'));
  assert.match(gp, /export function liveWagerConfig\(tenant: Tenant \| null \| undefined\): WagerScopeV2 \| undefined \{\s*\n\s*return tenant \? wagerScopeV2Of\(tenant\.config\) : undefined;/,
    '读侧那个 `null` 分支被改了 —— `tenant` 为空时必须回 `undefined`,不是一份空快照');
  // 反方向:四个下注点里不许出现绕过它的写法。
  for (const { file, label } of WIRED_SITES) {
    assert.ok(!/wagerScopeV2Of\(/.test(codeOnly(read(file))),
      `${label} 绕过 liveWagerConfig 自己装配了配置 —— 那个 \`null\` 分支会被漏掉`);
  }
});

test('⑤ 死参数与那四次多余查库真的没了(T02):`keys` 与下注路径上的 `gamePlaneKeys`', () => {
  // `keys` 只被 v1 五层解析器读,而它随 T01 删除。留一个没人读的参数在签名上,
  // 下一个人会以为「分组还能配打码」,照着传一份 key 进来、以为配置生效了(T13 同形先例)。
  assert.ok(!/keys\?: PlaneKeys/.test(read(BONUS)), '`recordWagering` 的死参数 `keys` 还在签名上');
  assert.ok(!/\bkeys:/.test(codeOnly(read(BONUS))), '`recordWagering` 里还在读 `keys`');
  for (const { file, label } of WIRED_SITES) {
    assert.ok(!/gamePlaneKeys\(/.test(codeOnly(read(file))),
      `${label} 还在下注路径上查 gamePlaneKeys —— 它只喂已删的 \`keys\`,每笔注白发一次查库`
      + '(六合彩那一处更是在逐 (用户 × 玩法) 的循环里,即 roadmap 登记的那个 N+1)');
  }
  // 🔴 **不许连本体一起删**:它另有三个活消费方,由本文件 ④ 那条钉着。
  assert.match(read('src/lib/gameCategories.ts'), /export async function gamePlaneKeys/,
    '`gamePlaneKeys` 本体被删了 —— 会带塌「生效值总览」与存量物化');
});
