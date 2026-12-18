// T23 实机:/admin/lottery-draws 建期弹窗「取消后清空」,修前修后跑同一份。
// 两种模式:
//   flow   —— 每步记三个框的值 · 新 console(error/warning)· 新的非 GET 请求 · 误判计数(包 Set.prototype.has,栈里有 deepEqual 才计)
//   layout —— 表格各列宽度 / 横滚(scrollWidth vs clientWidth)/ 行高(无数据行时量空态行),宽度取 VIEW_W
// 改值走字段实例自己的 getControlled().onChange —— 无头里键盘提交不进 showTime 日期框(循环引用告警单实测)。
// 用法:node cdp-t23.mjs <appPort> <token> <label> <flow|layout>
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const [APP_PORT, TOKEN, LABEL, MODE] = process.argv.slice(2);
const DBG = 9474;
const W = Number(process.env.VIEW_W || 1440);
// 路径里有中文:`URL.pathname` 是百分号编码的,写文件会 ENOENT —— 必须 fileURLToPath
const OUT = fileURLToPath(new URL(`../raw/${MODE}-${LABEL}${MODE === 'layout' ? `-${W}` : ''}.json`, import.meta.url));
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${DBG}`, '--no-first-run', '--no-default-browser-check',
  `--user-data-dir=${process.env.CHROME_DIR || '/tmp/chrome-t23'}`, `--window-size=${W},1000`, 'about:blank',
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const INIT = `(() => {
  const origHas = Set.prototype.has;
  window.__fp = { count: 0 };
  Set.prototype.has = function (v) {
    const r = origHas.call(this, v);
    if (r && v && typeof v === 'object' && (new Error().stack || '').includes('deepEqual')) window.__fp.count++;
    return r;
  };
})();`;

let send; const logs = []; const posts = [];
const evalJs = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) return { evalError: r.exceptionDetails.exception?.description?.slice(0, 200) };
  return r.result.value;
};

const PRE = `(() => {
  if (!window.__req) { const ch = window.webpackChunk_N_E; ch.push([[Symbol('p')], {}, (r) => { window.__req = r; }]); }
  const r = window.__req; const did = Object.keys(r.m).find(k => /dayjs[\\\\/]dayjs\\.min\\.js/.test(k));
  const d = r(did); window.__dayjs = d.default || d;
  window.__field = (id) => { const el = document.getElementById(id); if (!el) return null;
    const fk = Object.keys(el).find(k => k.startsWith('__reactFiber$')); let f = el[fk];
    while (f && !(f.stateNode && typeof f.stateNode.getControlled === 'function' && [].concat(f.stateNode.props.name).join('.') === id)) f = f.return;
    return f ? f.stateNode : null; };
  window.__snap = () => {
    // 按标题文字精确比,不用正则:标题里的 ASCII 括号在正则里是分组(第一版就这么空转了一轮,每步都读成「弹窗没开」)
    const modal = [...document.querySelectorAll('.ant-modal')].find(m => { const t = m.querySelector('.ant-modal-title');
      return t && t.innerText.trim() === '建期(一次一期)' && m.getBoundingClientRect().width > 0; });
    const item = (label) => modal && [...modal.querySelectorAll('.ant-form-item')].find(x => { const l = x.querySelector('.ant-form-item-label label'); return l && l.innerText.startsWith(label); });
    const val = (label) => { const it = item(label); const i = it && it.querySelector('input'); return i ? i.value : null; };
    const errs = [...(modal ? modal.querySelectorAll('.ant-form-item-explain-error') : [])].map(e => e.innerText);
    return { modalOpen: !!modal, issue: val('期号'), closeAt: val('截止投注时间'), drawDate: val('开奖日期'), errors: errs, fp: window.__fp.count };
  };
  return !!window.__dayjs;
})()`;
const change = (id, text) => evalJs(`(() => { const f = window.__field(${JSON.stringify(id)}); if (!f) return 'no-field';
  ${id === 'issue'
    ? `f.getControlled().onChange({ target: { value: ${JSON.stringify(text)} } });`
    : `f.getControlled().onChange(${text === null ? 'null' : `window.__dayjs(${JSON.stringify(text)})`}, ${JSON.stringify(text || '')});`}
  return 'changed'; })()`);
const clickBtn = (re) => evalJs(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.getBoundingClientRect().width > 0 && ${re}.test(x.innerText.replace(/\\s+/g, ''))); if (!b) return 'no-button'; b.click(); return 'clicked'; })()`);
const MEASURE = `(() => [...document.querySelectorAll('.ant-table')].filter(t => t.getBoundingClientRect().width > 0).map((t) => {
  const ths = [...t.querySelectorAll('thead th')].filter(th => th.getBoundingClientRect().width > 0).map(th => [th.innerText.trim(), Math.round(th.getBoundingClientRect().width)]);
  const body = t.querySelector('.ant-table-content, .ant-table-body');
  const tbl = t.querySelector('table');
  const rows = [...t.querySelectorAll('tbody tr.ant-table-row')].slice(0, 3).map(r => Math.round(r.getBoundingClientRect().height));
  const ph = t.querySelector('tbody tr.ant-table-placeholder');
  return { tableStyleWidth: tbl && tbl.style.width, tableMinWidth: tbl && tbl.style.minWidth, ths, rows,
    placeholderRowH: ph ? Math.round(ph.getBoundingClientRect().height) : null,
    scrollW: body && body.scrollWidth, clientW: body && body.clientWidth, hScroll: body ? body.scrollWidth > body.clientWidth : null };
}))()`;

async function connect() {
  // 等到真的有一个 page 目标:上一轮的 Chrome 还没退干净时,端口可能应答了但没有 page
  let page;
  for (let i = 0; i < 60 && !page; i++) {
    try { page = (await (await fetch(`http://127.0.0.1:${DBG}/json`)).json()).find((t) => t.type === 'page'); } catch { /* 还没起来 */ }
    if (!page) await sleep(500);
  }
  if (!page) throw new Error(`调试端口 ${DBG} 上 30 秒内没有 page 目标`);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0; const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) logs.push(`[${m.params.type}] ` + m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300));
    if (m.method === 'Runtime.exceptionThrown') logs.push('[exception] ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 300));
    if (m.method === 'Network.requestWillBeSent' && m.params.request.method !== 'GET') posts.push(`${m.params.request.method} ${m.params.request.url.replace(/^http:\/\/localhost:\d+/, '')}`);
  });
  send = (method, params = {}) => new Promise((res, rej) => {
    const myId = ++id;
    pending.set(myId, (m) => (m.error ? rej(new Error(`${method}: ${JSON.stringify(m.error)}`)) : res(m.result)));
    ws.send(JSON.stringify({ id: myId, method, params }));
  });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Network.setCookie', { name: 'bs_admin_session', value: TOKEN, domain: 'localhost', path: '/' });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
  await send('Page.navigate', { url: `http://localhost:${APP_PORT}/admin/lottery-draws` });
  await sleep(Number(process.env.WAIT_MS || 20000));
  return ws;
}

async function flow() {
  const steps = []; let prevFp = 0; let prevLogs = 0; let prevPosts = 0;
  const step = async (name, fn) => {
    const out = await fn(); await sleep(1500);
    const snap = await evalJs('window.__snap && window.__snap()');
    steps.push({ step: name, out, fpDelta: snap && snap.fp != null ? snap.fp - prevFp : null, snap,
      consoleNew: logs.slice(prevLogs), postsNew: posts.slice(prevPosts) });
    if (snap && snap.fp != null) prevFp = snap.fp; prevLogs = logs.length; prevPosts = posts.length;
  };
  const mouse = async (x, y) => { for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 }); };
  const fill = async (tag) => {
    await step(`${tag}·打开建期弹窗`, () => clickBtn('/^建期$/'));
    await step(`${tag}·填期号 T23-${tag}`, () => change('issue', `T23-${tag}`));
    await step(`${tag}·改截止时间 2026-09-20 20:30 → 开奖日期自动带出`, () => change('closeAt', '2026-09-20 20:30'));
  };
  await step('页面加载完 · 准备(dayjs / 字段定位)', () => evalJs(PRE));

  // 路径 1:「取消」按钮
  await fill('取消键');
  await step('取消键·点「取消」', () => clickBtn('/^(取消|Cancel)$/'));
  await step('取消键·重开 → 期号 / 截止 / 开奖 三框应为空(修前:还带着上一次的值)', () => clickBtn('/^建期$/'));
  await step('②·重开后改截止时间 2026-10-06 20:00 → 开奖日期照常自动带出', () => change('closeAt', '2026-10-06 20:00'));
  await step('③a·手改开奖日期 2026-10-08', () => change('drawDate', '2026-10-08'));
  await step('③b·再改截止时间 2026-10-10 19:00 → 开奖日期不被覆盖(仍 2026-10-08)', () => change('closeAt', '2026-10-10 19:00'));
  await step('取消键·再点「取消」收尾', () => clickBtn('/^(取消|Cancel)$/'));

  // 路径 2:Esc(与遮罩都走 onCancel)
  await fill('Esc');
  await step('Esc·按 Esc 关闭', async () => {
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
    await sleep(800); return evalJs('!!window.__snap().modalOpen');
  });
  await step('Esc·重开 → 三框应为空', () => clickBtn('/^建期$/'));
  await step('Esc·点「取消」收尾', () => clickBtn('/^(取消|Cancel)$/'));

  // 路径 3:点遮罩(弹窗外的空白处)
  await fill('遮罩');
  await step('遮罩·点弹窗外空白处关闭', async () => {
    const hit = await evalJs(`(() => { const e = document.elementFromPoint(20, 900); return e ? e.className : null; })()`);
    await mouse(20, 900); await sleep(800);
    return { hit, modalOpenAfter: await evalJs('!!window.__snap().modalOpen') };
  });
  await step('遮罩·重开 → 三框应为空', () => clickBtn('/^建期$/'));
  await step('遮罩·点「取消」收尾', () => clickBtn('/^(取消|Cancel)$/'));

  writeFileSync(OUT, JSON.stringify({ steps, allConsole: logs, allNonGet: posts }, null, 2));
  for (const s of steps) {
    const n = s.snap || {};
    console.log(`${s.step}\n   out=${JSON.stringify(s.out)} 弹窗开=${n.modalOpen} 期号=${JSON.stringify(n.issue)} 截止=${JSON.stringify(n.closeAt)} 开奖=${JSON.stringify(n.drawDate)} 错误=${JSON.stringify(n.errors)} 误判+${s.fpDelta} console=${JSON.stringify(s.consoleNew)} 非GET=${JSON.stringify(s.postsNew)}`);
  }
  console.log(`合计 console ${logs.length} 条 · 非 GET ${posts.length} 条`);
}

async function layout() {
  const m = await evalJs(MEASURE);
  writeFileSync(OUT, JSON.stringify({ width: W, measure: m, allConsole: logs, allNonGet: posts }, null, 2));
  console.log(JSON.stringify({ width: W, measure: m, console: logs.length, nonGet: posts.length }));
}

async function main() {
  const ws = await connect();
  if (MODE === 'layout') await layout(); else await flow();
  console.log('明细:', OUT);
  ws.close(); chrome.kill();
}
main().catch((e) => { console.error(e); chrome.kill(); process.exit(1); });
