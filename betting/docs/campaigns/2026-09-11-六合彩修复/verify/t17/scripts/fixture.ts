// T17 实机走查夹具(betting_test 专用,物证脚本,不进回归)。
// 复用 T09 的 132 期夹具(scripts/lotteryDrawListFixture.ts),再补:玩法规则一篇 · 历史开奖三行 ·
// 一个只有 lottery.enter 的后台账号(核 roadmap「首页报 FORBIDDEN」那条)· 玩家会话。
//
// 用法(cwd = 仓库根,DATABASE_URL 指向 betting_test):
//   npx tsx docs/campaigns/2026-09-11-六合彩修复/verify/t17/scripts/fixture.ts build <state.json>
//   npx tsx docs/campaigns/2026-09-11-六合彩修复/verify/t17/scripts/fixture.ts purge <state.json>
// 两条出口:build 中途抛错 → 当场按已记下的租户 id 清;走查结束(无论成败)→ 人跑 purge。
// 租户 id 在租户一建出来就写进 state 文件,不会出现「建了一半、找不到是哪个租户」。
import crypto from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { prisma } from '../../../../../../src/lib/prisma';
import { buildDrawListFixture } from '../../../../../../scripts/lotteryDrawListFixture';
import { purgeTenants } from '../../../../../../scripts/e2eCleanup';
import { assertTestDb } from '../../../../../../scripts/assertTestDb';

assertTestDb();
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
const token = () => crypto.randomBytes(32).toString('hex');

const RULES = `### 特码

从 1–49 中选一个号码,**与特别号相同即中奖**。

| 玩法 | 说明 | 赔率(示例) |
|---|---|---|
| 特码 | 猜中特别号 | 48.8 |
| 两面 | 大小 / 单双 | 1.98 |

> 规则以开奖结果为准。

1. 每注最低 $1
2. 封盘后不可撤单
`;

async function build(stateFile: string) {
  const state: Record<string, unknown> = {};
  const save = () => writeFileSync(stateFile, JSON.stringify(state, null, 2));
  try {
    const fx = await buildDrawListFixture('T17 实机走查', (tid) => { state.tenantId = tid; save(); });
    const tid = fx.tenantId;
    const tenant = await prisma.tenant.findUniqueOrThrow({ where: { id: tid } });
    state.slug = tenant.slug;
    state.adminToken = fx.adminToken;

    const stamp = tenant.slug.replace(/^lot-list-/, '');
    const role = await prisma.adminRole.create({ data: { tenantId: tid, name: `t17-enter-${stamp}`, permissions: ['lottery.enter'] } });
    const op = await prisma.operator.create({
      data: { tenantId: tid, email: `t17-enter-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: 'T17 只有录号权', roleId: role.id, isSuper: false },
    });
    const enterToken = token();
    await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(enterToken), expiresAt: new Date(Date.now() + 6 * 3_600_000) } });
    state.enterToken = enterToken;

    const player = await prisma.user.findFirstOrThrow({ where: { tenantId: tid } });
    const playerToken = token();
    await prisma.session.create({ data: { userId: player.id, tokenHash: sha256(playerToken), expiresAt: new Date(Date.now() + 6 * 3_600_000) } });
    state.playerToken = playerToken;

    await prisma.lotteryRuleDoc.create({ data: { tenantId: tid, lotteryCode: 'hk6', content: RULES, updatedBy: 't17@e2e.local' } });
    await prisma.lotteryHistoryDraw.createMany({
      data: [
        { tenantId: tid, lotteryCode: 'hk6', issue: '26/050', drawDate: '2026-05-02', drawNumbers: [3, 11, 19, 27, 35, 43], specialNumber: 9, zodiacYear: 'HORSE', createdBy: 't17', updatedBy: 't17' },
        { tenantId: tid, lotteryCode: 'hk6', issue: '26/051', drawDate: '2026-05-05', drawNumbers: [2, 14, 22, 30, 38, 46], specialNumber: 17, zodiacYear: 'HORSE', createdBy: 't17', updatedBy: 't17' },
        { tenantId: tid, lotteryCode: 'hk6', issue: '26/052', drawDate: '2026-05-07', drawNumbers: [5, 12, 24, 31, 40, 48], specialNumber: 1, zodiacYear: 'HORSE', createdBy: 't17', updatedBy: 't17' },
      ],
    });
    save();
    console.log('fixture ok tenant', tid, 'draws', await prisma.lotteryDraw.count({ where: { tenantId: tid } }),
      'history', await prisma.lotteryHistoryDraw.count({ where: { tenantId: tid } }));
  } catch (e) {
    console.error('build 失败,按已记下的租户清:', e);
    if (typeof state.tenantId === 'string') await purgeTenants([state.tenantId]);
    throw e;
  }
}

async function purge(stateFile: string) {
  const s = JSON.parse(readFileSync(stateFile, 'utf8')) as { tenantId: string; adminToken?: string; enterToken?: string; playerToken?: string };
  await purgeTenants([s.tenantId]);
  const hashes = [s.adminToken, s.enterToken, s.playerToken].filter(Boolean).map((t) => sha256(t as string));
  const scope = { tenantId: s.tenantId };
  const left = {
    tenant: await prisma.tenant.count({ where: { id: s.tenantId } }),
    operator: await prisma.operator.count({ where: scope }),
    adminRole: await prisma.adminRole.count({ where: scope }),
    user: await prisma.user.count({ where: scope }),
    lotteryDraw: await prisma.lotteryDraw.count({ where: scope }),
    lotteryBet: await prisma.lotteryBet.count({ where: scope }),
    lotteryHistoryDraw: await prisma.lotteryHistoryDraw.count({ where: scope }),
    lotteryRuleDoc: await prisma.lotteryRuleDoc.count({ where: scope }),
    lotteryConfig: await prisma.lotteryConfig.count({ where: scope }),
    account: await prisma.account.count({ where: scope }),
    operatorSession: await prisma.operatorSession.count({ where: { tokenHash: { in: hashes } } }),
    session: await prisma.session.count({ where: { tokenHash: { in: hashes } } }),
  };
  console.log('purged', s.tenantId, JSON.stringify(left));
  if (Object.values(left).some((n) => n !== 0)) process.exitCode = 1;
}

const [mode, file] = process.argv.slice(2);
(mode === 'build' ? build(file) : mode === 'purge' ? purge(file) : Promise.reject(new Error('mode: build | purge')))
  .then(() => prisma.$disconnect())
  .catch(async (e) => { console.error(e); await prisma.$disconnect(); process.exit(1); });
