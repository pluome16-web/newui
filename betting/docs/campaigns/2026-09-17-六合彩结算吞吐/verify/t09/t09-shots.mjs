// T09 实机出图:本机 Chrome headless + CDP,进租户后台「风控告警」页,找到两条「对冲下注」行,
// 1350 宽出一张 PNG + 悬停详情的一张 + 一份 DOM 证据(详情那一格全文 · 行高与相邻行 · 页面横滚 · console)。
// 样板照抄 verify/t05/t05-shots.mjs。只读页面,不写任何东西。
//
// 用法:node t09-shots.mjs <出图目录> <cookie 值> [端口,默认 3919]
// 会话 cookie 由同目录 t09-live-fixture.ts 打印。
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';

const [OUT, COOKIE, PORT_ARG] = process.argv.slice(2);
if (!OUT || !COOKIE) { console.error('用法: node t09-shots.mjs <出图目录> <cookie> [端口]'); process.exit(1); }
const APP = `http://localhost:${PORT_ARG ?? 3919}`;
mkdirSync(OUT, { recursive: true });

const CDP = 9391;
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${CDP}`, '--no-first-run', '--no-default-browser-check',
  `--user-data-dir=/tmp/t09-chrome-profile-${process.pid}`, '--window-size=1350,900', 'about:blank',
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  let targets;
  for (let i = 0; i < 40; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${CDP}/json`)).json(); break; } catch { await sleep(500); }
  }
  if (!targets) throw new Error('Chrome 的调试端口没起来');
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0;
  const pending = new Map();
  const logs = [];
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
    if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning')) {
      logs.push(`${m.params.type}: ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300)}`);
    }
    if (m.method === 'Runtime.exceptionThrown') logs.push(`exception: ${m.params.exceptionDetails.text}`);
  });
  const send = (method, params = {}) => new Promise((res, rej) => {
    const myId = ++id;
    pending.set(myId, (m) => (m.error ? rej(new Error(`${method}: ${JSON.stringify(m.error)}`)) : res(m.result)));
    ws.send(JSON.stringify({ id: myId, method, params }));
  });
  await send('Page.enable'); await send('Network.enable'); await send('Runtime.enable');
  await send('Network.setCookie', { name: 'bs_admin_session', value: COOKIE, domain: 'localhost', path: '/' });

  const probe = `(() => {
    const rows = [...document.querySelectorAll('tbody tr')].filter((r) => r.cells.length > 3 && r.getBoundingClientRect().height > 0);
    const heads = [...document.querySelectorAll('thead th')].filter((th) => th.getBoundingClientRect().width > 0).map((th) => th.textContent.trim());
    const detailIdx = heads.indexOf('详情');
    const h = (x) => (x ? Math.round(x.getBoundingClientRect().height) : null);
    const out = rows.map((r) => ({
      type: r.cells[0]?.textContent.trim(),
      user: r.textContent.includes('t09_A_big') && !r.textContent.includes('t09_B_small') ? 'A' : null,
      rowH: h(r),
      detail: detailIdx >= 0 ? r.cells[detailIdx]?.textContent : null,
      detailCellW: detailIdx >= 0 ? Math.round(r.cells[detailIdx].getBoundingClientRect().width) : null,
      rowText: r.textContent.slice(0, 400),
    }));
    return {
      viewport: innerWidth, heads, detailIdx, rows: out,
      pageHScroll: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      literalStars: /\\*\\*/.test(document.body.innerText),
    };
  })()`;

  await send('Emulation.setDeviceMetricsOverride', { width: 1350, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: `${APP}/admin/risk` });
  await sleep(15000);
  const { result } = await send('Runtime.evaluate', { expression: probe, returnByValue: true });
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${OUT}/t09-风控告警-1350.png`, Buffer.from(data, 'base64'));

  // 详情格是 ellipsis + 悬停看全:把鼠标移到第一条对冲行的详情上,取浮层全文并出图。
  const rect = (await send('Runtime.evaluate', { returnByValue: true, expression: `(() => {
    const heads = [...document.querySelectorAll('thead th')].filter((th) => th.getBoundingClientRect().width > 0).map((th) => th.textContent.trim());
    const di = heads.indexOf('详情');
    const r = [...document.querySelectorAll('tbody tr')].find((x) => x.textContent.includes('对冲下注') && x.getBoundingClientRect().height > 0);
    if (!r || di < 0) return null;
    const t = r.cells[di].querySelector('span') ?? r.cells[di];
    const b = t.getBoundingClientRect(); return { x: b.x + Math.min(40, b.width / 2), y: b.y + b.height / 2 };
  })()` })).result.value;
  let tip = null;
  if (rect) {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y });
    await sleep(1500);
    tip = (await send('Runtime.evaluate', { returnByValue: true, expression: `(() => { const t = [...document.querySelectorAll('.ant-tooltip-inner')].pop(); return t ? t.textContent : null; })()` })).result.value;
    const hover = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(`${OUT}/t09-风控告警-1350-悬停.png`, Buffer.from(hover.data, 'base64'));
  }
  const res = { ...result.value, tooltipText: tip, consoleErrorsOrWarnings: [...logs] };
  writeFileSync(`${OUT}/t09-风控告警-DOM.json`, JSON.stringify(res, null, 2));
  console.log(JSON.stringify(res, null, 2));
  ws.close();
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => chrome.kill());
