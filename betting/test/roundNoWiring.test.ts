import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

/**
 * **12 个写入点各自的表态**(T03 / D-124)与**发号的位置**(幂等短路之后)。
 *
 * 为什么逐处一条:一条断言盖 12 处的话,少一处照样绿(纪律 ②⁷),
 * 而「少一处」的形态是那条链路上的注永远没有号 —— 客服按号查不到,零报错。
 *
 * 这一份只钉**接线**(哪个函数里调了什么、排在谁后面)。**号真的发出来了没有、
 * 撞号了怎么办、老局补不补**由 `scripts/e2e-round-no.ts` 拿真库跑 —— 源码守卫能证明
 * 某个符号出现过,永远证明不了它此刻指的是什么(纪律 ②ˣ)。
 */


const strip = (raw: string) =>
  raw.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

const srcOf = (f: string) => strip(readFileSync(f, 'utf8'));

/** 切出一个函数体(导出与否都认)。切不到 / 切得太短就**当场失败** —— 锚点没了要红在这里,不许空转。 */
function fnRegion(src: string, name: string, file: string): string {
  const m = new RegExp(`(?:export )?(?:async )?function ${name}\\(`).exec(src);
  assert.ok(m, `${file}:找不到函数 ${name} —— 守卫已失去目标(改名了?),不是代码没问题`);
  const start = m.index;
  const rest = src.slice(start + 1);
  const nextFn = /\n(?:export (?:async )?function |async function |function )/.exec(rest);
  const body = rest.slice(0, nextFn ? nextFn.index : rest.length);
  assert.ok(body.length > 200, `${file}:${name} 只切出 ${body.length} 字,守卫会空转`);
  return body;
}

/** 一个写入点的表态。`expect: null` = 这一处**不发号**(D-124)。 */
interface Point {
  label: string;
  file: string;
  fn: string;
  /** 那条写入语句(号必须排在它之后 —— 先有注,才有注单号)。 */
  write: string;
  expect: string | null;
  /** 幂等短路的锚;给了就断言「发号排在它之后」。 */
  idem?: string;
  /**
   * 号还必须排在它**之前**。只有自研一局用:T07 起记账那两行的 reference 就是注单号
   * (PRD §3.5「自研 reference 改为注单号」· D-134 ②),先有号才能记账 ——
   * 于是顺序是「建局 → 发号 → 记账」:号仍在局之后(上面那条不变),同时要在账之前。
   */
  before?: string;
}

const CG = 'src/integrations/cryptogame/wallet.ts';
const EH = 'src/integrations/elitehubz/wallet.ts';

const POINTS: Point[] = [
  // 随改(T07):原来只钉「建局之后才发号」;需求变更后记账的 reference 就是号(PRD §3.5 · D-134 ②),
  // 所以再加一条「发号在记账之前」。这是需求变了,不是为了让守卫变绿 —— 两条一起钉住「建局 → 发号 → 记账」。
  { label: '自研一局', file: 'src/games/engine.ts', fn: 'playGame', write: 'tx.gameRound.create(', expect: 'ensureRoundNo(', before: 'postJournal(' },
  { label: 'cryptogame 下注', file: CG, fn: 'cgBet', write: 'tx.providerTransaction.create(', expect: 'ensureProviderRoundNoForBet(', idem: 'findOwnTx(' },
  { label: 'cryptogame 派彩', file: CG, fn: 'cgWin', write: 'tx.providerTransaction.create(', expect: 'ensureProviderRoundNo(', idem: 'findOwnTx(' },
  { label: 'cryptogame 回滚', file: CG, fn: 'cgRollback', write: 'tx.providerTransaction.create(', expect: 'ensureProviderRoundNo(', idem: 'findOwnTx(' },
  { label: 'EliteHubz 下注', file: EH, fn: 'ehDeduct', write: 'tx.providerTransaction.create(', expect: 'ensureProviderRoundNoForBet(', idem: 'findOwnTx(' },
  { label: 'EliteHubz 派彩', file: EH, fn: 'ehWin', write: 'tx.providerTransaction.create(', expect: 'ensureProviderRoundNo(', idem: 'findOwnTx(' },
  { label: 'EliteHubz 结算完成', file: EH, fn: 'ehComplete', write: 'tx.providerTransaction.create(', expect: 'ensureProviderRoundNo(', idem: 'findOwnTx(' },
  { label: 'EliteHubz 退款族落账', file: EH, fn: 'ehApplyPlan', write: 'tx.providerTransaction.createMany(', expect: 'ensureProviderRoundNo(' },
  { label: 'EliteHubz 无锚入账', file: EH, fn: 'ehUnanchoredCall', write: 'tx.providerTransaction.create(', expect: null },
  { label: '孤儿注退款', file: 'src/lib/cryptogameRecon.ts', fn: 'sweepOrphanBets', write: 'tx.providerTransaction.create(', expect: 'ensureProviderRoundNo(' },
  { label: '六合彩一次提交', file: 'src/lib/lottery.ts', fn: 'placeBets', write: 'tx.lotteryBet.createMany(', expect: 'ensureRoundNo(' },
  { label: '人工作废', file: 'src/lib/pendingRounds.ts', fn: 'voidPendingRound', write: 'tx.providerTransaction.createMany(', expect: 'ensureRoundNo(' },
];

test('前置断言:12 个写入点都还在这张表里', () => {
  assert.equal(POINTS.length, 12, '写入点的数量变了就要重新逐处判「这一处要不要号」(D-124),不许顺手改这个数');
});

for (const p of POINTS) {
  test(`写入点表态 · ${p.label}(${p.fn})`, () => {
    const body = fnRegion(srcOf(p.file), p.fn, p.file);
    const w = body.indexOf(p.write);
    assert.ok(w >= 0, `${p.file}:${p.fn} 里找不到写入语句 ${p.write} —— 守卫会空转`);
    if (p.expect === null) {
      assert.ok(!/ensure(Provider)?RoundNo/.test(body),
        `${p.file}:${p.fn} 给一笔没有下注的入账发了注单号 —— D-124:客服按号查到的应该都是玩家押过钱的单`);
      return;
    }
    const e = body.indexOf(p.expect);
    assert.ok(e >= 0,
      `${p.file}:${p.fn} 没有调 ${p.expect} —— 这条链路上的注永远拿不到号,而下注本身完全正常(零报错)`);
    // 幂等顺序先判:发号跑到幂等短路前面时,它通常也跑到了写入前面,先报这一条更说得出要害。
    if (p.idem) {
      const i = body.indexOf(p.idem);
      assert.ok(i >= 0, `${p.file}:${p.fn} 里找不到幂等锚 ${p.idem} —— 守卫会空转`);
      assert.ok(i < e,
        `${p.file}:${p.fn} 的发号排在幂等短路之前 —— 同一笔重投会再走一次发号,`
        + '而对方那边这笔早已成局(与单笔上限同一条顺序规矩)');
    }
    assert.ok(w < e, `${p.file}:${p.fn} 在写入注单之前就发号了 —— 先有注才有注单号`);
    if (p.before) {
      const b = body.indexOf(p.before);
      assert.ok(b >= 0, `${p.file}:${p.fn} 里找不到 ${p.before} —— 守卫会空转`);
      assert.ok(e < b,
        `${p.file}:${p.fn} 的发号排在 ${p.before} 之后 —— 记账的 reference 就是注单号(PRD §3.5 · D-134 ②),`
        + '没有号就记不了账;顺序必须是「建局 → 发号 → 记账」');
    }
  });
}

test('自研一局:建局、发号、记账在同一个事务里(发号失败整局回滚的前提)', () => {
  const f = 'src/games/engine.ts';
  const body = fnRegion(srcOf(f), 'playGame', f);
  const t = body.indexOf('prisma.$transaction(');
  assert.ok(t >= 0, `${f}:playGame 里找不到 prisma.$transaction( —— 守卫会空转`);
  for (const step of ['tx.gameRound.create(', 'ensureRoundNo(tx', 'postJournal(tx']) {
    const i = body.indexOf(step);
    assert.ok(i >= 0, `${f}:playGame 里找不到 ${step} —— 守卫会空转`);
    assert.ok(t < i, `${f}:playGame 的 ${step} 跑到了下注事务外面 —— 发不出号时局 / 账不会跟着回滚(D-109)`);
  }
});

test('退款族三个动词都先幂等短路、再经 ehApplyPlan 落账发号', () => {
  const src = srcOf(EH);
  for (const fn of ['ehRefund', 'ehResettle', 'ehReopenRound']) {
    const body = fnRegion(src, fn, EH);
    const idem = body.indexOf('findOwnTx(');
    const apply = body.indexOf('ehApplyPlan(');
    assert.ok(idem >= 0 && apply >= 0, `${EH}:${fn} 里找不到幂等锚或落账入口 —— 守卫会空转`);
    assert.ok(idem < apply, `${EH}:${fn} 的落账(连带发号)排在幂等短路之前`);
  }
});

// ── 发号失败怎么回(D-123)—— 逐个动词钉,不合并 ────────────────────────────

const MAPPINGS: Array<{ file: string; fn: string; expect: RegExp; why: string }> = [
  { file: 'src/games/engine.ts', fn: 'playGame', expect: /RoundNoExhaustedError\) throw new GameError\(/, why: '自研:玩家要看到一句能懂的话,不是 500' },
  { file: 'src/lib/lottery.ts', fn: 'placeBets', expect: /RoundNoExhaustedError\) throw new LotteryError\(/, why: '六合彩:同上' },
  { file: CG, fn: 'cgBet', expect: /RoundNoExhaustedError\) throw new CgWalletError\(CgError\.BUSY/, why: 'cryptogame:5000 我方内部错误档' },
  { file: CG, fn: 'cgWin', expect: /RoundNoExhaustedError\) throw new CgWalletError\(CgError\.BUSY/, why: '同上' },
  { file: CG, fn: 'cgRollback', expect: /RoundNoExhaustedError\) throw new CgWalletError\(CgError\.BUSY/, why: '同上' },
  { file: EH, fn: 'ehDeduct', expect: /RoundNoExhaustedError\) throw new EhWalletError\(EhCode\.ERROR/, why: 'EliteHubz:-1 我方内部错误档' },
  { file: EH, fn: 'ehWin', expect: /RoundNoExhaustedError\) throw new EhWalletError\(EhCode\.ERROR/, why: '同上' },
  { file: EH, fn: 'ehComplete', expect: /RoundNoExhaustedError\) throw new EhWalletError\(EhCode\.ERROR/, why: '同上' },
  { file: EH, fn: 'ehRefundCatch', expect: /RoundNoExhaustedError\) throw new EhWalletError\(EhCode\.ERROR/, why: '退款族三个动词共用这个 catch' },
];

for (const m of MAPPINGS) {
  test(`发号失败的回码 · ${m.fn}`, () => {
    const body = fnRegion(srcOf(m.file), m.fn, m.file);
    assert.match(body, m.expect,
      `${m.file}:${m.fn} 没把发号失败翻译成本协议的码(${m.why})—— `
      + '落到兜底分支的话,自研会变成 HTTP 500、三方会变成一句与事实无关的 internal_error');
  });
}

// ── 分配层自己的两条 ────────────────────────────────────────────────────────

test('分配层不许 create + 捕获唯一冲突:全仓只许 roundNo.createMany({ skipDuplicates })', () => {
  // 「全仓不许 roundNo.create(」已并进 test/singleSiteRegistry.test.ts G2-15(2026-09-11 T09);这里只剩正面那一半。
  const alloc = srcOf('src/lib/roundNo.ts');
  assert.match(alloc, /createMany\(\{[\s\S]{0,200}skipDuplicates: true/, '分配层的插入必须带 skipDuplicates');
});

test('测试用的注入口生产代码一处都不许调,默认出口是真的随机源与真的告警通道', () => {
  const alloc = srcOf('src/lib/roundNo.ts');
  assert.match(alloc, /const DEFAULT_DEPS: RoundNoDeps = \{ gen: newRoundNo, alert: fireAlert \}/,
    '默认依赖被换掉了 —— 那意味着生产要么不用密码学随机源、要么撞号失败没有信号');
  // 「生产代码一处都不许调注入口」已并进 test/singleSiteRegistry.test.ts G2-16(2026-09-11 T09;T08 · S-18 的已知实例一并搬过去)。
});
