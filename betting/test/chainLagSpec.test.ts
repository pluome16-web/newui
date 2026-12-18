import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LAG_WARN_SEC, LAG_DOWN_SEC, idleCursorTarget, evmLagSeconds, chainLagSeconds, classifyLag,
  worseStatus, worstChainLag, humanizeLag, lagPhrase, lagStatusLabel,
} from '../src/lib/chainLagSpec';

// 充值扫链「空闲推进 + 落后时长」口径(PRD docs/prd/2026-09-13-deposit-scan-idle-cursor-and-lag.md)。
// 起因:2026-09-13 线上 Arbitrum Sepolia 游标停在 9 天前,一笔 20 USDC 预计晚 6 小时入账,服务状况页全绿。

test('空闲推进:从没扫过的链不写(保持「首次从链头开扫」那条路)', () => {
  assert.equal(idleCursorTarget(0, 1_000_000, 3), null);
});

test('空闲推进:跟到「链头 − 确认数」,而且只进不退', () => {
  // 线上那次的形状:游标落后 295 万块
  assert.equal(idleCursorTarget(305_468_706, 308_442_294, 3), 308_442_291);
  // 链头回退 / 节点落后于我方游标时不许倒退 —— 倒退会让扫链重扫已确认过的区间,更糟的是掩盖节点故障
  assert.equal(idleCursorTarget(500, 400, 3), 500);
  // 链头还没超过确认数(新链 / 测试夹具)
  assert.equal(idleCursorTarget(5, 2, 3), 5);
});

test('EVM 落后秒数:按登记出块间隔折算,永不为负', () => {
  assert.equal(evmLagSeconds(308_442_294, 305_468_706, 0.25), 743_397); // 约 8.6 天
  assert.equal(evmLagSeconds(1000, 997, 12), 36);
  assert.equal(evmLagSeconds(100, 200, 12), 0);
});

test('此刻落后:EVM = 记下的数 + 距测量已过去的时间(报错那几轮不刷新,落后自然涨)', () => {
  const measured = new Date('2026-09-13T10:00:00Z');
  const at = (iso: string) => new Date(iso).getTime();
  const evm = (nowIso: string) => chainLagSeconds({ family: 'EVM', lagSeconds: 30, lagMeasuredAt: measured, cursorUpdatedAt: null, nowMs: at(nowIso) });
  assert.equal(evm('2026-09-13T10:00:00Z'), 30);
  assert.equal(evm('2026-09-13T10:10:00Z'), 630);
  // 时钟往回(测量时刻在未来)不许把落后算小
  assert.equal(evm('2026-09-13T09:59:00Z'), 30);
  // 没有读数(存量行、从没成功扫过)
  assert.equal(chainLagSeconds({ family: 'EVM', lagSeconds: null, lagMeasuredAt: null, cursorUpdatedAt: measured, nowMs: at('2026-09-13T10:10:00Z') }), null);
});

test('此刻落后:波场 = 距上一趟扫完多久,不看 EVM 那两列', () => {
  const done = new Date('2026-09-13T10:00:00Z');
  const now = new Date('2026-09-13T10:07:00Z').getTime();
  assert.equal(chainLagSeconds({ family: 'TRON', lagSeconds: 5, lagMeasuredAt: done, cursorUpdatedAt: done, nowMs: now }), 420);
  assert.equal(chainLagSeconds({ family: 'TRON', lagSeconds: 5, lagMeasuredAt: done, cursorUpdatedAt: null, nowMs: now }), null);
});

test('分档边界:5 分钟黄 / 30 分钟红(PO 2026-09-13 定)', () => {
  assert.equal(LAG_WARN_SEC, 300);
  assert.equal(LAG_DOWN_SEC, 1800);
  assert.equal(classifyLag(0), 'up');
  assert.equal(classifyLag(299), 'up');
  assert.equal(classifyLag(300), 'warn');
  assert.equal(classifyLag(1799), 'warn');
  assert.equal(classifyLag(1800), 'down');
});

test('取更坏:相等时返回第一个参数(调用方靠这个区分「落后是不是更坏」)', () => {
  assert.equal(worseStatus('up', 'warn'), 'warn');
  assert.equal(worseStatus('down', 'warn'), 'down');
  assert.equal(worseStatus('na', 'up'), 'up');
  assert.equal(worseStatus('warn', 'warn'), 'warn');
});

test('多条链取落后最多的那条;全无读数返回 null', () => {
  assert.deepEqual(worstChainLag([
    { label: 'A', seconds: 10 }, { label: 'B', seconds: null }, { label: 'C', seconds: 900 },
  ]), { label: 'C', seconds: 900 });
  assert.equal(worstChainLag([{ label: 'A', seconds: null }]), null);
  assert.equal(worstChainLag([]), null);
});

test('人话:分钟 / 小时 / 标签 / 对账页短语', () => {
  assert.equal(humanizeLag(59), '不足 1 分钟');
  assert.equal(humanizeLag(12 * 60 + 5), '12 分钟');
  assert.equal(humanizeLag(3600), '1 小时');
  assert.equal(humanizeLag(6 * 3600 + 12 * 60), '6 小时 12 分钟');
  assert.equal(lagStatusLabel(40 * 60, 'Arbitrum Sepolia (测试网)'), '落后 40 分钟 · Arbitrum Sepolia (测试网)');
  assert.equal(lagPhrase(20), '已跟上链头');
  assert.equal(lagPhrase(8 * 60), '落后约 8 分钟');
});
