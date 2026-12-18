import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  supportAttrs, balanceBand, daysBetween, lastDepositLabel, pendingWithdrawLabel,
  SUPPORT_ATTR_KEYS, BALANCE_BANDS,
} from '../src/lib/supportAttrs';
import { playerContext } from '../src/lib/llm/redact';
import { regionFrom } from './sliceAt';

// AI 客服身份字段 · 守卫(PRD 2026-08-10,ADR-38)。
//
// 盯三件事,每一件失效都**不报错**:
//   ① 出站字段悄悄多出一个 —— 客服系统是**别人的数据库**,进去了就删不掉;
//   ② 余额从「档位」退化成精确值 —— ADR-38 明确只放行档位;
//   ③ ADR-38 的例外**溢出到别的链路** —— 画像/建活动那条路上玩家仍必须匿名。
//
// ①③ 是负向断言,所以取源码片段一律走 `regionFrom`(锚点丢了会硬报错,
// 而不是切出空串让 doesNotMatch 静默变绿 —— 纪律 ②ᵃ)。

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

const NOW = new Date('2026-08-10T12:00:00Z');
const d = (iso: string) => new Date(iso);

// ── ① 白名单:产出的键一个都不能多 ────────────────────────────────────────
test('**产出的键必须全在白名单里** —— 多一个键就是往别人库里多写一份玩家数据', () => {
  const out = supportAttrs(
    {
      vipLevel: 3,
      createdAt: d('2026-01-01T00:00:00Z'),
      usdBalanceCents: 250_000n,
      lastDeposit: { status: 'COMPLETED', createdAt: d('2026-08-07T12:00:00Z') },
      pendingWithdrawCount: 1,
      payingWithdrawCount: 0,
      // 下面这些是**原始行里真实存在**的字段,喂进来看它们出不出去:
      username: 'zhangsan',
      displayName: '张三',
      email: 'zhangsan@example.com',
      telegram: '@zhangsan',
      birthday: d('1990-05-01T00:00:00Z'),
      country: 'CN',
      lastIp: '203.0.113.9',
      depositAddress: '0x1234567890abcdef1234567890abcdef12345678',
      tags: ['张三的小号', '催过款 13800001111'],
    },
    NOW,
  );

  for (const k of Object.keys(out)) {
    assert.ok(SUPPORT_ATTR_KEYS.includes(k), `产出里出现了白名单外的键「${k}」`);
  }
});

test('**被禁字段一个都不许出现在序列化结果里** —— 构建器是主闸,出口形态扫描认不出「张三」', () => {
  const json = JSON.stringify(
    supportAttrs(
      {
        vipLevel: 3,
        createdAt: d('2026-01-01T00:00:00Z'),
        usdBalanceCents: 250_000n,
        username: 'zhangsan',
        displayName: '张三',
        email: 'zhangsan@example.com',
        telegram: '@zhangsan',
        country: 'CN',
        lastIp: '203.0.113.9',
        depositAddress: '0x1234567890abcdef1234567890abcdef12345678',
        tags: ['张三的小号', '催过款 13800001111'],
      },
      NOW,
    ),
  );
  for (const forbidden of [
    'zhangsan', '张三', 'example.com', '@zhangsan', 'CN',
    '203.0.113.9', '0x1234', '13800001111', '小号',
  ]) {
    assert.ok(!json.includes(forbidden), `出站串里出现了被禁内容「${forbidden}」`);
  }
});

test('**精确余额不许出站** —— 只出档位;精确值等档三接只读接口时实时查,不落别人库', () => {
  const out = supportAttrs({ usdBalanceCents: 123_456n }, NOW);
  const json = JSON.stringify(out);
  assert.ok(!json.includes('123456'), '精确分值漏了出去');
  assert.ok(!json.includes('1234.56'), '精确金额漏了出去');
  assert.equal(out.balanceBand, '1000–10000 USD');
});

// ── ② 档位:相邻档不重叠也不留缝 ──────────────────────────────────────────
test('余额分档:边界逐个钉住(留一条缝就会有玩家落进「查无此档」)', () => {
  assert.equal(balanceBand(0n), '0');
  assert.equal(balanceBand(1n), '100 USD 以下');
  assert.equal(balanceBand(9_999n), '100 USD 以下');
  assert.equal(balanceBand(10_000n), '100–1000 USD');
  assert.equal(balanceBand(99_999n), '100–1000 USD');
  assert.equal(balanceBand(100_000n), '1000–10000 USD');
  assert.equal(balanceBand(999_999n), '1000–10000 USD');
  assert.equal(balanceBand(1_000_000n), '10000 USD 以上');
});

test('负余额(冲正欠款)按 0 报 —— 客服看到「没钱」,业务上是对的', () => {
  assert.equal(balanceBand(-5_000n), '0');
});

test('档位表按下界**降序**排列 —— 顺序反了会让每个人都落进最低档', () => {
  for (let i = 1; i < BALANCE_BANDS.length; i += 1) {
    assert.ok(
      BALANCE_BANDS[i - 1].minCents > BALANCE_BANDS[i].minCents,
      `第 ${i} 档的下界没有严格小于前一档 —— balanceBand 的自上而下匹配会失效`,
    );
  }
});

// ── 天数与模板 ────────────────────────────────────────────────────────────
test('天数向下取整,同一天算 0;未来时间不许算出负数', () => {
  assert.equal(daysBetween(d('2026-08-10T00:00:00Z'), NOW), 0);
  assert.equal(daysBetween(d('2026-08-09T11:00:00Z'), NOW), 1);
  assert.equal(daysBetween(d('2026-08-09T13:00:00Z'), NOW), 0, '不满 24h 应算同一天');
  assert.equal(daysBetween(d('2026-09-01T00:00:00Z'), NOW), 0, '未来时间不许出现负天数');
});

test('最近充值:五种状态各有各的说法,认不出的状态如实说「未知」而不是编一句', () => {
  assert.equal(lastDepositLabel(null, NOW), '从未充值');
  assert.equal(lastDepositLabel({ status: 'COMPLETED', createdAt: d('2026-08-07T12:00:00Z') }, NOW), '3 天前成功');
  assert.equal(lastDepositLabel({ status: 'COMPLETED', createdAt: d('2026-08-10T01:00:00Z') }, NOW), '今天成功');
  assert.equal(lastDepositLabel({ status: 'PENDING', createdAt: NOW }, NOW), '处理中');
  assert.equal(lastDepositLabel({ status: 'PROCESSING', createdAt: NOW }, NOW), '处理中');
  assert.equal(lastDepositLabel({ status: 'FAILED', createdAt: d('2026-08-08T12:00:00Z') }, NOW), '2 天前失败');
  assert.equal(lastDepositLabel({ status: 'CANCELLED', createdAt: d('2026-08-08T12:00:00Z') }, NOW), '2 天前已取消');
  assert.equal(lastDepositLabel({ status: 'SOMETHING_NEW', createdAt: NOW }, NOW), '状态未知');
});

test('**待审核与出款中要分开说** —— 玩家最想问的就是「是还没看,还是已经打了」', () => {
  assert.equal(pendingWithdrawLabel(0, 0), '无');
  assert.equal(pendingWithdrawLabel(1, 0), '有 1 笔待审核');
  assert.equal(pendingWithdrawLabel(0, 2), '有 2 笔出款中');
  assert.equal(pendingWithdrawLabel(1, 2), '有 1 笔待审核、2 笔出款中');
});

test('没有充提记录时,两条状态字段仍然要出现(缺字段 = 客服身份卡上凭空少一项)', () => {
  const out = supportAttrs({}, NOW);
  assert.equal(out.lastDeposit, '从未充值');
  assert.equal(out.pendingWithdraw, '无');
});

test('VIP 与注册天数缺失时不许编一个值出来(宁可少这一项)', () => {
  const out = supportAttrs({}, NOW);
  assert.equal(out.vip, undefined);
  assert.equal(out.regDays, undefined);
  const ok = supportAttrs({ vipLevel: 0, createdAt: d('2026-08-10T00:00:00Z') }, NOW);
  assert.equal(ok.vip, 'V0', 'VIP 0 级是合法值,不许被当成「没有」丢掉');
  assert.equal(ok.regDays, '0');
});

// ── ③ 例外不许溢出到别的链路 ──────────────────────────────────────────────
test('**ADR-38 的例外只覆盖客服链路** —— 画像/建活动那条路上玩家必须仍是匿名代号', () => {
  const ctx = playerContext(
    {
      valueBand: 'high', vipLevel: 5, tenureDays: 300,
      // 喂进去看看:这两项是 ADR-38 给客服链路开的例外,绝不能在这条链路上也出去
      userId: 'usr_betting_demo', username: 'zhangsan', displayName: '张三',
    } as never,
    0,
  );
  const json = JSON.stringify(ctx);
  assert.equal(ctx.ref, 'player_1', '画像链路的玩家标识必须仍是窗口内代号');
  assert.ok(!json.includes('usr_betting_demo'), 'ADR-38 的编号例外溢出到了画像链路');
  assert.ok(!json.includes('zhangsan') && !json.includes('张三'), 'ADR-38 的昵称例外溢出到了画像链路');
});

test('**客服构建器不许自己去碰昵称/编号** —— 那两项是 ADR-38 的例外,由签发处直接填', () => {
  // 负向断言:锚点必须硬报错,否则改个函数名就静默全绿(纪律 ②ᵃ)
  const fn = regionFrom(
    read('src/lib/supportAttrs.ts'),
    'export function supportAttrs(',
    'export const SUPPORT_ATTR_KEYS',
    '客服 attrs 构建器',
  );
  assert.doesNotMatch(fn, /raw\.(username|displayName|email|telegram|tags)/,
    '构建器里读了被禁字段 —— 白名单形同虚设');
  assert.doesNotMatch(fn, /\bname\b\s*=/, '构建器里出现了 name —— 昵称走 payload 一级字段,不走 attrs');
});

test('构建器是**纯层**:不许 import prisma / server-only,否则口径没法在单测里钉边界', () => {
  const src = read('src/lib/supportAttrs.ts');
  assert.doesNotMatch(src, /from ['"]\.\/prisma['"]/, 'supportAttrs 变成了要连库的东西');
  assert.doesNotMatch(src, /server-only/, 'supportAttrs 变成了 server-only,单测就 import 不了');
  assert.doesNotMatch(src, /Date\.now\(\)|new Date\(\)/, '构建器自己读了时钟 —— 「3 天前」这类模板就钉不住边界了');
});
