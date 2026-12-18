// 打码贡献按场馆(战役 T09,PRD `2026-09-07-rebate-venue-split` §3.4)——**在真库上跑一遍**。
//
// ── 为什么单测不够 ────────────────────────────────────────────────────────────
// 纯层的断言证的是「给定这份价目该算出几成」;这里证的是**整条链**:
//   租户当前配置 → 下注时按场馆解析 → 真的落进 BonusGrant 的进度与 WagerEntry。
// 中间任何一环接错(配置没传下去 / venueKey 没传下去 / 三档取数合并掉一档),
// 每一处的代码单看都对,而表现只是「打码进度不太对」——不报错、不缺数据。
//
// ⚠️ **2026-09-09(战役「打码实时读配置」T01)起,比例读的是租户当前配置,不是发放时
// 冻结在那笔奖金上的快照**(PRD `2026-09-09-wagering-live-config` §3.1)。快照只剩
// 「是不是 `null`」一个用途,见 ④ 那一组。
//
// ── 🔴 第一条是本战役最坏的失败形态 ──────────────────────────────────────────
// 场馆**没定过价**时打码必须是 **100%**(照常推进),与返水的默认方向相反。
// 写成 0 的话每一笔新发的奖金都永远打不完码、玩家的钱锁死在奖金里,
// 而后台每一页都正常、账目全对、零报错。T09 交付当天 `wager.byVenue` 就是空的。
//
// **自建租户、跑完删干净**(不碰共享夹具:夹具里留数据会让别的脚本的「恰好 N 人」变红,
// 而红在别人身上、指向别的子系统 —— 2026-08-12 实撞)。
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { updateTenantConfig } from '../src/lib/tenant';
import { recordWagering } from '../src/lib/bonus';
import { wagerScopeSnapshot, liveWagerConfig } from '../src/lib/gamePlane';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const SLUG = 'e2e-wager-venue';
let fails = 0;
const ok = (c: boolean, m: string) => { console.log(`  ${c ? '✓' : '✗'} ${m}`); if (!c) fails++; };

async function cleanup() {
  const t = await prisma.tenant.findUnique({ where: { slug: SLUG } });
  if (!t) return;
  await prisma.wagerEntry.deleteMany({ where: { tenantId: t.id } });
  await prisma.bonusGrant.deleteMany({ where: { tenantId: t.id } });
  await prisma.posting.deleteMany({ where: { account: { tenantId: t.id } } });
  await prisma.journalEntry.deleteMany({ where: { tenantId: t.id } });
  await prisma.account.deleteMany({ where: { tenantId: t.id } });
  await prisma.user.deleteMany({ where: { tenantId: t.id } });
  await prisma.tenant.delete({ where: { id: t.id } });
}

async function main() {
  await cleanup();   // 开头清:保证跑得起来
  const t = await prisma.tenant.create({
    data: {
      slug: SLUG, name: 'T09 打码按场馆', status: 'ACTIVE', defaultCurrency: 'USD',
      // `live` 定 50%,`egame` **故意不定价**(那正是 T09 交付当天的真实状态);
      // `gold` 进打码排除名单;`baccarat` 的有效投注系数 50%(与返水共读同一个底数)。
      //
      // 🔴 **`turnoverCoef` 这里是旧的「逐游戏平表」,故意的,别改成 `{ byVenue, byGame }`。**
      // 2026-09-09 起系数存两层(场馆行价 + 逐游戏例外),而**存量租户库里全是这张平表**,
      // 靠 `turnoverCoef.normalizeCoefMap` 读成「全是逐游戏例外」——那条兼容读一旦丢掉,
      // 存量租户配过的系数**全部静默回落 100%**,而后台每一页看着都正常。
      // 这份夹具是那条兼容读**唯一的 E2E 载体**:下面 ③ 的两条断言走的就是它
      //(配置平表 → `wagerScopeV2Of` 冻结 → 解析),改成新形状等于把这条路一起删掉。
      // 新形状那条路由下面 ⑥ 覆盖(直接喂嵌套快照),两条并存,不是二选一。
      config: { wager: { byVenue: { live: 5000 }, excluded: ['gold'] }, turnoverCoef: { baccarat: 5000 } },
    },
  });
  const u = await prisma.user.create({
    data: { tenantId: t.id, username: 'e2e-wv', email: 'e2e-wv@e2e.local', passwordHash: 'x' },
  });
  const scope = wagerScopeSnapshot(t);
  console.log('\n① 发放时冻结的快照');
  ok(scope.v === 2, `落的是 v2 —— ${JSON.stringify(scope)}`);

  /** 造一笔奖金、下一注、读回进度。**读完立刻把这笔关掉**:`recordWagering` 是
   *  FIFO(先旧后新),留着的话下一步那笔注全被它吃掉,后面每条都读到 0 ——
   *  而那看起来像「产品坏了」(写这份脚本时当场翻过一次车)。
   *
   *  ⚠️ **2026-09-09(战役「打码实时读配置」T01)起,比例来自 `cfg`,不来自 `scopeUsed`。**
   *  `scopeUsed` 是**存进那笔奖金**的冻结快照,现在只剩一个用途:**是不是 `null`**
   *  (`null` = 活动里选了「全部游戏」→ 恒 100%,一个字都不读配置)。
   *  `cfg` 默认等于 `scopeUsed`,所以下面 ②③⑥⑦ 那些「按这份价目该算几成」的断言逐条不变;
   *  ④ 专门喂**两者不同**的组合,验的正是「读的是配置、不是快照」。 */
  //  ⚠️ `cfg` **装在一个盒子里传**(`{ v: … }`),不用默认参数值,也不用哨兵值:
  //  JS 的默认参数对「显式传 `undefined`」照样生效 —— 而 `undefined` 正是「配置取不到」
  //  那一档要验的值。写成 `cfg: unknown = 任何默认` 的话 ④ 第三条会静默地按 `scopeUsed` 算,
  //  **断言红在一条完全正确的产品代码上**(写这份改动时连撞两次)。
  //  盒子在不在是 `cfg ? … : …` 判得出来的,`undefined` 于是能被传进去。
  const step = async (
    venueKey: string | null | undefined, gameCode: string, bet: bigint,
    scopeUsed: unknown = scope, cfg?: { v: unknown },
  ) => {
    const config = cfg ? cfg.v : scopeUsed;
    const g = await prisma.bonusGrant.create({
      data: {
        tenantId: t.id, userId: u.id, currency: 'USD', amountCents: 10_000n,
        wageringRequiredCents: 1_000_000n, wageringProgressCents: 0n,
        status: 'ACTIVE', sourceType: 'manual',
        expiresAt: new Date(Date.now() + 86_400_000),
        // `null` 要**整个字段不写**:Prisma 的 Json 列不收裸 `null`(要 `DbNull`),
        // 而不写就是库里的 null —— 正是「活动选了全部游戏」那一档。
        ...(scopeUsed === null ? {} : { wageringGameScope: scopeUsed as never }),
      },
    });
    await prisma.$transaction(async (tx) => {
      await recordWagering(tx, {
        tenantId: t.id, userId: u.id, amountCents: bet,
        refKey: `wv:${crypto.randomUUID()}`, gameCode, venueKey,
        wagerConfig: config as never,
      });
    });
    const p = (await prisma.bonusGrant.findUniqueOrThrow({ where: { id: g.id } })).wageringProgressCents;
    await prisma.bonusGrant.update({ where: { id: g.id }, data: { status: 'CANCELLED' } });
    return p;
  };

  console.log('\n② 场馆维度(🔴 默认方向)');
  ok(await step('egame', 'slot1', 1000n) === 1000n,
    '🔴 场馆没定过价 → 100%,打码照常推进(写成 0 = 每笔新奖金永远打不完码)');
  ok(await step(null, 'slot1', 1000n) === 0n, '归不到任何场馆 → 0%(PRD D-11 c,fail-closed)');
  ok(await step(undefined, 'slot1', 1000n) === 1000n,
    '场馆没解析出来(查库失败)→ 这一维让开按 100%,不与「未归属」混为一谈');
  ok(await step('live', 'slot2', 1000n) === 500n, '定过价的场馆 → 按那个数(50%)推进');

  console.log('\n③ 排除名单与系数');
  ok(await step('live', 'gold', 1000n) === 0n, '打码排除名单里的游戏 → 打码一分不推(返水不受影响,那是另一份名单)');
  ok(await step('live', 'baccarat', 1000n) === 250n, '系数 50% × 场馆 50% = 25% —— 两者相乘,不是取其一');
  ok(await step('egame', 'baccarat', 1000n) === 500n, '系数 50% × 未定价场馆 100% = 50%');

  // ── ④ 三档取数(战役「打码实时读配置」,PRD `2026-09-09-wagering-live-config` §3.3b/§3.3d)──
  //
  // ⚠️ **这一组换掉了原来的「存量兼容」三条**。原来验的是「无 `v` 的快照走五层旧解析器」,
  // 而 PO 2026-09-09 拍板「不管老格式」,那个解析器已随 T01 删除(§10 第 9 条)。
  // 现在这一组验的是**取数从哪儿来**,三档在返回值上一模一样,只有喂不同的组合才分得开。
  console.log('\n④ 三档取数:null 恒 100% · 其余读当前配置 · 配置取不到按 100%');
  ok(await step('live', 'gold', 1000n, null, { v: scope }) === 1000n,
    '🔴 快照 `null`(活动选了「全部游戏」)→ 恒 100%,连打码排除名单都不看'
    + ' —— 一刀切读配置的话这一条会是 0,而那是玩家接受奖金时看到的条件');
  ok(await step('egame', 'slot1', 1000n, { v: 2, venues: { egame: 0 } }, { v: { v: 2, venues: { egame: 5000 } } }) === 500n,
    '🔴 **本战役的核心**:非 null 快照按**当前配置**算(50%),不按发放时冻结的那份(0%)算');
  ok(await step('live', 'slot1', 1000n, scope, { v: undefined }) === 1000n,
    '配置取不到(调用方传 undefined)→ 按 100%:那是一次临时故障,不是一个配置状态'
    + '(按 0 算的话抖一下就让那段时间的打码永久不推进)');

  console.log('\n⑤ 流水留痕(冲正按它原样退回)');
  const entries = await prisma.wagerEntry.findMany({ where: { tenantId: t.id }, select: { contribBps: true, progressCents: true } });
  const bps = entries.map((e) => e.contribBps).sort((a, b) => a - b);
  ok(bps.join(',') === '2500,5000,5000,5000,10000,10000,10000,10000', `每笔都记下了当时的贡献比例 — ${bps.join(',')}`);
  ok(entries.every((e) => e.progressCents > 0n), '0% 的那两笔不建流水行(没推进就没有可反转的东西)');
  // ⚠️ 这串数随 ④ 改过一次(2026-09-09 T01):原来是 `…,5000,5000,10000,10000`(7 行),
  // ④ 的两条存量兼容用例换成三档取数之后变成 8 行。**改它的时候是先算再改,不是让它去迁就**。

  // ── ⑥ 系数按**场馆行**定价(2026-09-09 战役,PRD `2026-09-08-turnover-coef-by-venue`)──
  //
  // ⚠️ **放在 ⑤ 之后是有意的**:⑤ 断言的是「库里那几行流水的贡献比例**恰好**是这一串」,
  // 把新用例插在它前面会让那串数跟着变,而改一条承重断言去迁就新用例是最容易改错的动作。
  //
  // 这一组是**本战役的核心目的**:聚合商每批带进来几百款新游戏,它们落进一个**已定价的行**
  // 就该自动继承那个价 —— 而在改造之前,系数只能逐款配,新游戏一律拿默认 100%,
  // 同场馆的老游戏却是 50%,**同一批游戏算法不一致而没有任何东西会响**。
  //
  // 直接喂嵌套快照(不经租户配置):租户配置那一半故意留着旧平表当兼容读的载体(见上面 🔴)。
  // 行价定在 `egame` 那一行(20%),`live` 那一行**不定价** —— 定两个价的话「行价只作用于
  // 自己那一行」就验不出来了。
  const nested = {
    v: 2 as const,
    venues: { live: 5000 },                                   // 打码贡献:live 50%、egame 未定价 = 100%
    excluded: ['gold'],
    coef: { byVenue: { egame: 2000 }, byGame: { slot2: 2500 } },
  };
  console.log('\n⑥ 系数按场馆行定价(新形状快照)');
  ok(await step('egame', 'brandnew', 1000n, nested) === 200n,
    '🔴 **零配置的新游戏落进已定价的行 → 自动继承行价**(20% × 未定价场馆 100% = 20%)—— 这是本战役的核心目的');
  ok(await step('egame', 'slot2', 1000n, nested) === 250n,
    '逐游戏例外(25%)压过它所在行的行价(20%)——「例外」的定义就是这一款不跟着行走');
  ok(await step('live', 'brandnew', 1000n, nested) === 500n,
    '行价只作用于**它自己那一行**:`live` 没定过系数行价 → 100%,再乘 live 的打码 50%');
  ok(await step(null, 'brandnew', 1000n, nested) === 0n,
    '未归属 → 系数 0(与打码同向 fail-closed;三个旋钮 2026-09-09 起同向)');
  ok(await step(undefined, 'brandnew', 1000n, nested) === 1000n,
    '🔴 场馆没解析出来(查库失败)→ 系数这一维**让开**按 100%,**不与「未归属」合并**'
    + '(合并成 `if (!venueKey)` 的话这一条会变成 0)');

  // ── ⑦ 存量 v2 快照里的 `coef` 是**旧平表** ────────────────────────────────
  // 在途奖金的快照是发放当时冻下来的,库里现在全是这个形状。拿新形状的解析去读它
  // 不会报错,只会让打码进度算错 —— 玩家侧的表现是「打码怎么都推不完」。
  const legacyV2 = { v: 2 as const, venues: { live: 5000 }, excluded: ['gold'], coef: { baccarat: 5000 } };
  console.log('\n⑦ 存量 v2 快照的平表 coef(不迁移,兼容读)');
  ok(await step('live', 'baccarat', 1000n, legacyV2) === 250n,
    '平表快照读成「全是逐游戏例外」:系数 50% × live 50% = 25%');
  ok(await step('egame', 'brandnew', 1000n, legacyV2) === 1000n,
    '平表快照里没有行价这一层 —— 未配过的游戏仍是 100%(平表里凭空长出行价才是 bug)');

  // ── ⑧ 🔴 **在途奖金:改配置后下一笔按新值,已推进的那一笔逐位不变** ──────────
  //
  // 这一条就是本战役存在的理由(PO 实机:15:55 发奖金 → 15:57 才配好打码贡献,
  // 于是那笔奖金**永远**按旧值算,运营改完无法验证)。
  //
  // ⚠️ 上面 ②③④⑥⑦ **证不了这件事**:它们每条都新建一笔奖金,拿到什么比例都可以解释成
  // 「发放那一刻冻结的」。这一条**只有一笔奖金**,中间真的去改 `tenant.config`、
  // 重读租户行、再经**生产同一条取数**(`liveWagerConfig`)算出配置 —— 走的是四个下注
  // 调用点那条路,而不是脚本自己拼一份快照喂进去。
  console.log('\n⑧ 在途奖金跨配置改动(本战役的目的)');
  const g8 = await prisma.bonusGrant.create({
    data: {
      tenantId: t.id, userId: u.id, currency: 'USD', amountCents: 10_000n,
      wageringRequiredCents: 1_000_000n, wageringProgressCents: 0n,
      status: 'ACTIVE', sourceType: 'manual',
      expiresAt: new Date(Date.now() + 86_400_000),
      // 🔴 快照**故意与两份配置都不同**(这一行 0%):它一旦被读到,两笔都会是 0,
      // 于是「读的是配置不是快照」与「实时」两件事在同一条用例里各有一个失败形态。
      wageringGameScope: { v: 2, venues: { live: 0 } } as never,
    },
  });
  const bet8 = async (ref: string) => {
    // 生产口径:租户行**重新读一次**,再经 `liveWagerConfig` 解析 —— 缓存/口径不一致
    // 都会在这里现形(下注那一刻读到的配置,PRD §3.3e)。
    const fresh = await prisma.tenant.findUnique({ where: { id: t.id } });
    const cfg = liveWagerConfig(fresh);
    await prisma.$transaction(async (tx) => {
      await recordWagering(tx, {
        tenantId: t.id, userId: u.id, amountCents: 1000n,
        refKey: ref, gameCode: 'slot1', venueKey: 'live', wagerConfig: cfg,
      });
    });
    return (await prisma.bonusGrant.findUniqueOrThrow({ where: { id: g8.id } })).wageringProgressCents;
  };
  ok(await bet8('wv:live-1') === 500n, '第一笔:当前配置 live=50% → 推进 500(不是快照说的 0%)');
  const row1 = await prisma.wagerEntry.findFirstOrThrow({ where: { tenantId: t.id, refKey: 'wv:live-1' } });

  // 运营改配置。**走生产那个唯一写入口**(锁内读改写 + 提交后失效缓存)——
  // 自己 `findUnique` 再 `tenant.update` 是「事务外读改写整包 jsonb」,与别的写者并发时
  // 会整包互相覆盖,而页面显示保存成功(`test/tenantConfigWrites.test.ts` 钉着;
  // 写这段时第一版就是那样,当场被它抓到)。顺带这条 E2E 因此也跑了一遍缓存失效。
  await updateTenantConfig(t.id, (cfg) => {
    cfg.wager = { byVenue: { live: 10_000 }, excluded: ['gold'] };
  });

  ok(await bet8('wv:live-2') === 1500n,
    '🔴 **改完配置不发新奖金,同一笔在途奖金的下一笔就按新值(100%)推进** —— '
    + '停在 1000 说明第二笔仍按旧的 50% 算(还在读发放时的东西);停在 500 说明第二笔一分没进');
  const row1b = await prisma.wagerEntry.findFirstOrThrow({ where: { tenantId: t.id, refKey: 'wv:live-1' } });
  ok(row1b.contribBps === row1.contribBps && row1b.progressCents === row1.progressCents
    && row1b.stakeConsumedCents === row1.stakeConsumedCents,
    `已写的那行流水逐位不变(${row1.contribBps}bps / ${row1.progressCents}) —— 变了说明有人拿新配置重算了历史,冲正会退错金额`);
  const row2 = await prisma.wagerEntry.findFirstOrThrow({ where: { tenantId: t.id, refKey: 'wv:live-2' } });
  ok(row2.contribBps === 10_000 && row2.progressCents === 1000n,
    `第二笔流水记的是**当时**的新比例(${row2.contribBps}bps / ${row2.progressCents})`);
  await prisma.bonusGrant.update({ where: { id: g8.id }, data: { status: 'CANCELLED' } });

  await cleanup();
  await prisma.$disconnect();
  if (fails > 0) { console.error(`\n❌ 打码按场馆 E2E:${fails} 条失败`); process.exit(1); }
  console.log('\n✅ 打码按场馆 E2E 通过(10 组 + 2 条流水 + 系数按场馆 7 条 + 在途奖金跨配置 4 条)');
}
main().catch(async (e) => { console.error(e); await cleanup().catch(() => {}); await prisma.$disconnect(); process.exit(1); });
