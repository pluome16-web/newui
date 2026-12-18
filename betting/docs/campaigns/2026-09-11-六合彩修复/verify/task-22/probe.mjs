// T22 实机探针:两页 × 两档屏宽(1350 / 1920),一次跑完四件事 ——
// ① 干净加载零 console 报错 / 零未捕获异常(**必须在 `next dev` 上跑**:属性类水合失败与
//    antd 库告警在生产构建里一个字都不打,见 operations.md 那条勘误);
// ② 每列宽度 + 表格总宽 + 有没有横滚(与 T14 基线逐格比对);
// ③ 行高;
// ④ 「结算中」那一行操作格的元素数与 tooltip 原文(F-2 / F-3 的验收对象)。
//
// 用法:node <本文件> <cookie值> [端口]
import { spawn } from 'node:child_process';
import WebSocket from 'ws';

const COOKIE = process.argv[2];
const PORT_APP = process.argv[3] ?? '3007';
if (!COOKIE) { console.error('用法: node probe.mjs <cookie值> [端口]'); process.exit(1); }

const CDP = 9351;
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${CDP}`, '--no-first-run', '--no-default-browser-check',
  '--user-data-dir=/tmp/t22-chrome', '--window-size=1920,1200', 'about:blank',
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PAGES = [
  { label: '期次管理', path: '/admin/lottery-draws' },
  { label: '开奖管理', path: '/admin/lottery' },
];
const WIDTHS = [1350, 1920];

const MEASURE = `(() => {
  const t = document.querySelector('.ant-table');
  if (!t) return { error: '页面上没有表格' };
  const ths = [...t.querySelectorAll('.ant-table-thead th')];
  const cols = ths.map((th) => ({ title: th.innerText.trim().replace(/\\s+/g, ' '), w: Math.round(th.getBoundingClientRect().width * 10) / 10 }));
  const inner = t.querySelector('table');
  const box = t.querySelector('.ant-table-content') || t.querySelector('.ant-table-body');
  const rows = [...t.querySelectorAll('.ant-table-tbody tr.ant-table-row')].map((tr) => ({
    issue: tr.querySelector('td')?.innerText.trim(),
    h: Math.round(tr.getBoundingClientRect().height * 10) / 10,
    lastCellChildren: tr.lastElementChild?.childElementCount ?? 0,
    lastCellText: (tr.lastElementChild?.innerText ?? '').trim().replace(/\\s+/g, ' '),
  }));
  return {
    tableWidth: Math.round((inner?.getBoundingClientRect().width ?? 0) * 10) / 10,
    containerClient: box?.clientWidth ?? null,
    containerScroll: box?.scrollWidth ?? null,
    hasHScroll: box ? box.scrollWidth > box.clientWidth + 1 : null,
    cols, rows,
  };
})()`;

async function main() {
  let targets;
  for (let i = 0; i < 40; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${CDP}/json`)).json(); break; } catch { await sleep(500); }
  }
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise((r) => ws.on('open', r));

  let problems = [];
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
  const evalJs = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    return r.result.value;
  };

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Network.enable');
  await send('Network.setCookie', { name: 'bs_admin_session', value: COOKIE, domain: 'localhost', path: '/' });

  const out = {};
  for (const p of PAGES) {
    out[p.label] = {};
    for (const w of WIDTHS) {
      await send('Emulation.setDeviceMetricsOverride', { width: w, height: 1100, deviceScaleFactor: 1, mobile: false });
      problems = [];                                     // 报错**逐页逐次**重置:React 的水合警告一次加载只报第一条
      await send('Page.navigate', { url: `http://localhost:${PORT_APP}${p.path}` });
      await sleep(w === WIDTHS[0] && p === PAGES[0] ? 22000 : 9000);   // dev 首次编译很慢
      const m = await evalJs(MEASURE);
      out[p.label][w] = { ...m, console: [...problems] };
    }
    // 「结算中」那一行的 tooltip 原文:antd 的提示挂在自己的层上,要先 hover 出来
    const tip = await evalJs(`(async () => {
      const tr = [...document.querySelectorAll('.ant-table-tbody tr.ant-table-row')]
        .find((r) => r.innerText.includes('T22-006'));
      if (!tr) return '没找到 T22-006 那一行';
      const cell = tr.lastElementChild;
      const target = cell.querySelector('span, div') || cell;
      for (const type of ['pointerover', 'mouseover', 'mouseenter', 'mousemove']) {
        target.dispatchEvent(new MouseEvent(type, { bubbles: true }));
      }
      await new Promise((r) => setTimeout(r, 1200));
      const tip = document.querySelector('.ant-tooltip-inner');
      return tip ? tip.innerText.trim() : '(hover 后没有 tooltip)';
    })()`);
    out[p.label].settlingTooltip = tip;
  }

  console.log(JSON.stringify(out, null, 2));
  ws.close(); chrome.kill();
}
main().catch((e) => { console.error(e); chrome.kill(); process.exit(1); });
