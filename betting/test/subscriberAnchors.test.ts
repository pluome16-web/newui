import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { listSubscribers } from '../src/lib/promoDispatch';
import { ensurePromoSubscribers } from '../src/lib/promoSubscribers';

// 订阅者的幂等锚(2026-09-02 盘点 #8)。
//
// ADR-23 的语义是**至少一次** —— 重复投递是设计内的正常事件,靠订阅者自己的幂等锚兜。
// 所以注册时有一道闸「无锚不许注册」,而它的实现是 `if (!sub.anchor.trim()) throw` ——
// **`anchor` 是自由文本,闸只检查非空**,写 `'TODO'` 同样能过。
//
// 2026-09-02 逐个核过五个锚都成立(4 个真唯一约束 + 1 个 64 位 advisory 锁内复查),
// 所以这不是"当前有洞",是"闸的形状不挡第六个人"。下面这两条让锚**可机械核对**:
// 声明了 `Model @@unique(...)` 的,那个约束必须真的在 schema 里;
// 不是这个形状的(advisory 锁)必须显式列进例外表 —— 逼它成为一个显式的决定。

/** 锚不是数据库唯一约束的订阅者,连同它靠什么保证幂等。**加一条要写清为什么。** */
// 2026-09-17:唯一那一条 `referral-commission` 随旧逐局返佣删除(推广佣金改由定时任务按天结算,
// 幂等靠 `ReferralDailyEarning` 唯一约束 + 账本键,不走订阅者)。表留着:再有靠锁的订阅者要写清为什么。
const LOCK_BASED: Record<string, string> = {};

test('每个订阅者的锚要么指向真实的唯一约束,要么显式登记为锁式', () => {
  ensurePromoSubscribers();
  const subs = listSubscribers();
  assert.ok(subs.length >= 4, `只注册了 ${subs.length} 个订阅者 —— 这条守卫在空转`);

  const schema = readFileSync('prisma/schema.prisma', 'utf8');
  for (const sub of subs) {
    assert.ok(sub.anchor.trim().length >= 10,
      `订阅者 ${sub.name} 的锚说明太短("${sub.anchor}")—— 「无锚不许注册」那道闸只查非空,写 TODO 也能过`);

    const m = sub.anchor.match(/(\w+)\s+@@unique\(([^)]*)\)/);
    if (!m) {
      assert.ok(LOCK_BASED[sub.name],
        `订阅者 ${sub.name} 的锚不是「Model @@unique(...)」的形状,也没登记进 LOCK_BASED —— `
        + `幂等到底靠什么必须说得出来,而不是一句自由文本`);
      continue;
    }
    const [, model, fields] = m;
    const block = schema.slice(schema.indexOf(`model ${model} {`));
    const body = block.slice(0, block.indexOf('\n}'));
    assert.ok(body.length > 0 && schema.includes(`model ${model} {`),
      `订阅者 ${sub.name} 的锚指着模型 ${model},而 schema 里没有这个模型`);
    // 字段集合按名字比,不比顺序与空格
    const want = fields.split(',').map((f) => f.trim()).filter(Boolean).sort().join(',');
    const got = [...body.matchAll(/@@unique\(\[([^\]]*)\]\)/g)]
      .map((u) => u[1].split(',').map((f) => f.trim()).sort().join(','));
    assert.ok(got.includes(want),
      `订阅者 ${sub.name} 声明的锚是 ${model} @@unique(${fields}),而 schema 里这个模型的唯一约束是 `
      + `[${got.join('] [')}] —— 锚指着一个不存在的约束,重复投递时没有任何东西挡得住`);
  }
});

test('LOCK_BASED 里不许有已经不存在的订阅者', () => {
  ensurePromoSubscribers();
  const names = new Set(listSubscribers().map((s) => s.name));
  for (const n of Object.keys(LOCK_BASED)) {
    assert.ok(names.has(n), `LOCK_BASED 里的 ${n} 已经不是订阅者了 —— 留着会让下一个人以为它还在跑`);
  }
});

// ── 金额字段缺失就抛,不静默当 0(2026-09-02 盘点 #9)──────────────────────
//
// 原来是 `BigInt(String(v ?? '0'))`:缺字段 → 0 → 净亏 ≤ 0 → 订阅者直接 return,
// **不发钱、不留痕、不告警**。而 ADR-18 明写「老数据不回改」,加上投递补漏会给老事件
// 补投递行,「老 payload 走到新订阅者面前」是设计内的正常状态。
test('订阅者读金额字段时,缺字段抛错而不是当 0', () => {
  // ⚠️ **先剥注释再扫**:下面那条负向断言要找的字符串,正好被我写进了同一个文件的
  // 勘误注释里(「原来是 BigInt(String(v ?? '0'))」)—— 不剥的话守卫红在留痕上,
  // 而删掉留痕又会让下一个人不知道旧写法错在哪(纪律 ②ʸ,这一轮当场撞到)。
  const src = readFileSync('src/lib/promoSubscribers.ts', 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/gm, '$1');
  // 反面:旧写法不许回来
  assert.ok(!/BigInt\(String\(v \?\? '0'\)\)/.test(src),
    '金额取值又变回「缺字段当 0」了 —— 那会静默不发钱,而失败本来会重试并报黄');
  // 正面:抛,而且说得出是哪个字段、哪个订阅者
  assert.match(src, /if \(v === null \|\| v === undefined\) \{[\s\S]*?throw new Error\(/,
    '金额取值不再对缺字段抛错');
  assert.match(src, /const num = \(v: unknown, field: string, subscriber: string\): bigint/,
    '抛错信息里没有字段名与订阅者名 —— 那样排查时只知道"某处炸了"');
  // 每一处调用都必须带上标识,不能有漏网的裸调用
  for (const m of src.matchAll(/\bnum\(([^)]*)\)/g)) {
    if (m[1].startsWith('v: unknown')) continue; // 定义处
    assert.equal(m[1].split(',').length, 3,
      `num() 有一处没带字段名/订阅者名:num(${m[1]}) —— 抛出来的错说不清是哪个字段`);
  }
  // 非金额字段保持宽松:它们缺了不影响算钱,抛错只会让整条投递失败
  assert.match(src, /const str = \(v: unknown\): string => String\(v \?\? ''\);/,
    '展示类字段也改成抛了 —— 那会让一个缺 groupName 的老事件把返水整条投递卡住');
});
