// 差错台 · HTTP 层 E2E(T4,战役「对账优化」)。只连 betting_test;
// 自建租户 + 自签会话(不依赖外部夹具),按 `BASE_URL` 打一个真在跑的实例
// (与 scripts/e2e-approval-wiring-http.ts 同一套写法,已登记进 scripts/test-rewards.mjs 的 httpSteps)。
//
// 单独手跑:BASE_URL=http://localhost:3101 node scripts/withTestEnv.mjs -- npx tsx scripts/e2e-recon-exceptions-http.ts
//
// ── 它证明什么(证伪目标②③④)────────────────────────────────────────────
// ② 批量操作:只许同维度同细类(混了整批拒绝、一张都不许被动)· 部分成功要逐张说明,
//    不许「全部成功/全部失败」一句话带过 · 需要复核的单子逐张进「待复核」,不是被静默直接关闭。
// ③ 「差错关单」驳回必须填原因,其余审批动作驳回不受影响(用 `user.adjust` 当对照组,
//    直接调审批内核的 `submitApproval` 建一条待审申请,不经过它自己的权限校验路由 ——
//    这里只是拿它当「另一类审批动作」的道具,不是在测 `user.adjust` 本身)。
// ④ 转派目标校验(D-453,T4 返修):跨租户操作员 / 不存在的 id / 没有 recon.manage 权限的操作员
//    三种各一条被拒绝,本租户持权限者成功——全部走真入口 `[id]/reassign`(单张)与
//    `bulk`(reassign 动作逐张调同一函数,不许测试自己重新判定一遍,L-178)。
// ⑤ 评论接口带着一个我们已经不认的旧字段仍然成功(T33 第①段:`ReconExceptionNote.attachments`
//    这个 Json 列已删除,`[id]/note` 的 zod 校验本就没声明 `attachments`,未声明字段被剥离、
//    不 400)——只断言评论正文落库,不再读这一列(它已经不存在)。
// ⑥ 差错单私有附件(T33 第②段):multipart 上传 + 私有读取接口走真 HTTP ——
//    响应头四项、图片 inline / PDF attachment、内容逐字节一致(sha256)、
//    公开读口 `/api/games/image/<附件号>` 读不到、四种隔离(未登录 / 跨租户 / 跨单 / 无权限)、
//    5 种拒绝在真实 multipart 解析下仍然「原因可读 + 评论表没多出行」、查看审计留痕。
import crypto from 'node:crypto';
import { prisma } from '../src/lib/prisma';
import { openOrRecur, type OpenOrRecurInput } from '../src/lib/reconExceptions';
import { submitApproval } from '../src/lib/approvals';
import { syncReviewOutcome } from '../src/lib/reconExceptions';
import { runE2E, trackTenant } from './e2eCleanup';
import { assertTestDb } from './assertTestDb';

assertTestDb();

const BASE = process.env.BASE_URL ?? 'http://localhost:3101';
const COOKIE = 'bs_admin_session';
const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

async function seedOperator(tenantId: string, perms: string[], tag: string) {
  const stamp = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const role = await prisma.adminRole.create({ data: { tenantId, name: `t4-${tag}-${stamp}`, permissions: perms } });
  const op = await prisma.operator.create({
    data: { tenantId, email: `t4-${tag}-${stamp}@e2e.local`, passwordHash: 'x'.repeat(60), name: `T4 ${tag}`, roleId: role.id, isSuper: false },
  });
  const token = crypto.randomBytes(32).toString('hex');
  await prisma.operatorSession.create({ data: { operatorId: op.id, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 3_600_000) } });
  return { op, token };
}

async function main() {
  const ping = await fetch(BASE).catch(() => null);
  if (!ping) throw new Error(`连不上 ${BASE} —— 先起一个指向 betting_test 的实例(PLATFORM_ADMIN_HOST= 置空)`);

  const stamp = Date.now();
  const t = await prisma.tenant.create({ data: { slug: `e2e-t4-http-${stamp}`, name: 'T4 差错台 HTTP E2E' } });
  trackTenant(t.id);
  const tenantId = t.id;

  const submitter = await seedOperator(tenantId, ['recon.manage'], 'submit');
  const approver = await seedOperator(tenantId, ['approvals.review', 'recon.manage'], 'approve');
  const noPerm = await seedOperator(tenantId, ['approvals.review'], 'noperm'); // 本租户在职,但没有 recon.manage
  const opA = { token: submitter.token, id: submitter.op.id, email: submitter.op.email };
  const opB = { token: approver.token, id: approver.op.id, email: approver.op.email };
  const opNoPerm = { id: noPerm.op.id, token: noPerm.token };

  // 第二个租户,只为④转派跨租户校验、⑥附件跨租户校验造一个「别的租户的操作员」
  const t2 = await prisma.tenant.create({ data: { slug: `e2e-t4-http-b-${stamp}`, name: 'T4 差错台 HTTP E2E · 租户B' } });
  trackTenant(t2.id);
  const otherTenantOp = await seedOperator(t2.id, ['recon.manage'], 'other-tenant');
  const opOtherTenant = { id: otherTenantOp.op.id, token: otherTenantOp.token };

  const cookieOf = (token: string) => `${COOKIE}=${token}`;
  async function call(path: string, opts: { method?: string; body?: unknown; as?: 'A' | 'B'; token?: string } = {}) {
    const token = opts.token ?? (opts.as === 'B' ? opB.token : opA.token);
    const isForm = opts.body instanceof FormData;
    const res = await fetch(`${BASE}${path}`, {
      method: opts.method ?? 'GET',
      headers: isForm ? { cookie: cookieOf(token) } : { 'content-type': 'application/json', cookie: cookieOf(token) },
      body: isForm ? (opts.body as FormData) : (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
    });
    const text = await res.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { /* 非 JSON,保留 text */ }
    return { status: res.status, json: json as Record<string, unknown> | null, text };
  }

  /** 读二进制响应(附件读取接口用):`res.text()` 会用 UTF-8 解码,拿不到原字节。 */
  async function callBinary(path: string, opts: { token?: string; noAuth?: boolean } = {}) {
    const headers: Record<string, string> = {};
    if (!opts.noAuth) headers.cookie = cookieOf(opts.token ?? opA.token);
    const res = await fetch(`${BASE}${path}`, { headers });
    const buf = Buffer.from(await res.arrayBuffer());
    return { status: res.status, headers: res.headers, buf };
  }

  const baseInput = (over: Partial<OpenOrRecurInput>): OpenOrRecurInput => ({
    tenantId, source: 'SYSTEM', dimension: 'D05', kind: 'amount_diff',
    dedupeKey: `dk-http-${stamp}-${Math.random().toString(36).slice(2)}`,
    oursSnapshot: { a: 1 }, theirsSnapshot: { b: 1 },
    diffMinor: 100n, diffUsdCents: 100n, diffUnit: 'USDT',
    actor: null, actorLabel: '系统',
    ...over,
  });

  // ── ② 批量:同维度同细类才许,混了整批拒绝 ──────────────────────────
  console.log('② 批量:同维度同细类');
  const { exception: b1 } = await openOrRecur(baseInput({}));
  const { exception: b2 } = await openOrRecur(baseInput({}));
  const { exception: bMismatch } = await openOrRecur(baseInput({ dimension: 'D08', kind: 'unidentified_inflow' }));

  const mixedResult = await call('/api/admin/reconciliation/exceptions/bulk', {
    method: 'POST', body: { action: 'claim', ids: [b1.id, b2.id, bMismatch.id] },
  });
  check('混维度/细类 → 整批拒绝(非 2xx 或 ok:false)', mixedResult.status >= 400 || mixedResult.json?.ok === false, JSON.stringify(mixedResult.json ?? mixedResult.text));
  const b1AfterMixed = await prisma.reconException.findUnique({ where: { id: b1.id } });
  check('整批拒绝后,批次里任何一张都没被动(仍是 OPEN)', b1AfterMixed?.status === 'OPEN', b1AfterMixed?.status);

  const okResult = await call('/api/admin/reconciliation/exceptions/bulk', {
    method: 'POST', body: { action: 'claim', ids: [b1.id, b2.id] },
  });
  check('同维度同细类 → 请求成功', okResult.status === 200, JSON.stringify(okResult.json));
  const data = okResult.json?.data as { results: Array<{ id: string; ok: boolean; status?: string }>; succeeded: number; failed: number } | undefined;
  check('同维度同细类 → 两张都成功且逐张有 status', !!data && data.succeeded === 2 && data.failed === 0
    && data.results.every((r) => r.ok && r.status === 'CLAIMED'), JSON.stringify(data));

  // ── ② 部分成功:批次里一张先被关闭,造出「有的行不通过」──────────────
  console.log('② 批量:部分成功逐张报告(不是「全部成功/全部失败」一句话)');
  const { exception: p1 } = await openOrRecur(baseInput({}));
  const { exception: p2 } = await openOrRecur(baseInput({}));
  // p2 先手工关掉,让它在批量关闭时必然失败(状态机不许对已关闭的单再关一次)
  await prisma.reconException.update({ where: { id: p2.id }, data: { status: 'CLOSED', closedAt: new Date(), closeReason: 'ESCALATED_TO_TECH' } });

  const partialResult = await call('/api/admin/reconciliation/exceptions/bulk', {
    method: 'POST',
    body: { action: 'close', ids: [p1.id, p2.id], reason: 'ESCALATED_TO_TECH', note: 'HTTP E2E 部分成功' },
  });
  check('部分成功:HTTP 请求本身是 200(不是整体报错)', partialResult.status === 200, JSON.stringify(partialResult.json));
  const partialData = partialResult.json?.data as { results: Array<{ id: string; ok: boolean; message: string }>; succeeded: number; failed: number } | undefined;
  check('部分成功:succeeded=1 failed=1(不是全成功也不是全失败)', partialData?.succeeded === 1 && partialData?.failed === 1, JSON.stringify(partialData));
  const p1Res = partialData?.results.find((r) => r.id === p1.id);
  const p2Res = partialData?.results.find((r) => r.id === p2.id);
  check('部分成功:p1 逐张标 ok:true', p1Res?.ok === true, JSON.stringify(p1Res));
  check('部分成功:p2 逐张标 ok:false 且带失败原因', p2Res?.ok === false && !!p2Res.message, JSON.stringify(p2Res));

  // ── ② 需要复核的单子:逐张进「待复核」,不是被静默直接关闭 ──────────
  console.log('② 批量关闭:需要复核的单子逐张进「待复核」');
  const { exception: normalSmall } = await openOrRecur(baseInput({ diffUsdCents: 500n })); // $5,远低于默认 $100 门槛,NORMAL 严重度 → 应直接关闭
  const { exception: critical } = await openOrRecur(baseInput({ dedupeKey: `dk-http-${stamp}-critical`, kind: 'ledger_link_missing', dimension: 'D20', diffUsdCents: 500n })); // ledger_link_missing 严重度固定 CRITICAL → 应进待复核

  const reviewBatch = await call('/api/admin/reconciliation/exceptions/bulk', {
    method: 'POST',
    body: { action: 'close', ids: [normalSmall.id], reason: 'CONFIRMED_UNRECOVERABLE', note: 'HTTP E2E 一般单确认不追回' },
  });
  const reviewData = reviewBatch.json?.data as { results: Array<{ id: string; ok: boolean; status?: string; message: string }> } | undefined;
  const normalRes = reviewData?.results.find((r) => r.id === normalSmall.id);
  check('一般单 · 差额低于门槛 → 直接关闭', normalRes?.ok === true && normalRes.status === 'CLOSED', JSON.stringify(normalRes));

  const criticalBatch = await call('/api/admin/reconciliation/exceptions/bulk', {
    method: 'POST',
    body: { action: 'close', ids: [critical.id], reason: 'CONFIRMED_UNRECOVERABLE', note: 'HTTP E2E 严重单确认不追回' },
  });
  const criticalData = criticalBatch.json?.data as { results: Array<{ id: string; ok: boolean; status?: string; message: string }> } | undefined;
  const criticalRes = criticalData?.results.find((r) => r.id === critical.id);
  check('严重单 → 不直接关闭,进待复核(不是被静默关掉)', criticalRes?.ok === true && criticalRes.status === 'PENDING_REVIEW', JSON.stringify(criticalRes));
  const criticalRow = await prisma.reconException.findUnique({ where: { id: critical.id } });
  check('严重单落库状态确实是 PENDING_REVIEW,且挂了 reviewApprovalId', criticalRow?.status === 'PENDING_REVIEW' && !!criticalRow.reviewApprovalId,
    `${criticalRow?.status} / ${criticalRow?.reviewApprovalId}`);

  // ── ③ 差错关单驳回必须填原因;其余动作不受影响 ──────────────────────
  console.log('③ 审批驳回原因:差错关单必填,其余动作不受影响');
  const rejectNoReason = await call('/api/admin/approvals', {
    method: 'POST', as: 'B',
    body: { action: 'reject', id: criticalRow!.reviewApprovalId },
  });
  check('差错关单驳回不填原因 → 拒绝(400)', rejectNoReason.status === 400, JSON.stringify(rejectNoReason.json));
  const criticalAfterRejectNoReason = await prisma.reconException.findUnique({ where: { id: critical.id } });
  check('驳回被拒绝后,单子仍留在待复核(没有被误驳回)', criticalAfterRejectNoReason?.status === 'PENDING_REVIEW', criticalAfterRejectNoReason?.status);

  const rejectWithReason = await call('/api/admin/approvals', {
    method: 'POST', as: 'B',
    body: { action: 'reject', id: criticalRow!.reviewApprovalId, reason: 'HTTP E2E 驳回原因:证据不足' },
  });
  check('差错关单驳回填了原因 → 成功', rejectWithReason.status === 200, JSON.stringify(rejectWithReason.json));
  // T41:驳回接口返回时差错单**已经**回到「处理中」(审批内核驳回落库后调 `recon.exceptionClose.onRejected`
  // → 单张同步函数 `syncReviewOutcome`);此前要等升级任务(最长约 10 分钟)。
  const criticalAfterReject = await prisma.reconException.findUnique({ where: { id: critical.id } });
  check('驳回接口返回时,单子已经回到处理中(CLAIMED),不等升级任务', criticalAfterReject?.status === 'CLAIMED', criticalAfterReject?.status);
  const rejectNotes = await prisma.reconExceptionNote.findMany({ where: { tenantId, exceptionId: critical.id }, select: { body: true } });
  check('时间线当场有一条带驳回原因的「复核未通过」', rejectNotes.filter((n) => n.body === '复核未通过,退回处理中:HTTP E2E 驳回原因:证据不足').length === 1,
    JSON.stringify(rejectNotes.map((n) => n.body)));
  const syncedAgain = await syncReviewOutcome(tenantId, critical.id);
  check('单张同步函数(升级任务兜底那一路)再调一次不再重复处理(返回 false)', syncedAgain === false);

  // 对照组:另一类审批动作(user.adjust)驳回不填原因应当照常成功,证明本次改动只影响 recon.exceptionClose 一类。
  const player = await prisma.user.create({
    data: { tenantId, username: `t4http-player-${stamp}`, passwordHash: 'x'.repeat(60) },
  });
  const adjustSubmit = await submitApproval({
    tenantId, actionKey: 'user.adjust',
    payload: { userId: player.id, username: player.username, currency: 'USD', amount: '1.00', opRef: `t4http-${stamp}`, reason: 'HTTP E2E 对照组' },
    targetId: player.id, operatorId: opA.id, operatorLabel: opA.email,
  });
  const adjustRow = await prisma.approvalRequest.findFirst({ where: { tenantId, actionKey: 'user.adjust', requestedBy: opA.id }, orderBy: { createdAt: 'desc' } });
  check('对照组:user.adjust 审批单已建', !!adjustRow && adjustRow.id === adjustSubmit.id);
  const adjustReject = await call('/api/admin/approvals', {
    method: 'POST', as: 'B',
    body: { action: 'reject', id: adjustSubmit.id },
  });
  check('对照组:user.adjust 驳回不填原因 → 仍然成功(只有差错关单必填)', adjustReject.status === 200, JSON.stringify(adjustReject.json));

  // ── ④ 转派目标校验(D-453,T4 返修):跨租户 / 不存在 / 无权限 三种各一条被拒,
  //    本租户持权限者成功。全部经真入口(单张 [id]/reassign,bulk 的 reassign 动作)。
  console.log('④ 转派目标校验:跨租户 / 不存在 / 无权限 → 拒绝,本租户持权限者 → 成功');
  const { exception: r1 } = await openOrRecur(baseInput({ dedupeKey: `dk-http-${stamp}-reassign1` }));
  await call(`/api/admin/reconciliation/exceptions/${r1.id}/claim`, { method: 'POST' }); // opA 认领,拿到 CLAIMED 才能转派

  const reassignToOtherTenant = await call(`/api/admin/reconciliation/exceptions/${r1.id}/reassign`, {
    method: 'POST', body: { newAssigneeId: opOtherTenant.id },
  });
  check('转派给别的租户的操作员 → 拒绝', reassignToOtherTenant.status >= 400 || reassignToOtherTenant.json?.ok === false,
    JSON.stringify(reassignToOtherTenant.json));
  let r1Row = await prisma.reconException.findUnique({ where: { id: r1.id } });
  check('拒绝后,认领人没被改动', r1Row?.assigneeId === opA.id, String(r1Row?.assigneeId));

  const reassignToMissing = await call(`/api/admin/reconciliation/exceptions/${r1.id}/reassign`, {
    method: 'POST', body: { newAssigneeId: `no-such-operator-${stamp}` },
  });
  check('转派给不存在的 id → 拒绝', reassignToMissing.status >= 400 || reassignToMissing.json?.ok === false,
    JSON.stringify(reassignToMissing.json));
  r1Row = await prisma.reconException.findUnique({ where: { id: r1.id } });
  check('拒绝后,认领人仍没被改动', r1Row?.assigneeId === opA.id, String(r1Row?.assigneeId));

  const reassignToNoPerm = await call(`/api/admin/reconciliation/exceptions/${r1.id}/reassign`, {
    method: 'POST', body: { newAssigneeId: opNoPerm.id },
  });
  check('转派给本租户在职但没有 recon.manage 的操作员 → 拒绝', reassignToNoPerm.status >= 400 || reassignToNoPerm.json?.ok === false,
    JSON.stringify(reassignToNoPerm.json));
  r1Row = await prisma.reconException.findUnique({ where: { id: r1.id } });
  check('拒绝后,认领人仍没被改动', r1Row?.assigneeId === opA.id, String(r1Row?.assigneeId));

  const reassignOk = await call(`/api/admin/reconciliation/exceptions/${r1.id}/reassign`, {
    method: 'POST', body: { newAssigneeId: opB.id },
  });
  check('转派给本租户在职且持有 recon.manage 的操作员 → 成功', reassignOk.status === 200, JSON.stringify(reassignOk.json));
  r1Row = await prisma.reconException.findUnique({ where: { id: r1.id } });
  check('成功后,认领人确实改成了目标操作员', r1Row?.assigneeId === opB.id, String(r1Row?.assigneeId));

  // 同一条校验必须挂在 bulk 的 reassign 动作上(它逐张调同一个 reassignException,不是另判一遍)
  const { exception: r2 } = await openOrRecur(baseInput({ dedupeKey: `dk-http-${stamp}-reassign2` }));
  await call(`/api/admin/reconciliation/exceptions/${r2.id}/claim`, { method: 'POST' });
  const bulkReassignBad = await call('/api/admin/reconciliation/exceptions/bulk', {
    method: 'POST', body: { action: 'reassign', ids: [r2.id], newAssigneeId: opNoPerm.id },
  });
  const bulkReassignBadData = bulkReassignBad.json?.data as { results: Array<{ id: string; ok: boolean; message: string }> } | undefined;
  const bulkReassignBadRes = bulkReassignBadData?.results.find((r) => r.id === r2.id);
  check('批量转派给无权限的操作员 → 该张逐张标 ok:false', bulkReassignBadRes?.ok === false && !!bulkReassignBadRes.message,
    JSON.stringify(bulkReassignBadRes));
  const r2Row = await prisma.reconException.findUnique({ where: { id: r2.id } });
  check('批量转派被拒绝后,认领人没被改动', r2Row?.assigneeId === opA.id, String(r2Row?.assigneeId));

  // ── ⑤ 评论接口带着一个我们已经不认的旧字段仍然成功(T33 第①段:`attachments` 列已删除)。
  console.log('⑤ 带 attachments 字段的评论请求仍成功、评论落库');
  const { exception: r5 } = await openOrRecur(baseInput({ dedupeKey: `dk-http-${stamp}-note-attach` }));
  const noteWithAttachments = await call(`/api/admin/reconciliation/exceptions/${r5.id}/note`, {
    method: 'POST',
    body: { body: 'HTTP E2E 评论:附带一个我们已经不认的 attachments 字段', attachments: [{ id: 'evil', url: 'https://evil.example/x' }] },
  });
  check('带 attachments 的评论请求 → 仍然成功(未声明字段被忽略,不 400)', noteWithAttachments.status === 200, JSON.stringify(noteWithAttachments.json));
  const r5Note = await prisma.reconExceptionNote.findFirst({ where: { exceptionId: r5.id, kind: 'comment' }, orderBy: { createdAt: 'desc' } });
  check('评论内容确实落库了', r5Note?.body === 'HTTP E2E 评论:附带一个我们已经不认的 attachments 字段', r5Note?.body);

  // ── ⑥ 差错单私有附件(T33 第②段)——真 HTTP,不是服务层单测 ─────────────
  console.log('⑥ 附件:上传 + 私有读取(响应头 / 逐字节一致 / 隔离 / 拒绝 / 公开读口读不到 / 查看审计)');
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const PDF = Buffer.from([
    '%PDF-1.4', '1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj', '2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj',
    '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj', 'trailer<</Size 4/Root 1 0 R>>', '%%EOF',
  ].join('\n'));
  const fileOf = (name: string, mime: string, data: Buffer) => new File([data], name, { type: mime });
  const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');

  const { exception: exH } = await openOrRecur(baseInput({ dedupeKey: `dk-http-${stamp}-attach` }));
  const uploadForm = new FormData();
  uploadForm.append('body', 'HTTP E2E:附上截图与流水 PDF');
  uploadForm.append('file', fileOf('截图.png', 'image/png', PNG));
  uploadForm.append('file', fileOf('流水.pdf', 'application/pdf', PDF));
  const uploadRes = await call(`/api/admin/reconciliation/exceptions/${exH.id}/note`, { method: 'POST', body: uploadForm });
  check('⑥ multipart 上传评论 + 2 附件 → 成功', uploadRes.status === 200, JSON.stringify(uploadRes.json));

  const detailH = await call(`/api/admin/reconciliation/exceptions/${exH.id}`);
  type NoteWithAttach = { body: string; attachments: Array<{ id: string; fileName: string; mimeType: string; sizeBytes: number }> };
  const detailData = detailH.json?.data as { notes: NoteWithAttach[] } | undefined;
  const noteH = detailData?.notes.find((n) => n.body === 'HTTP E2E:附上截图与流水 PDF');
  check('⑥ 详情接口带出 2 个附件元信息', noteH?.attachments.length === 2, JSON.stringify(noteH));
  const pngId = noteH?.attachments.find((a) => a.mimeType === 'image/png')?.id;
  const pdfId = noteH?.attachments.find((a) => a.mimeType === 'application/pdf')?.id;
  check('⑥ 拿到 PNG / PDF 两个附件号', !!pngId && !!pdfId, `${pngId} / ${pdfId}`);

  const pngRead = await callBinary(`/api/admin/reconciliation/exceptions/${exH.id}/attachments/${pngId}`);
  check('⑥ 读取 PNG → 200', pngRead.status === 200, String(pngRead.status));
  check('⑥ 读取 PNG → 内容与原文件逐字节一致(sha256)', sha(pngRead.buf) === sha(PNG));
  check('⑥ 响应头 · content-type = image/png', pngRead.headers.get('content-type') === 'image/png', pngRead.headers.get('content-type') ?? '');
  check('⑥ 响应头 · cache-control', pngRead.headers.get('cache-control') === 'private, no-store', pngRead.headers.get('cache-control') ?? '');
  check('⑥ 响应头 · x-content-type-options', pngRead.headers.get('x-content-type-options') === 'nosniff', pngRead.headers.get('x-content-type-options') ?? '');
  check('⑥ 响应头 · content-security-policy', (pngRead.headers.get('content-security-policy') ?? '').includes("default-src 'none'"), pngRead.headers.get('content-security-policy') ?? '');
  check('⑥ 响应头 · 图片 Content-Disposition = inline', (pngRead.headers.get('content-disposition') ?? '').startsWith('inline'), pngRead.headers.get('content-disposition') ?? '');

  const pdfRead = await callBinary(`/api/admin/reconciliation/exceptions/${exH.id}/attachments/${pdfId}`);
  check('⑥ 读取 PDF → 200', pdfRead.status === 200, String(pdfRead.status));
  check('⑥ 读取 PDF → 内容与原文件逐字节一致(sha256)', sha(pdfRead.buf) === sha(PDF));
  check('⑥ 响应头 · PDF Content-Disposition = attachment', (pdfRead.headers.get('content-disposition') ?? '').startsWith('attachment'), pdfRead.headers.get('content-disposition') ?? '');

  // 两张表不相通:公开读口读不到私有附件
  const publicRead = await fetch(`${BASE}/api/games/image/${pngId}`);
  check('⑥ 公开读口 /api/games/image/<附件号> 读不到', publicRead.status === 404, String(publicRead.status));

  // 隔离:未登录 / 跨租户 / 跨单 / 无权限(§4 四条证伪)
  console.log('⑥ 隔离:未登录 / 跨租户 / 跨单 / 无权限');
  const noAuth = await callBinary(`/api/admin/reconciliation/exceptions/${exH.id}/attachments/${pngId}`, { noAuth: true });
  check('⑥ 未登录 → 401', noAuth.status === 401, String(noAuth.status));

  const crossTenant = await callBinary(`/api/admin/reconciliation/exceptions/${exH.id}/attachments/${pngId}`, { token: opOtherTenant.token });
  check('⑥ 别的租户拿正确单号 + 附件号 → 404「附件不存在」', crossTenant.status === 404, String(crossTenant.status));

  const { exception: exH2 } = await openOrRecur(baseInput({ dedupeKey: `dk-http-${stamp}-attach-other-ex` }));
  const crossException = await callBinary(`/api/admin/reconciliation/exceptions/${exH2.id}/attachments/${pngId}`, { token: opA.token });
  check('⑥ 本租户但附件号挂在别的单路径下 → 404', crossException.status === 404, String(crossException.status));

  const noPermRead = await callBinary(`/api/admin/reconciliation/exceptions/${exH.id}/attachments/${pngId}`, { token: opNoPerm.token });
  check('⑥ 本租户但没有 recon.manage → 权限拒绝码(不是 404)', noPermRead.status === 403, String(noPermRead.status));

  // 查看审计:上面两次成功读取(pngRead / pdfRead)各留一条,失败的四次(未登录/跨租户/跨单/无权限)一条都不留
  const viewAudits = await prisma.auditLog.findMany({ where: { tenantId, action: 'recon.attachment.viewed', targetId: exH.id } });
  check('⑥ 查看审计:两次成功读取各留一条(失败的不留)', viewAudits.length === 2, String(viewAudits.length));

  // 5 种拒绝(真 multipart 解析,不是服务层单测):原因可读 + 评论表没多出行
  console.log('⑥ 5 种拒绝(真 multipart):原因可读 + 评论表没多出行');
  async function rejectMultipart(label: string, build: (form: FormData) => void) {
    const { exception: ex } = await openOrRecur(baseInput({ dedupeKey: `dk-http-${stamp}-reject-${label}` }));
    const before = await prisma.reconExceptionNote.count({ where: { exceptionId: ex.id } });
    const form = new FormData();
    form.append('body', `HTTP 拒绝用例:${label}`);
    build(form);
    const res = await call(`/api/admin/reconciliation/exceptions/${ex.id}/note`, { method: 'POST', body: form });
    check(`⑥ 拒绝 · ${label}:非 2xx 或 ok:false`, res.status >= 400 || res.json?.ok === false, JSON.stringify(res.json));
    const after = await prisma.reconExceptionNote.count({ where: { exceptionId: ex.id } });
    check(`⑥ 拒绝 · ${label}:评论表没多出行`, after === before, `${before} → ${after}`);
  }
  const bigPng = Buffer.concat([PNG.subarray(0, 8), Buffer.alloc(5 * 1024 * 1024 - 8 + 1)]);
  await rejectMultipart('5MB+1', (f) => f.append('file', fileOf('big.png', 'image/png', bigPng)));
  await rejectMultipart('空文件', (f) => f.append('file', fileOf('empty.png', 'image/png', Buffer.alloc(0))));
  await rejectMultipart('第6个文件', (f) => { for (let i = 0; i < 6; i++) f.append('file', fileOf(`f${i}.png`, 'image/png', PNG)); });
  await rejectMultipart('改名伪装', (f) => f.append('file', fileOf('evil.png', 'image/png', Buffer.from('not a real image'))));
  await rejectMultipart('声报与内容不符', (f) => f.append('file', fileOf('fake.png', 'image/png', PDF)));

  console.log(failed ? '\n❌ 有失败' : '\n全部通过');
  if (failed) process.exitCode = 1;
}

runE2E(main, 'T4 差错台 HTTP E2E');
