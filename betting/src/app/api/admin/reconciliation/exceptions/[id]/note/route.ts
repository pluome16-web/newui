import { z } from 'zod';
import { adminScope } from '@/lib/adminScope';
import { addNoteToException } from '@/lib/reconExceptions';
import type { ReconAttachmentRawInput } from '@/lib/reconExceptionAttachments';
import { jsonOk, jsonError, handleError } from '@/lib/api';

/**
 * 评论 + 可选附件(T33 第②段,战役「对账优化」)。收两种请求体:
 * - `multipart/form-data`:正文字段 `body` + 最多 5 个 `file` 字段,一次请求同时提交评论与附件
 *   (PRD §3.1「不做先传文件、再引用的两步走」)。
 * - `application/json`(旧调用方 / 纯文字评论):`{ body }`。带着一个我们已经不认的旧字段
 *   `attachments`(D-453 时期的留位入参)仍然成功 —— zod 默认剥离未声明的键,不报错、不 400,
 *   因为评论主体依然有效,不该因为客户端带了个旧字段就整条拒绝;这条路径**不收文件**。
 */
const jsonSchema = z.object({
  body: z.string().min(1),
});

/** 从 multipart 表单里取出全部 `file` 字段,转成未校验的原始输入(真正的校验在 `addNoteToException` 里跑)。 */
async function attachmentsFromForm(form: FormData): Promise<ReconAttachmentRawInput[]> {
  const files = form.getAll('file').filter((f): f is File => f instanceof File);
  return Promise.all(files.map(async (f) => ({
    fileName: f.name, declaredMimeType: f.type, data: Buffer.from(await f.arrayBuffer()),
  })));
}

export async function POST(req: Request, { params }: { params: { id: string } }) {
  try {
    const { operator } = await adminScope('recon.manage', { tenantOnly: true });
    const contentType = req.headers.get('content-type') ?? '';
    let body: string;
    let attachments: ReconAttachmentRawInput[] | undefined;
    if (contentType.includes('multipart/form-data')) {
      const form = await req.formData();
      const rawBody = form.get('body');
      body = typeof rawBody === 'string' ? rawBody : '';
      const files = await attachmentsFromForm(form);
      if (files.length > 0) attachments = files;
    } else {
      const parsed = jsonSchema.safeParse(await req.json());
      if (!parsed.success) return jsonError(parsed.error.issues[0]?.message ?? '请填写评论内容');
      body = parsed.data.body;
    }
    const row = await addNoteToException({
      tenantId: operator.tenantId!, exceptionId: params.id, actor: operator.id, actorLabel: operator.email,
      body, attachments,
    });
    return jsonOk({ status: row.status });
  } catch (e) {
    return handleError(e);
  }
}
