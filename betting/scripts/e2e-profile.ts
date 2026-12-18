// 用户画像 B2 圈人联动 · 服务层 E2E(betting_test 专用)。
// 断言:① 玩家快照带物化档且条件求值按档命中/不命中 ② 群发剔除高风险 + 组合语义
// ③ 群发 opRef 幂等(重复提交零重发)④ 逐人定向行真实落库(玩家读路径可见的形态)。
// 夹具**全部自建**(自己的租户 + 自己的两个玩家),跑完整租户删掉 —— 可反复跑,
// 且不受别的 E2E 改动共享用户的影响(2026-08-13,见 main() 里的说明)。
import { prisma } from '../src/lib/prisma';
import { playerContextsFor } from '../src/lib/promoPlayerContext';
import { conditionsMet } from '../src/lib/promoRuleEval';
import { sendToSegment } from '../src/lib/notifications';
import { normalizeSegment } from '../src/lib/segmentSpec';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const MARK = 'e2e-profile-seg';
let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

async function main() {

  // ── 自建租户 + 自建用户,**不借种子里的 alice/bob**(2026-08-13 改)────────────
  // 这条测试此前两次被同一个形状撞红,两次的补丁都只治了症状:
  //   · 2026-08-01:「最新的有用户的租户」锚到别的 E2E 留下的租户 → 改成「含 alice 的租户」;
  //   · 2026-08-09:alice 的 `valueBand` 被更靠前的「特征库快照 E2E」重算 → 改成自己置。
  // 2026-08-13 第三次:`betting_test` 的默认租户里**根本没有 alice/bob** —— 这两个名字
  // 只存在于 6 个 `lot-e2e-*` 残留租户里,于是锚落到了其中一个,而那里已经有两条
  // `NotificationBatch` 占着本脚本的幂等锚 `opRef`,首次群发就撞唯一约束 → `matched=0`,
  // 四条断言一起红,而根因与画像圈人毫无关系。
  //
  // 根本原因不是锚点写得不够聪明,是**这条测试把断言压在了别人会写的共享行上**。
  // 自建租户之后:档位不会被别的脚本重算、opRef 天然唯一、跑完整租户删掉,
  // 也就不再需要「改了别人的字段要还回去」那一套。
  // **判据推广:E2E 的夹具要自己造,别借种子里的共享用户。**
  const T = Date.now();
  const tenant = await prisma.tenant.create({
    data: { slug: `${MARK}-${T}`, name: 'ProfileSeg', status: 'ACTIVE' },
  });

  const mk = (name: string, data: { valueBand?: string; lifecycle?: string; riskBand?: string }) =>
    prisma.user.create({
      data: {
        tenantId: tenant.id, username: `${MARK}-${name}-${T}`, displayName: name,
        passwordHash: 'x', role: 'PLAYER', status: 'ACTIVE', ...data,
      },
    });
  // 两个维度都**显式钉死**:A 档 / new 的正常玩家,以及一个同样 A 档但高风险的 ——
  // 后者存在的意义就是证明「圈 A 档」会把他剔掉,所以他的档位必须与前者相同。
  const alice = await mk('alice', { valueBand: 'A', lifecycle: 'new', riskBand: 'low' });
  const bob = await mk('bob', { valueBand: 'A', lifecycle: 'new', riskBand: 'high' });

  try {
    // ① 快照带档 + 条件求值
    const ctxs = await playerContextsFor(tenant.id, [alice.id, bob.id], new Date());
    const a = ctxs.get(alice.id)!;
    check('快照携带物化档', a.valueBand === 'A' && a.lifecycle === 'new', `valueBand=${a.valueBand} lifecycle=${a.lifecycle}`);
    const condA = [{ field: 'player.valueBand', op: 'in', value: ['A'] }] as never;
    const condS = [{ field: 'player.valueBand', op: 'in', value: ['S'] }] as never;
    const condLC = [{ field: 'player.valueBand', op: 'in', value: ['A'] }, { field: 'player.lifecycle', op: 'eq', value: 'churned' }] as never;
    check('A 档条件命中 A 档玩家', conditionsMet(condA, { player: a } as never) === true);
    check('S 档条件不命中 A 档玩家', conditionsMet(condS, { player: a } as never) === false);
    check('维间 AND:档命中但周期不符 → 整体不命中', conditionsMet(condLC, { player: a } as never) === false);

    // ② 群发:圈 A 档 → bob(高风险)被剔,只发 alice
    const opRef = `${MARK}-${tenant.id}`;
    const r1 = await sendToSegment({
      tenantId: tenant.id, operatorId: 'e2e', senderLabel: 'e2e', title: MARK, body: 'hi',
      opRef, segment: { valueBand: ['A'] },
    });
    check('圈 A 档发出 1 人(高风险 bob 被剔除)', !r1.duplicated && r1.matched === 1, `matched=${r1.matched}`);
    const rows = await prisma.notification.findMany({ where: { tenantId: tenant.id, title: MARK } });
    check('逐人定向行落库且只属 alice', rows.length === 1 && rows[0].targetUserId === alice.id && rows[0].audience === 'USER');

    // ③ 幂等:同 opRef 重发 → duplicated,零新增。
    //
    // ⚠️ 这一步会在控制台打印一行 `prisma:error … Unique constraint failed on
    // (tenantId, opRef)` —— **那是预期的,不是失败**:幂等锚就是靠这条唯一约束挡住的,
    // `sendToSegment` 接住 P2002 后返回 `duplicated: true`。
    // 写明是因为它足够刺眼:2026-08-13 排查这条测试时,真正的失败(matched=0)被这行
    // 红字盖住,排查方向一开始就跑偏了。
    const r2 = await sendToSegment({
      tenantId: tenant.id, operatorId: 'e2e', senderLabel: 'e2e', title: MARK, body: 'hi',
      opRef, segment: { valueBand: ['A'] },
    });
    const rowsAfter = await prisma.notification.count({ where: { tenantId: tenant.id, title: MARK } });
    check('重复提交被幂等锚拦下、零重发', r2.duplicated && rowsAfter === 1, `duplicated=${r2.duplicated} rows=${rowsAfter}`);

    // ④ 批次锚落库(Next 效果归因的锚)
    const batch = await prisma.notificationBatch.findUnique({ where: { tenantId_opRef: { tenantId: tenant.id, opRef } } });
    // 条件快照按维度键落库(2026-08-05 圈人合流)。读侧走 normalizeSegment,认新旧两种形状 ——
    // 这里断言的是**写侧**产出的新形状,写成旧键的话会静默通过读侧兼容层。
    check('批次记录落库且条件快照正确', !!batch && batch.matchedCount === 1
      && normalizeSegment(batch.conditions).valueBand?.[0] === 'A');
  } finally {
    // 整租户删掉 —— 自建夹具的清理只有这一条,不再需要「把别人的物化字段还回去」。
    await prisma.tenant.delete({ where: { id: tenant.id } }).catch(() => {});
  }
  process.exitCode = failed;
}

main().finally(() => prisma.$disconnect());
