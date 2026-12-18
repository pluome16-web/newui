// T26 实机:修前修后跑同一份。两种模式:
//   repro  <tz> <玩家标签> —— 浏览器时区设成 <tz>(CDP Emulation.setTimezoneOverride),打开提现审核页,
//                             找到玩家 t26-<标签> 那一行 →「核实处理」→「标记已付」→「链下付款」,
//                             「点选」付款时间 2026-09-10 20:30 → 记 输入框显示 / 标签 / 未来日期与时刻能不能选 /
//                             提交体 / 接口回包 → 打开详情抽屉读「付款时间:」那一行
//   layout                 —— 列表各列宽度 / 横滚 / 行高,顶部状态分段逐个点开再量。宽度取 VIEW_W
// 「点选」= 调 antd DatePicker 自己的 onChange,喂一个**浏览器本地时区**的 dayjs —— 与运营在面板上点那一格
// 产出的是同一种值。修前那个 onChange 是 Form 注入的,修后是 TenantDateTimePicker 的;脚本不用分两套。
// 用法:node cdp-t26.mjs <appPort> <token> <label> <mode> [args...]
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [APP_PORT, TOKEN, LABEL, MODE, ...ARGS] = process.argv.slice(2);
const DBG = Number(process.env.DBG_PORT || 9491);
const W = Number(process.env.VIEW_W || 1440);
const TZ = MODE === 'repro' ? ARGS[0] : (process.env.BROWSER_TZ || '');
const RAW = process.env.RAW_DIR || fileURLToPath(new URL('../raw/', import.meta.url));
mkdirSync(RAW, { recursive: true });
const tag = MODE === 'repro' ? `-${ARGS[0].replace(/\//g, '_')}` : MODE === 'layout' ? `-${W}` : '';
const OUT = join(RAW, `${MODE}-${LABEL}${tag}.json`);
const chrome = spawn(process.env.CHROME_BIN || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${DBG}`, '--no-first-run', '--no-default-browser-check',
  `--user-data-dir=${process.env.CHROME_DIR || join(tmpdir(), `chrome-t26-${DBG}`)}`, `--window-size=${W},1000`, 'about:blank',
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
setInterval(() => {}, 10_000); // 保活:WebSocket 断开时别让事件循环空掉直接退出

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
  window.__item = (label) => { const m = window.__modal('核实处理'); return m && [...m.querySelectorAll('.ant-form-item')].find(x => {
    const l = x.querySelector('.ant-form-item-label label'); return l && l.innerText.startsWith(label) && x.getBoundingClientRect().width > 0; }); };
  // 从选择器 DOM 往上走,取**最外层**带 showTime + onChange 的组件 = antd DatePicker 本体(到 Form.Item 控件容器为止)。
  window.__pickerProps = () => {
    const it = window.__item('付款时间'); if (!it) return null;
    const el = it.querySelector('.ant-picker'); if (!el) return null;
    const fk = Object.keys(el).find(k => k.startsWith('__reactFiber$')); let f = el[fk]; let hit = null;
    while (f) {
      if (f.stateNode instanceof HTMLElement && f.stateNode.classList.contains('ant-form-item-control-input')) break;
      const p = f.memoizedProps; if (p && typeof p.onChange === 'function' && p.showTime) hit = p;
      f = f.return;
    }
    return hit;
  };
  window.__setText = (label, value) => { const it = window.__item(label); const el = it && it.querySelector('input, textarea'); if (!el) return 'no-input';
    const pk = Object.keys(el).find(k => k.startsWith('__reactProps$')); el[pk].onChange({ target: { value } }); return 'ok'; };
  return !!window.__dayjs;
})()`;
const visibleBtn = (re, scope = 'document') => `[...${scope}.querySelectorAll('button')].find(x => x.getBoundingClientRect().width > 0 && ${re}.test(x.innerText.replace(/\\s+/g, '')))`;
const MEASURE = `(() => [...document.querySelectorAll('.ant-table')].filter(t => t.getBoundingClientRect().width > 0 && !t.closest('.ant-modal, .ant-drawer')).map((t) => {
  const ths = [...t.querySelectorAll('thead th')].filter(th => th.getBoundingClientRect().width > 0).map(th => [th.innerText.trim(), Math.round(th.getBoundingClientRect().width)]);
  const body = t.querySelector('.ant-table-content, .ant-table-body');
  const tbl = t.querySelector('table');
  const rows = [...t.querySelectorAll('tbody tr.ant-table-row')].slice(0, 5).map(r => Math.round(r.getBoundingClientRect().height));
  const ph = t.querySelector('tbody tr.ant-table-placeholder');
  return { tableStyleWidth: tbl && tbl.style.width, ths, rows, rowCount: t.querySelectorAll('tbody tr.ant-table-row').length,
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
  ws.addEventListener('close', () => { for (const [, rej] of pending) rej({ error: { message: 'ws closed' } }); pending.clear(); });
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
  await send('Page.navigate', { url: `http://localhost:${APP_PORT}${path}` });
  // 等水合:表格里的链接挂上 React props 才算
  for (let i = 0; i < 90; i++) {
    const ok = await evalJs(`(() => { const a = document.querySelector('.ant-segmented-item input'); return !!a && Object.keys(a).some(k => k.startsWith('__reactProps$')); })()`).catch(() => false);
    if (ok === true) break;
    await sleep(1000);
  }
  await sleep(Number(process.env.WAIT_MS || 3000));
  return ws;
}

const rowOf = (user) => `[...document.querySelectorAll('.ant-table tbody tr.ant-table-row')].find(r => [...r.querySelectorAll('a')].some(a => a.innerText.trim() === ${JSON.stringify(user)}))`;

async function repro() {
  const user = `t26-${ARGS[1]}`;
  const wall = '2026-09-10 20:30';
  const out = { tz: TZ, user, picked: wall };
  out.browserOffsetMin = await evalJs('-new Date("2026-09-10T12:00:00Z").getTimezoneOffset()');
  out.pre = await evalJs(PRE);
  // 存疑单在「打款中」分段(默认停在「待审核」)。切过去,等那一行出现并挂上 React props。
  out.segment = await evalJs(`(() => { const x = [...document.querySelectorAll('.ant-segmented-item')].filter(e => !e.closest('.ant-modal')).find(e => e.innerText.trim() === '打款中'); if (!x) return 'no-seg'; x.click(); return 'clicked'; })()`);
  for (let i = 0; i < 30; i++) {
    const ok = await evalJs(`(() => { const tr = ${rowOf(user)}; const b = tr && ${visibleBtn('/^核实处理$/', 'tr')}; return !!b && Object.keys(b).some(k => k.startsWith('__reactProps$')); })()`);
    if (ok === true) break;
    await sleep(1000);
  }
  out.open = await evalJs(`(() => { const tr = ${rowOf(user)}; if (!tr) return 'no-row'; const b = ${visibleBtn('/^核实处理$/', 'tr')}; if (!b) return 'no-button'; b.click(); return 'clicked'; })()`);
  await sleep(1500);
  out.mode = await evalJs(`(() => { const m = window.__modal('核实处理'); const it = m && [...m.querySelectorAll('.ant-segmented-item')].find(x => x.innerText.trim() === '标记已付'); if (!it) return 'no-seg'; it.click(); return 'clicked'; })()`);
  await sleep(800);
  // 付款方式与三个文字字段不是本单被测对象:经这张表单自己的实例 setFieldsValue 写入(JS 点单选框在无头里不稳定)。
  out.method = await evalJs(`(() => { const m = window.__modal('核实处理');
    const f = m && [...m.querySelectorAll('form')].find(x => x.querySelector('.ant-radio-group')); if (!f) return 'no-form';
    const fk = Object.keys(f).find(k => k.startsWith('__reactFiber$')); let n = f[fk];
    while (n && !(n.memoizedProps && n.memoizedProps.form && typeof n.memoizedProps.form.setFieldsValue === 'function')) n = n.return;
    if (!n) return 'no-instance'; window.__markPaidForm = n.memoizedProps.form;
    window.__markPaidForm.setFieldsValue({ method: 'offchain' });
    return 'set'; })()`);
  await sleep(1500);
  // 链下那几个字段在切换方式之后才挂上,先切、等挂上、再写(否则值会被新挂上的字段冲掉)。
  out.text = await evalJs(`(() => { window.__markPaidForm.setFieldsValue({ ref: 'T26-${ARGS[1]}', payer: '公司对公户(T26 验收)', note: 'T26 时区复现:${TZ}' }); return 'set'; })()`);
  await sleep(1000);
  out.fill = await evalJs(`(() => { const v = window.__markPaidForm.getFieldsValue(true); return { method: v.method, ref: v.ref, payer: v.payer, note: v.note,
    visibleLabels: [...window.__modal('核实处理').querySelectorAll('.ant-form-item-label label')].filter(l => l.getBoundingClientRect().width > 0).map(l => l.innerText.trim()) }; })()`);
  await sleep(500);
  out.pick = await evalJs(`(() => { const p = window.__pickerProps(); if (!p) return 'no-picker';
    const d = window.__dayjs(${JSON.stringify(wall)}); p.onChange(d, ${JSON.stringify(wall)}); return { asBrowserInstant: d.toISOString() }; })()`);
  await sleep(1200);
  // 「未来不能选」:喂浏览器本地时区的 dayjs 给选择器自己的 disabledDate / disabledTime(与面板渲染每一格时调用的是同一个函数)。
  out.future = await evalJs(`(() => { const p = window.__pickerProps(); if (!p) return 'no-picker'; const dj = window.__dayjs; const now = dj();
    const dd = (x) => (typeof p.disabledDate === 'function' ? p.disabledDate(x, { type: 'date' }) : 'no-disabledDate');
    const t = typeof p.disabledTime === 'function' ? p.disabledTime(now) : null;
    return {
      tomorrow: dd(now.add(1, 'day').startOf('day')), in3days: dd(now.add(3, 'day')), yesterday: dd(now.subtract(1, 'day')), paidDay: dd(dj(${JSON.stringify(wall)})),
      disabledTime: t ? { hoursCount: (t.disabledHours ? t.disabledHours() : []).length } : 'no-disabledTime',
    }; })()`);
  out.formValue = await evalJs(`(() => { const v = window.__markPaidForm.getFieldsValue(true).paidAt; return v == null ? null : (typeof v === 'string' ? { string: v } : { dayjsIso: v.toISOString(), dayjsLocal: v.format('YYYY-MM-DD HH:mm:ss') }); })()`);
  out.shown = await evalJs(`(() => { const it = window.__item('付款时间'); const i = it && it.querySelector('input');
    const m = window.__modal('核实处理'); return { value: i ? i.value : null, placeholder: i ? i.placeholder : null,
      labels: [...m.querySelectorAll('.ant-form-item-label label')].filter(l => l.getBoundingClientRect().width > 0).map(l => l.innerText.trim()) }; })()`);
  out.submit = await evalJs(`(() => { const m = window.__modal('核实处理'); const b = m && ${visibleBtn('/^确认标记已付$/', 'm')}; if (!b) return 'no-button'; b.click(); return 'clicked'; })()`);
  await sleep(4000);
  const posts = [];
  for (const [rid, r] of reqs) {
    if (r.url !== '/api/admin/withdrawals') continue;
    let body = null; try { body = (await send('Network.getResponseBody', { requestId: rid })).body; } catch (e) { body = String(e); }
    posts.push({ ...r, response: body });
  }
  out.posts = posts;
  await sleep(1500);
  await evalJs(`(() => { const x = [...document.querySelectorAll('.ant-segmented-item')].filter(e => !e.closest('.ant-modal')).find(e => e.innerText.trim() === '全部'); x && x.click(); })()`);
  await sleep(3000);
  out.detailOpen = await evalJs(`(() => { const tr = ${rowOf(user)}; const a = tr && [...tr.querySelectorAll('a')].find(x => x.innerText.trim() === ${JSON.stringify(user)}); if (!a) return 'no-row'; a.click(); return 'clicked'; })()`);
  await sleep(2500);
  out.detail = await evalJs(`(() => { const d = [...document.querySelectorAll('.ant-drawer-content')].find(x => x.getBoundingClientRect().width > 0); if (!d) return null;
    return d.innerText.split('\\n').filter(l => /付款时间|凭证号|标记/.test(l)); })()`);
  out.console = logs;
  writeFileSync(OUT, JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}

// 只读:切到「全部」,打开玩家 t26-<标签> 那一行的详情抽屉,读「付款时间:」等几行(浏览器时区取 BROWSER_TZ)。
async function detail() {
  const user = `t26-${ARGS[0]}`;
  const out = { tz: TZ || null, user };
  await evalJs(`(() => { const x = [...document.querySelectorAll('.ant-segmented-item')].filter(e => !e.closest('.ant-modal')).find(e => e.innerText.trim() === '全部'); x && x.click(); })()`);
  for (let i = 0; i < 30; i++) {
    const ok = await evalJs(`(() => { const tr = ${rowOf(user)}; return !!tr; })()`);
    if (ok === true) break;
    await sleep(1000);
  }
  out.open = await evalJs(`(() => { const tr = ${rowOf(user)}; const a = tr && [...tr.querySelectorAll('a')].find(x => x.innerText.trim() === ${JSON.stringify(user)}); if (!a) return 'no-row'; a.click(); return 'clicked'; })()`);
  await sleep(2500);
  out.detail = await evalJs(`(() => { const d = [...document.querySelectorAll('.ant-drawer-content')].find(x => x.getBoundingClientRect().width > 0); if (!d) return null;
    return d.innerText.split('\\n').filter(l => /付款时间|凭证号|标记/.test(l)); })()`);
  out.console = logs;
  writeFileSync(OUT.replace('.json', `-${ARGS[0]}.json`), JSON.stringify(out, null, 2));
  console.log(JSON.stringify(out, null, 2));
}

async function layout() {
  const results = [];
  const segs = await evalJs(`[...document.querySelectorAll('.ant-segmented-item')].filter(x => !x.closest('.ant-modal')).map(t => t.innerText.trim())`);
  for (const s of Array.isArray(segs) && segs.length ? segs : [null]) {
    if (s) {
      await evalJs(`(() => { const x = [...document.querySelectorAll('.ant-segmented-item')].filter(e => !e.closest('.ant-modal')).find(e => e.innerText.trim() === ${JSON.stringify(s)}); x && x.click(); })()`);
      await sleep(Number(process.env.SEG_WAIT_MS || 2500));
    }
    results.push({ segment: s, measure: await evalJs(MEASURE) });
  }
  writeFileSync(OUT, JSON.stringify({ width: W, results, console: logs }, null, 2));
  console.log(JSON.stringify({ width: W, results, console: logs }, null, 0));
}

async function main() {
  const ws = await connect('/admin/withdrawals');
  if (MODE === 'repro') await repro();
  else if (MODE === 'layout') await layout();
  else if (MODE === 'detail') await detail();
  console.log('明细:', OUT);
  ws.close(); chrome.kill(); process.exit(0);
}
main().catch((e) => { console.error(e); chrome.kill(); process.exit(1); });
