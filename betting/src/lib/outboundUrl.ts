// 出站地址闸(2026-08-02,LLM 管道批)。**纯判定,无 IO,可单测。**
//
// ── 它防的是什么 ──────────────────────────────────────────────────────────
// 凡是「租户在后台填一个地址、我方服务器拿它去发请求」的地方,都是一个 SSRF 面:
// 填 `http://169.254.169.254/…`(云厂商元数据地址,能拿到部署机器的临时凭据)
// 或任意内网地址,我方服务器就成了他的内网探针 —— 而且请求是从我们的机房发出去的,
// 对方的防火墙看到的是一个「可信内部来源」。
//
// **租户不是出站地址的信任边界,部署方才是。**
//
// ── 为什么是一份共用判定,而不是各写各的 ──────────────────────────────────
// 这一类在库里有两处(PRD §3.3「数同类」):
//   ① 大模型 base URL —— 本批直接不给租户填(地址只来自 providers.ts 常量);
//   ② 托管 RPC 节点 —— 租户**必须**能填(Infura / QuickNode 带 API key),
//      改不了这个产品需求,所以只能在这里堵。这是既有缺口,本批一并接上。
// 判定只有一份,下一处新增出站地址时直接调用即可 —— 各写各的必然漏掉其中一处。
//
// ── 接受的残余风险(显式登记,别当成已解决)──────────────────────────────
// **DNS rebinding**:这里校验的是域名字面量,而域名解析到什么 IP 是请求时才发生的事。
// 一个解析到 10.0.0.5 的公网域名能通过本判定。堵它要在每次请求时锁定解析结果,
// 代价与收益不成比例。写在这里,是为了让下一个读到的人知道它没被解决。

import { isNonPublicIp } from './geoIpKey';

/** 主机名形态上就属于内部命名的,直接拒 —— 它们解析出来必然不是公网。 */
const INTERNAL_SUFFIXES = ['.internal', '.local', '.localdomain', '.localhost', '.home.arpa'];
const INTERNAL_NAMES = ['localhost', 'metadata.google.internal', 'metadata'];

export interface UrlVerdict {
  ok: boolean;
  /** 给人看的拒绝原因(会原样透给运营,所以要说得出「该怎么改」) */
  reason?: string;
}

/**
 * 判断一个出站地址是否可以交给服务器去请求。
 *
 * 三条:必须 https · 主机必须是公网 · 不许在 URL 里带账号密码。
 * 第三条的理由不是安全而是**泄漏**:`https://user:pass@host/` 这种写法会原样进日志、
 * 进错误信息、进异常上报 —— 凭据从一个谁也没在看的地方漏出去。
 */
export function checkOutboundUrl(raw: string): UrlVerdict {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return { ok: false, reason: '地址为空' };

  let u: URL;
  try { u = new URL(trimmed); } catch { return { ok: false, reason: '不是合法的 URL' }; }

  if (u.protocol !== 'https:') {
    return { ok: false, reason: `只允许 https,收到 ${u.protocol.replace(':', '') || '(空)'}` };
  }
  if (u.username || u.password) {
    return { ok: false, reason: '地址里不允许带账号密码(会随日志和错误信息漏出去);请改用请求头传凭据' };
  }

  // IPv6 字面量在 URL 里带方括号(`https://[::1]/`),先剥掉再判
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return checkPublicHost(host);
}

/**
 * 主机名是不是可以拿去连的公网主机。**这一半与协议无关**,所以单独开一个出口。
 *
 * ── 为什么要抽出来(2026-08-05,密码重置批)──────────────────────────────
 * SMTP 服务器地址是租户在后台填的,同样是一个 SSRF 面 —— 判定该复用。
 * 但 `checkOutboundUrl` 整条**用不了**:它强制 `https:`,而 SMTP 不是 https;
 * 它还拒绝 URL 里带账号密码,而 SMTP 的标准形态恰恰是 `user:pass@host`。
 *
 * **写 PRD 时凭记忆写的是「SMTP 复用既有的出站白名单判定」,那是错的**
 * (纪律 ②ˣ:声称复用一个东西,而它实际做不到;只有把代码翻开才看得见)。
 * 正确做法是把**主机公网性**这一半抽出来两边共用,协议闸各判各的:
 * 邮件配置拆成 host/port/user/pass 五个字段,凭据永远不进 URL。
 */
export function checkPublicHost(host: string): UrlVerdict {
  if (!host) return { ok: false, reason: '地址里没有主机名' };
  if (INTERNAL_NAMES.includes(host) || INTERNAL_SUFFIXES.some((s) => host.endsWith(s))) {
    return { ok: false, reason: `${host} 是内部主机名,不允许作为出站地址` };
  }
  // **只在主机是 IP 字面量时才判段位**。这道前置判断不是优化,是**必需的** ——
  // `isNonPublicIp` 拿 IPv6 前缀当特征(`^f[cd]` 唯一本地、`^fe[89ab]` 链路本地),
  // 直接喂域名进去会把 `fcbank.com`、`fe8-cdn.net` 这类正常域名判成内网地址。
  // 判定函数本身没错,错在**喂了它不该看的输入**。
  if (isIpLiteral(host) && isNonPublicIp(host)) {
    return { ok: false, reason: `${host} 是内网/回环/链路本地地址,不允许作为出站地址` };
  }
  return { ok: true };
}

/**
 * 给 SMTP 用的入口:收一个**裸主机名**(不是 URL),归一化后判公网性。
 *
 * 主机名里出现 `/` `@` `:` 一律拒 —— 那说明运营把一整条 URL 粘进了「服务器地址」框,
 * 而 `user:pass@host` 这种粘法会把密码带进日志。**拒绝时要说清该怎么填**。
 */
export function checkMailHost(raw: string): UrlVerdict {
  const s = (raw ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!s) return { ok: false, reason: '邮件服务器地址为空' };
  if (/[/@\s]/.test(s) || s.includes('://')) {
    return { ok: false, reason: '这里只填服务器地址(如 smtp.example.com),不要粘整条 URL,也不要把账号密码写进来 —— 账号密码填下面的独立输入框' };
  }
  return checkPublicHost(s);
}

/** 抛错版本。写侧用它 —— 配置面把 message 原样显示给运营。 */
export function assertSafeOutboundUrl(raw: string): void {
  const v = checkOutboundUrl(raw);
  if (!v.ok) throw new Error(`出站地址被拒绝:${v.reason}`);
}

/**
 * Tron 族的自配节点必须是**站点根地址**(2026-09-03 实撞,判定抽纯层供单测真跑):
 * 这个配置框对 EVM 的语义是「jsonrpc 端点」,对 Tron 却是「TronGrid 根」——
 * 扫链/偿付/签名器都往它后面拼 `/v1/...`、`/wallet/...`。用户照 EVM 提示填了
 * `.../jsonrpc`,拼出来 404,整条链的充值**静默扫不到**(游标不推进)。
 * 带路径直接拒 + 说清怎么填 —— 存不进去比事后从「HTTP 失败」倒查便宜一个数量级。
 */
export function assertTronRpcBase(raw: string): void {
  const u = new URL(raw);
  if (u.pathname !== '/' && u.pathname !== '') {
    throw new Error(`Tron 族的节点要填站点根地址(如 https://nile.trongrid.io),不带路径 —— 你填的带了「${u.pathname}」。系统会自己拼接口路径;/jsonrpc 是 EVM 用的端点,Tron 扫链用不了`);
  }
}

/**
 * 主机名是不是 IP 字面量(点分十进制,或含冒号的 IPv6)。
 *
 * ── 这里原本多写了一段,证伪时发现是死代码,记录在此 ──────────────────────
 * 第一版额外拒绝了「八进制 `0177.0.0.1` / 十进制 `2130706433` / 十六进制
 * `0x7f000001` / 短写法 `127.1`」这些 127.0.0.1 的等价写法,理由是
 * `isNonPublicIp` 只认标准点分十进制、会把它们当公网放行。
 * **拆掉那段代码之后单测没有变红** —— 一查:`new URL()` 遵循 WHATWG 规范,
 * 自己就把这四种写法全部归一化成了 `127.0.0.1`,那段判断一次也没执行过。
 * 于是删掉(死代码伪装成守卫,比没有守卫更糟),但**用例全部留着** ——
 * 它们钉的是"这些写法进不来"这个行为;将来谁把 `new URL` 换成手写解析器,
 * 归一化就没了,那几条会立刻红。这正是「守卫钉行为、不钉实现」。
 */
function isIpLiteral(host: string): boolean {
  return host.includes(':') || /^[\d.]+$/.test(host);
}
