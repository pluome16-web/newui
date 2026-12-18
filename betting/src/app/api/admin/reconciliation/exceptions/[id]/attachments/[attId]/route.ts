import { adminScope } from '@/lib/adminScope';
import { writeAuditBestEffort } from '@/lib/audit';
import {
  getReconAttachment, reconAttachmentDisposition, RECON_ATTACHMENT_STATIC_HEADERS,
  ReconAttachmentNotFoundError,
} from '@/lib/reconExceptionAttachments';
import { handleError } from '@/lib/api';

/**
 * 差错单私有附件的读取(T33 第②段,战役「对账优化」)。**默认拒绝**:登录 + 租户 +
 * 所属单三者必须同时对上,任一不符一律 404「附件不存在」,不区分「有但你看不了」
 * (PRD §3.2)。与 `/api/games/image/[id]`(公开、强缓存)刻意不共用读口。
 *
 * 查看审计**尽力而为**(`writeAuditBestEffort`)——查看不改任何数据,因审计抖动挡住运营
 * 看凭证的代价大于少一条查看记录(PRD §10);上传审计走的是 `writeAudit(…, tx)`,与业务
 * 同生同死,两者刻意不对称。
 */
export async function GET(_req: Request, { params }: { params: { id: string; attId: string } }) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const tenantId = operator.tenantId!;
    const row = await getReconAttachment({ tenantId, exceptionId: params.id, attachmentId: params.attId });
    if (!row) throw new ReconAttachmentNotFoundError();

    await writeAuditBestEffort({
      tenantId, actorLabel: operator.email, action: 'recon.attachment.viewed',
      targetType: 'ReconException', targetId: params.id,
      metadata: { attachmentId: row.id, fileName: row.fileName },
    });

    return new Response(new Uint8Array(row.data), {
      headers: {
        'content-type': row.mimeType,
        ...RECON_ATTACHMENT_STATIC_HEADERS,
        'content-disposition': reconAttachmentDisposition(row.mimeType, row.fileName),
      },
    });
  } catch (e) {
    return handleError(e);
  }
}
