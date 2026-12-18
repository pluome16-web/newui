// 物化风控档 E2E(2b B0 / #156)。betting_test 专用。
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-risk-band.ts
//
// 这一步唯一真正危险的东西不是"算得对不对",而是**双口径会不会被后人统一掉**:
//   · 提现门槛(wallet/withdraw)必须**实时** —— 低频、安全判定,用几小时前的档放行提现是拿
//     不该省的地方换延迟;
//   · 营销硬闸必须读**物化列** —— 高频,每人 5 次聚合会吃穿 §3.4c 的 dispatch 预算。
// 统一向任何一边都是缺陷,且都**静默**。所以这里既验行为,也用源码级断言钉住调用点。

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { prisma } from '../src/lib/prisma';
import { riskBandOf, materializedRiskBands, refreshRiskBands, refreshRiskBandsAll, getRiskProfile } from '../src/lib/riskProfile';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import { evaluateBetRisk, RISK_RULE_DEFAULTS } from '../src/lib/risk';
import { highRiskOutcome } from '../src/lib/withdrawalRiskVerdict';
import { riskBandBlocks } from '../src/lib/promoRules';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let passed = 0;
const ok = (n: string) => { passed++; console.log(`  ✓ ${n}`); };
const created: string[] = [];

async function cleanup(tenantId: string) {
  await prisma.riskFlag.deleteMany({ where: { tenantId } });
  // ⑧⑨ 造了充值单 / 提现交易 / 运营站内信:`DepositOrder` 没有 user 外键(不级联),
  // `Notification` 连 user 都没有 —— 不显式删的话它们会永远留在共享的 betting_test 里。
  await prisma.depositOrder.deleteMany({ where: { tenantId } });
  await prisma.transaction.deleteMany({ where: { tenantId } });
  await prisma.notification.deleteMany({ where: { tenantId } });
  await prisma.user.deleteMany({ where: { tenantId } });
  await prisma.tenant.delete({ where: { id: tenantId } });
}

async function main() {
  try {
    const t = await prisma.tenant.create({ data: { slug: `rb-${Date.now()}`, name: 'RiskBand' } });
    created.push(t.id);
    const mk = (tag: string) => prisma.user.create({
      data: { tenantId: t.id, username: `${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`, passwordHash: 'x'.repeat(60) },
    });
    const clean = await mk('clean');
    const risky = await mk('risky');

    // ── ① 默认值 + 未刷新时物化档是 low ──────────────────────────────────
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: risky.id } })).riskBand, 'low', '新用户默认 low');
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: risky.id } })).riskBandAt, null, '未刷新过 riskBandAt 为 null');
    ok('默认值:新用户 low,riskBandAt 未设(可据此识别"从未刷新")');

    // ── ② 造高风险信号 → 刷新 → 物化档跟上 ───────────────────────────────
    // 默认 highThreshold=60;**3 类**高危未结案件 = 60 分,恰好达阈。
    // ⚠️ 2026-09-19(批 2 · T23)按新口径改了形状,**断言的意图一字未变**(仍是「达阈 → high」):
    // 原来是同一个类型 `e2e` 连开 3 行 —— 旗标分改成「每类只计一次」之后那是 20 分、低档,
    // 这一节会红在一处完全正确的代码上。换成三个**不同类型**各一条。
    for (const type of ['large_bet', 'chargeback', 'multi_account']) {
      await prisma.riskFlag.create({ data: { tenantId: t.id, userId: risky.id, type, severity: 'HIGH', status: 'OPEN', detail: 'e2e' } });
    }
    const live = await riskBandOf(t, risky.id);
    assert.equal(live, 'high', '实时口径先认出高风险(3×HIGH=60 分,达默认阈值)');
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: risky.id } })).riskBand, 'low', '刷新前物化列仍是旧值 —— 这就是"允许延迟"的具体含义');

    const r1 = await refreshRiskBands(t);
    assert.equal(r1.scanned, 2, '扫到两个用户');
    assert.equal(r1.changed, 1, '只有一个用户档位变了 → 只写 1 行');
    const after = await prisma.user.findUniqueOrThrow({ where: { id: risky.id } });
    assert.equal(after.riskBand, 'high', '刷新后物化列跟上实时口径');
    assert.ok(after.riskBandAt, 'riskBandAt 落了时间');
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: clean.id } })).riskBandAt, null, '未变化的用户不写 → 不产捕获事件');
    ok('刷新:物化列跟上实时口径;**未变化的行不写**(User 在捕获链上,全量 update 会造上报洪水)');

    // ── ③ 重跑幂等:changed 归零 ─────────────────────────────────────────
    const r2 = await refreshRiskBands(t);
    assert.equal(r2.changed, 0, '重跑不重复写');
    ok('刷新幂等:内容未变则零写入');

    // ── ④ 批量读:一次查询拿全部(§3.4b「player 快照单次查询」)──────────
    const map = await materializedRiskBands(t.id, [clean.id, risky.id]);
    assert.equal(map.get(risky.id), 'high');
    assert.equal(map.get(clean.id), 'low');
    assert.equal((await materializedRiskBands(t.id, [])).size, 0, '空列表不查库');
    ok('批量读:一次查询覆盖全部候选人(禁 per-rule 查询的落地形态)');

    // ── ⑤ 租户隔离 ───────────────────────────────────────────────────────
    const other = await prisma.tenant.create({ data: { slug: `rb-o-${Date.now()}`, name: 'Other' } });
    created.push(other.id);
    assert.equal((await materializedRiskBands(other.id, [risky.id])).size, 0, '跨租户读不到别家用户的档');
    ok('租户隔离:materializedRiskBands 必须带 tenantId');

    // ── ⑥ 全租户刷新 + 降级判据 ─────────────────────────────────────────
    // 勘误(2026-08-26):原断言是 `oldestAgeHours >= 0` —— **恒真**(那个数按定义非负),
    // 而且它测的指标本身就不是"掉队"信号(时间戳只在档位变了时才写,详见 riskProfile 勘误)。
    // 换成真能红的两条:真的扫到人了 · 正常一轮不许报降级。
    const all = await refreshRiskBandsAll();
    assert.ok(all.tenants >= 2, '覆盖到多个租户');
    assert.ok(all.scanned > 0, '跑了一轮却一个用户都没扫到 —— 档位从此不再更新,而风控按档位放行');
    assert.equal(DEGRADED_OF['risk-band-refresh']?.(all) ?? null, null, '正常一轮不许报降级(永远黄着的行等于没有信号)');
    // 反向:扫到 0 人必须报降级(该黄的要黄)
    assert.ok(DEGRADED_OF['risk-band-refresh']?.({ ...all, scanned: 0 }), '空扫没有被判成降级 —— 静默失效');
    ok('全租户刷新 + 降级判据双向可用');

    // ── ⑦ **双口径源码级断言**(本步的核心守卫)───────────────────────────
    // 行为测试证明不了"后人把提现改成读物化列"—— 那样改完行为测试照样绿(值恰好相同)。
    // 只有钉住调用点才拦得住。
    const withdrawSrc = await readFile(new URL('../src/app/api/wallet/withdraw/route.ts', import.meta.url), 'utf8');
    assert.match(withdrawSrc, /riskBandOf\(/, '提现门槛必须用**实时** riskBandOf —— 用物化列 = 拿几小时前的档放行提现');
    assert.ok(!/materializedRiskBands/.test(withdrawSrc), '提现路径不得改读物化列(双口径是刻意的,见 riskProfile.ts 注释)');
    ok('**双口径源码级断言**:提现走实时、不得改读物化列(行为测试拦不住这类"统一口径")');

    // ══ ⑧ 按类计分:真实数据下的回归(2026-09-19 批 2 · T23)═══════════════════
    // 纯函数那一层(`test/riskScoreByCase.test.ts`)喂的是构造出来的 `Signals`,
    // 它**证明不了读侧真的不再去查那两张表** —— 去掉的两项要是还在查、还在算,
    // 纯函数照样全绿。这一节造真实的退单单与 90% 充提比,从库里走一遍。
    {
      const dup = await mk('t23-dup');
      // 同一类型 5 行未结(T22 之前留下的存量重复行就长这样):改前 5×8=40 分(中档),现在 8 分(低档)
      for (let i = 0; i < 5; i++) {
        await prisma.riskFlag.create({ data: { tenantId: t.id, userId: dup.id, type: 'large_bet', severity: 'MEDIUM', status: 'OPEN', detail: 'e2e-t23' } });
      }
      const dupOpen = await prisma.riskFlag.count({ where: { tenantId: t.id, userId: dup.id, status: 'OPEN' } });
      assert.equal(dupOpen, 5, '前置:没造出 5 行同类未结标记,这一条在空转');
      const dupProfile = (await getRiskProfile(t, dup.id))!;
      assert.equal(dupProfile.score, 8, `同类 5 行算出 ${dupProfile.score} 分 —— 又按行数计分了`);
      assert.equal(dupProfile.band, 'low');
      assert.equal(dupProfile.stats.openFlags, 5, '抽屉的「待处理告警」仍应是未结**行数**(那一格口径不随计分改)');
      // ⚠️ 标签只说这一组**真验到**的那件事(关卡验收 N1,2026-09-20)。
      // 它验的是「库里的 5 行不会变成 5 份分」—— 而折叠是**读侧** `groupBy(['type','severity'])` 做的:
      // 这 5 行同类型**同严重度**,喂进 `computeScore` 时本来就只有一个元素,
      // 所以「每类只计一次」那条判定在这份夹具下**按类与按条同值**,拆了也不红
      //(N1 实测:把 `computeScore` 改回按条计分,整份脚本逐字节全绿)。
      // 那一条由紧接着的混合严重度夹具钉住,别把两组合并。
      ok('⑧同类同级 5 行:读侧折成一组 → 8 分 / 低档(不按库里的行数计分),抽屉的「待处理告警」仍显示 5 行');

      // ⑧′ **按类只计一次**:同一类型、多行、**严重度不同** —— 这一组才是「按类」与「按条」的分水岭。
      // 期望值是**手算的字面量**,不 import `computeScore` 反推 —— 守卫与被验对象同源的话,
      // 错误会对称抵消、断言恒真(纪律「守卫与被验对象同源」)。默认 highThreshold=60,中档线 = 30:
      //   · 按类(现行口径):该类型只计一次,取最高的 HIGH → 20 分 → 20 < 30 → **低档**
      //   · 按条(旧口径):读侧那三组(高 / 中 / 低)各计一次 → 20 + 8 + 2 = 30 分 → **中档**
      const BY_TYPE_SCORE = 20;
      const BY_FLAG_SCORE = 30;
      assert.notEqual(BY_TYPE_SCORE, BY_FLAG_SCORE,
        '前置:区分度不足 —— 两个口径的期望分相同,这一组分不出「按类」与「按条」,在空转');

      const mix = await mk('t23-mix');
      for (const severity of ['HIGH', 'MEDIUM', 'MEDIUM', 'LOW', 'LOW'] as const) {
        await prisma.riskFlag.create({ data: { tenantId: t.id, userId: mix.id, type: 'large_bet', severity, status: 'OPEN', detail: 'e2e-t23-mix' } });
      }
      const mixRows = await prisma.riskFlag.count({ where: { tenantId: t.id, userId: mix.id, status: 'OPEN' } });
      assert.equal(mixRows, 5, `前置:该玩家未结标记 ${mixRows} 行,没造出 5 行同类未结标记,这一条在空转`);
      const mixSeverities = await prisma.riskFlag.groupBy({
        by: ['severity'], where: { tenantId: t.id, userId: mix.id, type: 'large_bet', status: 'OPEN' },
      });
      assert.ok(mixSeverities.length >= 2,
        `前置:区分度不足 —— 同一类型下只有 ${mixSeverities.length} 种严重度,按类与按条会算出同一个分`);
      const mixProfile = (await getRiskProfile(t, mix.id))!;
      assert.equal(mixProfile.score, BY_TYPE_SCORE,
        `同类型混合严重度算出 ${mixProfile.score} 分,期望按类的 ${BY_TYPE_SCORE} 分 —— 按条计分会是 ${BY_FLAG_SCORE} 分`);
      assert.equal(mixProfile.band, 'low',
        `期望低档;按条计分的 ${BY_FLAG_SCORE} 分会跨过中档线(60 的一半)变成中档`);
      assert.equal(mixProfile.stats.openFlags, 5, '抽屉的「待处理告警」仍应是未结**行数**(那一格口径不随计分改)');
      assert.equal(await riskBandOf(t, mix.id), 'low', '实时口径也必须是低档(两条读口径共用同一个算分函数)');
      ok(`⑧′按类只计一次:同类型 1 高 + 2 中 + 2 低 = ${BY_TYPE_SCORE} 分 / 低档(按条计分会是 ${BY_FLAG_SCORE} 分 / 中档)`);

      // 退单 + 充提比:改前 5 笔退单 ×20 = 100,再加充提比 15 → 夹到 100 = 高风险
      const flow = await mk('t23-flow');
      for (let i = 0; i < 5; i++) {
        await prisma.depositOrder.create({ data: {
          tenantId: t.id, userId: flow.id, method: 'CRYPTO', channel: 'e2e-t23', status: 'REVERSED',
          requestedCurrency: 'USDT', requestedAmount: '100', creditedUsdCents: 0n,
        } });
      }
      await prisma.depositOrder.create({ data: {
        tenantId: t.id, userId: flow.id, method: 'CRYPTO', channel: 'e2e-t23', status: 'CREDITED',
        requestedCurrency: 'USDT', requestedAmount: '500', creditedUsdCents: 50_000n,
      } });
      await prisma.transaction.create({ data: {
        tenantId: t.id, userId: flow.id, type: 'WITHDRAWAL', status: 'COMPLETED', currency: 'USD', amount: 45_000n,
      } });
      // 前置:夹具真的造出了「多笔退单 + 高充提比」这两个区分度,否则下面那条绿得与要验的事无关
      const reversed = await prisma.depositOrder.count({ where: { tenantId: t.id, userId: flow.id, status: 'REVERSED' } });
      assert.equal(reversed, 5, '前置:退单单没造出来');
      const flowProfile = (await getRiskProfile(t, flow.id))!;
      assert.equal(flowProfile.stats.chargebacks, 5, '前置:抽屉读不到这 5 笔退单,说明夹具没落到这个玩家名下');
      assert.equal(Math.round((flowProfile.stats.withdrawnUsd / flowProfile.stats.depositedUsd) * 100), 90,
        '前置:充提比不是 90%,「≥80% 加 15 分」那条原判据根本不会被触发');
      assert.equal(flowProfile.score, 0,
        `5 笔退单 + 90% 充提比算出 ${flowProfile.score} 分 —— 去掉的那两项还在计分(改前这里是 100 分 / 高风险)`);
      assert.equal(flowProfile.band, 'low');
      assert.equal(await riskBandOf(t, flow.id), 'low', '实时口径也必须是低档(两条读口径共用同一个算分函数)');
      ok('⑧「充值退单」「充提比偏高」两项已去掉:5 笔退单 + 90% 充提比 = 0 分(改前 100 分 / 高风险)');

      // 「新号大额充值」保留 —— 去掉两项时一起删掉充值总额的聚合,它会永远不触发
      const fresh = await mk('t23-fresh');
      await prisma.user.update({ where: { id: fresh.id }, data: { createdAt: new Date(Date.now() - 2 * 86_400_000) } });
      await prisma.depositOrder.create({ data: {
        tenantId: t.id, userId: fresh.id, method: 'CRYPTO', channel: 'e2e-t23', status: 'CREDITED',
        requestedCurrency: 'USDT', requestedAmount: '1000', creditedUsdCents: 100_000n,
      } });
      const freshProfile = (await getRiskProfile(t, fresh.id))!;
      assert.equal(freshProfile.score, 10, `新号大额充值应为 10 分,实得 ${freshProfile.score}`);
      assert.ok(freshProfile.factors.some((f) => f.key === 'newLargeDeposit'), '「新号大额充值」因子不见了');
      ok('⑧「新号大额充值」仍在:账户 2 天 + 已充 $1,000 = 10 分');
    }

    // ══ ⑨ 行为用例:60 分钟每分钟一注 $150(PRD §3.2)════════════════════════
    // 这是整个批 2 要根治的那个场景。走**真实入口** `evaluateBetRisk` 逐注调用 ——
    // 只喂纯函数的话,「T22 的案件累加 + T23 的按类计分」接在一起对不对,一个字都证明不了。
    {
      assert.equal(RISK_RULE_DEFAULTS.largeBet.thresholdUsd, 100,
        '前置:大额投注阈值不是 $100,$150 这一注未必落进中档,整节在测一个不存在的世界');
      const whale = await mk('t23-whale');
      const bet = 15_000n; // $150 → 中档(高档要 ≥ 阈值 ×5 = $500)
      for (let i = 0; i < 60; i++) {
        await evaluateBetRisk({ tenant: t, userId: whale.id, currency: 'USD', betAmount: bet });
        // 每 10 注把案件的「最近一次命中」拨回 11 分钟前:模拟真实的一小时,
        // 让 10 分钟写入节流窗**真的过期 6 次**(否则这 60 次全落在同一个窗里,验不到累加那一路)
        if (i % 10 === 9) {
          await prisma.riskFlag.updateMany({
            where: { tenantId: t.id, userId: whale.id, type: 'large_bet', status: 'OPEN' },
            data: { lastHitAt: new Date(Date.now() - 11 * 60_000), createdAt: new Date(Date.now() - 11 * 60_000) },
          });
        }
      }
      const cases = await prisma.riskFlag.findMany({ where: { tenantId: t.id, userId: whale.id, status: 'OPEN' } });
      assert.equal(cases.length, 1, `60 注之后有 ${cases.length} 个未结案件 —— 案件累加没接上,风险分会被刷起来`);
      assert.equal(cases[0].type, 'large_bet');
      assert.equal(cases[0].severity, 'MEDIUM', '$150 应落中档');
      assert.ok(cases[0].lastHitAt, '过窗的命中没有更新「最近一次命中」—— 这 60 注里一次累加都没发生过');

      const profile = (await getRiskProfile(t, whale.id))!;
      assert.equal(profile.score, 8, `正常大户打满一小时得了 ${profile.score} 分(期望 8)`);
      assert.equal(profile.band, 'low', '正常大户又被判成非低档 —— 盘点 #3 那个缺陷回来了');
      const liveBand = await riskBandOf(t, whale.id);
      assert.equal(liveBand, 'low');

      // 提现:高风险档强制人工那道闸(租户开着)必须判「通过」
      const outcome = highRiskOutcome({ enforced: true, band: liveBand });
      assert.equal(outcome.result, 'pass',
        '提现被风险档强制转人工了 —— 这正是「每笔提现都要人工」那个症状');
      // 营销:硬闸读物化列,刷新之后也必须放行
      await refreshRiskBands(t);
      const mat = (await materializedRiskBands(t.id, [whale.id])).get(whale.id) ?? null;
      assert.equal(mat, 'low', '物化档没跟上 —— 营销硬闸会按旧档拦人');
      assert.equal(riskBandBlocks(mat), false, '营销奖励被硬拦了 —— 正常大户拿不到活动的钱');
      ok('⑨60 分钟每分钟一注 $150:**一个案件 · 8 分 · 低风险档**;提现不被强制人工、营销不被硬拦');
    }

    console.log(`\n✅ 物化风控档 E2E 通过(${passed} 组断言)\n`);
  } finally {
    for (const id of created) await cleanup(id);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
