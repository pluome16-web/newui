// T08 实机:修前修后跑同一份。三种模式:
//   repro  <tz> <issue> —— 浏览器时区设成 <tz>(CDP Emulation.setTimezoneOverride),在建期弹窗里「点选」
//                          截止 2026-10-20 20:30、开盘 2026-10-19 10:00 → 记输入框显示 / 提交体 / 接口回包 / 列表那一行
//   layout <path>       —— 表格各列宽度 / 横滚 / 行高;配置页逐个 Tab 点开再量。宽度取 VIEW_W
//   labels              —— 配置页「默认赔率」Tab 的特肖 / 五行标签 + 模板说明;期次页「本期赔率」弹窗的同两组标签
// 「点选」= 调 antd DatePicker 自己的 onChange,喂一个**浏览器本地时区**的 dayjs —— 与运营在面板上点那一格
// 产出的值是同一种东西。修前那个 onChange 是 Form 注入的,修后是新组件的;脚本不用分两套。
// 用法:node cdp-t08.mjs <appPort> <token> <label> <mode> [args...]
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [APP_PORT, TOKEN, LABEL, MODE, ...ARGS] = process.argv.slice(2);
const DBG = Number(process.env.DBG_PORT || 9481);
const W = Number(process.env.VIEW_W || 1440);
const TZ = MODE === 'repro' ? ARGS[0] : (process.env.BROWSER_TZ || '');
const RAW = fileURLToPath(new URL('../raw/', import.meta.url));
mkdirSync(RAW, { recursive: true });
const tag = MODE === 'repro' ? `-${ARGS[0].replace(/\//g, '_')}` : MODE === 'layout' ? `-${ARGS[0].replace(/\//g, '_')}-${W}` : '';
const OUT = join(RAW, `${MODE}-${LABEL}${tag}.json`);
const chrome = spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${DBG}`, '--no-first-run', '--no-default-browser-check',
  `--user-data-dir=${process.env.CHROME_DIR || join(tmpdir(), 'chrome-t08')}`, `--window-size=${W},1000`, 'about:blank',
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

let send; const logs = []; const reqs = new Map();
const evalJs = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) return { evalError: r.exceptionDetails.exception?.description?.slice(0, 300) };
  return r.result.value;
};

const PRE = `(() => {
  if (!window.__req) { const ch = window.webpackChunk_N_E; ch.push([[Symbol('p')], {}, (r) => { window.__req = r; }]); }
  const r = window.__req; const did = Object.keys(r.m).find(k => /dayjs[\\\\/]dayjs\\.min\\.js/.test(k));
  const d = r(did); window.__dayjs = d.default || d;
  window.__modal = (title) => [...document.querySelectorAll('.ant-modal')].find(m => { const t = m.querySelector('.ant-modal-title');
    return t && t.innerText.trim().startsWith(title) && m.getBoundingClientRect().width > 0; });
  window.__item = (modal, label) => modal && [...modal.querySelectorAll('.ant-form-item')].find(x => { const l = x.querySelector('.ant-form-item-label label'); return l && l.innerText.startsWith(label); });
  // 从选择器那个 DOM 往上走,取**最外层**带 showTime + onChange 的组件 = antd DatePicker 本体
  // (再往外就是 Form.Item 的控件容器,停)。它的 onChange 就是面板点选时被调用的那一个。
  window.__pickerProps = (label) => {
    const it = window.__item(window.__modal('建期'), label); if (!it) return null;
    const el = it.querySelector('.ant-picker'); if (!el) return null;
    const fk = Object.keys(el).find(k => k.startsWith('__reactFiber$')); let f = el[fk]; let hit = null;
    while (f) {
      if (f.stateNode instanceof HTMLElement && f.stateNode.classList.contains('ant-form-item-control-input')) break;
      const p = f.memoizedProps; if (p && typeof p.onChange === 'function' && p.showTime) hit = p;
      f = f.return;
    }
    return hit;
  };
  window.__inputVal = (label) => { const it = window.__item(window.__modal('建期'), label); const i = it && it.querySelector('input'); return i ? i.value : null; };
  return !!window.__dayjs;
})()`;
const clickBtn = (re) => evalJs(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.getBoundingClientRect().width > 0 && ${re}.test(x.innerText.replace(/\\s+/g, ''))); if (!b) return 'no-button'; b.click(); return 'clicked'; })()`);
const MEASURE = `(() => [...document.querySelectorAll('.ant-table')].filter(t => t.getBoundingClientRect().width > 0).map((t) => {
  const ths = [...t.querySelectorAll('thead th')].filter(th => th.getBoundingClientRect().width > 0).map(th => [th.innerText.trim(), Math.round(th.getBoundingClientRect().width)]);
  const body = t.querySelector('.ant-table-content, .ant-table-body');
  const tbl = t.querySelector('table');
  const rows = [...t.querySelectorAll('tbody tr.ant-table-row')].slice(0, 3).map(r => Math.round(r.getBoundingClientRect().height));
  const ph = t.querySelector('tbody tr.ant-table-placeholder');
  return { tableStyleWidth: tbl && tbl.style.width, ths, rows,
    placeholderRowH: ph ? Math.round(ph.getBoundingClientRect().height) : null,
    scrollW: body && body.scrollWidth, clientW: body && body.clientWidth, hScroll: body ? body.scrollWidth > body.clientWidth : null };
}))()`;

async function connect(path) {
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
    if (m.method === 'Network.requestWillBeSent' && m.params.request.method !== 'GET') {
      reqs.set(m.params.requestId, { method: m.params.request.method, url: m.params.request.url.replace(/^http:\/\/localhost:\d+/, ''), postData: m.params.request.postData ?? null });
    }
  });
  send = (method, params = {}) => new Promise((res, rej) => {
    const myId = ++id;
    pending.set(myId, (m) => (m.error ? rej(new Error(`${method}: ${JSON.stringify(m.error)}`)) : res(m.result)));
    ws.send(JSON.stringify({ id: myId, method, params }));
  });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  if (TZ) await send('Emulation.setTimezoneOverride', { timezoneId: TZ });
  await send('Emulation.setDeviceMetricsOverride', { width: W, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Network.setCookie', { name: 'bs_admin_session', value: TOKEN, domain: 'localhost', path: '/' });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
  await send('Page.navigate', { url: `http://localhost:${APP_PORT}${path}` });
  await sleep(Number(process.env.WAIT_MS || 20000));
  return ws;
}

async function repro() {
  const issue = ARGS[1];
  const out = { tz: TZ, issue };
  out.browserOffsetMin = await evalJs('-new Date("2026-10-20T12:00:00Z").getTimezoneOffset()');
  out.pre = await evalJs(PRE);
  out.open = await clickBtn('/^建期$/'); await sleep(1500);
  out.fillIssue = await evalJs(`(() => { const it = window.__item(window.__modal('建期'), '期号'); const el = it.querySelector('input');
    const fk = Object.keys(el).find(k => k.startsWith('__reactProps$')); el[fk].onChange({ target: { value: ${JSON.stringify(issue)} } }); return 'ok'; })()`);
  await sleep(800);
  for (const [label, wall] of [['截止投注时间', '2026-10-20 20:30'], ['开盘时间', '2026-10-19 10:00']]) {
    out[`pick:${label}`] = await evalJs(`(() => { const p = window.__pickerProps(${JSON.stringify(label)}); if (!p) return 'no-picker';
      const d = window.__dayjs(${JSON.stringify(wall)}); p.onChange(d, ${JSON.stringify(wall)}); return { picked: ${JSON.stringify(wall)}, asInstant: d.toISOString() }; })()`);
    await sleep(1200);
  }
  out.shown = await evalJs(`({ closeAt: window.__inputVal('截止投注时间'), openAt: window.__inputVal('开盘时间'), drawDate: window.__inputVal('开奖日期'),
    labels: [...window.__modal('建期').querySelectorAll('.ant-form-item-label label')].map(l => l.innerText.trim()),
    extras: [...window.__modal('建期').querySelectorAll('.ant-form-item-extra')].map(e => e.innerText.trim()) })`);
  out.submit = await clickBtn('/^建期\\(草稿\\)$/'); await sleep(4000);
  const posts = [];
  for (const [rid, r] of reqs) {
    if (r.url !== '/api/admin/lottery') continue;
    let body = null; try { body = (await send('Network.getResponseBody', { requestId: rid })).body; } catch (e) { body = String(e); }
    posts.push({ ...r, response: body });
  }
  out.posts = posts;
  // 自动弹出的「本期赔率」弹窗盖着列表,先关掉再读那一行
  await evalJs(`(() => { const m = window.__modal('本期赔率'); const x = m && m.querySelector('.ant-modal-close'); if (x) x.click(); return !!x; })()`);
  await sleep(3000);
  out.row = await evalJs(`(() => { const t = [...document.querySelectorAll('.ant-table')].find(x => x.getBoundingClientRect().width > 0); if (!t) return null;
    const heads = [...t.querySelectorAll('thead th')].map(th => th.innerText.trim());
    const tr = [...t.querySelectorAll('tbody tr.ant-table-row')].find(r => r.cells[0] && r.cells[0].innerText.trim() === ${JSON.stringify(issue)});
    if (!tr) return { heads, found: false };
    return Object.fromEntries(heads.map((h, i) => [h, tr.cells[i] ? tr.cells[i].innerText.trim() : null]).filter(([h]) => ['期号', '开盘时间', '开奖日期', '截止时间'].includes(h))); })()`);
  out.console = logs; out.fp = await evalJs('window.__fp.count');
  writeFileSync(OUT, JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}

async function layout() {
  const results = [];
  const tabs = await evalJs(`[...document.querySelectorAll('.ant-tabs-tab')].map(t => t.innerText.trim())`);
  if (Array.isArray(tabs) && tabs.length) {
    for (const t of tabs) {
      await evalJs(`(() => { const x = [...document.querySelectorAll('.ant-tabs-tab')].find(e => e.innerText.trim() === ${JSON.stringify(t)}); x && x.querySelector('.ant-tabs-tab-btn').click(); })()`);
      await sleep(2000);
      results.push({ tab: t, measure: await evalJs(MEASURE) });
    }
  } else {
    results.push({ tab: null, measure: await evalJs(MEASURE) });
  }
  writeFileSync(OUT, JSON.stringify({ width: W, results, allConsole: logs, fp: await evalJs('window.__fp.count') }, null, 2));
  console.log(JSON.stringify({ width: W, results, console: logs }, null, 0));
}

const READ_LABELS = `(async (root) => {
  const pick = async (text) => { const b = [...root.querySelectorAll('.ant-radio-button-wrapper')].find(x => x.innerText.trim() === text); if (!b) return null; b.click(); await new Promise(r => setTimeout(r, 1200));
    const t = [...root.querySelectorAll('.ant-table')].find(x => x.getBoundingClientRect().width > 0);
    return t ? [...t.querySelectorAll('tbody tr.ant-table-row')].map(r => r.cells[0].innerText.trim()) : null; };
  return { texiao: await pick('特肖'), wuxing: await pick('特码五行'), text: root.innerText.slice(0, 600) };
})`;

async function labels() {
  const out = {};
  await evalJs(`(() => { const x = [...document.querySelectorAll('.ant-tabs-tab')].find(e => /赔率/.test(e.innerText)); x && x.querySelector('.ant-tabs-tab-btn').click(); return !!x; })()`);
  await sleep(2500);
  out.template = await evalJs(`${READ_LABELS}(document.querySelector('.ant-tabs-tabpane-active'))`);
  out.console = logs;
  writeFileSync(OUT, JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}

async function drawLabels() {
  const out = {};
  const issue = ARGS[0];
  out.open = await evalJs(`(() => { const t = [...document.querySelectorAll('.ant-table')].find(x => x.getBoundingClientRect().width > 0);
    const tr = t && [...t.querySelectorAll('tbody tr.ant-table-row')].find(r => r.cells[0].innerText.trim() === ${JSON.stringify(issue)});
    const b = tr && [...tr.querySelectorAll('button')].find(x => /赔率/.test(x.innerText)); if (!b) return 'no-button'; b.click(); return 'clicked'; })()`);
  await sleep(2500);
  out.draw = await evalJs(`${READ_LABELS}([...document.querySelectorAll('.ant-modal')].find(m => m.getBoundingClientRect().width > 0))`);
  out.console = logs;
  writeFileSync(OUT.replace('.json', `-${issue}.json`), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}

// 只读:列表里期号以 <prefix> 开头的每一行的 期号 / 开盘时间 / 开奖日期 / 截止时间(并发建期时 repro 读行会赶上刷新先后)。
async function rows() {
  const prefix = ARGS[0];
  const out = { tz: TZ || null, prefix };
  out.rows = await evalJs(`(() => { const t = [...document.querySelectorAll('.ant-table')].find(x => x.getBoundingClientRect().width > 0); if (!t) return null;
    const heads = [...t.querySelectorAll('thead th')].map(th => th.innerText.trim());
    return [...t.querySelectorAll('tbody tr.ant-table-row')].filter(r => r.cells[0] && r.cells[0].innerText.trim().startsWith(${JSON.stringify(prefix)}))
      .map(tr => Object.fromEntries(heads.map((h, i) => [h, tr.cells[i] ? tr.cells[i].innerText.trim() : null]).filter(([h]) => ['期号', '开盘时间', '开奖日期', '截止时间'].includes(h)))); })()`);
  out.console = logs;
  writeFileSync(OUT.replace('.json', `-${prefix}.json`), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}

async function main() {
  const path = MODE === 'layout' ? ARGS[0] : MODE === 'labels' ? '/admin/lottery-config' : '/admin/lottery-draws';
  const ws = await connect(path);
  if (MODE === 'rows') await rows();
  else if (MODE === 'repro') await repro();
  else if (MODE === 'layout') await layout();
  else if (MODE === 'labels') await labels();
  else if (MODE === 'drawLabels') await drawLabels();
  console.log('明细:', OUT);
  ws.close(); chrome.kill();
}
main().catch((e) => { console.error(e); chrome.kill(); process.exit(1); });
