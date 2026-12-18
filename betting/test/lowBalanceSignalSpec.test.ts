import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom, fnBody } from './sliceAt';
import {
  LOW_BALANCE_FRESH_MS, isFresh, isNewSignal, lowBalanceKey, parseSignal, serializeSignal, shouldRecord, visibleTo,
} from '../src/lib/lowBalanceSignalSpec';
import { recordLowBalance, readLowBalanceAt, type LowBalanceStore } from '../src/lib/lowBalanceSignal';

// 「三方游戏里余额不足 → 退全屏 + 弹充值」(task-02,2026-09-05)。
//
// 三层各钉各的:① 纯判定(新鲜度 / 去重 / 可见性)按行为断言;② IO 层用内存假件跑**真函数**
//(不是 grep 源码 —— 纪律 ②ˣ:grep 证明不了符号此刻指的是什么);③ 接线用 `regionFrom` 取段,
// 锚点丢了要炸(纪律 ②ᵃ),两家钱包**各一条**(纪律 ②⁷:不许 `some` 合并)。

const T0 = Date.UTC(2026, 8, 5, 12, 0, 0);

function memStore(): LowBalanceStore & { rows: Map<string, string> } {
  const rows = new Map<string, string>();
  return {
    rows,
    async get(k) { return rows.get(k) ?? null; },
    async set(k, v) { rows.set(k, v); },
  };
}

// ── ① 纯判定 ────────────────────────────────────────────────────────────────

test('纯层:60 秒内重复被拒只算一次(不覆盖首次的时刻)', async () => {
  const store = memStore();
  const sig = { tenantId: 'T1', userId: 'alice', provider: 'elitehubz' };
  assert.equal(await recordLowBalance(sig, { store, now: T0 }), true, '首次必写');
  assert.equal(await recordLowBalance(sig, { store, now: T0 + 1_000 }), false, '1 秒后重复:不写');
  assert.equal(await recordLowBalance(sig, { store, now: T0 + LOW_BALANCE_FRESH_MS }), false, '恰 60 秒:仍在窗内,不写');
  const at = parseSignal(store.rows.get(lowBalanceKey('T1', 'alice')))?.at;
  assert.equal(at, T0, '窗内重复不许刷新 at —— 刷新了玩家会被连环弹窗');
});

test('纯层:61 秒后再被拒算新信号(重新落一条、时刻更新)', async () => {
  const store = memStore();
  const sig = { tenantId: 'T1', userId: 'alice', provider: 'elitehubz' };
  await recordLowBalance(sig, { store, now: T0 });
  assert.equal(await recordLowBalance(sig, { store, now: T0 + 61_000 }), true);
  assert.equal(parseSignal(store.rows.get(lowBalanceKey('T1', 'alice')))?.at, T0 + 61_000);
  // 同一口径的直接断言(isFresh / shouldRecord 与上面走的是同一条路)
  assert.equal(isFresh(T0, T0 + 60_000), true);
  assert.equal(isFresh(T0, T0 + 60_001), false);
  assert.equal(isFresh(T0 + 5, T0), false, '未来时刻不算新鲜(时钟漂)');
  assert.equal(shouldRecord(null, T0), true);
});

test('纯层:跨玩家互不影响(alice 的窗口不挡 bob;两条各自独立)', async () => {
  const store = memStore();
  assert.equal(await recordLowBalance({ tenantId: 'T1', userId: 'alice', provider: 'elitehubz' }, { store, now: T0 }), true);
  assert.equal(await recordLowBalance({ tenantId: 'T1', userId: 'bob', provider: 'cryptogame' }, { store, now: T0 + 1 }), true,
    'bob 首次被拒必写 —— 去重是按玩家的,不是全站的');
  assert.equal(store.rows.size, 2);
  assert.notEqual(lowBalanceKey('T1', 'alice'), lowBalanceKey('T1', 'bob'));
  assert.notEqual(lowBalanceKey('T1', 'alice'), lowBalanceKey('T2', 'alice'), '同名玩家不同租户是两个键');
});

test('纯层:客户端「新信号」判定 —— 同一值只算一次,空值不算', () => {
  const a = new Date(T0).toISOString();
  const b = new Date(T0 + 61_000).toISOString();
  assert.equal(isNewSignal(null, a), true, '首条');
  assert.equal(isNewSignal(a, a), false, '同一条再轮询到:不弹(弹窗关掉后不再弹)');
  assert.equal(isNewSignal(a, b), true, '下一条新信号:再弹');
  assert.equal(isNewSignal(a, null), false);
  assert.equal(isNewSignal(null, undefined), false, '接口没回这个字段(旧实例)不算信号');
  assert.equal(isNewSignal(null, ''), false);
});

test('纯层:坏行 / 旧形状解析为 null,不抛', () => {
  assert.equal(parseSignal(null), null);
  assert.equal(parseSignal('not json'), null);
  assert.equal(parseSignal('{"tenantId":"T1"}'), null, '缺 userId/at');
  assert.equal(parseSignal(JSON.stringify({ tenantId: 'T1', userId: 'u', provider: 'x', at: 'nope' })), null);
  const ok = { tenantId: 'T1', userId: 'u', provider: 'x', at: T0 };
  assert.deepEqual(parseSignal(serializeSignal(ok)), ok);
});

// ── ② 可见性:只对本人本租户 ───────────────────────────────────────────────

test('接口口径:信号只对本人本租户可见 —— 换个玩家、换个租户都看不到', async () => {
  const store = memStore();
  await recordLowBalance({ tenantId: 'T1', userId: 'alice', provider: 'elitehubz' }, { store, now: T0 });

  assert.equal(await readLowBalanceAt({ tenantId: 'T1', userId: 'alice' }, { store, now: T0 + 5_000 }),
    new Date(T0).toISOString(), '本人:拿到 ISO 时刻');
  assert.equal(await readLowBalanceAt({ tenantId: 'T1', userId: 'bob' }, { store, now: T0 + 5_000 }), null,
    '同租户别的玩家:看不到');
  assert.equal(await readLowBalanceAt({ tenantId: 'T2', userId: 'alice' }, { store, now: T0 + 5_000 }), null,
    '别的租户同 id:看不到');

  // 第二道:即使有人绕过键直接拿到载荷,`visibleTo` 也按双键再核一次
  const sig = parseSignal(store.rows.get(lowBalanceKey('T1', 'alice')));
  assert.equal(visibleTo(sig, { tenantId: 'T1', userId: 'bob' }, T0), null);
  assert.equal(visibleTo(sig, { tenantId: 'T2', userId: 'alice' }, T0), null);
  assert.equal(visibleTo(sig, { tenantId: 'T1', userId: 'alice' }, T0 + 61_000), null, '过期也不给');
});

test('IO 层是 best-effort:存储抛错时写返回 false、读返回 null,绝不抛到钱包回调', async () => {
  const broken: LowBalanceStore = {
    async get() { throw new Error('db down'); },
    async set() { throw new Error('db down'); },
  };
  assert.equal(await recordLowBalance({ tenantId: 'T1', userId: 'alice', provider: 'elitehubz' }, { store: broken }), false);
  assert.equal(await readLowBalanceAt({ tenantId: 'T1', userId: 'alice' }, { store: broken }), null);
});

// ── ③ 接线 ──────────────────────────────────────────────────────────────────

const strip = (raw: string) =>
  raw.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');

// 判据三条,两家各跑一遍但**各是一条 test**:
//  a. 余额不足分支里、抛错之前紧邻调了写函数,且传的是会话解析出的 tenantId/userId;
//  b. 这一处在幂等短路**之后**(重投同一笔不该再落信号 —— 那不是一次新的被拒);
//  c. 那一段里不许出现记账原语(本单只加一行信号,不动账)。
function assertWalletWiring(file: string, betFn: string, throwAnchor: string, replayAnchor: string, providerConst: string, label: string) {
  // **只看下注函数那一段**(2026-09-06 收窄)。原来是全文件数「`InsufficientFundsError` 的
  // catch 恰有 1 处」—— 那条断言把「这个钱包只有下注一条路会撞防穿透」当成了永久事实,
  // 而 EliteHubz 接上退款族之后,退款的共用 catch 也把它映射成 301(退款撞防穿透回
  // `-1 internal_error` 对谁都等于没有信息)。**唯一性不是要守的东西,位置才是** ——
  // 要守的是「下注路径拒 301 之前落了信号、且在幂等短路之后」,所以按函数切段。
  const src = strip(readFileSync(file, 'utf8'));
  const body = fnBody(src, betFn, `${label} 的下注函数`);
  const hits = body.split('if (e instanceof InsufficientFundsError)').length - 1;
  assert.equal(hits, 1, `${label}:下注函数里 InsufficientFundsError 的 catch 分支应恰有 1 处,实际 ${hits} —— 锚点不再唯一,守卫要改`);
  const region = regionFrom(body, 'if (e instanceof InsufficientFundsError)', throwAnchor, `${label} 余额不足分支`);
  assert.match(region, new RegExp(`await recordLowBalance\\(\\{ tenantId: user\\.tenantId, userId: user\\.id, provider: ${providerConst} \\}\\)`),
    `${label}:余额不足抛错之前没有落信号(或传的不是会话里的租户/玩家)—— 玩家全屏里被拒零入口`);
  assert.doesNotMatch(region, /postJournal|providerTransaction|\.update\(|\.create\(/,
    `${label}:余额不足分支里出现了记账/写表 —— 本单只许加一行信号`);
  const replayAt = body.indexOf(replayAnchor);
  assert.ok(replayAt >= 0, `${label}:找不到幂等短路锚点「${replayAnchor}」`);
  assert.ok(body.indexOf('await recordLowBalance(') > replayAt,
    `${label}:落信号跑到了幂等短路之前 —— 重投同一笔会再弹一次窗`);
}

test('接线:EliteHubz 钱包 deduct 拒 301 前落信号(幂等短路之后、不动记账)', () => {
  assertWalletWiring(
    'src/integrations/elitehubz/wallet.ts',
    'ehDeduct',
    "throw new EhWalletError(EhCode.INSUFFICIENT, 'insufficient_fund'",
    'if (existing) return replayDuplicate(user.tenantId, user.id, existing);',
    'ELITEHUBZ_PROVIDER',
    'EliteHubz',
  );
});

test('接线:cryptogame 钱包 bet 拒 1001 前落信号(幂等短路之后、不动记账)', () => {
  assertWalletWiring(
    'src/integrations/cryptogame/wallet.ts',
    'cgBet',
    "throw new CgWalletError(CgError.INSUFFICIENT, 'insufficient_balance')",
    'const existing = await findOwnTx(user.tenantId, user.id, txRef);',
    'CRYPTOGAME_PROVIDER',
    'cryptogame',
  );
});

test('接线:/api/wallet 只按会话里的租户与玩家读信号,不收任何请求参数', () => {
  const src = strip(readFileSync('src/app/api/wallet/route.ts', 'utf8'));
  assert.match(src, /export async function GET\(\)/, 'GET 不该接收 request —— 接了就有从 query 取 userId 的可能');
  const body = regionFrom(src, 'export async function GET()', 'catch (e)', '/api/wallet 主体');
  assert.match(body, /lowBalanceAt: await readLowBalanceAt\(\{ tenantId: user\.tenantId, userId: user\.id \}\)/,
    '/api/wallet 没把 lowBalanceAt 按本人回出去 —— GameWallet 永远收不到信号');
  assert.doesNotMatch(body, /searchParams|nextUrl|req\./, '/api/wallet 不许读请求参数');
});

test('接线:GameWallet 轮询到新信号 → 先退全屏、再弹充值弹窗;首屏只做基线', () => {
  const src = strip(readFileSync('src/components/games/GameWallet.tsx', 'utf8'));
  assert.match(src, /from '@\/lib\/lowBalanceSignalSpec'/, '判定要从纯层 import,不许在组件里重写');
  assert.doesNotMatch(src, /from '@\/lib\/lowBalanceSignal'/, '客户端组件不许 import IO 层(带 server-only + prisma)');
  const load = regionFrom(src, 'const load = useCallback', '}, [poll, fullscreenTargetId]);', 'GameWallet.load');
  assert.match(load, /lowBalanceAt/, 'load 没读 lowBalanceAt');
  assert.match(load, /isNewSignal\(lastSignal\.current, incoming\)/, '「是不是新信号」必须走纯层判定');
  assert.match(load, /if \(lastSignal\.current === undefined\) \{ lastSignal\.current = incoming; return; \}/,
    '首屏拿到的信号必须只做基线不弹 —— 那是进页面之前的事');
  // 勘误(2026-09-23):退全屏改走单源 `gameFullscreen.exitGameFullscreen`。
  // **本条要守的事一个字没变**(先退全屏、再弹充值),变的是实现 —— 原来只收原生全屏,
  // 而 iOS 走的是伪全屏(CSS 铺满视口),只收原生的话那一档退不掉,
  // 玩家会卡在一个「看不见充值弹窗」的全屏里,正是这条断言要防的形态。
  const exitAt = load.indexOf('exitGameFullscreen(');
  const openAt = load.indexOf("openWallet('deposit')");
  assert.ok(exitAt >= 0, 'load 里没有退全屏 —— 弹窗会被全屏层压住,玩家看不见');
  assert.ok(openAt > exitAt, '必须先退全屏再 openWallet —— 顺序反了弹窗在全屏层后面');
  assert.match(load, /if \(!poll \|\| /, '信号消费只许在三方页(poll 为真)—— 自研/六合彩有各自的弹窗');
});
