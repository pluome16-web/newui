import 'server-only';
import crypto from 'node:crypto';
import { prisma } from './prisma';
import { DomainError } from './domainError';
import { checkFileSize } from './gameImage';

/**
 * 差错单私有附件 · 校验与读取(T33 第②段,战役「对账优化」)。**`server-only`**;命名带
 * `reconException` 前缀,进 `test/reconExceptionImportGuard.test.ts` 的扫描面 —— 与其余
 * `reconException*.ts` 同一条铁律,禁止(哪怕间接)import 记账执行层。
 *
 * 校验函数本身是**纯逻辑**(不查库、不依赖请求上下文),文件顶部的 `server-only` 只因为
 * 文件里还有一个查库的「取一份」函数(`getReconAttachment`)。测试直接 import 这些纯函数
 * 逐格断言,不用起数据库、不用起服务(PRD §8「先证明测量工具是对的」)。
 *
 * **空文件 / 超体积**的判断复用 `gameImage.ts` 的 `checkFileSize`(PRD §0「扩展(抽出共用)」)
 * ——那是个不抛错、不知道调用方要什么文案的纯判断,所以游戏图片那边的错误类型与文案
 * (`ImageUploadError` / `图片为空` / `图片过大,限制 …`)一字不变,本文件按自己的
 * `ReconAttachmentError` 与措辞(带文件名、5MB 档位)另行组织。**存储与读口不复用**
 * (见 PRD §0):`GameImage` 是公开读口、强缓存一年的通用图片桶,私有证据不进那张表;
 * 本文件另加游戏图片没有的一条 ——「按文件头判真实类型」。
 */

export class ReconAttachmentError extends DomainError {}
/** 取不到:租户 / 单号 / 附件号三者任一不符,一律回这一句,不区分「有但你看不了」。 */
export class ReconAttachmentNotFoundError extends ReconAttachmentError {
  constructor(message = '附件不存在') { super(message, 404); }
}

/** 单个附件体积上限:5MB(5 × 1024 × 1024 字节),等号放行。 */
export const RECON_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;
/** 一条评论最多附带的附件数。 */
export const RECON_ATTACHMENT_MAX_COUNT = 5;
/** 清洗后的文件名最长字数。 */
export const RECON_ATTACHMENT_MAX_FILENAME_LEN = 120;

export type ReconAttachmentMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'application/pdf';

const RECON_ATTACHMENT_EXT: Record<ReconAttachmentMime, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'application/pdf': 'pdf',
};

/**
 * 按文件头判真实类型(不信浏览器声报的 `type`)。只认四种,四种之外(含伪装成这四种
 * 之一的任意文件)返回 `null`,调用方据此拒绝。
 * PNG `89 50 4E 47 0D 0A 1A 0A` · JPEG `FF D8 FF` · WebP `RIFF????WEBP` · PDF `%PDF-`。
 */
export function detectReconAttachmentMime(data: Buffer): ReconAttachmentMime | null {
  if (
    data.length >= 8 && data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47 &&
    data[4] === 0x0d && data[5] === 0x0a && data[6] === 0x1a && data[7] === 0x0a
  ) return 'image/png';
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg';
  if (data.length >= 12 && data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (data.length >= 5 && data.toString('latin1', 0, 5) === '%PDF-') return 'application/pdf';
  return null;
}

/** 文件名清洗:去路径(正反斜杠前缀)· 去控制字符(0x00–0x1F、0x7F)· 最长 120 字;清空后给占位名。 */
export function sanitizeReconAttachmentFileName(raw: string): string {
  const base = raw.replace(/^.*[\\/]/, '');
  // eslint-disable-next-line no-control-regex -- 就是要去控制字符,注释豁免见文件头部说明
  const noControl = base.replace(/[\u0000-\u001f\u007f]/g, '');
  const trimmed = noControl.trim();
  const named = trimmed.length > 0 ? trimmed : '未命名文件';
  return named.length > RECON_ATTACHMENT_MAX_FILENAME_LEN ? named.slice(0, RECON_ATTACHMENT_MAX_FILENAME_LEN) : named;
}

/** 一条评论最多 5 个附件,超出抛错(消息给运营看,原样透出)。 */
export function assertReconAttachmentCount(count: number): void {
  if (count > RECON_ATTACHMENT_MAX_COUNT) {
    throw new ReconAttachmentError(`一条评论最多附带 ${RECON_ATTACHMENT_MAX_COUNT} 个附件`);
  }
}

/** 校验前的原始输入(客户端声报的文件名 / MIME + 原始字节)。 */
export interface ReconAttachmentRawInput { fileName: string; declaredMimeType: string; data: Buffer }
/** 校验通过、可以落库的行(`sha256` 只用于日后证明「文件没被动过」,不用于去重)。 */
export interface ReconAttachmentValidated {
  fileName: string; mimeType: ReconAttachmentMime; sizeBytes: number; sha256: string; data: Buffer;
}

/** 单个文件的全部校验:空文件 → 超体积 → 真实类型不在四种之内 → 与声报类型不符。任一不过抛错。 */
export function validateReconAttachment(input: ReconAttachmentRawInput): ReconAttachmentValidated {
  const fileName = sanitizeReconAttachmentFileName(input.fileName);
  const sizeCheck = checkFileSize(input.data.length, RECON_ATTACHMENT_MAX_BYTES);
  if (sizeCheck === 'empty') throw new ReconAttachmentError(`附件「${fileName}」是空文件`);
  if (sizeCheck === 'too_large') throw new ReconAttachmentError(`附件「${fileName}」超过 5MB 限制`);
  const real = detectReconAttachmentMime(input.data);
  if (!real) throw new ReconAttachmentError(`附件「${fileName}」不是受支持的格式(仅支持 PNG / JPEG / WebP / PDF)`);
  if (real !== input.declaredMimeType) throw new ReconAttachmentError(`附件「${fileName}」的实际内容与声明的类型不符`);
  const sha256 = crypto.createHash('sha256').update(input.data).digest('hex');
  return { fileName, mimeType: real, sizeBytes: input.data.length, sha256, data: input.data };
}

/** 一次上传的全部文件:先判个数,再逐个校验;任一步失败即抛,调用方据此不写任何东西(PRD §3.1)。 */
export function validateReconAttachments(inputs: ReconAttachmentRawInput[]): ReconAttachmentValidated[] {
  assertReconAttachmentCount(inputs.length);
  return inputs.map(validateReconAttachment);
}

/** 读取响应头(PRD §3.2):图片 `inline`,PDF `attachment`,文件名按 RFC 5987 编码。 */
export function reconAttachmentDisposition(mimeType: string, fileName: string): string {
  const disposition = mimeType === 'application/pdf' ? 'attachment' : 'inline';
  const ext = RECON_ATTACHMENT_EXT[mimeType as ReconAttachmentMime] ?? 'bin';
  return `${disposition}; filename="attachment.${ext}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

/** 读取响应的另外三项固定头(第四项 `Content-Disposition` 由 `reconAttachmentDisposition` 单独给,因为它依赖 mimeType/fileName)。 */
export const RECON_ATTACHMENT_STATIC_HEADERS = {
  'cache-control': 'private, no-store',
  'x-content-type-options': 'nosniff',
  'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
} as const;

/** 取一份:租户 + 单 + 附件三者都要对上,任一不符返回 `null`(调用方翻成 404「附件不存在」)。 */
export async function getReconAttachment(params: { tenantId: string; exceptionId: string; attachmentId: string }) {
  return prisma.reconAttachment.findFirst({
    where: { id: params.attachmentId, tenantId: params.tenantId, exceptionId: params.exceptionId },
  });
}
