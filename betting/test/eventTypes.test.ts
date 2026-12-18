import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EVENT_TYPES, assertSubscribable, type EventType } from '../src/lib/eventTypes';
import { readFileSync } from 'node:fs';
import { repoFiles } from './scanFiles';

// 事件类型注册表(#161)。三类断言:
// ① 表不变量(neverTrigger 锁死、telemetry 不可订阅)
// ② schema 是守门不是摆设(.strict() 拒多余键、拒缺键、拒非字符串金额)
// ③ 每型一份**镜像 helper 构造**的代表性 payload —— analyticsEvents.ts 的 helper 带
//    'server-only' 无法在单测导入,故在此按 helper 逐字段镜像;helper 改字段没同步
//    schema 时,e2e 里 insert() 的运行时 parse 会红,这里则是最快的第一道。

const ALL = Object.keys(EVENT_TYPES) as EventType[];

test('注册表完整性:每型都有 tier / description / payload schema', () => {
  assert.equal(ALL.length, 28, '现存 28 种 type;增删必须是显式决定(+wallet.bound 2026-09-19 批 4 的绑定收款地址触发;+promo.exec.anomaly 审查 P1-9;+行为埋点 5 型 地基批 3;+补漏 3 型 2026-08-02 小补;+deposit.initiated 2026-08-03 盘点补充值转化率的分母;+密码找回 2 型 2026-08-05;+reversal.anomaly 2026-09-04 盘点 #1 的冲正留痕;+game.launch_failed 2026-09-05 task-03 盘点 #13 启动失败留痕;+promo.identity.blocked 2026-09-18 批 1 的按身份限领拦截留痕 —— 正常的业务拒绝但必须有人看得见,形状照 reward.budget.blocked)');
  for (const t of ALL) {
    const spec = EVENT_TYPES[t];
    assert.ok(['telemetry', 'trigger', 'critical'].includes(spec.tier), t);
    assert.ok(spec.description.length > 0, t);
    assert.ok(typeof spec.emittedInTx === 'boolean', t);
  }
});

test('reward.budget.blocked 锁死为 telemetry + neverTrigger(永不升触发源)', () => {
  const spec = EVENT_TYPES['reward.budget.blocked'];
  assert.equal(spec.tier, 'telemetry');
  assert.equal(spec.neverTrigger, true);
  assert.equal(spec.emittedInTx, false, 'fire-and-forget 旁路写入,按设计可丢');
});

test('不变量:neverTrigger ⇒ telemetry(可丢的事件不可能是触发源)', () => {
  for (const t of ALL) {
    const spec = EVENT_TYPES[t] as { tier: string; neverTrigger?: true };
    if (spec.neverTrigger) assert.equal(spec.tier, 'telemetry', t);
  }
});

test('可订阅面 = 恰好这八型,其余仍不可挂', () => {
  // 扩大可订阅面 = 允许在新事件上盖发钱逻辑,必须是显式决定 —— 改这里之前先确认:
  // 该事件的 emit 是否可靠、订阅者锚是否齐备、backfill 是否覆盖。
  //
  // ⚠️ **2026-09-19(批 4)加了三型,而它们的 emit 不在业务事务里** ——
  // 那是有意的,且不许改:埋点绝不能挡住注册 / 登录 / 绑定收款地址。
  // 于是这条守卫原来那句「是触发档就必须 `emittedInTx === true`」不再成立,
  // 换成下面那条**双出口**:要么 emit 入事务,要么有 anti-join 补漏把丢掉的补回来。
  const TRIGGERS = [
    'bet.settled', 'deposit.credited', 'bet.placed', 'round.settled', 'lottery.settled',
    'user.registered', 'user.login', 'wallet.bound',
  ];
  for (const t of ALL) {
    if (TRIGGERS.includes(t)) {
      assert.doesNotThrow(() => assertSubscribable(t), t);
    } else {
      assert.throws(() => assertSubscribable(t), /埋点档/, t);
    }
  }
});

test('可订阅的每一型都要有投递保证:要么 emit 入事务,要么有补漏把它补回来', () => {
  // **这条是上面那条放开 `emittedInTx` 之后的承重点。** 少了它,
  // 「post-commit + .catch 吞」的事件可以随手翻成 trigger 档,
  // 而那正是「在可丢的地基上盖发钱逻辑」—— 表现是一部分玩家静默拿不到钱。
  //
  // 判的是**接线**不是文件里有没有那个词:`emitBackfillSweep` 必须真的把该型的
  // 扫描结果写进 `gaps[...]`。只 grep 函数名的话,一个定义了但没人调的扫描器照样绿。
  const src = readFileSync(new URL('../src/lib/promoBackfill.ts', import.meta.url), 'utf8');
  const inTx = ALL.filter((t) => EVENT_TYPES[t].emittedInTx);
  for (const t of ['bet.settled', 'deposit.credited', 'bet.placed', 'round.settled', 'lottery.settled'] as const) {
    assert.ok(inTx.includes(t), `${t} 是老的五个触发底座,emit 必须仍在业务事务内`);
  }
  // **逐型各一条**(纪律 ②⁷):合并成「至少有一型接了补漏」的话,
  // 删掉其中一型的扫描器照样绿,而那一型的玩家会静默少领一笔。
  for (const t of ['user.registered', 'user.login', 'wallet.bound'] as const) {
    assert.equal(EVENT_TYPES[t].emittedInTx, false,
      `${t} 的 emit 必须留在 post-commit —— 埋点绝不能挡住注册 / 登录 / 绑定地址`);
    assert.ok(src.includes(`gaps['${t}'] = await sweep`),
      `${t} 是 post-commit emit 的触发档,而 emitBackfillSweep 没有接它的补漏扫描器`
      + ' —— 这就是「在可丢的地基上盖发钱逻辑」');
  }
});

test('schema 是 strict 守门:多余键拒、缺键拒、金额非字符串拒', () => {
  const vip = EVENT_TYPES['vip.levelup'].payload;
  assert.ok(vip.safeParse({ level: 3, xpCents: '12345' }).success);
  assert.ok(!vip.safeParse({ level: 3, xpCents: '12345', extra: 1 }).success, '多余键必须拒(否则 helper 加字段忘改 schema 会静默漂移)');
  assert.ok(!vip.safeParse({ level: 3 }).success, '缺键必须拒');
  assert.ok(!vip.safeParse({ level: 3, xpCents: 12345 }).success, '金额必须是最小单位字符串(ADR-18)');
  assert.ok(!vip.safeParse({ level: 3, xpCents: '123.45' }).success, '金额不得带小数点');
});

// ③ 逐型代表性 payload(镜像 analyticsEvents.ts helper 的构造,逐字段)
const SAMPLES: Record<EventType, unknown> = {
  'bet.settled': { game: 'dice', kind: 'inhouse', currency: 'USD', betCents: '1000', payoutCents: '1980', win: true, multiplier: 1.98, result: { roll: 42 } },
  'deposit.credited': { usdCents: '10000', method: 'crypto', network: 'trc20', orderId: 'o-1', depositIndex: 1 },
  'vip.levelup': { level: 3, xpCents: '500000' },
  'bonus.granted': { currency: 'USD', amountCents: '5000', campaignId: null, sourceType: 'deposit' },
  'bonus.resolved': { grantId: 'g1', status: 'COMPLETED', currency: 'USD', amountCents: '5000', convertedCents: '5000', forfeitedCents: '0', campaignId: null, sourceType: 'cashback' },
  // gameCode:实时那一路 2026-09-11 起带上(返水明细实时行写游戏名)。原来这份镜像没跟上 —— 本条与下方「helper 实际写出的键」
  // 那条都没有,于是 schema 漏认 gameCode 这件事只在 E2E 里红(每一笔实时返水在计提事务里抛错)。
  'rebate.settled': { groupKey: 'slots', groupName: '老虎机', mode: 'realtime', turnoverCents: '10000', rebateCents: '50', rateBps: 50, dateKey: '2026-07-22', gameCode: 'pp:vs20sweet' },
  'reward.granted': { primitive: 'creditCash.grant', sourceType: 'checkin', amountCents: '100', currency: 'USD', grantId: 'rg1', budgetKind: 'scope', ruleId: null },
  'vip.reward.granted': { rewardType: 'WEEKLY', periodKey: '2026-07-13', tierLevel: 3, amountCents: '2500', wagered: false },
  'reward.budget.blocked': { budgetKind: 'scope', budgetKey: 'mech:checkin', amountCents: '300', currency: 'USD' },
  'promo.exec.anomaly': { budgetUnconfigured: 1, triggerMismatch: 0, rejected: 2, invalidRules: 0, riskBlocked: 0 },
  'promo.identity.blocked': { ruleId: 'r-1', signals: ['withdrawAddress'], linkedCount: 2, priorGrants: 1, perUserMax: 1 },
  'reversal.anomaly': { source: 'cg_rollback', effectFailures: 0, firstError: null, rebateLegacySkipped: 1, rebateLateAfterDailySettle: 2, referralLateAfterDailySettle: 1 },
  'bet.placed': { kind: 'provider', game: 'sweet-bonanza', txRef: 'tx-1', roundRef: 'r-1', betCents: '1000', currency: 'USD' },
  'round.settled': { kind: 'provider', provider: 'cryptogame', game: 'sweet-bonanza', roundRef: 'r-1', txRef: 'txw-1', betTotalCents: '2000', winTotalCents: '500', currency: 'USD' },
  'lottery.settled': { lotteryCode: 'hk6', drawId: 'd-1', betCount: 12, betCents: '120000', payoutCents: '80000' },
  // 行为埋点 5 型(地基批 3)
  'user.login': { twoFactor: false },
  'game.launched': { game: 'dice', kind: 'inhouse' },
  'game.launch_failed': { game: 'elitehubz:JILI:1', kind: 'provider', reason: 'upstream_off' },
  'withdraw.requested': { usdCents: '50000', network: 'trc20' },
  'deposit.initiated': { method: 'CRYPTO', network: 'TRON', currency: null },
  'page.viewed': { path: '/games/:game' },
  'session.heartbeat': {},
  // 行为埋点补漏 3 型(2026-08-02 小补)
  'user.registered': { referred: true },
  // 绑定收款地址(批 4,2026-09-19)
  'wallet.bound': { addressId: 'wa-1', family: 'TRON' },
  'user.logout': {},
  'password.reset.requested': { via: 'email' },
  'password.reset.completed': { via: 'agent' },
  'withdraw.resolved': { outcome: 'PAID', usdCents: '50000', network: 'trc20' },
};

test('每型代表性 payload 通过各自 schema(helper↔schema 漂移守卫)', () => {
  for (const t of ALL) {
    const r = EVENT_TYPES[t].payload.safeParse(SAMPLES[t]);
    assert.ok(r.success, `${t}: ${r.success ? '' : JSON.stringify(r.error.issues)}`);
  }
  // rebate.settled 的 dateKey 是向后兼容可选字段:老事件缺失也必须过
  const { dateKey: _omit, ...oldRebate } = SAMPLES['rebate.settled'] as Record<string, unknown>;
  assert.ok(EVENT_TYPES['rebate.settled'].payload.safeParse(oldRebate).success, '老 rebate 事件(无 dateKey)须兼容');

  // deposit.credited 走的是相反的路:v2 把 orderId/depositIndex 转**必填**,
  // 所以 v1 形状必须被**写入侧**拒掉 —— 新事件再也不许缺名次(缺了就是 P0-3 复活)。
  const { depositIndex: _d, ...v1Deposit } = SAMPLES['deposit.credited'] as Record<string, unknown>;
  assert.ok(!EVENT_TYPES['deposit.credited'].payload.safeParse(v1Deposit).success, 'v1 形状(无 depositIndex)必须被拒');
  assert.ok(!EVENT_TYPES['deposit.credited'].payload.safeParse({ ...(SAMPLES['deposit.credited'] as object), orderId: '' }).success, 'orderId 空串必须被拒');
});

test('#163 发射可靠性锁:触发底座两型必须在业务事务内 emit', () => {
  // 回退成 post-commit .catch = 「emit 失败=静默停发」复活(ADR-21 约束 4)。
  assert.equal(EVENT_TYPES['bet.settled'].emittedInTx, true);
  assert.equal(EVENT_TYPES['deposit.credited'].emittedInTx, true);
  // #164 契约:三个新触发底座生来就在事务内
  assert.equal(EVENT_TYPES['bet.placed'].emittedInTx, true);
  assert.equal(EVENT_TYPES['round.settled'].emittedInTx, true);
  assert.equal(EVENT_TYPES['lottery.settled'].emittedInTx, true);
});

test('版本快照锁:bump = 显式决定,改这里之前先想清楚兼容性(#162)', () => {
  // 仅不兼容变更(删字段/改名/改语义)才 bump;新增可选字段不 bump(先例:rebate.settled dateKey)。
  // 这个测试红了 = 有人改了版本 —— 必须同步:①此表 ②CHANGELOG 记录变更内容与迁移口径。
  const versions = Object.fromEntries(ALL.map((t) => [t, EVENT_TYPES[t].version]));
  assert.deepEqual(versions, {
    'bet.settled': 1,
    // v2(阶段 2a A2):orderId + depositIndex 由可选转必填。不兼容 —— 库里的 v1 事件
    // 不带 depositIndex,消费方必须按**版本**分流,不得当作「字段恰好缺失」。
    // 存量兼容:campaigns.ts 保留「没带名次就现算」的回退(那正是 P0-3 的形态,
    // 仅为 v1 事件保留);能否删它看 `promo-dispatch` summary 的 `legacyPending` 是否恒 0。
    'deposit.credited': 2,
    'vip.levelup': 1,
    'bonus.granted': 1,
    'bonus.resolved': 1,
    'rebate.settled': 1,
    'reward.granted': 1,
    'vip.reward.granted': 1,
    'reward.budget.blocked': 1,
    'promo.exec.anomaly': 1,
    'promo.identity.blocked': 1,
    'reversal.anomaly': 2, // 2026-09-17 v2:加推广佣金按天结算后到的退款计数(老 v1 行读侧按 0 处理)
    'bet.placed': 1,
    'round.settled': 1,
    'lottery.settled': 1,
    'user.login': 1,
    'game.launched': 1,
    'game.launch_failed': 1,
    'withdraw.requested': 1,
    'deposit.initiated': 1,
    'page.viewed': 1,
    'session.heartbeat': 1,
    'user.registered': 1,
    'wallet.bound': 1,
    'user.logout': 1,
    // 新增(2026-08-05 密码找回)。两型同形状:requested 与 completed 相减 = 每条路径的流失率。
    'password.reset.requested': 1,
    'password.reset.completed': 1,
    'withdraw.resolved': 1,
  });
});

test('仍然锁死的那几型:telemetry + neverTrigger(2026-08-02 小补)', () => {
  // 与既有行为埋点同一理由:它们是 post-commit、.catch 吞、**按设计允许丢**,
  // 而且**没有 anti-join 补漏**。一旦有人拿它们当触发源,「登出送」「提现到账送」
  // 就会在一部分玩家身上静默不发,而排查时看不出任何异常 ——
  // 事件表里那条本来就"可以没有"。
  //
  // ⚠️ **`user.registered` 已于 2026-09-19(批 4)升档,不在这张清单里了** ——
  // 它的对价是下面那条测试钉的三样(补漏扫描器 + 可订阅 + 仍然 post-commit)。
  // 把它留在这里的话,这条测试会挡住一个已经付过对价的升档;而删掉它却不补
  // 下面那条的话,「可丢的地基上盖发钱逻辑」就没有任何东西看着了。
  for (const t of ['user.logout', 'withdraw.resolved', 'password.reset.requested'] as const) {
    assert.equal(EVENT_TYPES[t].tier, 'telemetry', `${t} 不该是触发档`);
    assert.equal(EVENT_TYPES[t].neverTrigger, true, `${t} 没锁死 —— 将来会有人把发钱挂上去`);
    assert.throws(() => assertSubscribable(t), /埋点档/, `${t} 竟然可以注册订阅者`);
  }
});

test('withdraw.resolved 不许携带收款地址或链上单号(事件表只追加,写进去就收不回)', () => {
  const schema = EVENT_TYPES['withdraw.resolved'].payload;
  // .strict() 的实际效果:多给一个身份字段会被**拒绝**,而不是静默剥掉后落库。
  for (const extra of [{ toAddress: '0xabc' }, { txHash: '0xdead' }, { payoutLogRef: 'l-1' }]) {
    assert.ok(!schema.safeParse({ outcome: 'PAID', usdCents: '1', network: null, ...extra }).success,
      `${Object.keys(extra)[0]} 竟然被接受 —— 身份线索会永久留在事件表里`);
  }
});

// ── 发射可靠性:锁**接线**,不只锁声明(2026-09-02 盘点 #4)────────────────────
//
// 上面那条「触发底座必须在业务事务内 emit」断言的是**注册表里的一个布尔**。
// 而没有任何东西去看**调用点**传的是事务客户端还是 `prisma` —— 把 `deposits.ts` 的
// emit 挪回 post-commit,声明不动,那条断言照样全绿。
//
// 而这正是它要防的那件事:ADR-18 追加说这两型「emit 失败回滚业务是设计」;
// 改回事务外就是「承诺了必达却可丢」,**而两边代码单看都对**。
//
// 判据机械:helper 名 → 型名的映射从 `analyticsEvents.ts` 里解析出来(不手抄),
// 然后扫全仓调用点,比对第一个实参。
test('接线锁:声明 emittedInTx 的型,调用点真的传了事务客户端', () => {
  const helperSrc = readFileSync('src/lib/analyticsEvents.ts', 'utf8');
  // `helperName(client, p) { ... insert(client, x, y, 'type.name'` —— 取每个 helper 与它发的型
  const helperToType = new Map<string, string>();
  for (const m of helperSrc.matchAll(/^\s{2}(\w+)\(/gm)) {
    const name = m[1];
    const after = helperSrc.slice(m.index!);
    const ins = after.match(/insert\((?:client|tx)[^,]*,[^,]+,[^,]+,\s*'([a-z][\w.]*)'/);
    // 只认紧跟在这个 helper 之后、下一个 helper 之前的那次 insert
    const nextHelper = after.slice(1).search(/^\s{2}\w+\(/m);
    if (ins && ins.index !== undefined && (nextHelper < 0 || ins.index < nextHelper)) {
      helperToType.set(name, ins[1]);
    }
  }
  assert.ok(helperToType.size >= 20, `只解析出 ${helperToType.size} 个 helper —— 映射没建起来,守卫在空转`);

  // 生产调用点(脚本目录排除:E2E 夹具会**刻意**两种都试)
  const files = repoFiles(/^src\/.*\.(ts|tsx)$/).filter((f) => f !== 'src/lib/analyticsEvents.ts');
  const bad: string[] = [];
  let seen = 0;
  for (const f of files) {
    const src = readFileSync(f, 'utf8');
    for (const m of src.matchAll(/AnalyticsEvents\.(\w+)\(\s*([A-Za-z_$][\w$]*)/g)) {
      const [, helper, firstArg] = m;
      const type = helperToType.get(helper);
      if (!type) { bad.push(`${f}: AnalyticsEvents.${helper} 不在注册表映射里`); continue; }
      seen++;
      const wantTx = EVENT_TYPES[type as EventType].emittedInTx;
      const isPrisma = firstArg === 'prisma';
      const line = src.slice(0, m.index!).split('\n').length;
      if (wantTx && isPrisma) {
        bad.push(`${f}:${line} ${type} 声明 emittedInTx=true,却传了 prisma —— 承诺了必达,实际可丢`);
      }
      if (!wantTx && !isPrisma) {
        bad.push(`${f}:${line} ${type} 声明 emittedInTx=false,却传了 ${firstArg} —— 一条可丢的埋点进了业务事务,它的失败会回滚真钱`);
      }
    }
  }
  // 扫描面塌了(repoFiles 只列已跟踪文件)时下面会空转全绿(纪律 ②ᶻ″)
  assert.ok(seen >= 30, `只扫到 ${seen} 个 emit 调用点 —— 扫描面塌了,这条守卫在空转`);
  assert.deepEqual(bad, [], `声明与接线对不上:\n${bad.join('\n')}`);
});

test('helper 实际写出的每个键,schema 都认得(从 analyticsEvents.ts 源码读,不靠上面那份手抄镜像)', () => {
  // 2026-09-11 实撞:给 `rebateSettled` 加了 `gameCode`,schema 没加,而上面那份 SAMPLES 是**手抄的镜像**、
  // 也没加 —— 单测全绿,E2E 里每一笔实时返水在计提事务里抛 ZodError(schema 是 `.strict()`)。
  // 镜像与 helper 同源于「人记得两边都改」,错误对称抵消;这条换一个原理:直接读 helper 的对象字面量。
  const src = readFileSync('src/lib/analyticsEvents.ts', 'utf8');
  const bad: string[] = [];
  let parsed = 0;
  for (const m of src.matchAll(/return insert\(client, [^,]+, [^,]+, '([a-z._]+)', \{\n([\s\S]*?)\n\s*\}(?:, [^)]*)?\);/g)) {
    const [, type, body] = m;
    const shape = (EVENT_TYPES[type as EventType]?.payload as unknown as { shape?: Record<string, unknown> } | undefined)?.shape;
    if (!shape) { bad.push(`${type}: 注册表里没有这一型,或它的 payload 不是对象 schema`); continue; }
    const lines = body.split('\n');
    const indent = lines.find((l) => l.trim() && !l.trim().startsWith('//'))?.match(/^\s*/)?.[0] ?? '';
    const keys: string[] = [];
    for (const l of lines) {
      if (!l.startsWith(indent) || /^\s/.test(l.slice(indent.length))) continue; // 只看顶层那一级
      const t = l.trim();
      if (!t || t.startsWith('//')) continue;
      const spread = t.match(/^\.\.\.\(.*?\{\s*(\w+):/);
      const plain = t.match(/^(\w+)(?::|,|$)/);
      const k = spread?.[1] ?? plain?.[1];
      if (k) keys.push(k);
    }
    if (keys.length === 0) { bad.push(`${type}: 一个键都没读出来 —— 解析口径过期了`); continue; }
    parsed++;
    for (const k of keys) if (!(k in shape)) bad.push(`${type}: helper 写了「${k}」,schema 不认 —— 这一型每次 emit 都会抛`);
  }
  assert.ok(parsed >= 12, `只解析出 ${parsed} 个字面量 payload 的 helper —— 扫描口径塌了,这条守卫在空转`);
  assert.deepEqual(bad, [], bad.join('\n'));
});
