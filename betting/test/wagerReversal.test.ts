import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// 退款/冲正反转打码(BON-M1)的**源码级**守卫。资金行为本身由
// `scripts/e2e-refund-wagering.ts` 在真库上验;这里钉的是「接线不许悄悄断掉」——
// 断掉的形态全是静默的:钱退了、打码没退,账面自洽、零报错。

const strip = (raw: string) =>
  raw.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

const src = (f: string) => strip(readFileSync(f, 'utf8'));

test('打码推进必写流水:四个调用点全部传锚,且写入用「冲突即累加」', () => {
  const bonus = src('src/lib/bonus.ts');
  // 推进与写流水必须同函数体内(同事务)——事务外写会出现「进度涨了、流水没记」,
  // 那笔进度此后永远反转不掉。
  assert.match(bonus, /await writeWagerEntry\(tx, \{/, 'recordWagering 没有写流水');
  assert.match(bonus, /ON CONFLICT \("tenantId","refKey","grantId"\) DO UPDATE SET/,
    '流水写入不是「冲突即累加」—— 六合彩结算分批,同一聚合锚会跨批多次推进,跳过写入会静默少记');
  assert.match(bonus, /"progressCents"\s*=\s*"WagerEntry"\."progressCents"\s*\+\s*EXCLUDED\."progressCents"/,
    '冲突分支没有累加 progressCents(覆盖或忽略都会让冲正少退)');

  // 四条下注路径逐条钉住(按屏宽形态拆开钉的同型:合并写会让删掉其中一条照样绿)
  const anchors: Array<[string, RegExp]> = [
    ['src/games/engine.ts', /refKey: `game:\$\{round\.id\}`/],
    ['src/integrations/cryptogame/wallet.ts', /refKey: `cg:\$\{txRef\}`/],
    ['src/lib/lottery.ts', /refKey: `lottery:\$\{drawId\}:\$\{userId\}:\$\{play\}`/],
  ];
  for (const [f, re] of anchors) {
    assert.match(src(f), re, `${f} 的 recordWagering 没传正确的锚`);
  }
});

test('三条退款路径都接了反转,且在资金事务内', () => {
  // ⚠️ **2026-09-04 升级**:三条路径不再各自直调 `reverseWagering`,一律走唯一冲正入口
  // `roundReversal.reverseRoundEffects`(盘点 #1)。判据跟着换了**载体**、没换**内容** ——
  // 仍然钉「这条路径的退款函数体内传了正确的锚与累计比例」,只是锚现在长在计划对象里。
  // 断掉的形态照旧全是静默的:钱退了、打码没退,账面自洽、零报错。
  const cases: Array<[string, string, RegExp]> = [
    // **比例必须是累计口径**:反转函数按「目标 = 推进额 × 比例 − 已冲正额」算(这个口径才幂等),
    // 传本次额的话第二笔部分回滚会被减掉第一笔已冲的量 —— 两笔合计全额退款后打码残留 40%。
    ['cryptogame 回滚', 'src/integrations/cryptogame/wallet.ts', /wagering: \{ refKeys: \[`cg:\$\{refBet\}`\], ratioNum: already \+ amount, ratioDen: bet\.amount \}/],
    ['孤儿退款', 'src/lib/cryptogameRecon.ts', /wagering: \{ refKeys: \[`cg:\$\{bet\.txRef\}`\] \}/],
  ];
  for (const [name, f, re] of cases) {
    assert.match(src(f), re, `${name} 没接反转 —— 退了本金而打码原样留着`);
    assert.match(src(f), /await reverseRoundEffects\(tx, \{/, `${name} 没走唯一冲正入口(各写一遍就是漏掉某一样的开始)`);
  }
  // **共用件自己必须真的调 reverseWagering** —— 上面几条只证明「参数传对了」,
  // 把执行那一步删掉的话,参数照样传得漂漂亮亮而一分钱都不退(纯函数守卫不覆盖接线,②⁗)。
  assert.match(src('src/lib/roundReversal.ts'), /await reverseWagering\(tx, \{/, '共用冲正件里没有真的退打码');
  // 孤儿退款是**绕过 cgRollback 直接 postJournal** 的第二条退钱出口,单独钉一句:
  // 只接钱包回调那条的话,联调期开关一开它就会真实漏退。
  assert.match(src('src/lib/cryptogameRecon.ts'), /orphan_refund'[\s\S]{0,600}reverseRoundEffects|reverseRoundEffects[\s\S]{0,600}cg_orphan_refund/,
    '孤儿自愈路径与反转不在同一段落 —— 极可能没在同一事务里');
});

// ⚠️「六合彩整期冲正接了打码反转」整条已随该功能整体下线(2026-09-22)一并删除 ——
// lottery.ts 不再有冲正落点,`refKey: \`lottery:${drawId}:${userId}:${play}\`` 这条锚只剩
// 上面「打码推进必写流水」那条覆盖的结算侧调用点。

test('经验回退绝不能用 addVipXpInTx(负值会被静默吞掉)', () => {
  const vip = src('src/lib/vipXp.ts');
  // addVipXpInTx 开头就是 delta<=0 直接 return:传负值 = 接线看起来接上了、实际一分不扣、
  // 零报错。这是本模块唯一「不红也不报错」的失效形态,必须有独立函数。
  assert.match(vip, /export async function reverseVipXpInTx/, '缺少专用的经验回退函数');
  assert.match(vip, /GREATEST\(0, "vipXp" - \$\{delta\}\)/, '回退没有 0 下限(经验会被扣成负数)');
  // 执行那一步现在住在共用件里(2026-09-04),两条三方路径只负责算出要退多少。
  assert.match(src('src/lib/roundReversal.ts'), /await reverseVipXpInTx\(tx, plan\.userId/, '共用冲正件里没有真的退经验');
  assert.ok(!/addVipXpInTx\(/.test(src('src/lib/roundReversal.ts')), '共用件拿 addVipXpInTx 退经验 —— 负值会被静默吞掉');
  for (const f of ['src/integrations/cryptogame/wallet.ts', 'src/lib/cryptogameRecon.ts']) {
    assert.ok(!/addVipXpInTx\([^)]*-\s*/.test(src(f)), `${f} 拿 addVipXpInTx 传了负值 —— 静默失效`);
    assert.match(src(f), /vipXp: \{ deltaCents: vipXpDelta\(/, `${f} 没回退经验`);
  }
});

test('已转真金 → 不追讨但必须告警(运营看得见)', () => {
  const bonus = src('src/lib/bonus.ts');
  // 三种非 ACTIVE 状态要分流:COMPLETED 才是泄漏;EXPIRED/CANCELLED 的奖金已被没收回
  // 平台、玩家一分没拿到,报「已兑付」是纯误报,会稀释运营对真告警的注意力。
  assert.match(bonus, /r\.status === 'COMPLETED'/, '没有单独处理「已转真金」');
  assert.match(bonus, /outcome: 'UNRECOVERABLE'/, '已转真金没留证');
  assert.match(bonus, /outcome: 'MOOT'/, '过期/取消没有与泄漏区分开(会误报告警)');
  assert.ok(!/status === 'EXPIRED'[\s\S]{0,200}unrecoverableCents \+=/.test(bonus),
    '过期奖金被算进了泄漏额 → 误报');

  const risk = src('src/lib/risk.ts');
  // 中文名 2026-09-18 起只在唯一登记表 `riskTypeLabels.ts`(T09),风控页与站内信都读它。
  assert.match(src('src/lib/riskTypeLabels.ts'), /bonus_leak: '退款后奖金已兑付'/, '风控页认不出新告警类型(运营看不到)');
  assert.match(risk, /export async function raiseBonusLeakFlag/, '缺少告警入口');
  // 三条退款路径都要在泄漏时告警
  for (const f of ['src/integrations/cryptogame/wallet.ts', 'src/lib/cryptogameRecon.ts']) {
    assert.match(src(f), /raiseBonusLeakFlag\(/, `${f} 泄漏时不告警 —— 静默失败`);
  }
});

test('充值冲正必须作废该笔充值发出的奖金(批 3)', () => {
  const dep = src('src/lib/deposits.ts');
  // 钱退回去了而奖金留着 = 「充值→拿奖金→刷完提现→拒付」的套利窗口。
  // 必须与冲正**同事务**:分开做会留下「钱退了、奖金还活着」的中间态。
  assert.match(dep, /await voidGrantsForReversedDeposit\(tx, \{/,
    'reverseDeposit 没作废该笔充值发出的奖金 —— 退款套利窗口敞着');
  assert.match(dep, /raiseBonusLeakFlag\(\{[\s\S]{0,200}source: 'deposit_reversal'/,
    '奖金已转真金时不告警 —— 静默');

  const bonus = src('src/lib/bonus.ts');
  // ⚠️ 这里原来钉的是 `"sourceType" = 'deposit'` —— 而今天没有任何生产代码写 `deposit`,
  // 营销执行器写的是 `promo`。守卫把「作废一个都作废不掉」的写法钉成了正确答案(2026-09-30 修)。
  // 所以现在两头一起钉:作废侧认 `promo`,且发放侧充值触发的锚确实是裸单号、sourceType 确实是 `promo`。
  assert.match(bonus, /"sourceType" IN \('promo', 'deposit'\) AND "sourceRef" = \$\{args\.orderId\}/,
    '作废没有按「该笔充值」定位(锚错了会误伤别的奖金,或一个都作废不掉)');
  const exec = src('src/lib/promoExecutor.ts');
  assert.match(exec, /const grantRef = input\.kind === 'deposit' \? input\.anchor\b/,
    '执行器充值触发的锚不再是裸单号 —— 冲正作废按 sourceRef = orderId 找不到它');
  assert.match(exec, /idempotencyKey, budgetRef, sourceType: 'promo',/,
    '执行器发放的 sourceType 不再是 promo —— 冲正作废认不出它');
  assert.match(bonus, /FOR UPDATE/, '作废前没锁行(并发二次冲正会重复作废)');
  // 作废的是**锁定中**的奖金;已转真金的按拍板不追讨
  assert.match(bonus, /g\.status === 'ACTIVE'[\s\S]{0,300}forfeitGrantInTx\(tx, g, 'CANCELLED', 'deposit_reversal'\)/,
    '作废分支不对(状态或原因写错)');
  assert.match(bonus, /g\.status === 'COMPLETED'[\s\S]{0,120}leakedCents \+=/,
    '已转真金没有计入泄漏额(运营收不到告警)');
});

test('反转的锁序与推进一致,且不论奖金状态都锁', () => {
  const bonus = src('src/lib/bonus.ts');
  // 锁序不一致 = 并发退款与下注死锁;只锁 ACTIVE = 两次并发退款在「已转真金」分支上
  // 并行跑,双发告警 + 脏写 reversedCents。
  assert.match(bonus, /ORDER BY g\."createdAt" ASC\s*\n?\s*FOR UPDATE OF e, g/,
    '反转没有按奖金 createdAt 升序锁(与 recordWagering 同序),或漏锁了流水行');
  assert.match(bonus, /ORDER BY "createdAt" ASC\s*\n?\s*FOR UPDATE/, 'recordWagering 的锁序被改了');
});
