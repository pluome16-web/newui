// 退役「PP 电子」直连供应商 —— 数据面清理(task-18,接在 task-17 代码面之后)。
//
// 用法(**默认 dry-run,不写库**):
//   DATABASE_URL='…/betting_test?schema=public' npx tsx scripts/pp-retire-cleanup.ts
//   DATABASE_URL='…/betting_test?schema=public' npx tsx scripts/pp-retire-cleanup.ts --apply
//   # 生产库 betting 上执行:必须再显式加 --confirm-prod(见下方「为什么有这个开关」)
//
// ── 🔴 本脚本的红线:一分钱都不许动 ───────────────────────────────────────
// 那 20 笔 `ProviderTransaction`(BET 10 计 41500 · WIN 10 计 33728)与它们挂着的
// 12 条 `JournalEntry` / 24 条 `Posting` 是**真实发生过的资金事实**(即便产生它们的
// 是一个我方自己写的模拟器)。账本是双分录、余额与报表都由分录求和推导 ——
// 删任何一条都会让历史余额算错,**而且账目仍然"平"**,事后查不出来。
// `.claude/rules/money-and-ledger.md`:冲正都只能写反向分录、不许改状态位,更不许删。
//
// 所以整个删除跑在**一个事务**里,事务内在删之前与删之后各数一次这三张表的**全表行数**,
// 只要有一个数变了就 `throw` → 整体回滚。这条断言是本脚本存在的主要理由,
// 不是装饰:它挡的是「以后有人往这里加一句 deleteMany 而没意识到那是账本」。
//
// ── 为什么有 --confirm-prod 这个开关 ────────────────────────────────────
// 派单要求「在 betting 上直接拒绝执行」,但同一份派单又要求交付一段 PO 可以直接在
// 生产上跑的命令 —— 硬拒绝的话那段命令不存在。折中:**默认只认 betting_test**,
// 任何别的库都拒绝;要在生产上跑必须同时写出 `--apply --confirm-prod`,
// 两个词都得手打,不可能手滑跑到。
//
// ── 不碰的东西(写在这里,免得下一个人"顺手补全") ───────────────────────
//   · `ProviderTransaction` / `JournalEntry` / `Posting` / `Account` —— 资金事实,见上
//   · `ProviderBetOrder` —— 那是 cryptogame 的注单表,PP 从来没往里写过(实测 0 行)
//   · `PRGM` / `elitehubz` 下的 **Pragmatic Play 真厂牌**(库里两千多款)—— 那是另一家,
//     经聚合商进来的,活得好好的。本脚本只按 `provider = 'pragmatic'` 这个**直连键**收敛
//   · `ehDemo.adminOn` —— EliteHubz 的试玩通道开关,与 `ppDemo.adminOn` 只差两个字母且
//     **就在隔壁**。所以 SystemState 那条用的是精确键名,不是 `LIKE '%demo%'`

import { prisma } from '../src/lib/prisma';

/** 我方直连的那家在库里的 provider 键。EliteHubz 下的真 Pragmatic 是 `elitehubz`/`PRGM`,不是这个。 */
const RETIRED_PROVIDER_KEY = 'pragmatic';

/** 演示厅总闸在 SystemState 里的键。定义它的那个纯层模块已随 task-17 删除(退役机制,别再引用)。
 *  **精确匹配,不许用前缀/模糊** —— 隔壁 `ehDemo.adminOn` 是活的。 */
const RETIRED_DEMO_SWITCH_KEY = 'ppDemo.adminOn';

export interface CleanupReport {
  /** 目录行(ProviderGame) */ games: number;
  /** 上架行(TenantGame),含未上架的 —— 目录行没了它们只是悬空引用 */ shelved: number;
  /** 启动令牌(ProviderGameToken),1 小时过期的临时物 */ tokens: number;
  /** 演示厅总闸(SystemState) */ switches: number;
  /** 接入面凭据行(ProviderIntegration),含已退役那家的密钥密文 */ integrations: number;
  /** 事务内数到的资金三表行数(删前 / 删后必须相等) */
  funds: { before: FundsCount; after: FundsCount };
  /** 删完之后,还有多少笔流水的 gameCode 指向一个不存在的游戏 */ orphanGameCodes: number;
}

interface FundsCount { providerTx: number; journalEntries: number; postings: number }

type Tx = Parameters<Parameters<typeof prisma.$transaction>[0]>[0];

/** 资金三表的**全表**行数。故意不按 provider 过滤 —— 要挡的是「误删了别人家的分录」,
 *  按 PP 过滤的话删掉 cryptogame 的分录照样全绿。 */
async function countFunds(tx: Tx): Promise<FundsCount> {
  const [providerTx, journalEntries, postings] = await Promise.all([
    tx.providerTransaction.count(),
    tx.journalEntry.count(),
    tx.posting.count(),
  ]);
  return { providerTx, journalEntries, postings };
}

function sameFunds(a: FundsCount, b: FundsCount): boolean {
  return a.providerTx === b.providerTx && a.journalEntries === b.journalEntries && a.postings === b.postings;
}

function fmt(c: FundsCount): string {
  return `ProviderTransaction=${c.providerTx} · JournalEntry=${c.journalEntries} · Posting=${c.postings}`;
}

/**
 * 清理一次。`apply=false` 时只数、不删(dry-run)。
 *
 * 幂等:全部是按 provider / 键名收敛的 `deleteMany`,跑第二遍匹配 0 行、影响 0 行。
 */
export async function ppRetireCleanup(apply: boolean): Promise<CleanupReport> {
  return prisma.$transaction(async (tx) => {
    // ① 先把目录码取出来 —— 删了 ProviderGame 之后就再也认不出哪些上架行是 PP 的了。
    const games = await tx.providerGame.findMany({
      where: { provider: RETIRED_PROVIDER_KEY },
      select: { code: true, name: true },
      orderBy: { code: 'asc' },
    });
    const codes = games.map((g) => g.code);

    const before = await countFunds(tx);

    const shelvedRows = codes.length
      ? await tx.tenantGame.findMany({ where: { gameCode: { in: codes } }, select: { tenantId: true, gameCode: true, published: true } })
      : [];
    const tokenCount = await tx.providerGameToken.count({ where: { provider: RETIRED_PROVIDER_KEY } });
    const switchCount = await tx.systemState.count({ where: { key: RETIRED_DEMO_SWITCH_KEY } });
    const integrationCount = await tx.providerIntegration.count({ where: { provider: RETIRED_PROVIDER_KEY } });

    const report: CleanupReport = {
      games: games.length,
      shelved: shelvedRows.length,
      tokens: tokenCount,
      switches: switchCount,
      integrations: integrationCount,
      funds: { before, after: before },
      orphanGameCodes: 0,
    };

    if (!apply) {
      console.log('\n── dry-run 清单(未写库)──────────────────────────────');
      console.log(`目录行 ProviderGame(provider='${RETIRED_PROVIDER_KEY}'):${games.length}`);
      for (const g of games) console.log(`    · ${g.code}  ${g.name}`);
      console.log(`上架行 TenantGame(指向以上目录码):${shelvedRows.length}`);
      const pub = shelvedRows.filter((r) => r.published);
      console.log(`    其中已上架(玩家看得见)${pub.length} 行:${pub.map((r) => `${r.tenantId}/${r.gameCode}`).join(', ') || '(无)'}`);
      console.log(`启动令牌 ProviderGameToken:${tokenCount}`);
      console.log(`演示厅总闸 SystemState['${RETIRED_DEMO_SWITCH_KEY}']:${switchCount}`);
      console.log(`接入面凭据 ProviderIntegration(含密钥密文):${integrationCount}`);
      console.log(`\n🔴 一行都不动:${fmt(before)}`);
      const orphans = await tx.providerTransaction.count({ where: { provider: RETIRED_PROVIDER_KEY, gameCode: { not: null } } });
      console.log(`删完之后会有 ${orphans} 笔流水的 gameCode 指向不存在的游戏(后台「游戏注单」页须容忍,显示原始码)`);
      report.orphanGameCodes = orphans;
      return report;
    }

    // ② 顺序承重:令牌与上架行都按目录码/供应商键找,必须在删目录行之前删完。
    const delTokens = await tx.providerGameToken.deleteMany({ where: { provider: RETIRED_PROVIDER_KEY } });
    const delShelved = codes.length
      ? await tx.tenantGame.deleteMany({ where: { gameCode: { in: codes } } })
      : { count: 0 };
    const delGames = await tx.providerGame.deleteMany({ where: { provider: RETIRED_PROVIDER_KEY } });
    const delSwitch = await tx.systemState.deleteMany({ where: { key: RETIRED_DEMO_SWITCH_KEY } });
    const delIntegration = await tx.providerIntegration.deleteMany({ where: { provider: RETIRED_PROVIDER_KEY } });

    // ③ 🔴 硬断言:资金三表一行都不许变,变了整体回滚。
    const after = await countFunds(tx);
    if (!sameFunds(before, after)) {
      throw new Error(
        `资金数据被改动,已整体回滚 —— 这条断言存在的唯一目的就是拦住这一刻。\n` +
        `  删前:${fmt(before)}\n  删后:${fmt(after)}\n` +
        `账本是双分录、余额由分录求和推导:删掉任何一条,账目仍然"平",但历史余额永久算错。`,
      );
    }

    report.games = delGames.count;
    report.shelved = delShelved.count;
    report.tokens = delTokens.count;
    report.switches = delSwitch.count;
    report.integrations = delIntegration.count;
    report.funds = { before, after };
    report.orphanGameCodes = await tx.providerTransaction.count({
      where: { provider: RETIRED_PROVIDER_KEY, gameCode: { not: null } },
    });
    return report;
  });
}

function assertDatabase(apply: boolean, confirmProd: boolean): void {
  const url = process.env.DATABASE_URL ?? '';
  if (/betting_test/.test(url)) return;
  if (!apply) return; // dry-run 只读,任何库上都允许(PO 要先在生产上看清单)
  if (confirmProd) {
    console.log('⚠️  非 betting_test 库 + --confirm-prod:按你的显式确认执行。');
    return;
  }
  throw new Error(
    '拒绝执行:DATABASE_URL 不指向 betting_test。\n' +
    '  · 只想看清单:去掉 --apply(dry-run 是只读的,生产上也能跑)\n' +
    '  · 真要在生产库 betting 上删:必须显式写 --apply --confirm-prod',
  );
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const apply = argv.includes('--apply');
  const confirmProd = argv.includes('--confirm-prod');
  assertDatabase(apply, confirmProd);

  const r = await ppRetireCleanup(apply);

  if (apply) {
    console.log('\n── 已执行 ────────────────────────────────────────────');
    console.log(`目录行 ProviderGame        删除 ${r.games}`);
    console.log(`上架行 TenantGame          删除 ${r.shelved}`);
    console.log(`启动令牌 ProviderGameToken 删除 ${r.tokens}`);
    console.log(`演示厅总闸 SystemState     删除 ${r.switches}`);
    console.log(`接入面凭据 ProviderIntegration 删除 ${r.integrations}`);
    console.log(`\n🔴 资金三表(删前 == 删后,否则已回滚):`);
    console.log(`   删前 ${fmt(r.funds.before)}`);
    console.log(`   删后 ${fmt(r.funds.after)}`);
    console.log(`\n遗留 ${r.orphanGameCodes} 笔流水的 gameCode 指向已删游戏 —— 这是有意的,后台按原始码显示。`);
    console.log('可反复跑:第二遍全部为 0。\n');
  } else {
    console.log('\n加 --apply 才会真正写入。\n');
  }
}

// 直接运行时才跑 CLI;被测试 import 时不执行。
if (process.argv[1]?.endsWith('pp-retire-cleanup.ts')) {
  main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
}
