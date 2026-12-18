// EliteHubz **厂牌币种闸** E2E(betting_test 专用,自带 mock 对手盘)。
//
// 覆盖 T15(PRD `2026-09-05-elitehubz-production-readiness.md` §3.8 C1)的完成判据:
//  ① mock `allproviders` 只给 JILI 含 USD → **上架 PRGM 被拒且透出原因**
//  ② 同一份数据下 → **上架 JILI 成功**(两条分开:合成一条的话,把闸写成「一律拒」也全绿)
//  ③ **从来没拉到过清单** → 放行(fail-open),且那一档说得出「尚未同步」
//  ④ **存量已上架但不支持的** → 标黄不动:`TenantGame` 行数、`allowed`、`published` 一个字节没变
//
// ── 为什么走服务层而不是 HTTP ────────────────────────────────────────────────
// 接口那一层拦的是**同一个** `gameCurrencyState`(`test/providerVendorCurrency.test.ts`
// 的「接线 ①②」钉住了它真的构成 if 条件、命中后真的回 403 + 原因)。这里要证的是
// **判定本身在真库上给出正确的档位**,所以直接跑那个函数 —— 它就是路由调的那一个。
//
// **不打对方真实接口**:`allproviders` 的响应由本文件的常量假造,经与生产同一条
// 解析 + 落库路径(`ehVendorRows` → `saveProviderVendors`)进库。
//
// 夹具纪律:`ProviderIntegration` 与 `ProviderVendor` 都是**平台级、没有租户维度**的行
//(`fixtureTenant` 那套「自建租户、跑完删掉」在结构上躲不开它们),所以两者都是
// **进门拍快照、出门原样放回**,收尾挂在 `finally` 上而不是挂在「跑绿」上 ——
// 挂在绿上的话,一次失败就把改过的行永久留给下一条脚本,而它红在别的地方。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-elitehubz-currency-gate.ts
import assert from 'node:assert/strict';
import { prisma } from '../src/lib/prisma';
import { ELITEHUBZ_PROVIDER, ehCode } from '../src/lib/providerGames';
import { ehVendorRows } from '../src/integrations/elitehubz/vendors';
import { saveProviderVendors, currencyGates, gameCurrencyState } from '../src/lib/providerVendors';
import { blocksPublish, vendorCurrencyUnknownHint } from '../src/lib/providerVendorSpec';
import { snapshotIntegrationRow, restoreIntegrationRow, configureIntegration } from './providerIntegrationFixture';
import { fixtureTenant } from './e2eFixture';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let n = 0; const ok = (m: string) => { console.log('  ✓', m); n++; };

// 两个厂牌各造一款游戏。**用自己的码,不蹭目录里真实的 JILI / PRGM** ——
// 蹭的话这条脚本的结论会取决于上一次目录同步拉到了什么(共享夹具那条纪律:
// 断言「恰好如此」的用例,对象必须由本用例自己圈定)。
const V_OK = 'E2ECGOK';   // 支持 USD 的那家
const V_NO = 'E2ECGNO';   // 不支持 USD 的那家
const EXT_OK = `${V_OK}_slot1`;
const EXT_NO = `${V_NO}_slot1`;
const GAME_OK = ehCode(EXT_OK);
const GAME_NO = ehCode(EXT_NO);

/**
 * mock 对方 `/allproviders` 的响应。**照 staging 实测的形状**(去函 §1.2):
 * 绝大多数厂牌只有 MYR,含 USD 的是少数。
 */
const ALLPROVIDERS = [
  { Code: V_OK, Name: '支持USD的厂牌', SupportedCurrencies: 'MYR,USD,THB' },
  { Code: V_NO, Name: '只支持MYR的厂牌', SupportedCurrencies: 'MYR' },
];

async function seedGame(ext: string, vendorCode: string, vendorName: string) {
  await prisma.providerGame.upsert({
    where: { provider_externalCode: { provider: ELITEHUBZ_PROVIDER, externalCode: ext } },
    update: { vendorCode, vendorName, enabled: true, upstreamEnabled: true, missingSince: null, delistedAt: null },
    create: {
      provider: ELITEHUBZ_PROVIDER, externalCode: ext, code: ehCode(ext),
      name: `E2E 币种闸 ${vendorCode}`, category: 'slots',
      vendorCode, vendorName, enabled: true, upstreamEnabled: true,
    },
  });
}

async function main() {

  const before = await snapshotIntegrationRow(ELITEHUBZ_PROVIDER);
  // 本脚本会清空 elitehubz 的厂牌行(为了造「从来没拉到过」那一档),所以先整份拍下来。
  const vendorsBefore = await prisma.providerVendor.findMany({ where: { provider: ELITEHUBZ_PROVIDER } });
  try {
    const cfg = await configureIntegration(ELITEHUBZ_PROVIDER, {
      values: { apiUrl: 'http://127.0.0.1:1/never-called', siteCode: 'e2ecg', apiKey: 'k-e2e', currency: 'USD' },
      enabled: true,
    }, 'e2e-elitehubz-currency-gate');
    assert.equal(cfg.configured, true, `前置:凭据没写成功(missing=${cfg.missing.join(',')})`);

    await seedGame(EXT_OK, V_OK, '支持USD的厂牌');
    await seedGame(EXT_NO, V_NO, '只支持MYR的厂牌');

    // ── ③ 先验「从来没拉到过」那一档 ────────────────────────────────────────
    // 顺序有意:它必须在落库**之前**跑,否则库里已经有行,这一档根本构造不出来。
    await prisma.providerVendor.deleteMany({ where: { provider: ELITEHUBZ_PROVIDER } });
    {
      const gates = await currencyGates();
      assert.equal(gates[ELITEHUBZ_PROVIDER]?.fetched, false, '前置:这一档要求 elitehubz 一行厂牌都没有');
      const s = await gameCurrencyState(GAME_NO);
      assert.equal(s.state, 'unknown', '从来没拉到过清单 → 判不出来,不是「不支持」');
      assert.equal(blocksPublish(s.state), false, 'fail-open:这一档必须放行,否则对方接口抖一次上架页就瘫了');
      ok('③a 从来没拉到过厂牌清单 → 放行(fail-open),不是整家灰掉');

      // fail-open 的第二条代价:页面必须写明。这里断言那句话真的说得出三件事。
      const hint = vendorCurrencyUnknownHint(s.currency);
      assert.ok(hint.includes('尚未同步'), '要说清是「没拉到」而不是「不支持」');
      assert.ok(hint.includes('USD'), '要写出本站币种');
      assert.ok(hint.includes('放行'), '要坦白这一档是放行的');
      ok('③b 这一档有话说 —— 尚未同步 · 本站币种 · 坦白放行(静默当成正常 = 这道闸不存在)');
    }

    // ── 落库:走与生产同一条解析路径 ────────────────────────────────────────
    const rows = ehVendorRows(ALLPROVIDERS);
    assert.equal(rows.length, 2, '前置:mock 响应要解析出两家');
    const saved = await saveProviderVendors(ELITEHUBZ_PROVIDER, rows, 'USD');
    assert.equal(saved.upserted, 2);
    assert.equal(saved.unsupported, 1, '两家里恰好一家不含 USD —— 这个数是「键有没有取错」的哨兵');
    ok(`落库:${saved.upserted} 家,其中 ${saved.unsupported} 家不支持 USD`);

    // ── ① 不支持的那家被拒,且说得出原因 ────────────────────────────────────
    {
      const s = await gameCurrencyState(GAME_NO);
      assert.equal(s.state, 'unsupported');
      assert.equal(blocksPublish(s.state), true, '不支持本站币种的厂牌必须挡住新上架');
      // 「透出原因」不是有个 boolean 就算数 —— 拒绝时说得出**哪一家、哪个币种**
      assert.equal(s.vendorLabel, '只支持MYR的厂牌', '拒绝原因的主语要是厂牌名,不是游戏码');
      assert.equal(s.currency, 'USD', '拒绝原因里要说得出本站币种');
      ok('① 上架不支持 USD 的厂牌 → 被拒,且说得出「哪一家 · 哪个币种」');
    }

    // ── ② 支持的那家放行 ──────────────────────────────────────────────────
    // **与 ① 分开断言**:合成一条「闸有反应」的话,把判定写成「一律拒」照样全绿,
    // 而那时运营一款都上不了架。
    {
      const s = await gameCurrencyState(GAME_OK);
      assert.equal(s.state, 'ok', '含本站币种的厂牌必须照常上架');
      assert.equal(blocksPublish(s.state), false);
      ok('② 同一份清单下,含 USD 的厂牌照常放行(闸不是「一律拒」)');
    }

    // ── ④ 存量已上架但不支持的:标黄不动,数据一个字节没变 ────────────────────
    {
      const t = await fixtureTenant();
      await prisma.tenantGame.upsert({
        where: { tenantId_gameCode: { tenantId: t.id, gameCode: GAME_NO } },
        update: { allowed: true, published: true },
        create: { tenantId: t.id, gameCode: GAME_NO, allowed: true, published: true },
      });
      const rowBefore = await prisma.tenantGame.findUniqueOrThrow({
        where: { tenantId_gameCode: { tenantId: t.id, gameCode: GAME_NO } },
      });
      const countBefore = await prisma.tenantGame.count({ where: { tenantId: t.id } });

      // 再跑一遍同步的落库段(以及判定)—— 这正是「同步会不会顺手把它下架」的那一刻。
      await saveProviderVendors(ELITEHUBZ_PROVIDER, ehVendorRows(ALLPROVIDERS), 'USD');
      const s = await gameCurrencyState(GAME_NO);
      assert.equal(s.state, 'unsupported', '存量这一款仍然判为不支持(判定不因为已上架而改变)');

      const rowAfter = await prisma.tenantGame.findUniqueOrThrow({
        where: { tenantId_gameCode: { tenantId: t.id, gameCode: GAME_NO } },
      });
      const countAfter = await prisma.tenantGame.count({ where: { tenantId: t.id } });
      // 断言「数据真的没动」,不是断言「我没写下架代码」——
      // 后者靠读代码,前者靠库里的字节。
      assert.equal(countAfter, countBefore, '同步不许增删 TenantGame 行');
      assert.equal(rowAfter.published, true, '存量上架状态不许被同步改掉(下架是产品动作,得有人按)');
      assert.equal(rowAfter.allowed, true, '平台授权不许被币种闸改掉');
      assert.equal(rowAfter.updatedAt.getTime(), rowBefore.updatedAt.getTime(), '这一行连写都没被写过');
      ok('④ 存量已上架但不支持的:判为不支持(页面标黄),而 TenantGame 行数 / allowed / published / updatedAt 全部未变');
    }

    console.log(`\n✅ EliteHubz 币种闸 E2E 通过(${n} 项)`);
  } finally {
    // 收尾挂在「跑完」上,不是挂在「跑绿」上。
    await prisma.tenantGame.deleteMany({ where: { gameCode: { in: [GAME_OK, GAME_NO] } } });
    await prisma.providerGame.deleteMany({ where: { code: { in: [GAME_OK, GAME_NO] } } });
    await prisma.providerVendor.deleteMany({ where: { provider: ELITEHUBZ_PROVIDER } });
    for (const v of vendorsBefore) {
      await prisma.providerVendor.create({
        data: {
          id: v.id, provider: v.provider, vendorCode: v.vendorCode, vendorName: v.vendorName,
          supportedCurrencies: v.supportedCurrencies ?? [], seenAt: v.seenAt,
          createdAt: v.createdAt, updatedAt: v.updatedAt,
        },
      });
    }
    await restoreIntegrationRow(ELITEHUBZ_PROVIDER, before);
    await prisma.$disconnect();
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
