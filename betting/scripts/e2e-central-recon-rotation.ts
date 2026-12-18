// 中心链上对账 · 轮转 + 三态计数 · 服务层 E2E(betting_test 专用)。
// T16「中心链上对账饿死」,战役「对账优化」。
//
// ── 它证明什么(T16 任务卡第 4 节「行为」1–7)──────────────────────────────────
// ① 不饿死:造 25 笔出款(都判核不了)—— 第一轮核 20 笔;第二轮必须先核剩下 5 笔
//    从没核过的,再补最早核过的 15 笔;两轮之后 25 笔都有结论。
// ② 核不了参与轮转:第三轮选中的是 `checkedAt` 最早的那批(断言 `checkedAt` 被更新)。
// ③ 跳过的行也落结论:一笔网络不在支持列表里的充值事件 → 落 `unverified`,原因可读。
// ④ 已有「一致 / 不一致」结论的行不再被选中(预置两条,断言它们的 `checkedAt` 不变)。
// ⑤ 三态计数:`runRecon` 返回的四个数与夹具构造一致;对象为 0 的实例返回 `objects = 0`。
// ⑥ 隔离:另一个夹具实例的事件不出现在本实例的计数和选取里。
// ⑦ 跑完删夹具(实例、事件、结论)并回查为 0。
//
// 只调 `runRecon`(不跑整轮调度,`betting_test` 共享库里可能还有别的会话的
// `CentralInstance`)。出款事件全部不带 `netCents`,结论必然是「核不了」,不打链上 RPC;
// 充值那笔用一个不在 `ALL_NETWORKS` 里的网络名,同样不打 RPC —— 全程零真实链上调用。
import { prisma } from '../src/lib/prisma';
import { runRecon } from '../src/lib/centralRecon';
import { onCleanup, runE2E } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}
function j(x: unknown): string {
  return JSON.stringify(x, (_k, v) => (typeof v === 'bigint' ? v.toString() : v));
}

const stamp = Date.now();

/** 每个夹具实例自己的递增 seq(`CentralEvent` 的 `DISTINCT ON (pk) ... ORDER BY pk, seq DESC` 靠它取"最新状态")。 */
function seqCounter() {
  let n = 0;
  return () => ++n;
}

async function mkEvent(instanceId: string, next: () => number, table: 'DepositOrder' | 'Transaction', pk: string, payload: unknown) {
  const seq = next();
  await prisma.centralEvent.create({
    data: {
      instanceId, seq, table, pk, op: 'create', payload: payload as object,
      prevHash: `e2e-prev-${instanceId}-${seq}`, hash: `e2e-hash-${instanceId}-${seq}`,
    },
  });
}

/** 一笔出款事件——不带 `netCents`,结论必然「核不了」,不打链上 RPC(与任务卡③一致)。 */
function payoutPayload(pk: string, network = 'ARBITRUM') {
  return {
    type: 'WITHDRAWAL', txHash: `0xpayout-${pk}`, network, toAddress: `0xto-${pk}`,
    amount: '10', payoutStatus: 'SENT', metadata: {},
  };
}

/** 一笔充值事件。`network` 默认给一个不在 `ALL_NETWORKS` 里的值——判定必然走「网络不支持」,不打 RPC。 */
function depositPayload(pk: string, network = 'FAKECHAIN') {
  return {
    network, txHash: `0xdeposit-${pk}`, logIndex: 0, address: `0xaddr-${pk}`,
    receivedBaseUnits: '1000000', status: 'CREDITED', tokenContract: null,
  };
}

async function main() {
  const rot = `e2e-t16-rot-${stamp}`;
  const skip = `e2e-t16-skip-${stamp}`;
  const frozen = `e2e-t16-frozen-${stamp}`;
  const tally = `e2e-t16-tally-${stamp}`;
  const empty = `e2e-t16-empty-${stamp}`;
  const isoA = `e2e-t16-iso-a-${stamp}`;
  const isoB = `e2e-t16-iso-b-${stamp}`;
  const allInstances = [rot, skip, frozen, tally, empty, isoA, isoB];

  // 建夹具实例(CentralInstance)+ 收尾:表没有强外键约束到它,但仍按任务卡「自建的
  // 一次性 CentralInstance 夹具」要求显式建、显式删。
  for (const id of allInstances) await prisma.centralInstance.create({ data: { instanceId: id } });
  onCleanup('T16 中心对账夹具', async () => {
    await prisma.centralRecon.deleteMany({ where: { instanceId: { in: allInstances } } });
    await prisma.centralAlert.deleteMany({ where: { instanceId: { in: allInstances } } });
    await prisma.centralEvent.deleteMany({ where: { instanceId: { in: allInstances } } });
    await prisma.centralInstance.deleteMany({ where: { instanceId: { in: allInstances } } });
  });

  // ── ①② 不饿死 + 核不了参与轮转(instance: rot,25 笔出款)───────────────────
  console.log('①② 不饿死 + 核不了参与轮转');
  const nextRot = seqCounter();
  const rotPks: string[] = [];
  for (let i = 0; i < 25; i++) {
    const pk = `rot-${stamp}-${i}`;
    await mkEvent(rot, nextRot, 'Transaction', pk, payoutPayload(pk));
    rotPks.push(pk);
  }

  const r1 = await runRecon(prisma, rot, 20);
  check('①a 第一轮核 20 笔', r1.checked === 20, String(r1.checked));

  const afterR1 = await prisma.centralRecon.findMany({ where: { instanceId: rot, kind: 'payout', pk: { in: rotPks } }, select: { pk: true } });
  const neverCheckedAfterR1 = rotPks.filter((pk) => !afterR1.some((c) => c.pk === pk));
  check('①b 第一轮之后仍有 5 笔从未核过', neverCheckedAfterR1.length === 5, String(neverCheckedAfterR1.length));

  const r2 = await runRecon(prisma, rot, 20);
  check('①c 第二轮也核了 20 笔', r2.checked === 20, String(r2.checked));

  const afterR2 = await prisma.centralRecon.findMany({ where: { instanceId: rot, kind: 'payout', pk: { in: rotPks } }, select: { pk: true } });
  check('①d 两轮之后 25 笔全部都有结论', afterR2.length === 25, `实际 ${afterR2.length}`);
  const stillNeverChecked = neverCheckedAfterR1.filter((pk) => !afterR2.some((c) => c.pk === pk));
  check('①e 第二轮优先核了上一轮遗漏的那 5 笔(从没核过的优先,不是"核不了永远排前 20")',
    stillNeverChecked.length === 0, j(stillNeverChecked));

  // ② 第三轮:此刻 checkedAt 最早的一批(round1 处理过、round2 没碰到的 5 笔)会被重新选中。
  const minAgg = await prisma.centralRecon.aggregate({
    where: { instanceId: rot, kind: 'payout', pk: { in: rotPks } }, _min: { checkedAt: true },
  });
  const minCheckedAt = minAgg._min.checkedAt;
  if (!minCheckedAt) throw new Error('夹具异常:round2 之后应当每笔都有 checkedAt');
  const oldestPks = (await prisma.centralRecon.findMany({
    where: { instanceId: rot, kind: 'payout', pk: { in: rotPks }, checkedAt: minCheckedAt },
    select: { pk: true },
  })).map((r) => r.pk);
  check('②a 夹具前提:第三轮开始前最旧的一批不超过 20 笔(否则第三轮装不下,断言会失真)',
    oldestPks.length > 0 && oldestPks.length <= 20, String(oldestPks.length));

  await runRecon(prisma, rot, 20);
  const afterR3 = await prisma.centralRecon.findMany({ where: { instanceId: rot, kind: 'payout', pk: { in: oldestPks } }, select: { pk: true, checkedAt: true } });
  check('②b 第三轮把此前最旧的那批核不了的行重新核了一遍(checkedAt 被更新)',
    afterR3.every((r) => r.checkedAt.getTime() > minCheckedAt.getTime()), j(afterR3.map((r) => r.checkedAt)));

  // ── ③ 跳过的行也落结论(instance: skip)───────────────────────────────────
  console.log('③ 网络不在支持列表里的充值事件 → 本轮落 unverified,原因可读');
  const nextSkip = seqCounter();
  const skipPk = `skip-${stamp}`;
  await mkEvent(skip, nextSkip, 'DepositOrder', skipPk, depositPayload(skipPk, 'FAKECHAIN'));
  const rSkip = await runRecon(prisma, skip, 20);
  check('③a 这一轮核了 1 笔(不是 continue 跳过、不落结论)', rSkip.checked === 1, String(rSkip.checked));
  const skipRow = await prisma.centralRecon.findUnique({ where: { instanceId_kind_pk: { instanceId: skip, kind: 'deposit', pk: skipPk } } });
  check('③b 落了结论,verdict = unverified', skipRow?.verdict === 'unverified', skipRow?.verdict);
  check('③c 原因可读(点名网络 + "不支持")', !!skipRow?.detail && /FAKECHAIN/.test(skipRow.detail) && /不支持/.test(skipRow.detail), skipRow?.detail ?? '');

  // ── ④ 已有一致 / 不一致结论的行不再被选中(instance: frozen)─────────────────
  console.log('④ 已有「一致 / 不一致」结论的行不再被选中');
  const nextFrozen = seqCounter();
  const pkOk = `frozen-ok-${stamp}`;
  const pkMismatch = `frozen-mismatch-${stamp}`;
  await mkEvent(frozen, nextFrozen, 'DepositOrder', pkOk, depositPayload(pkOk, 'FAKECHAIN'));
  await mkEvent(frozen, nextFrozen, 'DepositOrder', pkMismatch, depositPayload(pkMismatch, 'FAKECHAIN'));
  const presetAt = new Date(Date.now() - 3_600_000); // 一小时前,确保"没被更新过"看得出来
  await prisma.centralRecon.create({ data: { instanceId: frozen, kind: 'deposit', pk: pkOk, verdict: 'ok', detail: '预置:一致', checkedAt: presetAt } });
  await prisma.centralRecon.create({ data: { instanceId: frozen, kind: 'deposit', pk: pkMismatch, verdict: 'mismatch', detail: '预置:不一致', checkedAt: presetAt } });

  const rFrozen = await runRecon(prisma, frozen, 20);
  check('④a 这一轮没有候选可核(已有结论的两笔都被排除)', rFrozen.checked === 0, String(rFrozen.checked));
  const okAfter = await prisma.centralRecon.findUnique({ where: { instanceId_kind_pk: { instanceId: frozen, kind: 'deposit', pk: pkOk } } });
  const mismatchAfter = await prisma.centralRecon.findUnique({ where: { instanceId_kind_pk: { instanceId: frozen, kind: 'deposit', pk: pkMismatch } } });
  check('④b 一致那笔的 verdict / checkedAt 都没变', okAfter?.verdict === 'ok' && okAfter?.checkedAt.getTime() === presetAt.getTime(),
    j({ verdict: okAfter?.verdict, checkedAt: okAfter?.checkedAt }));
  check('④c 不一致那笔的 verdict / checkedAt 都没变', mismatchAfter?.verdict === 'mismatch' && mismatchAfter?.checkedAt.getTime() === presetAt.getTime(),
    j({ verdict: mismatchAfter?.verdict, checkedAt: mismatchAfter?.checkedAt }));

  // ── ⑤ 三态计数(instance: tally,limit=1 控制"待判"一定留得下)───────────────
  console.log('⑤ 三态计数:runRecon 返回的四个数与夹具构造一致');
  const nextTally = seqCounter();
  const tPkOk = `tally-ok-${stamp}`;
  const tPkMismatch = `tally-mismatch-${stamp}`;
  const tPkUnvA = `tally-unv-a-${stamp}`;
  const tPkUnvB = `tally-unv-b-${stamp}`;
  const tPkPayA = `tally-pay-a-${stamp}`;
  const tPkPayB = `tally-pay-b-${stamp}`;
  await mkEvent(tally, nextTally, 'DepositOrder', tPkOk, depositPayload(tPkOk, 'FAKECHAIN'));
  await mkEvent(tally, nextTally, 'DepositOrder', tPkMismatch, depositPayload(tPkMismatch, 'FAKECHAIN'));
  await prisma.centralRecon.create({ data: { instanceId: tally, kind: 'deposit', pk: tPkOk, verdict: 'ok', detail: '预置:一致' } });
  await prisma.centralRecon.create({ data: { instanceId: tally, kind: 'deposit', pk: tPkMismatch, verdict: 'mismatch', detail: '预置:不一致' } });
  // 两笔待判候选(充值)+ 两笔待判候选(出款);limit=1 时每类只处理 1 笔,各留 1 笔「待判」。
  await mkEvent(tally, nextTally, 'DepositOrder', tPkUnvA, depositPayload(tPkUnvA, 'FAKECHAIN'));
  await mkEvent(tally, nextTally, 'DepositOrder', tPkUnvB, depositPayload(tPkUnvB, 'FAKECHAIN'));
  await mkEvent(tally, nextTally, 'Transaction', tPkPayA, payoutPayload(tPkPayA));
  await mkEvent(tally, nextTally, 'Transaction', tPkPayB, payoutPayload(tPkPayB));

  const rTally = await runRecon(prisma, tally, 1);
  check('⑤a checked = 2(充值 / 出款各处理 1 笔,limit=1)', rTally.checked === 2, String(rTally.checked));
  check('⑤b consistent = 1(预置的一致)', rTally.consistent === 1, String(rTally.consistent));
  check('⑤c mismatched = 1(预置的不一致)', rTally.mismatched === 1, String(rTally.mismatched));
  check('⑤d unresolvable = 2(本轮刚核成核不了的那两笔)', rTally.unresolvable === 2, String(rTally.unresolvable));
  check('⑤e pending = 2(还没轮到、也没结论的那两笔)', rTally.pending === 2, String(rTally.pending));
  check('⑤f objects = 6(1+1+2+2,充值 4 笔 + 出款 2 笔)', rTally.objects === 6, String(rTally.objects));

  console.log('⑤g 对象为 0 的实例返回 objects = 0(instance: empty,没有任何 CentralEvent)');
  const rEmpty = await runRecon(prisma, empty, 20);
  check('⑤g objects = 0', rEmpty.objects === 0, String(rEmpty.objects));
  check('⑤h 其余三个数也都是 0', rEmpty.consistent === 0 && rEmpty.mismatched === 0 && rEmpty.unresolvable === 0 && rEmpty.pending === 0, j(rEmpty));
  check('⑤i checked = 0(没有任何候选可核)', rEmpty.checked === 0, String(rEmpty.checked));

  // ── ⑥ 隔离:另一个夹具实例的事件不出现在本实例的计数和选取里 ─────────────────
  console.log('⑥ 隔离:instance A 的事件不出现在 instance B 的计数 / 选取里');
  const nextIsoA = seqCounter();
  const nextIsoB = seqCounter();
  const pkIsoA = `iso-a-${stamp}`;
  const pkIsoB = `iso-b-${stamp}`;
  await mkEvent(isoA, nextIsoA, 'Transaction', pkIsoA, payoutPayload(pkIsoA));
  await mkEvent(isoB, nextIsoB, 'Transaction', pkIsoB, payoutPayload(pkIsoB));

  const rIsoA = await runRecon(prisma, isoA, 20);
  check('⑥a 只核了 instance A 自己的那 1 笔', rIsoA.checked === 1 && rIsoA.objects === 1, j(rIsoA));
  const isoBTouched = await prisma.centralRecon.count({ where: { instanceId: isoB } });
  check('⑥b instance B 没有任何 CentralRecon 行(没被 A 的那轮碰到)', isoBTouched === 0, String(isoBTouched));
  const isoACrossCheck = await prisma.centralRecon.findUnique({ where: { instanceId_kind_pk: { instanceId: isoA, kind: 'payout', pk: pkIsoB } } });
  check('⑥c instance A 的结论表里也没有 B 的那笔 pk', isoACrossCheck === null, j(isoACrossCheck));

  // ── ⑦ 收尾:显式回查零残留 ─────────────────────────────────────────────────
  console.log('⑦ 收尾:删除夹具数据并回查零残留');
  await prisma.centralRecon.deleteMany({ where: { instanceId: { in: allInstances } } });
  await prisma.centralAlert.deleteMany({ where: { instanceId: { in: allInstances } } });
  await prisma.centralEvent.deleteMany({ where: { instanceId: { in: allInstances } } });
  await prisma.centralInstance.deleteMany({ where: { instanceId: { in: allInstances } } });
  const leftoverRecon = await prisma.centralRecon.count({ where: { instanceId: { in: allInstances } } });
  const leftoverAlert = await prisma.centralAlert.count({ where: { instanceId: { in: allInstances } } });
  const leftoverEvent = await prisma.centralEvent.count({ where: { instanceId: { in: allInstances } } });
  const leftoverInstance = await prisma.centralInstance.count({ where: { instanceId: { in: allInstances } } });
  check('⑦a CentralRecon 零残留', leftoverRecon === 0, `实际 ${leftoverRecon}`);
  check('⑦b CentralAlert 零残留', leftoverAlert === 0, `实际 ${leftoverAlert}`);
  check('⑦c CentralEvent 零残留', leftoverEvent === 0, `实际 ${leftoverEvent}`);
  check('⑦d CentralInstance 零残留', leftoverInstance === 0, `实际 ${leftoverInstance}`);

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T16 中心链上对账饿死 E2E');
