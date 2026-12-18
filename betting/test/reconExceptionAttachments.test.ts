import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  detectReconAttachmentMime, sanitizeReconAttachmentFileName, assertReconAttachmentCount,
  validateReconAttachment, validateReconAttachments, reconAttachmentDisposition,
  RECON_ATTACHMENT_MAX_BYTES, RECON_ATTACHMENT_MAX_FILENAME_LEN,
  ReconAttachmentError,
} from '../src/lib/reconExceptionAttachments';

/**
 * 差错单私有附件 · 纯函数校验(T33 第②段,战役「对账优化」)。「先证明测量工具是对的」
 * (PRD §8):逐格单独断言,不合成「至少一项」——每种真实类型、每种伪装、每条体积/个数/
 * 文件名边界各自成一条 `test`,任何一格坏了报错要点得出是哪一格。
 */

// 真实文件头样本(判断只看头部字节,不需要是完整有效文件)。
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0, 0, 0, 0]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP'), Buffer.from([0, 0])]);
const PDF = Buffer.from('%PDF-1.4\n%%EOF');

// ── 判型:四种真实类型各一格 ─────────────────────────────────────────────
test('判型 · PNG 文件头识别为 image/png', () => {
  assert.equal(detectReconAttachmentMime(PNG), 'image/png');
});
test('判型 · JPEG 文件头识别为 image/jpeg', () => {
  assert.equal(detectReconAttachmentMime(JPEG), 'image/jpeg');
});
test('判型 · WebP 文件头识别为 image/webp', () => {
  assert.equal(detectReconAttachmentMime(WEBP), 'image/webp');
});
test('判型 · PDF 文件头识别为 application/pdf', () => {
  assert.equal(detectReconAttachmentMime(PDF), 'application/pdf');
});
test('判型 · 不认识的文件头返回 null', () => {
  assert.equal(detectReconAttachmentMime(Buffer.from('just plain text, not a real file')), null);
});

// ── 伪装:两格 ───────────────────────────────────────────────────────────
test('伪装 · 文本文件改名 .png → 校验拒绝「不是受支持的格式」', () => {
  assert.throws(
    () => validateReconAttachment({ fileName: 'evil.png', declaredMimeType: 'image/png', data: Buffer.from('not a real image at all') }),
    (e: unknown) => e instanceof ReconAttachmentError && /不是受支持的格式/.test((e as Error).message),
  );
});
test('伪装 · 声报 image/png 实为 PDF → 校验拒绝「实际内容与声明的类型不符」', () => {
  assert.throws(
    () => validateReconAttachment({ fileName: 'fake.png', declaredMimeType: 'image/png', data: PDF }),
    (e: unknown) => e instanceof ReconAttachmentError && /与声明的类型不符/.test((e as Error).message),
  );
});

// ── 体积:5MB 整放行 / +1 字节拒 / 0 字节拒 ─────────────────────────────
test('体积 · 恰好 5MB 放行(等号放行)', () => {
  const data = Buffer.concat([PNG.subarray(0, 8), Buffer.alloc(RECON_ATTACHMENT_MAX_BYTES - 8)]);
  assert.equal(data.length, RECON_ATTACHMENT_MAX_BYTES);
  const result = validateReconAttachment({ fileName: 'a.png', declaredMimeType: 'image/png', data });
  assert.equal(result.sizeBytes, RECON_ATTACHMENT_MAX_BYTES);
});
test('体积 · 5MB + 1 字节拒绝', () => {
  const data = Buffer.concat([PNG.subarray(0, 8), Buffer.alloc(RECON_ATTACHMENT_MAX_BYTES - 8 + 1)]);
  assert.throws(
    () => validateReconAttachment({ fileName: 'a.png', declaredMimeType: 'image/png', data }),
    (e: unknown) => e instanceof ReconAttachmentError && /超过 5MB/.test((e as Error).message),
  );
});
test('体积 · 0 字节(空文件)拒绝', () => {
  assert.throws(
    () => validateReconAttachment({ fileName: 'a.png', declaredMimeType: 'image/png', data: Buffer.alloc(0) }),
    (e: unknown) => e instanceof ReconAttachmentError && /是空文件/.test((e as Error).message),
  );
});

// ── 个数:5 放行 / 6 拒 ──────────────────────────────────────────────────
test('个数 · 5 个放行(不抛)', () => {
  assertReconAttachmentCount(5);
});
test('个数 · 6 个拒绝', () => {
  assert.throws(
    () => assertReconAttachmentCount(6),
    (e: unknown) => e instanceof ReconAttachmentError && /最多附带 5 个/.test((e as Error).message),
  );
});
test('个数 · validateReconAttachments 在超过 5 个时先于逐个校验报错(第 6 个哪怕内容合法也拒)', () => {
  const six = Array.from({ length: 6 }, (_, i) => ({ fileName: `f${i}.png`, declaredMimeType: 'image/png', data: PNG }));
  assert.throws(
    () => validateReconAttachments(six),
    (e: unknown) => e instanceof ReconAttachmentError && /最多附带 5 个/.test((e as Error).message),
  );
});
test('个数 · validateReconAttachments 5 个合法文件全部通过', () => {
  const five = Array.from({ length: 5 }, (_, i) => ({ fileName: `f${i}.png`, declaredMimeType: 'image/png', data: PNG }));
  const results = validateReconAttachments(five);
  assert.equal(results.length, 5);
});

// ── 文件名清洗:带路径 · 带控制字符 · 超长,各一格 ───────────────────────
test('文件名清洗 · 去掉 Windows 路径前缀', () => {
  assert.equal(sanitizeReconAttachmentFileName('C:\\Users\\a\\Desktop\\凭证.png'), '凭证.png');
});
test('文件名清洗 · 去掉 Unix 路径前缀', () => {
  assert.equal(sanitizeReconAttachmentFileName('/tmp/evidence/凭证.png'), '凭证.png');
});
test('文件名清洗 · 去掉控制字符', () => {
  assert.equal(sanitizeReconAttachmentFileName('ev\x00i\x1fl\x7f.png'), 'evil.png');
});
test('文件名清洗 · 超长截断到 120 字', () => {
  const raw = `${'a'.repeat(200)}.png`;
  const cleaned = sanitizeReconAttachmentFileName(raw);
  assert.equal(cleaned.length, RECON_ATTACHMENT_MAX_FILENAME_LEN);
});
test('文件名清洗 · 清空后给占位名,不是空字符串', () => {
  assert.equal(sanitizeReconAttachmentFileName('   '), '未命名文件');
});

// ── 内容指纹:sha256 与手算一致(不用于去重,只作日后核验) ───────────────
test('sha256 内容指纹与手算一致', () => {
  const result = validateReconAttachment({ fileName: 'a.pdf', declaredMimeType: 'application/pdf', data: PDF });
  assert.equal(result.sha256, crypto.createHash('sha256').update(PDF).digest('hex'));
});

// ── 响应头(PRD §3.2):图片 inline、PDF attachment,文件名按 RFC 5987 编码 ─
test('响应头 · PDF 用 attachment', () => {
  assert.match(reconAttachmentDisposition('application/pdf', '流水.pdf'), /^attachment;/);
});
test('响应头 · 图片用 inline', () => {
  assert.match(reconAttachmentDisposition('image/png', '截图.png'), /^inline;/);
});
test('响应头 · 文件名按 RFC 5987(UTF-8 百分号编码)给出', () => {
  const header = reconAttachmentDisposition('image/png', '流水截图.png');
  assert.match(header, /filename\*=UTF-8''%E6%B5%81%E6%B0%B4%E6%88%AA%E5%9B%BE\.png/);
});
