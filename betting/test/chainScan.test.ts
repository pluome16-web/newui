import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tronCursorAdvance, emptyCounts, tallyRescan, tronSweepPending, tronSweepCommit } from '../src/lib/chainScanSpec';
import { lookbackBlocks, humanizeLookback, ALL_NETWORK_SPECS, NETWORK_SPECS } from '../src/lib/networkSpec';

const read = (p: string) => readFileSync(p, 'utf8');
const strip = (t: string) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');

// 扫链 / 回溯扫描的口径守卫(2026-08-31 资金板块盘点 #2 #3 #4)。
//
// 三条缺陷共享一个形状:**链上的钱到了,而系统装作没看见,还反过来让玩家以为是自己错了。**
// 三条都是判定口径,所以断言写在**行为**上(喂真实数据形状跑),不是 grep 源码(纪律 ②ˣ);
// 另外各配一条钉住**接线**的断言 —— 函数写对、接错地方,故障形态一模一样(纪律 ②⁗)。

// ── #2 Tron 扫链:没翻完就不许推进游标 ───────────────────────────────────────

test('没翻干净就不推进游标(否则更老的那些转账永远扫不到)', () => {
  // 第一页成功、第二页被限流 —— maxTs 已经是"最新那一笔"了,推进就等于跳过更老的。
  assert.equal(tronCursorAdvance({ since: 1000, maxTs: 9999, incomplete: 1 }), null,
    '有地址没翻完却推进了游标 —— DEP-5 原样复发,且零信号');
  assert.equal(tronCursorAdvance({ since: 1000, maxTs: 9999, incomplete: 3 }), null);
});

test('翻干净了就一定要写,哪怕这一轮一笔新的都没有', () => {
  // 没有新充值是常态。不写的话 ChainCursor.updatedAt 停走,服务状况页会把
  // 安静的租户判成「扫描停了」—— 而长期红着的牌等于没有牌。
  assert.equal(tronCursorAdvance({ since: 1000, maxTs: 1000, incomplete: 0 }), 1000,
    '干净跑完却不写游标 —— 安静的租户会挂一个假红灯');
  assert.equal(tronCursorAdvance({ since: 1000, maxTs: 5000, incomplete: 0 }), 5000);
});

test('游标只许往前(时间戳乱序时不许倒退)', () => {
  assert.equal(tronCursorAdvance({ since: 5000, maxTs: 1000, incomplete: 0 }), 5000,
    '游标倒退了 —— 已扫过的整段会被重扫一遍');
});

test('接线:扫链真的按这个判定决定写不写,而不是自己另判一套', () => {
  // 纯函数写对、调用点接错,故障形态一模一样(纪律 ②⁗)。
  const src = strip(read('src/integrations/chainWatcher.ts'));
  // 2026-09-02 第二轮盘点 #2:一趟扫描可以跨多轮,所以判定被 `tronSweepCommit` 包了一层
  //(它内部仍然调 `tronCursorAdvance`)。**承重的是"没走完就不推进"** —— 见下面那条负向。
  assert.match(src, /const commit = tronSweepCommit\(\{/, 'scanTron 没有走这个判定');
  assert.match(src, /if \(commit\.advanceTo !== null\) await writeCursor\(/, '判定结果没有真的决定写不写');
  assert.match(src, /pendingLeft: leftOver/, '收尾时没有把"还剩几个没扫"喂给判定 —— 那会让半趟也推进游标');
  // 预算只许在**地址与地址之间**判:半个地址停下会被记成"没翻干净",整趟永远推不动
  assert.match(src, /if \(Date\.now\(\) - roundStartedAt > TRON_ROUND_BUDGET_MS\) \{\s*leftOver = /,
    '时间预算的判点挪了位置');
  // ⚠️ 锚在**代码**上,不要锚在注释上 —— `strip` 是按 `//` 到行尾切的,
  // 锚进注释里的断言会永远绿(2026-09-02 写这条时实撞)。
  // 承重点:`lastDone = addr` 必须在 `if (!drained) incomplete++` **之后**,
  // 也就是这个地址整个处理完了才记。记早了 = 下一轮跳过一个没扫完的地址。
  const drainedAt = src.indexOf('if (!drained) incomplete++');
  const markAt = src.indexOf('lastDone = addr');
  assert.ok(drainedAt > 0 && markAt > drainedAt,
    '地址游标记早了(要在 incomplete 统计之后)—— 下一轮会跳过一个没扫完的地址');
  // 负向:不许再出现那个"有新的才写"的旧写法 —— 它正是假红灯的来源。
  assert.doesNotMatch(src, /if \(maxTs > since\)/, '又回到「有新时间戳才写游标」的旧写法');
  // HTTP 失败必须被算成"没翻完",而不是默默 break 掉。
  // 2026-09-03 失败处顺带记状态码(排查 404 那次靠手动复现才定位)—— 锚跟上,判据不变。
  assert.match(src, /if \(!res\.ok\) \{ httpFailures\+\+; lastFailStatus = res\.status; break; \}/,
    'TronGrid 请求失败又变回静默 break —— 那一轮照样会推进游标');
});

// ── 一趟 Tron 扫描可以跨多轮(2026-09-02 第二轮盘点 #2)──────────────────────

test('一趟没走完就绝不推进游标 —— 哪怕这一轮每个地址都翻干净了', () => {
  // 这是整条改造里唯一承重的一句。半趟就推进 = 还没问过的那些地址的转账被整段跳过,
  // 也就是 DEP-5 那个「玩家的钱静默消失」原样复发。
  const half = tronSweepCommit({
    sweep: { after: 'TAAA', maxTs: 9_000, incomplete: 0, httpFailures: 0 },
    since: 1_000, pendingLeft: 3,
  });
  assert.equal(half.advanceTo, null, '一趟只走了一半却推进了游标');
  assert.equal(half.done, false);
  assert.deepEqual(half.next, { after: 'TAAA', maxTs: 9_000, incomplete: 0, httpFailures: 0 },
    '没走完时要把进度原样存下来,否则下一轮从头再来');
});

test('一趟走完才推进,而且沿用原来那三条口径', () => {
  const done = tronSweepCommit({
    sweep: { after: 'TZZZ', maxTs: 9_000, incomplete: 0, httpFailures: 0 },
    since: 1_000, pendingLeft: 0,
  });
  assert.equal(done.advanceTo, 9_000, '走完了却没推进');
  assert.equal(done.next, null, '走完了要清空进度,下一趟从头');

  // 口径没变:整趟有一个地址没翻干净 → 不推进(哪怕已经走到最后一个地址)
  const dirty = tronSweepCommit({
    sweep: { after: 'TZZZ', maxTs: 9_000, incomplete: 1, httpFailures: 2 },
    since: 1_000, pendingLeft: 0,
  });
  assert.equal(dirty.advanceTo, null, '整趟累计有没翻完的地址,仍然不许推进');

  // 口径没变:游标只许往前
  const back = tronSweepCommit({
    sweep: { after: 'TZZZ', maxTs: 500, incomplete: 0, httpFailures: 0 },
    since: 1_000, pendingLeft: 0,
  });
  assert.equal(back.advanceTo, 1_000, '游标倒退了 —— 会把已扫过的整段重扫');
});

test('待扫清单按字典序,而且不会漏掉也不会重复', () => {
  const all = ['TCCC', 'TAAA', 'TBBB'];
  assert.deepEqual(tronSweepPending(all, null), ['TAAA', 'TBBB', 'TCCC'], '新的一趟要从头、按稳定顺序');
  assert.deepEqual(tronSweepPending(all, 'TAAA'), ['TBBB', 'TCCC'], '接着上次扫到的地方');
  assert.deepEqual(tronSweepPending(all, 'TCCC'), [], '扫到最后一个 = 这一趟走完了');
  // 顺序不稳定的话游标就没有意义:同一个地址被扫两遍(浪费),或者另一个被永远跳过
  assert.deepEqual(tronSweepPending(['TBBB', 'TAAA'], 'TAAA'), tronSweepPending(['TAAA', 'TBBB'], 'TAAA'),
    '待扫清单依赖了数据库返回顺序 —— 那个顺序不稳定');
});

test('一趟进行中新出现的热地址不会被永远跳过', () => {
  // 新地址字典序排在游标前面 → 这一趟扫不到它(与改造前一致:清单本来就在一轮开头读一次)。
  // 安全的理由是**时间游标要到整趟结束才推进** —— 下一趟从同一个 since 把它扫进来。
  const mid = tronSweepPending(['TAAA', 'TMMM', 'TZZZ'], 'TMMM');
  assert.deepEqual(mid, ['TZZZ'], '这一趟只剩后面的');
  const nextSweep = tronSweepPending(['TAAA', 'TMMM', 'TZZZ'], null);
  assert.ok(nextSweep.includes('TAAA'), '下一趟必须把它扫进来');
});

// ── #3 回溯扫描的深度:按链算,不是一个写死的块数 ─────────────────────────────

test('回看深度按各链出块速度换算(同一个块数上限,时间跨度必须不同)', () => {
  const eth = lookbackBlocks(NETWORK_SPECS.ETHEREUM.defaultBlockSeconds, { days: 30, maxBlocks: 400_000 });
  const arb = lookbackBlocks(NETWORK_SPECS.ARBITRUM.defaultBlockSeconds, { days: 30, maxBlocks: 400_000 });
  // 以太坊 12 秒一块:30 天 = 216000 块,没到上限 → 真的回看 30 天。
  assert.equal(eth.blocks, 216_000);
  assert.equal(eth.seconds, 30 * 86_400);
  // Arbitrum 0.25 秒一块:30 天要 1036 万块,被上限拦住 → 只回看约 27.8 小时。
  assert.equal(arb.blocks, 400_000);
  assert.equal(arb.seconds, 100_000);
  // **这一条是本条守卫的重点**:同一个上限下两条链的真实深度必须不同 ——
  // 相等就说明又退回成"一个写死的块数喂所有链"(那正是 #3 的缺陷)。
  assert.notEqual(eth.seconds, arb.seconds,
    '两条链回看的时间跨度一样 = 深度又变回按块数算的了');
});

test('每条链都登记了出块间隔(新增链必须显式决定,不许继承一个默认值)', () => {
  assert.ok(ALL_NETWORK_SPECS.length >= 5, `只解析出 ${ALL_NETWORK_SPECS.length} 条链 —— 守卫在空转`);
  for (const s of ALL_NETWORK_SPECS) {
    assert.ok(Number.isFinite(s.defaultBlockSeconds) && s.defaultBlockSeconds > 0,
      `${s.network} 没有登记出块间隔 —— 回看深度会算成 0 或 Infinity`);
  }
});

test('回看深度说给玩家听的时候是人话', () => {
  assert.equal(humanizeLookback(30 * 86_400), '30 天');
  assert.equal(humanizeLookback(100_000), '27 小时');
  assert.equal(humanizeLookback(600), '10 分钟');
});

test('接线:回溯扫描按链取出块间隔,并把真实深度带回去', () => {
  const src = strip(read('src/lib/depositRescan.ts'));
  assert.match(src, /lookbackBlocks\(cfg\.blockSeconds/, '回看深度没按这条链的出块速度算');
  assert.doesNotMatch(src, /const MAX_LOOKBACK/, '又回到那个写死的单一块数常量');
  assert.match(src, /lookbackSeconds/, '真实深度没有带回给调用方');
});

// ── #4 回溯扫描:低于最低额 ≠ 已经入过账 ─────────────────────────────────────

test('低于最低充值额单独成一栏,不许并进「已经入过账」', () => {
  const c = emptyCounts();
  // 这是缺陷的原形:钱到了链上、一分没进账,而它被算成"已入账"。
  tallyRescan(c, { status: 'skipped', reason: 'below_min' });
  assert.equal(c.belowMin, 1, '低于最低额没有单独计数');
  assert.equal(c.alreadyCredited, 0, '低于最低额被算成了「已经入过账」—— 系统会告诉玩家钱到了,而它一分没进');
  assert.equal(c.found, 1, '链上确实找到了这一笔,found 必须算上');
});

test('四种结局各归各栏', () => {
  const c = emptyCounts();
  tallyRescan(c, { status: 'credited' });
  tallyRescan(c, { status: 'confirming', reason: '1/20' });
  tallyRescan(c, { status: 'skipped', reason: 'already_credited' });
  tallyRescan(c, { status: 'skipped', reason: 'below_min' });
  tallyRescan(c, { status: 'skipped', reason: 'address_not_owned' });
  assert.deepEqual(c, { found: 5, credited: 1, confirming: 1, alreadyCredited: 1, belowMin: 1, otherSkipped: 1 });
});

test('接线:玩家看到的那句话对每种结局各说各的', () => {
  const src = strip(read('src/app/api/wallet/deposit/rescan/route.ts'));
  // 低于最低额必须有自己的一句,且**排在「都已经入过账了」前面** ——
  // 排在后面的话,那句"没有遗漏"会先命中,把"钱没到"盖掉。
  const iBelow = src.indexOf('belowMin > 0');
  const iAlready = src.indexOf('已经入过账了');
  assert.ok(iBelow > 0, '「低于最低充值额」没有自己的分支 —— 会被说成「已经入过账了」');
  assert.ok(iBelow < iAlready, '低于最低额那一句排在了「已经入过账」后面,永远命中不到');
  // 「没查到」那一句必须说出回看了多久,而不是让玩家怀疑自己转错了。
  assert.match(src, /最近 \$\{lookback\}内/, '「没查到」那一句没有说明回看了多久');
  assert.doesNotMatch(src, /请确认转账用的是同一条链、同一个地址,并等链上确认后再试/,
    '又回到「没查到就说玩家可能转错了」的旧文案');
});
