import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Tenant } from '@prisma/client';
import {
  DRAW_EFFECT, POST_SETTLE_GROUP, chunk, drawUserFacts, winNoticeUsers, winNotice, winNoticeTitle, WIN_NOTICE_SENDER,
  vipUpgradeUserIds, isLegacyWinNotice, isLegacyBigWinFlag,
} from '../src/lib/lotteryPostSettleSpec';
import { DEFAULT_VIP_TIERS } from '../src/lib/vipConfig';
import { bigWinVerdict } from '../src/lib/risk';
import { regionFrom, fnBody, braceBlock } from './sliceAt';
import { repoFiles } from './scanFiles';

/**
 * 六合彩结算后效果可续跑(战役「六合彩结算吞吐」T06b · PRD 2026-09-17-lottery-settle-throughput §3.5)。
 *
 * 口径在纯层 `lotteryPostSettleSpec.ts`(喂数据跑),接线与单源在 handler / 风控 / 结算收尾(读源码)。
 * 行为层(即时投递、G5 中途失败、冲正赛跑、冲正穿插分组、上线过渡、大奖来源、双租户)在
 * `scripts/e2e-lottery.ts` 的 T06b 块 —— 这里不重复,只钉 E2E 断不到的「只有一份」与「接没接上」。
 */

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
/** 只留代码行,并去掉行尾 // 注释(注释里写着同一个名字不算数,纪律 ②′)。 */
const codeOnly = (src: string) => src.split('\n')
  .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
  .map((l) => l.replace(/\s\/\/.*$/, ''))
  .join('\n');

// ── 纯层:谁收信、谁进大奖判定 ──────────────────────────────────────────────────

test('① 汇总折叠:WON+LOST 派彩收信,和局只进大奖派彩;只押和局的人不进人群(与改前逐字同口径)', () => {
  const facts = drawUserFacts([
    { userId: 'u2', status: 'WON', amountCents: 1000n, payoutCents: 48995n },
    { userId: 'u2', status: 'DRAWN', amountCents: 2000n, payoutCents: 2000n },
    { userId: 'u1', status: 'LOST', amountCents: 1000n, payoutCents: 0n },
    { userId: 'u3', status: 'DRAWN', amountCents: 500n, payoutCents: 500n }, // 只押和局
    { userId: 'u4', status: 'CANCELED', amountCents: 500n, payoutCents: 0n }, // 不参与
  ]);
  assert.deepEqual(facts, [
    { userId: 'u1', winPayoutCents: 0n, bigWinPayoutCents: 0n },
    { userId: 'u2', winPayoutCents: 48995n, bigWinPayoutCents: 50995n },
  ]);
  assert.deepEqual(winNoticeUsers(facts).map((f) => f.userId), ['u2'], '输家不收中奖信');
});

test('② 分组:按人数切,尾组不足也算一组;组大小非正时整体一组(不死循环)', () => {
  assert.deepEqual(chunk([1, 2, 3], 2), [[1, 2], [3]]);
  assert.deepEqual(chunk([], 2), []);
  assert.deepEqual(chunk([1, 2], 0), [[1, 2]]);
  assert.equal(POST_SETTLE_GROUP, 1000);
  assert.deepEqual(Object.values(DRAW_EFFECT).sort(), ['BIG_WIN', 'WIN_NOTICE'], '效果种类取值变了 —— 改名会让已写下的锚全部失效(重试时重发)');
});

test('③ 中奖信文案与改前逐字相同(D-284 ①,期望值按字面写,不调被测函数拼)', () => {
  const n = winNotice({ issue: '2026-100', drawNumbers: [1, 2, 3, 4, 5, 6], specialNumber: 7, payoutCents: 48995n, currency: 'USD' });
  assert.deepEqual(n, {
    senderLabel: '六合彩开奖',
    title: '2026-100 期开奖 · 恭喜中奖',
    body: '本期开奖号码 01 02 03 04 05 06 特 07。您中奖派彩 $489.95 已到账,详情见六合彩页的「我的投注」。',
  });
  assert.equal(winNoticeTitle('M-001'), 'M-001 期开奖 · 恭喜中奖');
  assert.equal(WIN_NOTICE_SENDER, '六合彩开奖');
});

test('④ VIP:只挑按经验该升级的人(已在目标等级 / 经验不够的不调)', () => {
  const silver = DEFAULT_VIP_TIERS[1].xpThresholdCents;
  const ids = vipUpgradeUserIds([
    { id: 'up', vipXp: silver, vipLevel: 0 },
    { id: 'same', vipXp: silver, vipLevel: 1 },
    { id: 'low', vipXp: 0n, vipLevel: 0 },
  ], DEFAULT_VIP_TIERS);
  assert.deepEqual(ids, ['up']);
});

// ── 上线过渡(删除条件:上线满 24 小时后的下一个发布删除,同批删本组守卫)──────────────

test('⑤ 上线过渡 · 中奖信:同人 + 旧发件人 + 旧标题 + 不早于本期 settledAt 才认', () => {
  const settledAt = new Date('2026-09-18T10:00:00Z');
  const draw = { issue: 'X-1', settledAt };
  const base = { targetUserId: 'u1', senderLabel: '六合彩开奖', title: 'X-1 期开奖 · 恭喜中奖', createdAt: new Date('2026-09-18T10:00:01Z') };
  assert.equal(isLegacyWinNotice(base, draw, 'u1'), true);
  assert.equal(isLegacyWinNotice({ ...base, createdAt: new Date('2026-09-18T09:59:59Z') }, draw, 'u1'), false,
    '早于本期 settledAt 的同标题信不是本期的(多彩种同期号时是别的彩种的信)');
  assert.equal(isLegacyWinNotice(base, draw, 'u2'), false, '别人的信');
  assert.equal(isLegacyWinNotice({ ...base, title: 'X-2 期开奖 · 恭喜中奖' }, draw, 'u1'), false, '别的期');
  assert.equal(isLegacyWinNotice(base, { issue: 'X-1', settledAt: null }, 'u1'), false, '没有 settledAt 不认');
});

test('⑥ 上线过渡 · 大奖标记:同人 + big_win + source 等于本期彩种码 + 不早于 settledAt 才认', () => {
  const settledAt = new Date('2026-09-18T10:00:00Z');
  const draw = { lotteryCode: 'hk6', settledAt };
  const base = { userId: 'u1', type: 'big_win', detail: { source: 'hk6', payoutUsd: 490, currency: 'USD' }, createdAt: new Date('2026-09-18T10:00:01Z') };
  assert.equal(isLegacyBigWinFlag(base, draw, 'u1'), true);
  assert.equal(isLegacyBigWinFlag({ ...base, detail: { source: 'dice' } }, draw, 'u1'), false,
    '自研游戏的大奖(source = 游戏码)不是本期的 —— 当成本期的话本期大奖永远不建');
  assert.equal(isLegacyBigWinFlag({ ...base, detail: { source: 'cg:x' } }, draw, 'u1'), false, 'cryptogame 的大奖');
  assert.equal(isLegacyBigWinFlag({ ...base, createdAt: new Date('2026-09-18T09:00:00Z') }, draw, 'u1'), false, '早于本期 settledAt');
  assert.equal(isLegacyBigWinFlag({ ...base, type: 'large_bet' }, draw, 'u1'), false);
  assert.equal(isLegacyBigWinFlag({ ...base, detail: null }, draw, 'u1'), false);
});

test('⑦ 上线过渡这段判断集中在一处、写明删除条件,并登记在 roadmap 任务池(删的时候同批删本组守卫)', () => {
  const spec = read('src/lib/lotteryPostSettleSpec.ts');
  assert.match(spec, /删除条件:上线满 24 小时后的下一个发布删除本段/, '纯层那段过渡判断的删除条件文字没了');
  const handler = codeOnly(read('src/lib/lotteryPostSettle.ts'));
  assert.match(handler, /isLegacyWinNotice\(/, 'handler 没接中奖信的过渡判断');
  assert.match(handler, /isLegacyBigWinFlag\(/, 'handler 没接大奖标记的过渡判断');
  // 过渡判断只许在「该期一个锚都没有」时查 —— 否则每次重试都会多两次查询,且 G5 重试时会把本单刚发的信当成旧信
  const gate = regionFrom(handler, 'const anyAnchor = await prisma.lotteryDrawEffect.findFirst', 'const kindWin', '守卫⑦ 过渡段');
  assert.match(gate, /if \(!anyAnchor\) \{/, '过渡判断不再挂在「该期一个锚都没有」下面');
  const roadmap = read('docs/roadmap.md');
  assert.match(roadmap, /上线满 24 小时后,下一个发布删除六合彩结算后效果的上线过渡判断/, 'roadmap 任务池里那一行没了(D-284 ②)');
});

// ── 大奖阈值:全仓一份口径 ────────────────────────────────────────────────────────

const tenantWith = (bigWin: unknown) => ({ id: 't', config: { risk: { bigWin } } }) as unknown as Tenant;

test('⑧ 大奖判定(纯函数):阈值、严重度 5 倍档、detail 与通知文案与改前逐字相同', () => {
  const t = tenantWith({ enabled: true, thresholdUsd: 100 });
  assert.equal(bigWinVerdict(t, { payoutAmount: 9999n, currency: 'USD', source: 'hk6' }), null, '$99.99 没过 $100');
  assert.deepEqual(bigWinVerdict(t, { payoutAmount: 48995n, currency: 'USD', source: 'hk6' }), {
    severity: 'MEDIUM', detail: { payoutUsd: 490, source: 'hk6', currency: 'USD' }, note: '单笔中奖 $490(hk6),请留意庄家敞口。',
  });
  assert.equal(bigWinVerdict(t, { payoutAmount: 50000n, currency: 'USD', source: 'hk6' })?.severity, 'HIGH', '≥ 阈值 × 5 为 HIGH');
  assert.equal(bigWinVerdict(tenantWith({ enabled: false, thresholdUsd: 100 }), { payoutAmount: 99999n, currency: 'USD', source: 'hk6' }), null, '规则关着');
  assert.equal(bigWinVerdict(t, { payoutAmount: 0n, currency: 'USD', source: 'hk6' }), null, '派彩 0');
});

test('⑨ 大奖阈值只有一份口径:evaluateBigWin 与六合彩 handler 都调 bigWinVerdict,别处不许再写阈值 / 严重度', () => {
  const risk = read('src/lib/risk.ts');
  const evalBody = codeOnly(regionFrom(risk, 'export async function evaluateBigWin', '\nexport interface BigWinVerdict', '守卫⑨ evaluateBigWin'));
  assert.match(evalBody, /bigWinVerdict\(/, 'evaluateBigWin 不再调 bigWinVerdict');
  assert.doesNotMatch(evalBody, /thresholdUsd|\.bigWin\b/, 'evaluateBigWin 里又自己写了一份阈值判定');
  const verdictBody = regionFrom(risk, 'export function bigWinVerdict', '\n}\n', '守卫⑨ bigWinVerdict');
  // 大奖规则(`.bigWin`)在风控文件里只许被 riskRules 的解析段与 bigWinVerdict 读 —— 别处再读就是第二份阈值口径。
  // (大额投注 / 大额充值也有「阈值 × 5」,那是它们自己的规则,不算。)
  // 2026-09-19(T13a):解析段从 `risk.ts` 搬进了纯层 `riskRulesSpec.ts`(`resolveRiskRules`),所以「风控文件」= 这两份合起来扫;
  // `risk.ts` 里的 `riskRules` 必须只是调它(不许在 risk.ts 里又长出一段解析)。
  assert.match(codeOnly(risk), /return resolveRiskRules\(tenant\?\.config\)/, 'risk.ts 的 riskRules 不再调纯层的解析');
  const readers = [...codeOnly(risk).split('\n'), ...codeOnly(read('src/lib/riskRulesSpec.ts')).split('\n')].filter((l) => /\.bigWin\b/.test(l));
  assert.ok(readers.length >= 2, `前置:风控文件里读大奖规则的行只找到 ${readers.length} 行 —— 扫描方式坏了`);
  for (const l of readers) {
    assert.ok(/r\.bigWin\?\./.test(l) || /riskRules\(tenant\)\.bigWin;/.test(l), `风控文件里又有一处读大奖规则:${l.trim()} —— 阈值口径只许在 bigWinVerdict 里`);
  }
  assert.match(verdictBody, /riskRules\(tenant\)\.bigWin;/, 'bigWinVerdict 不再从 riskRules 取大奖规则');
  assert.match(verdictBody, /rule\.thresholdUsd \* 5/, '严重度 5 倍档不在 bigWinVerdict 里');
  const handler = codeOnly(read('src/lib/lotteryPostSettle.ts'));
  assert.match(handler, /bigWinVerdict\(/, '六合彩 handler 不再调 bigWinVerdict');
  assert.doesNotMatch(handler, /thresholdUsd|\.bigWin\b|riskRules\(/, '六合彩 handler 里又自己写了一份大奖阈值口径');
});

// ── 中奖信文案:全仓一份 ──────────────────────────────────────────────────────────

test('⑩ 中奖信的发件人与标题字面量在 src/ 里只许出现在纯层一处(发信与过渡判断共用)', () => {
  const files = repoFiles(/^src\/.*\.tsx?$/);
  assert.ok(files.length > 200, `前置:扫描面塌了,只扫到 ${files.length} 个文件`);
  assert.ok(files.includes('src/lib/lotteryPostSettle.ts'), '前置:handler 不在扫描面里');
  const hits = (re: RegExp) => files.filter((f) => re.test(codeOnly(read(f))));
  assert.deepEqual(hits(/['"`]六合彩开奖['"`]/), ['src/lib/lotteryPostSettleSpec.ts'], '中奖信发件人又被写了第二份');
  assert.deepEqual(hits(/期开奖 · 恭喜中奖/), ['src/lib/lotteryPostSettleSpec.ts'], '中奖信标题又被写了第二份');
});

// ── 锚的写法与事务边界 ────────────────────────────────────────────────────────────

test('⑪ 锚一律 createManyAndReturn + skipDuplicates,不许 create()/upsert + 捕获唯一冲突(ADR-21 约束 1)', () => {
  const handler = codeOnly(read('src/lib/lotteryPostSettle.ts'));
  const writes = handler.match(/lotteryDrawEffect\.\w+\(/g) ?? [];
  assert.deepEqual([...new Set(writes)].sort(), ['lotteryDrawEffect.createManyAndReturn(', 'lotteryDrawEffect.findFirst('],
    `锚表的访问方式变了:${writes.join(' ')}`);
  for (const m of handler.matchAll(/lotteryDrawEffect\.createManyAndReturn\(\{[\s\S]*?\}\);/g)) {
    assert.match(m[0], /skipDuplicates: true/, '写锚没带 skipDuplicates —— 重试时撞唯一约束会 ABORT 整个事务');
  }
  assert.doesNotMatch(handler, /P2002/, 'handler 里出现了捕获唯一冲突的写法');
});

test('⑫ 每组一个事务:先共享锁复判「已开奖」,再写锚,再发信 / 建标记 —— 三者同一个事务', () => {
  const handler = codeOnly(read('src/lib/lotteryPostSettle.ts'));
  const txs: string[] = [];
  let from = 0;
  for (;;) {
    const i = handler.indexOf('prisma.$transaction(async (tx) => {', from);
    if (i < 0) break;
    const open = handler.indexOf('{', i + 'prisma.$transaction(async (tx) => '.length - 1);
    const { body, closeIdx } = braceBlock(handler, open);
    txs.push(body); from = closeIdx;
  }
  assert.equal(txs.length, 2, `应恰有两处组事务(中奖信 / 大奖标记),实 ${txs.length}`);
  const [win, big] = txs;
  for (const [name, body, effect] of [['中奖信', win, /tx\.notification\.createMany\(/], ['大奖标记', big, /raiseBigWinFlagInTx\(tx,/]] as const) {
    const lock = body.indexOf('stillSettledLocked(tx,');
    const anchor = body.indexOf('tx.lotteryDrawEffect.createManyAndReturn(');
    const eff = body.search(effect);
    assert.ok(lock >= 0, `${name}组事务开头没有共享锁复判 —— 冲正会穿过分组发信`);
    assert.ok(anchor > lock, `${name}组事务里写锚不在复判之后`);
    assert.ok(eff > anchor, `${name}组事务里${name}不在写锚之后,或者根本不在同一个事务里 —— 锚与效果必须同事务`);
  }
  const lockFn = regionFrom(read('src/lib/lotteryPostSettle.ts'), 'async function stillSettledLocked', '\n}\n', '守卫⑫ 共享锁');
  assert.match(lockFn, /FOR SHARE/, '复判不再对期次行加共享锁 —— 冲正的抢占不会等本组提交');
  assert.match(lockFn, /"tenantId" = \$\{tenantId\}/, '共享锁那条查询没带租户条件');
});

// ── 接线 ─────────────────────────────────────────────────────────────────────────

test('⑬ 接线:订阅者注册为 immediate 并调 handler;结算收尾拿 finalizeDraw 的事件 id 即时投递,不再直调三件事', () => {
  const subs = codeOnly(read('src/lib/promoSubscribers.ts'));
  const reg = regionFrom(subs, "name: 'lottery-post-settle'", '});', '守卫⑬ 注册');
  assert.match(reg, /events: \['lottery\.settled'\]/);
  assert.match(reg, /mode: 'immediate'/, '结算后效果订阅者不是 immediate —— 大期次中奖信会排在全部逐注投递行后面');
  assert.match(reg, /runLotteryPostSettle\(ev\)/, '订阅者没调 handler');
  const lottery = read('src/lib/lottery.ts');
  const settle = codeOnly(fnBody(lottery, 'settleDraw', '守卫⑬ settleDraw'));
  assert.match(settle, /const settledEventId = await finalizeDraw\(/, 'settleDraw 不再拿 finalizeDraw 返回的事件 id');
  assert.match(settle, /if \(settledEventId\) await dispatchLotterySettledNow\(settledEventId\)/, '收尾后不再即时投递');
  assert.doesNotMatch(settle, /evaluateBigWin\(|sendToTenantUsers\(|materializeVipLevel\(/, '结算收尾又开始直调结算后效果');
  const now = regionFrom(lottery, 'async function dispatchLotterySettledNow', '\n}\n', '守卫⑬ 即时投递');
  assert.match(now, /ensurePromoSubscribers\(\);[\s\S]*await dispatchImmediate\(eventId\)/, '即时投递前没确保注册表就绪');
});
