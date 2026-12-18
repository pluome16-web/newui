// T15 实机验收:干净加载**零 console 报错**(后台批的收尾判据之一)。
//
// 特别要抓的是 React 水合失败(生产构建只留压缩错误码 #418/#423/#425)——
// 页面看起来完全正常,typecheck 不看、单测不渲染,只有打开控制台才看得见。
// 本单往上架页新加了三样渲染分支(标签 / 禁用态 Tooltip 外壳 / onRow 内联样式),
// 其中 `onRow` 返回的对象**服务端与浏览器必须算出同一个值**,不然就是水合失败。
//
// 用法:node scripts/t15-console-check.mjs <cookie值>
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

const COOKIE = process.argv[2];
if (!COOKIE) { console.error('用法: node scripts/t15-console-check.mjs <cookie值>'); process.exit(1); }

const PORT = 9334;
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-first-run', '--no-default-browser-check',
  '--user-data-dir=/tmp/t15-chrome-console', '--window-size=1440,1000', 'about:blank',
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  let targets;
  for (let i = 0; i < 40; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); break; } catch { await sleep(500); }
  }
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise((r) => ws.on('open', r));

  const problems = [];
  let id = 0;
  const pending = new Map();
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) {
      problems.push(`[console.${m.params.type}] ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
    }
    if (m.method === 'Runtime.exceptionThrown') {
      problems.push(`[exception] ${m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text}`);
    }
  });
  const send = (method, params = {}) => new Promise((res, rej) => {
    const myId = ++id;
    pending.set(myId, (m) => (m.error ? rej(new Error(`${method}: ${JSON.stringify(m.error)}`)) : res(m.result)));
    ws.send(JSON.stringify({ id: myId, method, params }));
  });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Network.setCookie', { name: 'bs_admin_session', value: COOKIE, domain: 'localhost', path: '/' });

  await send('Page.navigate', { url: 'http://localhost:3102/admin/games' });
  await sleep(9000);

  if (problems.length === 0) console.log('✅ 干净加载,零 console 报错 / 零未捕获异常');
  else { console.log(`❌ ${problems.length} 条:`); for (const p of problems) console.log('  ' + p); }

  ws.close();
  chrome.kill();
  process.exit(problems.length === 0 ? 0 : 1);
}

main().catch((e) => { console.error(e); chrome.kill(); process.exit(1); });
