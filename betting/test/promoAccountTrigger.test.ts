import test from 'node:test';
import assert from 'node:assert/strict';
import {
  RuleSpecSchema, ACCOUNT_TRIGGER_EVENTS, TRIGGER_EVENTS_2A, EVENT_FIELDS_BY_TRIGGER,
  wageringBasisMustBeBonus, triggerHasDepositContext,
} from '../src/lib/promoRules';
import { accountAnchor, ACCOUNT_EVENT_NAMES } from '../src/lib/promoEventInput';
import { TRIGGER_EVENT_OPTIONS } from '../src/lib/specFieldMeta';
import {
  HOLD_KINDS, holdVerdict, playerBlockMessage,
  describeWithdrawalBlock, describeWithdrawalBlockForPlayer,
} from '../src/lib/promoWithdrawalSpec';
import { readbackSpec } from '../src/lib/specReadback';
import { eventTermLines, participationTerms } from '../src/lib/promoPlayerTerms';
import {
  availability, blockDef, blockSummary, compileGraph, decompileSpec, defaultValues,
  emptyGlobals, fieldsOf, graphIssues, type Block, type RuleGraph,
} from '../src/lib/promoBlocks';

// 账户类触发(注册 / 当日首次登录 / 绑定收款地址)+ 出款条件「先充一笔」的判定层守卫。
// 积木台批 4,PRD `2026-09-18-promo-p0-coverage` §3.3A / §3.2 P0-4。
//
// **接线那一半在 `scripts/e2e-promo-account-trigger.ts`**(要连库才证明得了:
// 锚真的挡得住、补漏真的接上了、「先充一笔」真的挡在提现路上)。
// 这里只喂真实值跑判定 —— 与 `upstreamCatalog` 那次教训同一条:
// grep 源码能证明某个符号出现过,永远证明不了它此刻指的是什么。

// ── ① 发放锚:注册/绑定是终身键,登录的键里必须带日期 ────────────────────────
//
// **这是本批最贵的那个点**(PRD 四格「幂等」):给登录一把终身键的话,
// `RewardGrant @@unique(tenantId, idempotencyKey)` 会在**第二天**直接拒掉,
// 玩家领不到且零报错 —— 与「幂等表态给反了」那条自检清单是同一件事的反向形态。

test('① 锚 · 注册是终身键:同一个人算两次必须一模一样', () => {
  assert.equal(accountAnchor('user.registered', 'u1', '2026-09-19'), accountAnchor('user.registered', 'u1', '2026-09-20'),
    '注册的锚跟着日期变了 —— 补漏重投一次就是第二笔钱');
  assert.notEqual(accountAnchor('user.registered', 'u1', '2026-09-19'), accountAnchor('user.registered', 'u2', '2026-09-19'),
    '两个人共用了一把锚');
});

test('① 锚 · 绑定是终身键:解绑再绑不该再发一笔', () => {
  assert.equal(accountAnchor('wallet.bound', 'u1', '2026-09-19'), accountAnchor('wallet.bound', 'u1', '2026-12-31'),
    '绑定的锚跟着日期变了 —— 玩家解绑再绑就能天天领');
});

test('① 锚 · 登录的键里必须带日期:同一天相同、隔天不同', () => {
  assert.equal(accountAnchor('user.login', 'u1', '2026-09-19'), accountAnchor('user.login', 'u1', '2026-09-19'),
    '同一天两次登录算出了两把锚 —— 「当日首次」不成立,一天能领两笔');
  assert.notEqual(accountAnchor('user.login', 'u1', '2026-09-19'), accountAnchor('user.login', 'u1', '2026-09-20'),
    '**隔天还是同一把锚** —— 玩家从第二天起永远领不到,且零报错');
});

test('① 锚 · 三型互不串:同一个人同一天,三件事各有各的锚', () => {
  const anchors = ACCOUNT_EVENT_NAMES.map((e) => accountAnchor(e, 'u1', '2026-09-19'));
  assert.equal(new Set(anchors).size, anchors.length, '两种账户事件算出了同一把锚 —— 其中一笔会被当成重复吃掉');
});

test('① 锚 · 事件名清单与 promoRules 的那份逐字一致(手抄必漂)', () => {
  // `promoEventInput` 是纯层叶子,引不进 `promoRules`(依赖链上有 node:crypto),
  // 所以那三个名字在两处各写了一遍。漂了的形态是:zod 放行的触发,输入映射认不出来 ——
  // 活动配得出来、事件来了却判成 `unsupported`,一分不发且零报错。
  assert.deepEqual([...ACCOUNT_EVENT_NAMES].sort(), [...ACCOUNT_TRIGGER_EVENTS].sort());
  for (const e of ACCOUNT_TRIGGER_EVENTS) {
    assert.ok((TRIGGER_EVENTS_2A as readonly string[]).includes(e), `${e} 不在放行的触发事件里`);
    assert.ok(EVENT_FIELDS_BY_TRIGGER[e]?.length > 0, `${e} 没有 event.* 字段归属条目`);
  }
});

test('① 清单 · 触发事件的**人话标签**一项都不许少(确认页与 AI 清单共用它)', () => {
  // ⚠️ 这一条是本批数同类捡到的:`TRIGGER_EVENT_OPTIONS` 是 `specFieldMeta`(零依赖叶子)里
  // 手抄的一份,而 2026-09-12 加 `round.settled` 时**漏了它**。两个后果都零报错:
  //  ① 确认页那一行「触发时机」把事件代号摆给运营看(`optionLabel` 查不到回落成原值);
  //  ② AI 生成配置时看到的可选清单少一项,它永远产不出那一类活动。
  assert.deepEqual(
    TRIGGER_EVENT_OPTIONS.map((o) => o.value).sort(),
    [...TRIGGER_EVENTS_2A].sort(),
    '触发事件的标签清单与放行清单对不上 —— 多的那项配不出来,少的那项在确认页上显示成代号',
  );
  for (const o of TRIGGER_EVENT_OPTIONS) {
    assert.ok(o.label && !o.label.includes('.'), `${o.value} 的标签像个代号而不是人话:${o.label}`);
  }
});

// ── ② 打码基数:没有充值上下文的触发一律只能 BONUS ────────────────────────────

const ACCOUNT_SPEC = (event: string, extra: Record<string, unknown> = {}) => ({
  trigger: { kind: 'event', event },
  window: { startsAt: '2026-09-01T00:00:00.000Z', endsAt: null },
  conditions: [],
  actions: [{
    type: 'grantLockedBonus',
    amount: { kind: 'fixed', amountCents: '1000' },
    params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
  }],
  limits: {},
  budgetRef: { kind: 'rule', mode: 'strict' },
  ...extra,
});

test('② 基线:三型的合法 spec 都过 zod(不然下面每条证伪都是空转)', () => {
  for (const e of ACCOUNT_TRIGGER_EVENTS) {
    const r = RuleSpecSchema.safeParse(ACCOUNT_SPEC(e));
    assert.ok(r.success, `${e} 的基线 spec 应通过:${!r.success ? JSON.stringify(r.error.issues) : ''}`);
  }
});

// **逐型各一条**(纪律 ②⁷):合并成「至少有一型被拒」的话,漏掉其中一型照样绿,
// 而那一型发出去的是一份写着「3 倍打码」的免打码现金。
for (const e of ACCOUNT_TRIGGER_EVENTS) {
  for (const basis of ['DEPOSIT', 'DEPOSIT_PLUS_BONUS']) {
    test(`② 打码基数 · ${e} + ${basis} 必须被拒(会算出 0 打码 = 免打码现金)`, () => {
      const spec = ACCOUNT_SPEC(e);
      spec.actions[0].params.wageringBasis = basis;
      assert.ok(!RuleSpecSchema.safeParse(spec).success);
    });
  }
}

test('② 数同类 · `round.settled` 的 DEPOSIT 基数同样被拒(2026-09-12 漏掉的那一处)', () => {
  // 批 4a 加整局触发时,这道闸是两段手抄的 if(投注一段 + 手动发放一段),
  // **整局那一档没人补** —— 积木台不给那个控件,所以运营点不出来;
  // 手写原始 JSON 与 AI 那两条路配得出来,而它发的是免打码现金。
  const spec = {
    trigger: { kind: 'event', event: 'round.settled' },
    window: { startsAt: '2026-09-01T00:00:00.000Z', endsAt: null },
    conditions: [],
    actions: [{
      type: 'grantLockedBonus',
      amount: { kind: 'fixed', amountCents: '1000' },
      params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'DEPOSIT', wageringScope: 'ALL_GAMES' },
    }],
    limits: { perUser: { max: 1 } },
    budgetRef: { kind: 'rule', mode: 'strict' },
  };
  assert.ok(!RuleSpecSchema.safeParse(spec).success, '整局触发 + DEPOSIT 基数必须被拒');
});

test('② 判据单源 · `wageringBasisMustBeBonus` 对每种触发的表态(sweep 必须放行)', () => {
  // sweep **不在这道闸里**:它的基数是人群真实值(净亏损,执行器传 `cand.basisCents`),
  // `DEPOSIT` 在那里算出的是真实打码要求,不是 0。把它扩进来会误伤一条合法能力。
  assert.equal(wageringBasisMustBeBonus({ kind: 'sweep', population: 'netLoss', period: 'WEEKLY' } as never), false);
  assert.equal(wageringBasisMustBeBonus({ kind: 'invocation' } as never), true);
  assert.equal(wageringBasisMustBeBonus({ kind: 'event', event: 'deposit.credited' } as never), false);
  for (const e of ['bet.settled', 'round.settled', ...ACCOUNT_TRIGGER_EVENTS]) {
    assert.equal(wageringBasisMustBeBonus({ kind: 'event', event: e } as never), true, `${e} 应当只能用 BONUS 基数`);
  }
});

test('② 判据单源 · 只有充值触发有充值上下文', () => {
  assert.equal(triggerHasDepositContext({ kind: 'event', event: 'deposit.credited' } as never), true);
  assert.equal(triggerHasDepositContext({ kind: 'sweep', population: 'netLoss', period: 'WEEKLY' } as never), false);
  for (const e of ACCOUNT_TRIGGER_EVENTS) {
    assert.equal(triggerHasDepositContext({ kind: 'event', event: e } as never), false);
  }
});

// ── ③ 必须设开始时间:深回填会把存量历史事件全判进窗口 ────────────────────────

for (const e of ACCOUNT_TRIGGER_EVENTS) {
  test(`③ 起点 · ${e} 没有开始时间必须被拒(否则等于给全站老玩家各补发一笔)`, () => {
    const spec = ACCOUNT_SPEC(e);
    spec.window = { startsAt: null, endsAt: null } as never;
    assert.ok(!RuleSpecSchema.safeParse(spec).success);
  });
}

// ── ④ 出款条件「先充一笔」 ───────────────────────────────────────────────────

test('④ 种类清单:四种,且 `depositFirst` 在里面', () => {
  assert.deepEqual([...HOLD_KINDS], ['review', 'wagering', 'timeLock', 'depositFirst']);
});

test('④ zod · 账户类活动可以配「先充一笔」', () => {
  for (const e of ACCOUNT_TRIGGER_EVENTS) {
    const r = RuleSpecSchema.safeParse(ACCOUNT_SPEC(e, { withdrawal: { depositFirst: {} } }));
    assert.ok(r.success, `${e} 配「先充一笔」应当通过:${!r.success ? JSON.stringify(r.error.issues) : ''}`);
  }
});

test('④ zod · 充值到账的活动配「先充一笔」必须被拒(那一刻他必然刚充过值)', () => {
  const spec = {
    trigger: { kind: 'event', event: 'deposit.credited' },
    window: { startsAt: null, endsAt: null },
    conditions: [],
    actions: [{
      type: 'grantLockedBonus',
      amount: { kind: 'fixed', amountCents: '1000' },
      params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' },
    }],
    limits: {},
    budgetRef: { kind: 'rule', mode: 'strict' },
    withdrawal: { depositFirst: {} },
  };
  assert.ok(!RuleSpecSchema.safeParse(spec).success,
    '配得出来的话:义务建出来当场就满足,玩家看到一条永远绿着的条款,而运营以为自己加了一道闸');
});

test('④ zod · 空的出款条件块仍然被拒(四项一个都没有)', () => {
  assert.ok(!RuleSpecSchema.safeParse(ACCOUNT_SPEC('user.registered', { withdrawal: {} })).success);
});

test('④ 判定 · 没充过就挡、充过就放、**没查不挡**', () => {
  const base = { kind: 'depositFirst', status: 'OPEN' } as const;
  const now = new Date();
  assert.deepEqual(holdVerdict({ ...base, hasDeposited: false }, now), { blocking: true, kind: 'depositFirst' });
  assert.equal(holdVerdict({ ...base, hasDeposited: true }, now).blocking, false);
  // `undefined` = 没查。挡住的话,将来某个读侧忘了接线就会变成
  // 「全站提现被一个谁也说不清的理由拦下」—— 那比漏挡一笔更糟(与 default 分支同一条口径)。
  assert.equal(holdVerdict({ ...base, hasDeposited: undefined }, now).blocking, false);
});

test('④ 判定 · 终态的义务一律不再挡人(已清 / 已到期 / 已解除)', () => {
  const now = new Date();
  for (const status of ['CLEARED', 'EXPIRED', 'RELEASED'] as const) {
    assert.equal(holdVerdict({ kind: 'depositFirst', status, hasDeposited: false }, now).blocking, false, status);
  }
});

test('④ 话术 · 挡住玩家时说得出「下一步做什么」,并说清是哪条活动', () => {
  const msg = playerBlockMessage({ blocking: true, kind: 'depositFirst' }, '注册送体验金', 480);
  assert.ok(msg, '挡住了却没有话术 —— 玩家只会反复试、反复找客服');
  assert.match(msg!, /注册送体验金/, '没说清是哪条活动带来的,玩家会以为平台在无故扣他的钱');
  assert.match(msg!, /充值/, '没说出下一步动作 —— 这一档既没有「还差多少」也没有「什么时候可以」');
  // 文案不指方位(FP-04):移动端右下角没有客服按钮。
  assert.doesNotMatch(msg!, /右下角|左上角|右上角/);
});

test('④ 回读 · 「先充一笔」必须**真的进了确认页的行**,不是文件里有那个名字', () => {
  // ⚠️ `test/specReadback.test.ts` 那条覆盖守卫扫的是「`specReadback.ts` 里出现过这个字段名」——
  // 证伪实测:把那一段改成 `if (false)`(名字还在、行不再产出)**它照样绿**。
  // 这一条按行为钉:喂一份真配置进去,确认页上必须真的多出那一行。
  // (与后台规范那条「守卫只认『进了响应体』,不认『文件里出现过这个字段名』」同一条判据。)
  const blocks = readbackSpec({
    trigger: { kind: 'event', event: 'user.registered' },
    window: { startsAt: '2026-09-01T00:00:00.000Z', endsAt: null },
    conditions: [],
    actions: [{ type: 'grantLockedBonus', amount: { kind: 'fixed', amountCents: '1000' }, params: { maxConvertCents: null, expiryDays: 7, wageringMultiplier: 1, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES' } }],
    limits: {},
    budgetRef: { kind: 'rule', mode: 'strict' },
    // **故意再配一条时间锁**:只配「先充一笔」的话,拆掉那一行会让整块消失,
    // 于是红在「整块都没出来」那句上 —— 下面那条逐行断言根本走不到(纪律 ②⁶:
    // 走到了那一行,不等于这个初始状态能让它显出差异)。
    withdrawal: { depositFirst: {}, timeLock: { hours: 24 } },
  } as never, 0);
  const w = blocks.find((b) => b.key === 'withdrawal');
  assert.ok(w, '确认页上整个「拿了之后怎么才能提」那一块都没出来');
  assert.ok(w!.lines.some((l) => l.path === 'withdrawal.depositFirst'),
    '运营按下保存时看不到「先充一笔」这道闸 —— 他确认了一个自己没看见的提现限制');
});

test('④ 话术 · 运营版与玩家版**条目数永远相等**(共用一份判定,两份措辞)', () => {
  const w = { review: { days: 30 }, wagering: { basis: 'BONUS' as const, multiplier: 3 }, timeLock: { hours: 24 }, depositFirst: {} };
  assert.equal(describeWithdrawalBlock(w).length, 4, '运营那版少了「先充一笔」这一条');
  assert.equal(describeWithdrawalBlockForPlayer(w).length, 4, '玩家那版少了「先充一笔」这一条');
  // 玩家版一律用「你」,运营版是第三人称 —— 这是刻意的两份措辞。
  assert.ok(describeWithdrawalBlockForPlayer({ depositFirst: {} })[0].includes('充值'));
  assert.ok(describeWithdrawalBlock({ depositFirst: {} })[0].includes('这个玩家'));
});

// ── ④′ 玩家条款:三个新字段都要说人话,不许落到泛化兜底上 ────────────────────
//
// ⚠️ `test/promoPlayerTerms.test.ts` 那条「每个字段都有落点」**挡不住这件事**:
// 证伪实测,把 `event.addressFamily` 的改写整段改名之后它照样绿 ——
// 泛化兜底会产出「绑定的地址类型等于TRON」,既有落点、也不含裸字段名,断言全过。
// 而玩家读到的是一个代号(与 `event.currency` 那条「说币的名字,不说代号」同一条判据)。
// 所以这里逐条钉**那句话里必须出现的那个词**。

test("④′ 条款 · 地址类型说的是人话不是代号(泛化兜底会写出「等于TRON」)", () => {
  const [line] = eventTermLines([{ field: 'event.addressFamily', op: 'eq', value: 'TRON' }], (v) => `$${v}`);
  assert.ok(line, '地址类型这条条件没翻出玩家话');
  assert.match(line.text, /波场/, '条款里只给了代号 TRON —— 玩家在充值页看到的是「波场」,会以为是两样东西');
});

test("④′ 条款 · 「经推广注册」要说得出怎么才算(泛化兜底只会写「经推广注册是」)", () => {
  const [yes] = eventTermLines([{ field: 'event.referred', op: 'eq', value: true }], (v) => `$${v}`);
  assert.ok(yes, '「经推广注册」这条条件没翻出玩家话');
  assert.match(yes.text, /推广链接|推广码/, '没说清判据 —— 玩家不知道自己算不算「经推广注册」');
  const [no] = eventTermLines([{ field: 'event.referred', op: 'eq', value: false }], (v) => `$${v}`);
  assert.ok(no && no.text !== yes.text, '「是」和「否」两档翻出了同一句话');
});

test("④′ 条款 · 「两步验证登录」两档各说各的", () => {
  const [yes] = eventTermLines([{ field: 'event.twoFactor', op: 'eq', value: true }], (v) => `$${v}`);
  const [no] = eventTermLines([{ field: 'event.twoFactor', op: 'eq', value: false }], (v) => `$${v}`);
  assert.ok(yes && no, '「两步验证登录」没翻出玩家话');
  assert.match(yes.text, /两步验证/);
  assert.notEqual(yes.text, no.text, '两档翻出了同一句话');
});

test("④′ 条款 · 「比例加成」对每种触发各说各的(原来是三元的「否则」,对账户类说错话)", () => {
  // 加成活动的参与说明原来写成 `是充值 ? A : B`,而 B 是「满足下列投注条件」——
  // 账户类进来之后,一条「注册送加成」会对玩家说「满足下列投注条件」,而他什么注都不用下。
  // 这与 2026-08-01 把投注活动渲染成充值奖励是同一缺陷类。**逐档各钉一条**。
  const boost = (event: string) => participationTerms({
    trigger: { kind: 'event', event },
    window: { startsAt: '2026-09-01T00:00:00.000Z', endsAt: null },
    conditions: [],
    actions: [{ type: 'grantRateBoost', amount: { kind: 'fixed', amountCents: '1000' }, params: { boostKind: 'rebate', boostBps: 100 } }],
    limits: {}, budgetRef: { kind: 'rule', mode: 'strict' },
  } as never).join(' / ');
  assert.match(boost('user.registered'), /注册/);
  assert.match(boost('user.login'), /登录/);
  assert.match(boost('wallet.bound'), /收款地址/);
  for (const e of ACCOUNT_TRIGGER_EVENTS) {
    assert.doesNotMatch(boost(e), /投注条件/, `${e} 的加成活动对玩家说了「满足下列投注条件」,而他什么注都不用下`);
  }
  // 反向:投注那两档不许被改坏成「无需手动领取」(玩家其实要去下注)。
  assert.match(boost('bet.settled'), /投注条件/);
  assert.match(boost('round.settled'), /投注条件/);
});

// ── ⑤ 积木台:每个新配置项都要有积木(没积木 = 运营配不出来 = 假配置面)──────────

const TRIGGER_BLOCK_OF: Record<string, string> = {
  'user.registered': 'trigger.register',
  'user.login': 'trigger.login',
  'wallet.bound': 'trigger.bindWallet',
};

function graphWith(trigger: string, extra: Block[] = []): RuleGraph {
  return {
    blocks: [
      { id: 't', type: trigger, values: {}, state: 'filled', guessed: [] },
      {
        id: 'r', type: 'reward.bonus', state: 'filled', guessed: [],
        values: {
          formula: 'fixed', amountCents: '1000', wageringMultiplier: 1,
          wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES', expiryDays: 7, maxConvertCents: null,
        },
      } as Block,
      ...extra,
    ],
    globals: { ...emptyGlobals(), startsAt: '2026-09-01T00:00:00.000Z' },
  };
}

for (const [event, block] of Object.entries(TRIGGER_BLOCK_OF)) {
  test(`⑤ 积木 · ${block} 存在,且编译→zod→反编译往返回到同一块`, () => {
    assert.ok(blockDef(block), `${block} 这块积木不存在 —— 运营配不出 ${event} 的活动`);
    const spec = compileGraph(graphWith(block));
    const parsed = RuleSpecSchema.safeParse(spec);
    assert.ok(parsed.success, `${block} 编译出来的配置过不了 zod:${!parsed.success ? JSON.stringify(parsed.error.issues) : ''}`);
    assert.deepEqual((spec as { trigger: unknown }).trigger, { kind: 'event', event });
    const back = decompileSpec(spec);
    assert.ok(back.ok, `${block} 的配置反编译不出来 —— 编辑页会退化成看不懂的 JSON`);
    assert.ok(back.ok && back.graph.blocks.some((b) => b.type === block), `反编译回来的图里没有 ${block}`);
    // 画布上那行字不许是空的 / 不许是积木类型名(运营读的就是它)。
    const g = graphWith(block);
    const summary = blockSummary(g.blocks[0], g);
    assert.ok(summary.length > 0 && summary !== block, `${block} 画不出那行人话`);
  });
}

test('⑤ 积木 · 账户类只给「固定金额」一档(别的公式没有基数,zod 会拒)', () => {
  for (const block of Object.values(TRIGGER_BLOCK_OF)) {
    const g = graphWith(block);
    const reward = g.blocks.find((b) => b.type === 'reward.bonus')!;
    const formula = fieldsOf(reward, g).find((f) => f.key === 'formula');
    assert.ok(formula?.options, `${block} 下拿不到金额公式的可选项`);
    assert.deepEqual(formula!.options!.map((o) => o.value), ['fixed'],
      `${block} 下给出了别的金额公式 —— 运营填完比例才被弹回来,而错的是一个他本来就不该被问的字段`);
  }
});

test('⑤ 积木 · 「先充一笔」在充值触发下拖不进去,在账户类下拖得进去', () => {
  // 两个方向各一条:只钉「拖得进去」的话,把它对所有触发开放照样绿,
  // 而充值触发下它是一条当场就满足的空义务(zod 也会拒,运营填完才被弹回来)。
  assert.equal(availability('withdraw.depositFirst', graphWith('trigger.deposit')).ok, false,
    '充值到账的活动里拖得进「先充一笔」—— 它建出来当场就满足');
  for (const block of Object.values(TRIGGER_BLOCK_OF)) {
    assert.equal(availability('withdraw.depositFirst', graphWith(block)).ok, true, `${block} 下拖不进「先充一笔」`);
  }
});

test('⑤ 积木 · 「先充一笔」编译成 `withdrawal.depositFirst` 并能反编译回来', () => {
  const g = graphWith('trigger.register', [
    { id: 'w', type: 'withdraw.depositFirst', values: defaultValues('withdraw.depositFirst'), state: 'filled', guessed: [] } as Block,
  ]);
  const spec = compileGraph(g) as { withdrawal?: Record<string, unknown> };
  assert.deepEqual(spec.withdrawal, { depositFirst: {} });
  assert.ok(RuleSpecSchema.safeParse(spec).success);
  const back = decompileSpec(spec);
  assert.ok(back.ok && back.graph.blocks.some((b) => b.type === 'withdraw.depositFirst'),
    '反编译丢了这块积木 —— 运营一打开编辑页,这道闸就从图上消失了');
});

test('⑤ 预检 · 账户类没设开始时间要在**保存前**就说出来(与 zod 同一条判据)', () => {
  // 预检与 zod 不一致的形态是「右栏显示都齐了、点保存被弹回来」。
  for (const block of Object.values(TRIGGER_BLOCK_OF)) {
    const g = graphWith(block);
    g.globals.startsAt = null;
    const issues = graphIssues(g);
    assert.ok(issues.some((i) => i.globalKey === 'startsAt'), `${block} 少了开始时间,预检却说没问题`);
  }
});
