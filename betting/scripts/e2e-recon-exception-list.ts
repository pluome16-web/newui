// 差错台 · 读侧服务 E2E(betting_test 专用)。T4,战役「对账优化」。
//
// ── 它证明什么 ─────────────────────────────────────────────────────────────
// ① 6 个视图(mine/unclaimed/pendingReview/overdue/unidentifiedInflow/all)各自
//    「命中」与「不命中」都构造一遍,不只测命中(容易漏掉「不该出现的没出现」这一半);
// ② 账龄档边界:firstSeenAt 恰好等于 1/3/7 天时,落在哪一档(纯层 `ageBracket` 已单测,
//    这里测的是 `reconExceptionList.ts` 里 `ageBracketWhere` 的 SQL 边界与它是否一致);
// ③ 跨租户隔离(证伪目标①):list / detail / assertExceptionInTenant / listReconAssignees
//    四个读口,租户 A 都读不到租户 B 的东西;
// ④ 分页与角标计数(viewCounts 按全集算,不叠加筛选)。
//
// 全程自建租户(`trackTenant`),不碰共享夹具租户。
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { openOrRecur, addNoteToException, type OpenOrRecurInput } from '../src/lib/reconExceptions';
import {
  listExceptions, viewCounts, getExceptionDetail, assertExceptionInTenant, listReconAssignees,
  ReconExceptionListError, type ReconExceptionView,
} from '../src/lib/reconExceptionList';
import { getReconAttachment, ReconAttachmentError } from '../src/lib/reconExceptionAttachments';
import { _setAuditFailureForTest, AuditInjectedFailure } from '../src/lib/audit';
import { DAY_MS } from '../src/lib/reconExceptionSpec';
import { runE2E, trackTenant, purgeTenants } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

async function thrown(fn: () => Promise<unknown>): Promise<Error | null> {
  try { await fn(); return null; } catch (e) { return e instanceof Error ? e : new Error(String(e)); }
}

async function main() {
  const stamp = Date.now();
  const tenantA = await prisma.tenant.create({ data: { slug: `e2e-t4-list-a-${stamp}`, name: 'T4 List E2E A' } });
  trackTenant(tenantA.id);
  const tenantB = await prisma.tenant.create({ data: { slug: `e2e-t4-list-b-${stamp}`, name: 'T4 List E2E B' } });
  trackTenant(tenantB.id);

  const opA = await prisma.operator.create({
    data: { tenantId: tenantA.id, email: `t4-opA-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), isSuper: true, status: 'ACTIVE' },
  });
  const opA2 = await prisma.operator.create({
    data: { tenantId: tenantA.id, email: `t4-opA2-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), isSuper: true, status: 'ACTIVE' },
  });
  const opB = await prisma.operator.create({
    data: { tenantId: tenantB.id, email: `t4-opB-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), isSuper: true, status: 'ACTIVE' },
  });

  const baseInput = (over: Partial<OpenOrRecurInput>): OpenOrRecurInput => ({
    tenantId: tenantA.id, source: 'SYSTEM', dimension: 'D05', kind: 'amount_diff',
    dedupeKey: `dk-${stamp}-${Math.random().toString(36).slice(2)}`,
    oursSnapshot: { a: 1 }, theirsSnapshot: { b: 1 },
    diffMinor: 100n, diffUsdCents: 100n, diffUnit: 'USDT',
    actor: null, actorLabel: '系统',
    ...over,
  });

  try {
    // ── ① 六个视图:命中与不命中各构造一遍 ──────────────────────────────
    console.log('① 六个视图:命中 / 不命中');

    // mine:opA 认领着的(CLAIMED / PENDING_REVIEW)
    const { exception: exMineClaimed } = await openOrRecur(baseInput({ dedupeKey: `dk-${stamp}-mine-claimed` }));
    await prisma.reconException.update({ where: { id: exMineClaimed.id }, data: { status: 'CLAIMED', assigneeId: opA.id, claimedAt: new Date() } });
    const { exception: exMineOpen } = await openOrRecur(baseInput({ dedupeKey: `dk-${stamp}-mine-open-miss` }));
    // 同一 opA,但状态是 OPEN(未认领)—— 不该出现在 mine(assigneeId 字段本就该是 null,这里再显式置一次防止将来 openOrRecur 默认值改动悄悄漏出这条断言)
    await prisma.reconException.update({ where: { id: exMineOpen.id }, data: { assigneeId: null } });
    const { exception: exMineOtherAssignee } = await openOrRecur(baseInput({ dedupeKey: `dk-${stamp}-mine-other-miss` }));
    await prisma.reconException.update({ where: { id: exMineOtherAssignee.id }, data: { status: 'CLAIMED', assigneeId: opA2.id, claimedAt: new Date() } });

    const mineResult = await listExceptions(tenantA.id, opA.id, { view: 'mine', page: 1, pageSize: 50 });
    const mineIds = mineResult.rows.map((r) => r.id);
    check('mine:命中「我认领着的 CLAIMED」', mineIds.includes(exMineClaimed.id));
    check('mine:不命中「未认领的 OPEN」', !mineIds.includes(exMineOpen.id));
    check('mine:不命中「别人认领的」', !mineIds.includes(exMineOtherAssignee.id));

    // unclaimed:status OPEN
    const unclaimedResult = await listExceptions(tenantA.id, opA.id, { view: 'unclaimed', page: 1, pageSize: 50 });
    const unclaimedIds = unclaimedResult.rows.map((r) => r.id);
    check('unclaimed:命中 OPEN', unclaimedIds.includes(exMineOpen.id));
    check('unclaimed:不命中 CLAIMED', !unclaimedIds.includes(exMineClaimed.id));

    // pendingReview
    const { exception: exPending } = await openOrRecur(baseInput({ dedupeKey: `dk-${stamp}-pending` }));
    await prisma.reconException.update({ where: { id: exPending.id }, data: { status: 'PENDING_REVIEW', assigneeId: opA.id } });
    const pendingResult = await listExceptions(tenantA.id, opA.id, { view: 'pendingReview', page: 1, pageSize: 50 });
    const pendingIds = pendingResult.rows.map((r) => r.id);
    check('pendingReview:命中 PENDING_REVIEW', pendingIds.includes(exPending.id));
    check('pendingReview:不命中 OPEN', !pendingIds.includes(exMineOpen.id));
    // mine 视图也该包含它(assigneeId=opA 且状态在 CLAIMED/PENDING_REVIEW 之列)
    const mineResult2 = await listExceptions(tenantA.id, opA.id, { view: 'mine', page: 1, pageSize: 50 });
    check('mine:PENDING_REVIEW 且是我的 → 也命中', mineResult2.rows.map((r) => r.id).includes(exPending.id));

    // overdue:status in (OPEN/CLAIMED/PENDING_REVIEW) 且 dueAt < now
    const { exception: exOverdue } = await openOrRecur(baseInput({ dedupeKey: `dk-${stamp}-overdue` }));
    await prisma.reconException.update({ where: { id: exOverdue.id }, data: { dueAt: new Date(Date.now() - 60_000) } });
    const { exception: exNotOverdue } = await openOrRecur(baseInput({ dedupeKey: `dk-${stamp}-not-overdue` }));
    await prisma.reconException.update({ where: { id: exNotOverdue.id }, data: { dueAt: new Date(Date.now() + 3600_000) } });
    const { exception: exOverdueButClosed } = await openOrRecur(baseInput({ dedupeKey: `dk-${stamp}-overdue-closed` }));
    await prisma.reconException.update({ where: { id: exOverdueButClosed.id }, data: { dueAt: new Date(Date.now() - 60_000), status: 'CLOSED', closedAt: new Date() } });
    const overdueResult = await listExceptions(tenantA.id, opA.id, { view: 'overdue', page: 1, pageSize: 50 });
    const overdueIds = overdueResult.rows.map((r) => r.id);
    check('overdue:命中「未结 + 已过期」', overdueIds.includes(exOverdue.id));
    check('overdue:不命中「未结但没到期」', !overdueIds.includes(exNotOverdue.id));
    check('overdue:不命中「已过期但已关闭」', !overdueIds.includes(exOverdueButClosed.id));

    // unidentifiedInflow:kind 匹配 + 未结
    const { exception: exUif } = await openOrRecur(baseInput({ dedupeKey: `dk-${stamp}-uif`, kind: 'unidentified_inflow', dimension: 'D08' }));
    const { exception: exUifClosed } = await openOrRecur(baseInput({ dedupeKey: `dk-${stamp}-uif-closed`, kind: 'unidentified_inflow', dimension: 'D08' }));
    await prisma.reconException.update({ where: { id: exUifClosed.id }, data: { status: 'CLOSED', closedAt: new Date() } });
    const uifResult = await listExceptions(tenantA.id, opA.id, { view: 'unidentifiedInflow', page: 1, pageSize: 50 });
    const uifIds = uifResult.rows.map((r) => r.id);
    check('unidentifiedInflow:命中「kind 匹配 + 未结」', uifIds.includes(exUif.id));
    check('unidentifiedInflow:不命中「kind 匹配但已关闭」', !uifIds.includes(exUifClosed.id));
    check('unidentifiedInflow:不命中「kind 不匹配」', !uifIds.includes(exMineOpen.id));

    // all:上面全部(含已关闭的)都在
    const allResult = await listExceptions(tenantA.id, opA.id, { view: 'all', page: 1, pageSize: 100 });
    const allIds = allResult.rows.map((r) => r.id);
    check('all:含已关闭的单', allIds.includes(exUifClosed.id));
    check('all:含未关闭的单', allIds.includes(exOverdue.id));

    // ── ② 账龄档边界:恰好 1 / 3 / 7 天 ──────────────────────────────────
    console.log('② 账龄档边界(恰好 1/3/7 天)');
    const now = Date.now();
    const ageCase = async (label: string, ageMs: number) => {
      const { exception } = await openOrRecur(baseInput({ dedupeKey: `dk-${stamp}-age-${label}` }));
      await prisma.reconException.update({ where: { id: exception.id }, data: { firstSeenAt: new Date(now - ageMs) } });
      return exception.id;
    };
    // 留一分钟余量,不用 `DAY_MS - 1`(几个 await 的真实耗时就能把它推过 1 天边界,误判成测试的锅)
    const idWithin1d = await ageCase('within1d', DAY_MS - 60_000);
    const idExactly1d = await ageCase('exactly1d', DAY_MS); // 恰好 1 天 → 应落 D1_3(WITHIN_1D 要求严格小于 1 天)
    const idExactly3d = await ageCase('exactly3d', 3 * DAY_MS); // 恰好 3 天 → 应落 D3_7
    const idExactly7d = await ageCase('exactly7d', 7 * DAY_MS); // 恰好 7 天 → 应落 OVER_7D
    const idOver7d = await ageCase('over7d', 7 * DAY_MS + 60_000);

    const byBracket = async (bracket: 'WITHIN_1D' | 'D1_3' | 'D3_7' | 'OVER_7D') => {
      const r = await listExceptions(tenantA.id, opA.id, { view: 'all', page: 1, pageSize: 200, ageBracket: bracket });
      return r.rows.map((row) => row.id);
    };
    const within1dIds = await byBracket('WITHIN_1D');
    check('WITHIN_1D 命中「小于 1 天」', within1dIds.includes(idWithin1d));
    check('WITHIN_1D 不命中「恰好 1 天」(边界严格小于)', !within1dIds.includes(idExactly1d));

    const d13Ids = await byBracket('D1_3');
    check('D1_3 命中「恰好 1 天」', d13Ids.includes(idExactly1d));
    check('D1_3 不命中「恰好 3 天」(边界归到下一档)', !d13Ids.includes(idExactly3d));
    check('D1_3 不命中「小于 1 天」', !d13Ids.includes(idWithin1d));

    const d37Ids = await byBracket('D3_7');
    check('D3_7 命中「恰好 3 天」', d37Ids.includes(idExactly3d));
    check('D3_7 不命中「恰好 7 天」(边界归到下一档)', !d37Ids.includes(idExactly7d));
    check('D3_7 不命中「恰好 1 天」', !d37Ids.includes(idExactly1d));

    const over7dIds = await byBracket('OVER_7D');
    check('OVER_7D 命中「恰好 7 天」', over7dIds.includes(idExactly7d));
    check('OVER_7D 命中「超过 7 天」', over7dIds.includes(idOver7d));
    check('OVER_7D 不命中「恰好 3 天」', !over7dIds.includes(idExactly3d));

    // ── ③ 跨租户隔离(证伪目标①)──────────────────────────────────────
    console.log('③ 跨租户隔离');
    const { exception: exB } = await openOrRecur({
      tenantId: tenantB.id, source: 'SYSTEM', dimension: 'D05', kind: 'amount_diff',
      dedupeKey: `dk-${stamp}-tenantB`, oursSnapshot: {}, theirsSnapshot: {},
      diffMinor: 1n, diffUsdCents: 1n, diffUnit: 'USDT', actor: null, actorLabel: '系统',
    });
    const listAAll = await listExceptions(tenantA.id, opA.id, { view: 'all', page: 1, pageSize: 500 });
    check('list:A 读不到 B 的单', !listAAll.rows.map((r) => r.id).includes(exB.id));

    const detailErr = await thrown(() => getExceptionDetail(tenantA.id, exB.id));
    check('detail:A 用 B 的单号查详情 → 拒绝', detailErr instanceof ReconExceptionListError, detailErr?.message);

    const assertErr = await thrown(() => assertExceptionInTenant(tenantA.id, exB.id));
    check('assertExceptionInTenant:A 用 B 的单号 → 拒绝', assertErr instanceof ReconExceptionListError, assertErr?.message);

    // detail 正向:A 查自己的单要成功,且带上刚加的评论。
    // T33 第①段:`ReconExceptionNote.attachments` 这个 Json 列已删除,`addNoteToException`
    // 从来没收过这个入参——这里不再断言这一列,只断言评论本身落库。
    await addNoteToException({
      tenantId: tenantA.id, exceptionId: exMineClaimed.id, actor: opA.id, actorLabel: opA.email,
      body: '测试评论',
    });
    const detail = await getExceptionDetail(tenantA.id, exMineClaimed.id);
    check('detail:正向查得到自己租户的单', detail.exception.id === exMineClaimed.id);
    // openOrRecur 建单时自带一条 kind='system_event' 的「建单」note,评论是追加的第二条 —— 按 kind 找,不假设只有一条。
    const commentNote = detail.notes.find((n) => n.kind === 'comment');
    check('detail:评论落库了', commentNote?.body === '测试评论', JSON.stringify(detail.notes));

    const assigneesA = await listReconAssignees(tenantA.id, opA.id);
    check('listReconAssignees:含同租户的 opA2', assigneesA.some((o) => o.id === opA2.id));
    check('listReconAssignees:不含自己(opA)', !assigneesA.some((o) => o.id === opA.id));
    check('listReconAssignees:不含租户 B 的 opB', !assigneesA.some((o) => o.id === opB.id));

    // ── ④ 分页 + 角标计数(全集,不叠加筛选)──────────────────────────
    console.log('④ 分页与角标计数');
    const page1 = await listExceptions(tenantA.id, opA.id, { view: 'all', page: 1, pageSize: 5 });
    const page2 = await listExceptions(tenantA.id, opA.id, { view: 'all', page: 2, pageSize: 5 });
    check('分页:总数一致', page1.total === page2.total, `${page1.total} vs ${page2.total}`);
    check('分页:第一页与第二页不重叠', !page1.rows.some((r) => page2.rows.map((x) => x.id).includes(r.id)));

    const counts = await viewCounts(tenantA.id, opA.id);
    const directUnclaimed = await prisma.reconException.count({ where: { tenantId: tenantA.id, status: 'OPEN' } });
    check('viewCounts.unclaimed 与直接 count 一致', counts.unclaimed === directUnclaimed, `${counts.unclaimed} vs ${directUnclaimed}`);
    const directAll = await prisma.reconException.count({ where: { tenantId: tenantA.id } });
    check('viewCounts.all 与直接 count 一致', counts.all === directAll, `${counts.all} vs ${directAll}`);

    // ── ⑤ 附件(T33 第②段,战役「对账优化」)──────────────────────────
    console.log('⑤ 附件:同事务写入 · 5 种拒绝不留孤儿行 · 隔离 · 审计失败回滚(真调写评论函数,L-178)');
    const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    const PDF = Buffer.from('%PDF-1.4\n%%EOF');

    const { exception: exAttach } = await openOrRecur(baseInput({ dedupeKey: `dk-${stamp}-attach-happy` }));
    const noteCountBefore = await prisma.reconExceptionNote.count({ where: { exceptionId: exAttach.id } });
    await addNoteToException({
      tenantId: tenantA.id, exceptionId: exAttach.id, actor: opA.id, actorLabel: opA.email,
      body: '附上银行流水与关单截图',
      attachments: [
        { fileName: '流水.png', declaredMimeType: 'image/png', data: PNG },
        { fileName: '截图.pdf', declaredMimeType: 'application/pdf', data: PDF },
      ],
    });
    const detailWithAttach = await getExceptionDetail(tenantA.id, exAttach.id);
    const noteWithAttach = detailWithAttach.notes.find((n) => n.body === '附上银行流水与关单截图');
    check('附件:评论落库', !!noteWithAttach);
    check('附件:详情接口带出 2 个附件元信息', noteWithAttach?.attachments.length === 2, JSON.stringify(noteWithAttach?.attachments));
    const pngMeta = noteWithAttach?.attachments.find((a) => a.mimeType === 'image/png');
    const pdfMeta = noteWithAttach?.attachments.find((a) => a.mimeType === 'application/pdf');
    check('附件:PNG 元信息文件名/大小正确', pngMeta?.fileName === '流水.png' && pngMeta?.sizeBytes === PNG.length, JSON.stringify(pngMeta));
    check('附件:PDF 元信息文件名/大小正确', pdfMeta?.fileName === '截图.pdf' && pdfMeta?.sizeBytes === PDF.length, JSON.stringify(pdfMeta));

    const attachRows = await prisma.reconAttachment.findMany({ where: { exceptionId: exAttach.id } });
    check('附件:落库行数 = 2', attachRows.length === 2, String(attachRows.length));
    const pngRow = attachRows.find((r) => r.mimeType === 'image/png');
    check('附件:sha256 内容指纹与手算一致(读回的内容与原文件逐字节一致)',
      pngRow?.sha256 === crypto.createHash('sha256').update(PNG).digest('hex'), pngRow?.sha256);
    check('附件:data 字节与原文件一致', pngRow ? Buffer.from(pngRow.data).equals(PNG) : false);

    const uploadAudit = await prisma.auditLog.findFirst({
      where: { tenantId: tenantA.id, action: 'recon.attachment.uploaded', targetId: exAttach.id }, orderBy: { createdAt: 'desc' },
    });
    check('附件:一次上传写一条审计', !!uploadAudit);
    const uploadMeta = uploadAudit?.metadata as { attachments?: Array<{ fileName: string; sizeBytes: number; sha256: string }> } | undefined;
    check('附件:上传审计元数据带每个附件的名字/大小/指纹', uploadMeta?.attachments?.length === 2, JSON.stringify(uploadMeta));

    // 5 种拒绝:每种都要「原因可读」+「评论表与附件表都没多出行」。
    async function rejectCase(label: string, attachments: Parameters<typeof addNoteToException>[0]['attachments']) {
      const { exception: ex } = await openOrRecur(baseInput({ dedupeKey: `dk-${stamp}-reject-${label}` }));
      const notesBefore = await prisma.reconExceptionNote.count({ where: { exceptionId: ex.id } });
      const attachBefore = await prisma.reconAttachment.count({ where: { exceptionId: ex.id } });
      const err = await thrown(() => addNoteToException({
        tenantId: tenantA.id, exceptionId: ex.id, actor: opA.id, actorLabel: opA.email, body: `拒绝用例:${label}`, attachments,
      }));
      check(`附件拒绝 · ${label}:抛出 ReconAttachmentError 且原因可读`, err instanceof ReconAttachmentError && !!err.message, err?.message);
      const notesAfter = await prisma.reconExceptionNote.count({ where: { exceptionId: ex.id } });
      const attachAfter = await prisma.reconAttachment.count({ where: { exceptionId: ex.id } });
      check(`附件拒绝 · ${label}:评论表没多出行`, notesAfter === notesBefore, `${notesBefore} → ${notesAfter}`);
      check(`附件拒绝 · ${label}:附件表没多出行`, attachAfter === attachBefore, `${attachBefore} → ${attachAfter}`);
    }
    await rejectCase('5MB+1', [{ fileName: 'big.png', declaredMimeType: 'image/png', data: Buffer.concat([PNG.subarray(0, 8), Buffer.alloc(5 * 1024 * 1024 - 8 + 1)]) }]);
    await rejectCase('空文件', [{ fileName: 'empty.png', declaredMimeType: 'image/png', data: Buffer.alloc(0) }]);
    await rejectCase('第6个文件', Array.from({ length: 6 }, (_, i) => ({ fileName: `f${i}.png`, declaredMimeType: 'image/png', data: PNG })));
    await rejectCase('改名伪装', [{ fileName: 'evil.png', declaredMimeType: 'image/png', data: Buffer.from('not a real image, just renamed') }]);
    await rejectCase('声报与内容不符', [{ fileName: 'fake.png', declaredMimeType: 'image/png', data: PDF }]);

    // 隔离(取一份):租户 / 单号 / 附件号三者任一不符 → null。
    console.log('⑤ 附件隔离:取一份三重条件');
    const attId = pngRow!.id;
    const crossTenant = await getReconAttachment({ tenantId: tenantB.id, exceptionId: exAttach.id, attachmentId: attId });
    check('附件隔离:别的租户拿正确单号+附件号 → 取不到', crossTenant === null);
    const crossException = await getReconAttachment({ tenantId: tenantA.id, exceptionId: exMineOpen.id, attachmentId: attId });
    check('附件隔离:本租户但挂在别的单路径下 → 取不到', crossException === null);
    const positive = await getReconAttachment({ tenantId: tenantA.id, exceptionId: exAttach.id, attachmentId: attId });
    check('附件隔离:三者都对 → 正常取到(对照组)', positive?.id === attId);

    // 审计失败回滚(L-178:真调写评论函数,不许测试自己替业务回滚)。
    console.log('⑤ 上传审计写失败 → 整条评论(连同附件)回滚');
    const { exception: exAuditFail } = await openOrRecur(baseInput({ dedupeKey: `dk-${stamp}-attach-auditfail` }));
    _setAuditFailureForTest((action) => action === 'recon.attachment.uploaded');
    try {
      const auditErr = await thrown(() => addNoteToException({
        tenantId: tenantA.id, exceptionId: exAuditFail.id, actor: opA.id, actorLabel: opA.email,
        body: '这条评论不该落库', attachments: [{ fileName: '不该存在.png', declaredMimeType: 'image/png', data: PNG }],
      }));
      check('审计注入生效:真调写评论函数抛出 AuditInjectedFailure', auditErr instanceof AuditInjectedFailure, auditErr?.message);
    } finally {
      _setAuditFailureForTest(null);
    }
    const notesAfterAuditFail = await prisma.reconExceptionNote.count({ where: { exceptionId: exAuditFail.id, kind: 'comment' } });
    const attachAfterAuditFail = await prisma.reconAttachment.count({ where: { exceptionId: exAuditFail.id } });
    check('审计失败回滚:评论没有落库', notesAfterAuditFail === 0, String(notesAfterAuditFail));
    check('审计失败回滚:附件没有落库', attachAfterAuditFail === 0, String(attachAfterAuditFail));
  } finally {
    // no-op
  }

  console.log('收尾:删除夹具数据并回查残留');
  const allTenantIds = [tenantA.id, tenantB.id];
  await purgeTenants(allTenantIds);
  const leftoverException = await prisma.reconException.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverNote = await prisma.reconExceptionNote.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverAttachment = await prisma.reconAttachment.count({ where: { tenantId: { in: allTenantIds } } });
  const leftoverTenant = await prisma.tenant.count({ where: { id: { in: allTenantIds } } });
  check('收尾a ReconException 零残留', leftoverException === 0, `实际 ${leftoverException}`);
  check('收尾b ReconExceptionNote 零残留', leftoverNote === 0, `实际 ${leftoverNote}`);
  check('收尾b′ ReconAttachment 零残留', leftoverAttachment === 0, `实际 ${leftoverAttachment}`);
  check('收尾c 夹具租户本身也删干净了', leftoverTenant === 0, `实际 ${leftoverTenant}`);

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T4 差错台读侧 E2E');
