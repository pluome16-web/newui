import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  STATUS_VALUES, STATUS_VALUE_LIMITS, UNKNOWN_STATUS,
  TX_STATUSES, PAYOUT_STATUSES, LOTTERY_STATUSES, BONUS_STATUSES,
  DEPOSIT_STATUS_LABEL, BONUS_STATUS_LABEL, withdrawalStatusLabel, lotteryStatusLabel,
  bonusStatusLabel, bonusStatusWhere,
  roundStatusLabel, settledOutcomeLabel, PROVIDER_ROUND_STATUS_LABEL,
  depositStatusWhere, withdrawalStatusWhere, orderStatusPredicate,
  encodeCursor, decodeCursor,
  SUPPORT_ENTRIES, SUPPORT_FILTER_DIMS, buildCapabilities,
  SUPPORT_TYPE_FILTERS, SUPPORT_LIST_TYPES, STATUS_FILTERABLE_TYPES,
  filterDimsUsed, unsupportedFilterDim,
} from '../src/lib/supportDataShape';
import { regionFrom } from './sliceAt';

/**
 * AI 客服「能力声明」的守卫(PRD `docs/prd/2026-08-12-support-data-api-capabilities.md`)。
 *
 * ── 这一整个文件守的是同一件事:**别声明我们没实现的东西** ──────────────────
 * 对方接入清单的红线二说得很直白:没声明的维度他们一律当不支持,那个参数根本不会
 * 出现在模型能填的字段里 —— 那是安全的。**反过来才是事故**:我们声明了 `status`
 * 却没真的按它筛,对方把「已拒绝」发过来、我们原样回最近 10 条,对方当成筛选结果,
 * 于是 AI 告诉玩家**「你没有被拒绝的提现」,而其实有**。
 *
 * 这不是「答不上来」,是**一个确定的错误结论**,而且两边后台都看着正常。
 * 所以这里的断言分两个方向,缺一个都不算守住:
 * · **声明 ⊆ 可反解** —— 声明出去的每个状态词,都真的能翻成一条数据库条件;
 * · **可反解 ⊇ 全部真实取值** —— 枚举里每一个真会出现的状态,都在声明里。
 *   (漏声明不会答错,但会让 AI 永远筛不到那一档 —— 属于白做。)
 */

const REPO = join(__dirname, '..');

// ── ① 对方的硬上限:超了整类丢弃、不截断、不报错 ────────────────────────────
test('声明的状态枚举不超过对方上限(超了会被整类丢弃且零报错)', () => {
  for (const [type, values] of Object.entries(STATUS_VALUES)) {
    assert.ok(
      values.length <= STATUS_VALUE_LIMITS.maxPerType,
      `${type} 声明了 ${values.length} 个状态,超过对方上限 ${STATUS_VALUE_LIMITS.maxPerType} —— ` +
      '对方会把这一类整个丢弃,表现是该类筛选永远无效且没有任何报错',
    );
    for (const v of values) {
      assert.ok(
        [...v].length <= STATUS_VALUE_LIMITS.maxChars,
        `${type} 的「${v}」有 ${[...v].length} 字,超过上限 ${STATUS_VALUE_LIMITS.maxChars}`,
      );
    }
  }
  // 前置断言:每一类都得真有值,否则上面的循环在空数组上恒真。
  assert.equal(Object.keys(STATUS_VALUES).length, 4);
  for (const [type, values] of Object.entries(STATUS_VALUES)) {
    assert.ok(values.length > 0, `${type} 一个状态都没声明`);
  }
});

test('状态数不许悄悄逼近上限 —— 碰线时先问「玩家分得清吗」,不是把数字调大', () => {
  // 这条不是重复上一条:上一条守的是**对方的硬闸**(越界 → 整类丢弃、零报错);
  // 这条守的是**我方自己的余量**。对方 2026-08-12 把硬上限从 12 放宽到 20,同时提醒
  // 「枚举越长模型选错概率越高」—— 所以软线设在 16,留 4 格作为「该停下来想想」的信号。
  //
  // 为什么不再钉死 `orders === 11`:那个写法对**任何**合理的新增都会红,
  // 而红的唯一解法是把数字改成 12 —— 守卫会被训练成「照着改」,等于没守。
  assert.ok(
    STATUS_VALUE_LIMITS.softPerType < STATUS_VALUE_LIMITS.maxPerType,
    '软线必须严于硬线,否则它不产生任何提前量',
  );
  for (const [type, values] of Object.entries(STATUS_VALUES)) {
    assert.ok(
      values.length <= STATUS_VALUE_LIMITS.softPerType,
      `${type} 已有 ${values.length} 个状态,超过我方软线 ${STATUS_VALUE_LIMITS.softPerType}` +
      `(对方硬上限 ${STATUS_VALUE_LIMITS.maxPerType})。\n` +
      '  该做的不是调大这个数,是回头合并玩家分不清的档 —— 枚举越长,模型选错的概率越高。',
    );
  }
});

/**
 * 「兜底文案不许进声明」这件事有**两道**,而只有第一道今天会红 —— 写清楚,
 * 免得下一个人以为第二道在守着什么(纪律 ②⁶:先问「这个初始状态下走到那行吗」)。
 *
 * 第一道(下面这条):每个枚举值都要有真文案。**这是真正会红的那道** ——
 * 加枚举忘了加文案,label 就返回「状态未知」,它会被当成一个可筛状态声明出去,
 * 而它反解不出任何条件 → AI 拿它去筛 → 永远查回空 → 如实说「没有」。
 *
 * 第二道(再下面那条):`distinct` 里显式滤掉兜底。今天**构造上走不到** ——
 * 只有第一道先破了它才有意义,所以它的证伪要同时拆两处。留着是因为
 * 两道一起破的那天,它是唯一挡在错答前面的东西。
 */
test('每个状态枚举值都映射得出真实文案,不落到兜底', () => {
  for (const s of LOTTERY_STATUSES) {
    assert.notEqual(lotteryStatusLabel(s, null), UNKNOWN_STATUS, `彩票状态 ${s} 没有文案映射`);
  }
  for (const [k, v] of Object.entries(DEPOSIT_STATUS_LABEL)) {
    assert.notEqual(v, UNKNOWN_STATUS, `充值状态 ${k} 没有文案映射`);
  }
  for (const s of BONUS_STATUSES) {
    assert.notEqual(bonusStatusLabel(s), UNKNOWN_STATUS, `奖金状态 ${s} 没有文案映射`);
  }
  for (const s of TX_STATUSES) {
    for (const p of PAYOUT_STATUSES) {
      assert.notEqual(withdrawalStatusLabel(s, p), UNKNOWN_STATUS, `提现状态 ${s}/${p} 没有文案映射`);
    }
  }
  // 兜底确实存在(不是假想的风险),只是正常输入到不了它。
  assert.equal(lotteryStatusLabel('NOT_A_REAL_STATUS', null), UNKNOWN_STATUS);
});

test('兜底文案「状态未知」不进声明(第二道,需两处同时破才失效)', () => {
  for (const [type, values] of Object.entries(STATUS_VALUES)) {
    assert.ok(!values.includes(UNKNOWN_STATUS), `${type} 把兜底文案声明出去了`);
  }
});

// ── ② 声明 ⊆ 可反解:红线二的正面 ───────────────────────────────────────────
test('声明的每个充值状态都反解得出数据库条件', () => {
  for (const v of STATUS_VALUES.deposits) {
    assert.ok(depositStatusWhere(v), `充值状态「${v}」声明了却反解不出条件 —— 筛它会返回空`);
  }
  assert.equal(depositStatusWhere('不是一个状态'), null);
});

test('声明的每个奖金状态都反解得出数据库条件', () => {
  for (const v of STATUS_VALUES.bonuses) {
    assert.ok(bonusStatusWhere(v), `奖金状态「${v}」声明了却反解不出条件 —— 筛它会返回空`);
  }
  assert.equal(bonusStatusWhere('不是一个状态'), null);
});

test('声明的每个提现状态都反解得出数据库条件', () => {
  for (const v of STATUS_VALUES.withdrawals) {
    const w = withdrawalStatusWhere(v);
    assert.ok(w && w.OR.length > 0, `提现状态「${v}」声明了却反解不出条件`);
  }
  assert.equal(withdrawalStatusWhere('不是一个状态'), null);
});

test('声明的每个投注状态都反解得出谓词,且至少命中一张表', () => {
  for (const v of STATUS_VALUES.orders) {
    const p = orderStatusPredicate(v);
    assert.ok(p, `投注状态「${v}」声明了却反解不出谓词`);
    assert.ok(
      p.rounds || p.provider || p.lottery,
      `投注状态「${v}」三张表全是 null —— 那等于筛它必然返回空`,
    );
  }
  assert.equal(orderStatusPredicate('不是一个状态'), null);
});

// ── ③ 可反解 ⊇ 全部真实取值:漏声明的一半 ──────────────────────────────────
test('数据库里真会出现的每个状态,都在声明里', () => {
  for (const label of Object.values(DEPOSIT_STATUS_LABEL)) {
    assert.ok(STATUS_VALUES.deposits.includes(label), `充值状态「${label}」漏声明了`);
  }
  for (const s of TX_STATUSES) {
    for (const p of PAYOUT_STATUSES) {
      const label = withdrawalStatusLabel(s, p);
      if (label === UNKNOWN_STATUS) continue;
      assert.ok(STATUS_VALUES.withdrawals.includes(label), `提现状态「${label}」(${s}/${p})漏声明了`);
    }
  }
  for (const s of LOTTERY_STATUSES) {
    assert.ok(STATUS_VALUES.orders.includes(lotteryStatusLabel(s, null)), `彩票状态「${s}」漏声明了`);
  }
  for (const s of BONUS_STATUSES) {
    assert.ok(STATUS_VALUES.bonuses.includes(bonusStatusLabel(s)), `奖金状态「${s}」漏声明了`);
  }
  for (const label of [
    roundStatusLabel('VOID', 0n, 0n),
    settledOutcomeLabel(10n, 20n), settledOutcomeLabel(10n, 10n), settledOutcomeLabel(10n, 5n),
  ]) {
    assert.ok(STATUS_VALUES.orders.includes(label), `投注状态「${label}」漏声明了`);
  }
  // 三方:状态键表里的**每一档**逐个钉(2026-09-10 T09 · D-111 随改:原来这里是一个按对方结算时间
  // 判的函数的「未结算」档,换源后三方多了「已退款」一档 —— 不在声明里的话 AI 永远筛不到它)。
  for (const [key, label] of Object.entries(PROVIDER_ROUND_STATUS_LABEL)) {
    assert.ok(STATUS_VALUES.orders.includes(label), `三方状态 ${key}「${label}」漏声明了`);
  }
  assert.equal(Object.keys(PROVIDER_ROUND_STATUS_LABEL).length, 5, '前置断言:三方状态键表不是五档了,上面的循环在扫什么?');
});

// ── ④ 本地枚举副本 vs Prisma 真枚举 ─────────────────────────────────────────
/**
 * 纯层不能 import prisma(`server-only` 会让整个测试文件在 tsx 下中止,纪律 ②ᶜ),
 * 所以枚举在纯层是**本地副本**。副本必然会漂 —— 除非有东西在对拍。
 * 这里读 schema 文本比对:漂的表现是「新加的状态永远筛不到」,不报错。
 */
function enumFromSchema(name: string): string[] {
  const src = readFileSync(join(REPO, 'prisma/schema.prisma'), 'utf8');
  const body = regionFrom(src, `enum ${name} {`, '\n}', `schema.prisma 的 enum ${name}`);
  return body
    .split('\n').slice(1)
    .map((l) => l.replace(/\/\/.*$/, '').trim())
    .filter((l) => /^[A-Z_]+$/.test(l));
}

test('纯层的枚举副本与 Prisma schema 一致', () => {
  assert.deepEqual([...TX_STATUSES], enumFromSchema('TransactionStatus'));
  assert.deepEqual([...PAYOUT_STATUSES], enumFromSchema('PayoutStatus'));
  assert.deepEqual([...LOTTERY_STATUSES], enumFromSchema('LotteryBetStatus'));
  assert.deepEqual(Object.keys(DEPOSIT_STATUS_LABEL), enumFromSchema('DepositOrderStatus'));
  assert.deepEqual([...BONUS_STATUSES], enumFromSchema('BonusGrantStatus'));
  assert.deepEqual(Object.keys(BONUS_STATUS_LABEL), enumFromSchema('BonusGrantStatus'));
});

// ── ⑤ 游标:坏值不许炸 ─────────────────────────────────────────────────────
test('游标往返一致,坏游标返回 null 而不是抛异常', () => {
  const c = { at: 1_754_000_000_000, id: 'dep_abc-123' };
  assert.deepEqual(decodeCursor(encodeCursor(c)), c);

  // 对方会把 nextCursor 原样传回来,但**中间可能被截断/换行/重编码**。
  // 抛异常的话整条查询变 500,AI 说「系统故障」;返回 null 只是退回第一页。
  for (const bad of ['', '!!!', 'e30', 'eyJhdCI6MX0', btoa('{"at":"x","id":1}'), null, 42, {}, undefined]) {
    assert.doesNotThrow(() => decodeCursor(bad));
    assert.equal(decodeCursor(bad), null, `坏游标 ${JSON.stringify(bad)} 应该返回 null`);
  }
});

// ── ⑥ 入口清单:按钮点过去必须真有那一页 ───────────────────────────────────
/** `/wallet/deposit` → `src/app/(member)/wallet/deposit/page.tsx`(路由分组不进 URL)。 */
function pageExists(urlPath: string): boolean {
  const segs = urlPath.split('/').filter(Boolean);
  const walk = (dir: string, rest: string[]): boolean => {
    if (rest.length === 0) return existsSync(join(dir, 'page.tsx'));
    const [head, ...tail] = rest;
    if (existsSync(join(dir, head))) return walk(join(dir, head), tail);
    // 路由分组 `(name)` 只加外壳、不进 URL,所以要往下钻一层再试。
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory() && e.name.startsWith('(') && walk(join(dir, e.name), rest)) return true;
    }
    return false;
  };
  return walk(join(REPO, 'src/app'), segs);
}

test('每个入口都指向一个真实存在的页面', () => {
  assert.equal(SUPPORT_ENTRIES.length, 11);
  for (const e of SUPPORT_ENTRIES) {
    assert.ok(
      pageExists(e.path),
      `入口「${e.label}」指向 ${e.path},但没有对应的 page.tsx —— ` +
      '玩家点了会 404,而对方那边不会有任何报错',
    );
  }
  // 前置断言:解析器真的会说"不存在",否则上面恒真。
  assert.equal(pageExists('/wallet/does-not-exist'), false);
});

test('入口 key 唯一(对方按 key 挑一个放出去)', () => {
  const keys = SUPPORT_ENTRIES.map((e) => e.key);
  assert.equal(new Set(keys).size, keys.length);
});

test('与个人中心导航重合的入口,文案必须一致', () => {
  // 重合的那几条:同一个地方在两处叫不同名字,玩家会以为是两件事。
  // 另外 3 条(充值/提现/活动)不在导航表里 —— 那是 PRD 二审时实核出来的,
  // 所以「路径存在」用 page.tsx 判,不用导航表判。
  // 2026-09-11:奖金 / 返水 / VIP / 签到四项随「优惠」组搬去了优惠中心(PRD D-5),
  // 个人中心导航的重合数从 8 变成 4 —— 原判定按 8 条钉,搬家后会误报「重合数变了」。
  // 搬过去的那几项另有一条口径(PRD §3.2,PO 批):**标签用短名**(返水 / VIP / 奖金 / 签到),
  // 客服按钮沿用页名(返水中心 / VIP 俱乐部 …)。所以那边不要求逐字相同,要求**包含标签名** ——
  // 玩家一眼对得上;而个人中心这边仍然逐字相同。
  const nav = readFileSync(join(REPO, 'src/components/aurora/MemberMenu.tsx'), 'utf8');
  const inNav = SUPPORT_ENTRIES.filter((e) => nav.includes(`href: '${e.path}'`));
  assert.equal(inNav.length, 4, '与个人中心导航表的重合数变了 —— 重新核对一遍两边的文案');
  for (const e of inNav) {
    assert.ok(
      new RegExp(`href: '${e.path}', label: '${e.label}'`).test(nav),
      `入口「${e.label}」(${e.path})与个人中心导航里的叫法不一致`,
    );
  }

  const promo = readFileSync(join(REPO, 'src/components/aurora/promoRoutes.ts'), 'utf8');
  const inPromo = SUPPORT_ENTRIES.filter((e) => promo.includes(`href: '${e.path}'`));
  assert.equal(inPromo.length, 5, '与优惠中心导航表的重合数变了 —— 重新核对一遍两边的文案');
  for (const e of inPromo) {
    const m = promo.match(new RegExp(`href: '${e.path}', label: '([^']+)'`));
    assert.ok(m, `优惠中心导航表里 ${e.path} 的写法变了,取不到标签名`);
    assert.ok(e.label.includes(m![1]),
      `客服入口「${e.label}」没包含优惠中心的标签名「${m![1]}」—— 玩家对不上是同一个地方`);
  }
});

// ── ⑦ 能力声明的 URL:对方三道闸,不合规整条丢弃且零报错 ────────────────────
test('生产 origin 下,每条入口 URL 都是 https 且非内网', () => {
  const caps = buildCapabilities('https://play.example.com');
  assert.equal(caps.entries.length, SUPPORT_ENTRIES.length);
  for (const e of caps.entries) {
    const u = new URL(e.url);
    assert.equal(u.protocol, 'https:', `${e.key} 不是 https —— 对方会整条丢弃`);
    assert.ok(
      !/^(localhost$|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$)/.test(u.hostname),
      `${e.key} 指向内网地址 ${u.hostname} —— 对方会整条丢弃`,
    );
    assert.ok(e.label && e.key, `${e.key} 缺 label/key`);
  }
});

test('origin 末尾的斜杠不会拼出双斜杠', () => {
  const caps = buildCapabilities('https://play.example.com//');
  assert.equal(caps.entries[0].url, 'https://play.example.com/wallet/deposit');
});

test('声明的筛选维度就是真的实现了的那三个', () => {
  const caps = buildCapabilities('https://play.example.com');
  assert.deepEqual([...caps.filters], ['dateRange', 'status', 'id']);
  assert.equal(caps.paging, true);
  assert.deepEqual(Object.keys(caps.statusValues), ['deposits', 'withdrawals', 'orders', 'bonuses']);
  assert.deepEqual([...SUPPORT_FILTER_DIMS], [...caps.filters]);
});

// ── ⑦′ 逐类型筛选面(2026-08-13 扩六类)────────────────────────────────────
/**
 * 全局那条 `filters` 说的是「并集」,**不是「每一类都支持这三维」**。
 * 扩到十类之后,只靠它就是在对 AI 说谎 —— 返水/返佣/活动根本筛不了。
 * 这一组钉的就是「说的和做的一样」。
 */
test('每个列表类都在 ping 里逐条声明了自己的筛选面', () => {
  const caps = buildCapabilities('https://play.example.com');
  assert.equal(caps.types.length, SUPPORT_LIST_TYPES.length);
  assert.ok(caps.types.length >= 7, '列表类少于 7 个 —— 下面的逐条断言会漏掉新类型');
  for (const t of SUPPORT_LIST_TYPES) {
    const decl = caps.types.find((x) => x.key === t);
    assert.ok(decl, `${t} 没有出现在 ping 的 types[] 里 —— 对方会沿用它的预置筛选面,` +
      '而预置面可能比我方实现的宽,那就是红线二');
    assert.deepEqual([...decl.filters], [...SUPPORT_TYPE_FILTERS[t]]);
  }
});

test('声明支持 status 的类型,恰好就是给了状态枚举的那些', () => {
  // 多声明枚举(筛不了)与少声明枚举(能筛却让模型造词)是同一个错的两半,所以双向断言。
  const withStatus = SUPPORT_LIST_TYPES.filter((t) => SUPPORT_TYPE_FILTERS[t].includes('status'));
  assert.deepEqual([...STATUS_FILTERABLE_TYPES].sort(), [...withStatus].sort());
  assert.ok(withStatus.length > 0, '一个能按状态筛的类型都没有 —— 上面那条恒真了');
});

test('返水/返佣/活动没有声明它们做不到的维度', () => {
  // 逐类分开钉(纪律 ②⁷):合成一条 `every` 的话,漏掉其中一类照样绿。
  assert.deepEqual([...SUPPORT_TYPE_FILTERS.rebates], ['dateRange'],
    '返水的状态是两个 SUM 比大小算出来的,`having` 表达不了 —— 声明它 = 红线二');
  assert.deepEqual([...SUPPORT_TYPE_FILTERS.referrals], [],
    '返佣一行 = 一个层级的终身累计,没有时间/单号/状态可筛');
  assert.deepEqual([...SUPPORT_TYPE_FILTERS.campaigns], [],
    '活动列表是按当前时刻从规则算出来的,没有历史行可筛');
});

test('不支持的维度被发过来时,认得出来是哪一维(服务层据此回空,不是回全部)', () => {
  assert.equal(unsupportedFilterDim('bonuses', { status: '打码中', id: 'x', dateFrom: '2026-08-01T00:00:00Z' }), null);
  assert.equal(unsupportedFilterDim('rebates', { dateFrom: '2026-08-01T00:00:00Z' }), null);
  assert.equal(unsupportedFilterDim('rebates', { status: '已领取' }), 'status');
  assert.equal(unsupportedFilterDim('rebates', { id: 'x' }), 'id');
  assert.equal(unsupportedFilterDim('referrals', { dateTo: '2026-08-01T00:00:00Z' }), 'dateRange');
  assert.equal(unsupportedFilterDim('campaigns', { status: '可参加' }), 'status');
  // 没带任何筛选 = 永远放行(否则"问一句我的活动"会被闸掉)
  for (const t of SUPPORT_LIST_TYPES) assert.equal(unsupportedFilterDim(t, {}), null);
  // 游标是翻页不是筛选 —— 归进筛选面的话,返佣/活动带游标会被误判成不支持
  assert.deepEqual(filterDimsUsed({ cursor: 'abc' }), []);
  assert.deepEqual(filterDimsUsed({ dateFrom: 'x', status: 'y', id: 'z' }), ['dateRange', 'status', 'id']);
});

// ── ⑧ 接线:声明说支持,服务层就得真的做 ───────────────────────────────────
/**
 * 上面全是纯函数,而**纯函数守卫不覆盖接线**(纪律 ②⁗):三个维度声明得再对,
 * 服务层没接上照样是红线二那个错。这两条钉的是服务层与路由的落点。
 */
test('声明 paging=true,服务层就必须真的多取一条来判断还有没有下一页', () => {
  const svc = readFileSync(join(REPO, 'src/lib/supportDataApi.ts'), 'utf8');
  assert.match(svc, /take:\s*limit\s*\+\s*1/, '没有 take: limit + 1 —— hasMore 只能靠猜');
  assert.match(svc, /nextCursor/, '没有产出 nextCursor —— 声明了翻页却翻不动');
  // 排序必须与游标的比较口径同源,否则翻页会漏行/重行。
  assert.match(svc, /orderBy:\s*\[\{\s*\w+:\s*'desc'\s*\},\s*\{\s*id:\s*'desc'\s*\}\]/);
});

test('筛不出条件的状态一律返回空,绝不退回「最近 N 条」', () => {
  // 这就是红线二那个错的具体形态:反解不出来时如果 fall through 成无条件查询,
  // 对方会把「最近 10 条」当成筛选结果。必须短路成空。
  const svc = readFileSync(join(REPO, 'src/lib/supportDataApi.ts'), 'utf8');
  const shorts = svc.match(/if \(f\.status && !\w*[Ww]here\) return \{ rows: \[\], hasMore: false \}/g) ?? [];
  assert.ok(shorts.length >= 2, `充值/提现两条查询都要短路,只找到 ${shorts.length} 处`);
});

test('origin 取自本次请求的 Host,且生产缺头时兜 https', () => {
  const route = readFileSync(join(REPO, 'src/app/api/integrations/support/data/route.ts'), 'utf8');
  const fn = regionFrom(route, 'function requestOrigin', '\n}', 'route.ts 的 requestOrigin');
  assert.match(fn, /headers\.get\('host'\)/, 'origin 的 host 必须与 resolveTenant 同源');
  assert.doesNotMatch(
    fn, /x-forwarded-host/,
    '不许另读 x-forwarded-host —— 租户解析用的是 host,两个来源必然会漂',
  );
  assert.match(
    fn, /production'\s*\?\s*'https'/,
    '生产缺 x-forwarded-proto 时必须兜 https —— 兜成 http 的表现是按钮永远不出现且零报错',
  );
  assert.match(route, /runSupportDataQuery\(tenant, parsed, requestOrigin\(req\)\)/, '没把 origin 传下去');
});

// ── ⑨ 扩六类的接线(2026-08-13)─────────────────────────────────────────────
/**
 * **这一组必须存在的理由**:纯层现在能力声明得再漂亮,`parseRequest` 的类型清单漏一个,
 * 表现就是「ping 说支持返水,真发 `type: "rebates"` 直接 400」—— 而两边后台都正常。
 *
 * 服务层引用链上有 `server-only`,测试文件 import 它会**整个中止**(纪律 ②ᶜ),
 * 所以这里只能读源码。源码守卫分不出语义(纪律 ②ˣ),行为那一半由
 * `scripts/e2e-support-types.ts` 打真实 HTTP 补 —— 两者缺一都不算守住。
 */
const SERVICE = () => readFileSync(join(REPO, 'src/lib/supportDataApi.ts'), 'utf8');

test('每个声明出去的列表类,编排里都有自己那条分支', () => {
  const svc = SERVICE();
  // 逐类分开钉(纪律 ②⁷):写成 `every` 的话,漏掉其中一类照样绿。
  for (const t of SUPPORT_LIST_TYPES) {
    assert.match(
      svc, new RegExp(`case '${t}':`),
      `声明了 ${t} 却没有对应分支 —— 对方发过来会掉进 default 返 400,而 ping 说支持`,
    );
  }
  for (const t of ['balance', 'vip', 'checkin']) {
    assert.match(svc, new RegExp(`case '${t}':`), `单对象类 ${t} 没有分支`);
  }
});

test('类型清单由纯层派生,不是在服务层手抄第二份', () => {
  const svc = SERVICE();
  const line = regionFrom(svc, 'const TYPES:', '\n', '服务层的 TYPES 清单');
  assert.match(
    line, /\.\.\.SUPPORT_LIST_TYPES/,
    '手抄的清单必然漂:纯层加了一类、这里忘了加 → 声明说支持,真请求 400',
  );
  assert.doesNotMatch(line, /'rebates'|'referrals'|'campaigns'/, '出现了手抄的类型名');
});

test('不支持的筛选维度被闸成空列表,而不是"忽略这一维照常返回"', () => {
  const svc = SERVICE();
  const region = regionFrom(svc, 'export async function runSupportDataQuery', '\n}', '编排函数');
  // **判定必须直接构成 if 条件**,不能只是"出现过"。
  // 写这条时当场撞到:`if (false && unsupportedFilterDim(...))` 让原来那条
  // `assert.match(region, /unsupportedFilterDim\(/)` **证伪不红** ——
  // 与资金规则里 `if (false && overBetLimit(...))` 是同一个坑,这次栽在客服接口上。
  assert.match(
    region, /if \(unsupportedFilterDim\(req\.type as SupportListType, f\)\) \{/,
    'fail-closed 闸没有直接构成 if 条件 —— 返水收到 status 会原样回全部,' +
    '而对方把它当成筛选结果(红线二原文那个最坏形态)',
  );
  assert.match(region, /return \{ ok: true, body: \{ rows: \[\], hasMore: false \} \}/);
  // 闸必须在 switch **之前** —— 接在某一个 case 里的话,其余类型全裸奔。
  assert.ok(
    region.indexOf('unsupportedFilterDim(') < region.indexOf('switch (req.type)'),
    'fail-closed 闸接在 switch 之后,等于只挡住了它自己那一类',
  );
});

test('六类的口径复用玩家端读侧函数,不许在这里另写一份', () => {
  // 「AI 说 $12.30 可领、玩家点进去看到 $9.80」是这个功能最贵的一类错:
  // 两处代码单看都对,只有玩家会来吵。逐个函数分开钉,不合成一条。
  const svc = SERVICE();
  for (const [fn, why] of [
    ['vipCenterView', 'VIP 等级/经验必须与玩家 VIP 页同源'],
    ['getCheckinStatus', '签到连续天数与下次奖励必须与签到页同源'],
    ['listPlayerPromotions', '活动列表必须与玩家活动页是同一批(可见性/时间窗/限领三道过滤)'],
    ['referralRateConfig', '返佣层数必须读租户配置,不许写死(2026-09-17 起读新规则的级数)'],
    ['rebateDateKey', '返水日键必须按租户时区算,不能拿 createdAt 当天'],
  ] as const) {
    assert.match(svc, new RegExp(`\\b${fn}\\b`), `没有复用 ${fn} —— ${why}`);
  }
});

test('返佣的下线人数按推广树数,与玩家推广页同一口径', () => {
  const svc = SERVICE();
  const fn = regionFrom(svc, 'async function queryReferrals', '\n}', 'queryReferrals');
  assert.match(
    fn, /referredById:\s*\{\s*in:\s*frontier\s*\}/,
    '不是按 referredById 走树 —— 换成"从 ReferralEarning 数 distinct refereeId"的话,' +
    '一级那个数会和玩家推广页对不上,而两边都"对"',
  );
  assert.doesNotMatch(
    fn, /by:\s*\['level',\s*'refereeId'\]/,
    '按产生过佣金的人数计数,与玩家推广页的「已邀请」是两个数字',
  );
});

test('返水按 dateKey 筛,不按 createdAt —— 否则 UTC+8 租户每天早上会把昨天算进今天', () => {
  const svc = SERVICE();
  const fn = regionFrom(svc, 'async function queryRebates', '\n}', 'queryRebates');
  assert.match(fn, /rebateDateKey\(new Date\(f\.dateFrom\)/);
  assert.doesNotMatch(fn, /timeAndCursorWhere\(/, '用了按时刻比较的公共零件,时区会错开半天');
});

test('服务层永远只读:六类新查询没有引入任何写操作', () => {
  // 既有守卫在 supportDataApi.test.ts,这里再钉一次**新加的那几个函数**——
  // 「整文件没有 create」与「queryRebates 里没有 create」在证伪时是两回事。
  const svc = SERVICE();
  for (const fn of ['queryBonuses', 'queryRebates', 'queryReferrals', 'queryVip', 'queryCheckin', 'queryCampaigns']) {
    const body = regionFrom(svc, `async function ${fn}`, '\n}', fn);
    assert.doesNotMatch(
      body, /\.(create|update|upsert|delete|createMany|updateMany|deleteMany)\(|postJournal/,
      `${fn} 里出现了写操作 —— 这是开给外部的入口,一把泄露的密钥就从"看到数据"升级成"改动资金"`,
    );
  }
});
