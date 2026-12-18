import 'server-only';
import { prisma } from './prisma';
import { DomainError } from './domainError';

/**
 * 图片上传的**校验拒绝**(格式 / 体积 / 空文件 / 没带文件)。消息是写给运营看的人话,必须原样透出。
 * 原来这里抛裸 `Error`,接口层当成未预期异常 → 运营传了张 700KB 的图,看到的是「服务器错误,请稍后重试」
 * 而不是「图片过大,限制 600KB 以内」(2026-09-20 厂商首页图上传实机撞到;Banner / 站点 logo / 游戏卡图三处调用方同病)。
 */
export class ImageUploadError extends DomainError {}

const ALLOWED_MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);

/**
 * 「空文件 / 超体积」校验的共用判断(T33,战役「对账优化」,PRD §0「扩展(抽出共用)」)。
 * **纯函数,不抛错、不知道调用方要什么文案** —— 每个调用方(本文件、
 * `reconExceptionAttachments.ts`)按自己的错误类型与文案组织 `throw`,所以游戏图片这边
 * 的行为与报错文案可以一字不变(见下面 `saveImageFile`),差错附件那边的文案（含文件名、
 * 5MB 而不是 KB 档位）也不用迁就这边的措辞。
 */
export type FileSizeCheck = 'ok' | 'empty' | 'too_large';
export function checkFileSize(sizeBytes: number, maxBytes: number): FileSizeCheck {
  if (sizeBytes === 0) return 'empty';
  if (sizeBytes > maxBytes) return 'too_large';
  return 'ok';
}

// 解析并校验上传的图片(multipart/form-data 的 "file" 字段),通过则新建一行
// GameImage(通用图片存储:游戏卡片图 + Banner 图共用;替换即新建,旧行不复用 id,
// 见 games.ts 的 imageUrlFor 注释)。校验失败抛人类可读 Error,调用方 catch 转 jsonError。
// maxKb:游戏卡片缩略图默认 500KB;Banner 大图可放宽(调用方指定)。
export async function saveUploadedGameImage(req: Request, opts: { maxKb?: number } = {}): Promise<string> {
  const maxBytes = (opts.maxKb ?? 500) * 1024;
  const form = await req.formData();
  return saveImageFile(form.get('file'), maxBytes);
}

/** 「600KB」/「5MB」:整兆的写兆(5120KB 读起来不如 5MB 直观),其余写 KB。 */
function sizeLimitLabel(maxBytes: number): string {
  const kb = Math.floor(maxBytes / 1024);
  return kb >= 1024 && kb % 1024 === 0 ? `${kb / 1024}MB` : `${kb}KB`;
}

// 表单已在调用方解析时用这个(同一份校验逻辑,避免双读 body)。
export async function saveImageFile(file: FormDataEntryValue | null, maxBytes = 500 * 1024): Promise<string> {
  if (!(file instanceof File)) throw new ImageUploadError('缺少图片文件');
  if (!ALLOWED_MIME.has(file.type)) throw new ImageUploadError('仅支持 PNG / JPEG / WebP 格式');
  const sizeCheck = checkFileSize(file.size, maxBytes);
  if (sizeCheck === 'empty') throw new ImageUploadError('图片为空');
  if (sizeCheck === 'too_large') throw new ImageUploadError(`图片过大,限制 ${sizeLimitLabel(maxBytes)} 以内`);

  const buf = Buffer.from(await file.arrayBuffer());
  const row = await prisma.gameImage.create({ data: { data: buf, mimeType: file.type } });
  return row.id;
}
