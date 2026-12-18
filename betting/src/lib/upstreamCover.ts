import 'server-only';
import { DomainError } from './domainError';
import crypto from 'node:crypto';
import { prisma } from './prisma';

// 上游游戏封面的自托管拉取(2026-07-31,cryptogame `game/list.coverUrl`)。
//
// **为什么不直接外链对方地址**:外链会让对方任何一次停服、改路径或换域名,直接表现为
// 我方全站该供应商封面同时裂图,而我方无从预防。下载后自托管之后,对方侧波动不影响玩家。
// 对方来函也建议「可从该 URL 下载后缓存至自有 CDN」,与此一致。
//
// ⚠️ **这是一条「服务端按外部输入发起请求」的路径,天生是 SSRF 面**:URL 由供应商的
// 接口响应决定,而我方服务器能访问内网。对方的沙箱地址正好就是 `192.168.0.114` ——
// 不挡的话,对方(或任何能影响那个响应的人)就能指挥我方服务器去扫内网。
// 所以下面的 `assertFetchableCoverUrl` 是**硬闸,不是校验提示**:不满足直接不拉。

const MAX_BYTES = 500 * 1024; // 与后台上传的单图上限一致(对方声明封面最大约 434KB)
const ALLOWED_MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);
const FETCH_TIMEOUT_MS = 10_000;

/** 私网 / 环回 / 链路本地 / 保留网段 —— 一律拒绝。 */
function isPrivateHost(host: string): boolean {
  const h = host.toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  // IPv6 环回与唯一本地地址
  if (h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false; // 域名:由下面的 DNS 解析再判一次
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 10 || a === 127 || a === 0
    || (a === 172 && b >= 16 && b <= 31)
    || (a === 192 && b === 168)
    || (a === 169 && b === 254)          // 链路本地(云厂商元数据 169.254.169.254 在此)
    || (a === 100 && b >= 64 && b <= 127) // 运营商级 NAT
    || a >= 224;                          // 组播 / 保留
}

export class CoverFetchError extends DomainError {}

/**
 * 硬闸:这个 URL 我方允许去拉吗?
 *
 * 判据三条,缺一不可:① https(http 图片在我方 https 页面上会被浏览器当混合内容拦掉,
 * 而且明文可被中间人换图)· ② 不是私网/环回/元数据地址 · ③ 域名解析出来的地址也不是私网
 * (防「域名解析到 127.0.0.1」这类绕过)。
 */
export async function assertFetchableCoverUrl(raw: string): Promise<URL> {
  let u: URL;
  try { u = new URL(raw); } catch { throw new CoverFetchError(`封面地址不是合法 URL: ${raw}`); }
  if (u.protocol !== 'https:') {
    throw new CoverFetchError(`封面地址必须是 https(收到 ${u.protocol}//):${raw}`);
  }
  if (isPrivateHost(u.hostname)) {
    throw new CoverFetchError(`封面地址指向私网/环回,拒绝拉取:${u.hostname}`);
  }
  // 域名要再解析一次 —— 字面量判定挡不住「公网域名 A 记录指向内网」。
  const { lookup } = await import('node:dns/promises');
  let addrs: { address: string }[];
  try {
    addrs = await lookup(u.hostname, { all: true });
  } catch {
    throw new CoverFetchError(`封面地址域名解析失败:${u.hostname}`);
  }
  for (const a of addrs) {
    if (isPrivateHost(a.address)) {
      throw new CoverFetchError(`封面地址解析到私网地址(${a.address}),拒绝拉取:${u.hostname}`);
    }
  }
  return u;
}

export interface CoverSyncOutcome {
  gameCode: string;
  /** updated=换了新图 · unchanged=URL 未变或内容相同 · manual=运营手动传过,不覆盖 · skipped=地址不可用 */
  result: 'updated' | 'unchanged' | 'manual' | 'skipped';
  reason?: string;
}

/**
 * 把一款游戏的上游封面拉进我方图库,落到平台默认图那一层。
 *
 * 三条不变量:
 * 1. **运营手动传过的封面不被覆盖**(`source === 'MANUAL'`)—— 与「我方运营关掉的游戏开关
 *    不被对方上下架状态覆盖」同一条原则;
 * 2. **URL 没变就不重拉**(对方换图会 bump `?v=`);URL 变了但内容相同(sha256 一致)也不换行,
 *    只更新 sourceUrl —— 避免每次 bump 全局版本都在库里堆 13 张一模一样的图;
 * 3. **拿不到就跳过并说明原因**,绝不写入半张图,也绝不因此让整轮同步失败。
 */
export async function syncGameCover(gameCode: string, coverUrl: string): Promise<CoverSyncOutcome> {
  const existing = await prisma.gameCatalogImage.findUnique({ where: { gameCode } });
  if (existing && existing.source === 'MANUAL') {
    return { gameCode, result: 'manual', reason: '平台运营手动上传过,自动同步不覆盖' };
  }
  if (existing && existing.sourceUrl === coverUrl) {
    return { gameCode, result: 'unchanged', reason: '封面地址未变(对方换图会带新的 ?v=)' };
  }

  let buf: Buffer;
  let mime: string;
  try {
    const u = await assertFetchableCoverUrl(coverUrl);
    const res = await fetch(u, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      redirect: 'error',
      // 常规 UA 必带(2026-08-17 实测第二例):JDB 的图片 CDN 对无 UA 请求一律 403,
      // 123 张封面全跳过而零报错 —— 与 EliteHubz 主 API 的 Cloudflare 1010 同一课。
      // 服务端 fetch 默认 UA 就是会中招的那种;对不挑 UA 的 CDN 带上也无害。
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0 Safari/537.36',
        Accept: 'image/png,image/jpeg,image/webp,image/*',
      },
    });
    if (!res.ok) throw new CoverFetchError(`HTTP ${res.status}`);
    mime = (res.headers.get('content-type') ?? '').split(';')[0].trim();
    if (!ALLOWED_MIME.has(mime)) throw new CoverFetchError(`图片类型不受支持:${mime || '(空)'}`);
    const ab = await res.arrayBuffer();
    if (ab.byteLength === 0) throw new CoverFetchError('图片为空');
    if (ab.byteLength > MAX_BYTES) throw new CoverFetchError(`图片过大(${Math.round(ab.byteLength / 1024)}KB > 500KB)`);
    buf = Buffer.from(ab);
  } catch (e) {
    return { gameCode, result: 'skipped', reason: e instanceof Error ? e.message : String(e) };
  }

  const hash = crypto.createHash('sha256').update(buf).digest('hex');
  if (existing && existing.sourceHash === hash) {
    // 内容没变,只是版本号变了 —— 更新地址即可,不新建图片行。
    await prisma.gameCatalogImage.update({ where: { gameCode }, data: { sourceUrl: coverUrl } });
    return { gameCode, result: 'unchanged', reason: '版本号变了但图片内容相同' };
  }

  const img = await prisma.gameImage.create({ data: { data: buf, mimeType: mime } });
  await prisma.gameCatalogImage.upsert({
    where: { gameCode },
    update: { imageId: img.id, source: 'UPSTREAM', sourceUrl: coverUrl, sourceHash: hash },
    create: { gameCode, imageId: img.id, source: 'UPSTREAM', sourceUrl: coverUrl, sourceHash: hash },
  });
  return { gameCode, result: 'updated' };
}
