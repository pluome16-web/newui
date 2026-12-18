// T05 实机出图:本机 Chrome headless + CDP,在平台「服务状况」页找到「六合彩封盘与开奖」那一行,
// 1350 / 1920 两种宽度各出一张 PNG + 一份 DOM 证据(行高与相邻行 · 有无字面 ** / 反引号 · 页面横滚 · 那一行全文)。
// 为什么不用内置浏览器面板:它的截图按面板宽度缩放,1350 宽的表格右半截(「说明」列)截不进来。
//
// 用法:node t05-shots.mjs <出图目录> <状态标签 stuck|backlog> <cookie 值> [端口,默认 3057]
// 会话 cookie 由同目录 t05-live-fixture.ts 打印。只读页面,不写任何东西。
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';

const [OUT, TAG, COOKIE, PORT_ARG] = process.argv.slice(2);
if (!OUT || !TAG || !COOKIE) { console.error('用法: node t05-shots.mjs <出图目录> <stuck|backlog> <cookie> [端口]'); process.exit(1); }
const APP = `http://admin.localhost:${PORT_ARG ?? 3057}`;
mkdirSync(OUT, { recursive: true });

const CDP = 9347;
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${CDP}`, '--no-first-run', '--no-default-browser-check',
  `--user-data-dir=/tmp/t05-chrome-profile-${process.pid}`, '--window-size=1920,1080', 'about:blank',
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
  await send('Network.setCookie', { name: 'bs_admin_session', value: COOKIE, domain: 'admin.localhost', path: '/' });

  const probe = `(() => {
    const rows = [...document.querySelectorAll('tr')];
    const i = rows.findIndex((r) => r.cells[0] && r.cells[0].textContent.trim() === '六合彩封盘与开奖');
    if (i < 0) return { found: false };
    const r = rows[i];
    r.scrollIntoView({ block: 'center' });
    const h = (x) => (x ? Math.round(x.getBoundingClientRect().height) : null);
    const txt = r.textContent;
    const note = r.cells[r.cells.length - 1];
    return {
      found: true, viewport: innerWidth,
      rowH: h(r), prevH: h(rows[i - 1]), nextH: h(rows[i + 1]),
      prev: rows[i - 1]?.cells[0]?.textContent, next: rows[i + 1]?.cells[0]?.textContent,
      literalStars: /\\*\\*/.test(txt), literalBacktick: /\`/.test(txt),
      kind: txt.includes('卡住:') ? '卡住' : txt.includes('积压:') ? '积压' : '(两种都没有)',
      pageHScroll: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      docScrollW: document.documentElement.scrollWidth, docClientW: document.documentElement.clientWidth,
      noteCellW: Math.round(note.getBoundingClientRect().width),
      noteTitle: note.querySelector('[title]')?.getAttribute('title') ?? null,
      noteText: note.textContent,
    };
  })()`;

  const results = {};
  for (const w of [1350, 1920]) {
    await send('Emulation.setDeviceMetricsOverride', { width: w, height: 900, deviceScaleFactor: 1, mobile: false });
    logs.length = 0;
    await send('Page.navigate', { url: `${APP}/platform/services` });
    await sleep(9000);
    const { result } = await send('Runtime.evaluate', { expression: probe, returnByValue: true });
    await sleep(800);
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    const file = `${OUT}/t05-服务状况-${TAG}-${w}.png`;
    writeFileSync(file, Buffer.from(data, 'base64'));
    console.log(file);
    // 「说明」列是 ellipsis + 悬停看全(COL_TEXT 档,截断是设计内的):真把鼠标移上去,取浮层里的全文并出一张图。
    const rect = (await send('Runtime.evaluate', { returnByValue: true, expression: `(() => {
      const r = [...document.querySelectorAll('tr')].find((x) => x.cells[0] && x.cells[0].textContent.trim() === '六合彩封盘与开奖');
      const t = r.cells[r.cells.length - 1].querySelector('span') ?? r.cells[r.cells.length - 1];
      const b = t.getBoundingClientRect(); return { x: b.x + Math.min(40, b.width / 2), y: b.y + b.height / 2 };
    })()` })).result.value;
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: rect.x, y: rect.y });
    await sleep(1500);
    const tip = (await send('Runtime.evaluate', { returnByValue: true, expression: `(() => { const t = [...document.querySelectorAll('.ant-tooltip-inner')].pop(); return t ? t.textContent : null; })()` })).result.value;
    const hover = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(`${OUT}/t05-服务状况-${TAG}-${w}-悬停.png`, Buffer.from(hover.data, 'base64'));
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 });
    results[w] = { ...result.value, tooltipText: tip, tooltipEqualsCell: tip === result.value.noteText, consoleErrorsOrWarnings: [...logs] };
  }
  writeFileSync(`${OUT}/t05-服务状况-${TAG}-DOM.json`, JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
  ws.close();
}

main().catch((e) => { console.error(e); process.exitCode = 1; }).finally(() => chrome.kill());
