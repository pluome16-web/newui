// TW3 实机辅助:以夹具操作员的会话打一次接口,打印状态码与响应(不打印任何令牌)。
// 用法:node probe.mjs <token 文件> <谁> <GET|POST> <路径> [JSON 请求体] [端口=3160] [在响应正文里找的字样]
import { readFileSync } from 'node:fs';

const [file, who, method, path, body, port = '3160', needle] = process.argv.slice(2);
const { tokens } = JSON.parse(readFileSync(file, 'utf8'));
if (!tokens[who]) { console.error(`没有这个夹具身份:${who}`); process.exit(2); }
const res = await fetch(`http://localhost:${port}${path}`, {
  method,
  headers: { cookie: `bs_admin_session=${tokens[who]}`, ...(body ? { 'content-type': 'application/json' } : {}) },
  body: body || undefined,
  redirect: 'manual',
});
const text = await res.text();
console.log(`${method} ${path} as ${who} -> ${res.status}${res.headers.get('location') ? ` location=${res.headers.get('location')}` : ''}`);
console.log(text.slice(0, 1500));
if (needle) console.log(`响应正文含「${needle}」:${text.includes(needle)}(正文 ${text.length} 字节)`);
