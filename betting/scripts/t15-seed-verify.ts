// T15 **实机验收夹具**(betting_test 专用,跑完由 `--clean` 还原)。
//
// 造出上架页要看的三种形态各至少一行:
//   · 不支持本站币种、**未上架** → 灰显 + 开关点不动
//   · 不支持本站币种、**已上架** → 标黄不动(存量)
//   · 清单里没有这家              → 「币种未同步」(fail-open 那一档)
//   · 支持本站币种                → 照常
//
// 厂牌币种照 staging 实测(去函 §1.2):13 家里含 USD 的只有 JILI 一家。
// **不打对方接口** —— 走与生产同一条解析 + 落库路径(`ehVendorRows` → `saveProviderVendors`)。
//
// 运行:DATABASE_URL=…betting_test npx tsx scripts/t15-seed-verify.ts [--clean]
import { prisma } from '../src/lib/prisma';
import { ELITEHUBZ_PROVIDER } from '../src/lib/providerGames';
import { ehVendorRows } from '../src/integrations/elitehubz/vendors';
import { saveProviderVendors } from '../src/lib/providerVendors';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

/** 照对方 staging 的真实返回(去函 §1.2 那张表)。JILI 是唯一含 USD 的一家。 */
const ALLPROVIDERS = [
  { Code: 'JILI', Name: 'JILI', SupportedCurrencies: 'MYR,USD,THB' },
  { Code: 'PRGM', Name: 'Pragmatic Play', SupportedCurrencies: 'MYR,IDR,THB,VND,BDT,TWD' },
  { Code: 'REDT', Name: 'Red Tiger', SupportedCurrencies: 'MYR' },
  { Code: 'NTNT', Name: 'NetEnt', SupportedCurrencies: 'MYR' },
  { Code: 'HSW', Name: 'Hacksaw', SupportedCurrencies: 'MYR' },
  { Code: 'NLC', Name: 'No Limit City', SupportedCurrencies: 'MYR' },
  { Code: 'EVOG', Name: 'Evolution Gaming', SupportedCurrencies: 'MYR' },
  { Code: 'JDB', Name: 'JDB', SupportedCurrencies: 'MYR' },
  { Code: 'DG', Name: 'Dream Gaming', SupportedCurrencies: 'MYR' },
  { Code: 'SBOBET', Name: 'SBOBet', SupportedCurrencies: 'MYR' },
  { Code: 'IOUT', Name: 'In Out', SupportedCurrencies: 'MYR' },
  // ⚠️ 目录里的 `SPRIBE`(Spribe,betting_test 有 23 款)**故意不放进清单** ——
  //    它就是「清单里没有这家」那一档的现场标本:判不出来 → 放行 + 页面写「币种未同步」。
  //    (生产目录里 961 款的 `PT` 更典型,但 betting_test 里它 0 款,页面上看不见。)
];

async function main() {
  const clean = process.argv.includes('--clean');

  if (clean) {
    const d = await prisma.providerVendor.deleteMany({ where: { provider: ELITEHUBZ_PROVIDER } });
    console.log(`已清 ${d.count} 行 ProviderVendor`);
    await prisma.$disconnect();
    return;
  }

  const rows = ehVendorRows(ALLPROVIDERS);
  const saved = await saveProviderVendors(ELITEHUBZ_PROVIDER, rows, 'USD');
  console.log(`厂牌清单:落库 ${saved.upserted} 家,其中 ${saved.unsupported} 家不支持 USD`);

  // 各档在目录里各有多少款,供验收时对照页面上的数
  for (const v of ['JILI', 'PRGM', 'SPRIBE']) {
    const n = await prisma.providerGame.count({ where: { provider: ELITEHUBZ_PROVIDER, vendorCode: v } });
    const known = rows.some((r) => r.vendorCode === v);
    console.log(`  ${v}: 目录 ${n} 款 · 清单里${known ? '有' : '没有(→ 币种未同步那一档)'}`);
  }
  await prisma.$disconnect();
}

main().catch((e) => { console.error(e); process.exit(1); });
