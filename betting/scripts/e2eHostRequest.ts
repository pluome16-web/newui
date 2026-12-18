// E2E 用的「带指定 Host 头发请求」—— 口径只有这一份(e2e-track / e2e-acquisition 共用)。
//
// ── 为什么有这一份(2026-09-21,战役「风控与审计整改」TTR / TTR2)───────────────────────
// 依赖 **请求 Host** 定租户的接口(注册、获客采集 `/api/acq`)在测试里要让「Host → 夹具租户」成立。
// 旧写法是把种子库里绑着种子租户的 `localhost` **改绑**到夹具租户再立刻发请求 —— 但被测服务是**另一个进程**,
// 它的租户缓存(`tenantCache` → `versionedCache`:版本号 2 秒读一次、快照 10 秒 TTL)不会因为测试进程里的一次写
// 而立刻失效:整轮回归里此前好几步都请求过 `localhost:<端口>`,服务端早已把 `localhost → 种子租户` 缓存住,
// 改绑之后的头几秒里请求仍被解析到旧租户 —— **返回 200、数据却落在别的租户**,表现是整轮里偶发红、单独在全新服务上必绿。
// 修法是让这个问题**不可能发生**:绑一个此前没有任何人请求过的**本次运行独有的域名**
// (服务端缓存里既没有它的旧值、也没有负结果,第一次请求就走库、命中新绑定),请求只把 Host 头换成它。
//
// ── 为什么不用 `fetch`,也不直接请求 `http://<独有域名>.localhost:<端口>` ─────────────────
// Node 的 `fetch` **会丢弃自定义 Host 头**(实测:服务端收到的永远是 URL 里的主机);
// 而 `*.localhost` 要本机能解析 —— macOS 能,Linux CI 上不保证(解析失败会红在被测逻辑之前,
// 而且红得很像被测逻辑的问题)。所以这里用 `node:http` 连 BASE 自己的主机与端口(与其它请求同一条路),
// **只把 Host 头换成独有域名**,不依赖任何 DNS。

import http from 'node:http';

export interface HostResponse {
  status: number;
  text: string;
  /** 响应里的全部 Set-Cookie 原文(没有则为空数组)—— 给「浏览器 cookie 罐」用。 */
  setCookies: string[];
}

/**
 * 生成**本次运行独有**的域名。`prefix` 是脚本自己的前缀(如 `e2e-track-`),
 * 开头据它清上一轮崩掉残留的绑定;pid + 毫秒时间戳保证同一时刻两次运行也不会撞。
 */
export function uniqueHost(prefix: string): string {
  return `${prefix}${process.pid}-${Date.now().toString(36)}.localhost`;
}

/** 与 BASE 同端口的 Host 头值(`<host>:<port>`,BASE 没写端口按 80)。 */
export function hostHeaderFor(base: string, host: string): string {
  return `${host}:${new URL(base).port || 80}`;
}

/**
 * 带指定 Host 发一次请求。`host` 传**不带端口**的域名,端口取自 `base`。
 * 不跟随重定向、不做任何 cookie 处理 —— 调用方自己看 `setCookies`。
 */
export function requestWithHost(
  base: string,
  host: string,
  method: 'GET' | 'POST',
  path: string,
  headers: Record<string, string> = {},
  body?: string,
): Promise<HostResponse> {
  const u = new URL(base);
  const h: Record<string, string | number> = { ...headers, Host: hostHeaderFor(base, host) };
  if (body !== undefined) h['Content-Length'] = Buffer.byteLength(body);
  return new Promise((resolve, reject) => {
    const rq = http.request({ host: u.hostname, port: u.port || 80, path, method, headers: h }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text, setCookies: res.headers['set-cookie'] ?? [] }));
    });
    rq.on('error', reject);
    rq.end(body);
  });
}

export const postWithHost = (base: string, host: string, path: string, headers: Record<string, string>, body: string) =>
  requestWithHost(base, host, 'POST', path, headers, body);

export const getWithHost = (base: string, host: string, path: string, headers: Record<string, string> = {}) =>
  requestWithHost(base, host, 'GET', path, headers);
