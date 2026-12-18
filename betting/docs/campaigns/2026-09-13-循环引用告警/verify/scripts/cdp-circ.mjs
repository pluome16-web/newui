// 循环引用告警诊断:逐页干净加载(每页新标签页 = rc-util 的去重表清零),
// 记录每条 console.error 原文 + 调用栈;命中「circular references」时,
// 附上被判成「循环」的那个对象与整个 refSet 的内容(由加载前注入的 Set.prototype.has 包装记下)。
// 用法:node cdp-circ.mjs <port> <token> <label> <path>[#action] ...
//   action:可选,页面加载后执行的一段 JS 名(见 ACTIONS)
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const [APP_PORT, TOKEN, LABEL, ...PATHS] = process.argv.slice(2);
const DBG = 9471;
const OUT = new URL(`./cdp-${LABEL}.json`, import.meta.url).pathname;
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${DBG}`, '--no-first-run', '--no-default-browser-check',
  `--user-data-dir=${new URL('./chrome-circ', import.meta.url).pathname}`, '--window-size=1440,1000', 'about:blank',
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const INIT = `(() => {
  const origHas = Set.prototype.has;
  window.__circHits = [];
  Set.prototype.has = function (v) {
    const r = origHas.call(this, v);
    if (r && v && typeof v === 'object') window.__circLast = { set: this, a: v };
    return r;
  };
  const origErr = console.error;
  console.error = function (...args) {
    const msg = args.map(String).join(' ');
    if (msg.includes('circular references') && window.__circLast) {
      const { set, a } = window.__circLast;
      const desc = (o) => Array.isArray(o) ? { kind: 'array', length: o.length } :
        (o && typeof o === 'object') ? { kind: 'object', keys: Object.keys(o) } : { kind: typeof o, value: o };
      const items = [...set];
      const top = items[0];
      const topInfo = top && typeof top === 'object' && !Array.isArray(top) ? {
        touched: top.touched, validating: top.validating, validated: top.validated,
        errorsIsWarnings: top.errors === top.warnings, errorsLen: top.errors && top.errors.length,
        warningsLen: top.warnings && top.warnings.length, name: top.name, destroy: top.destroy,
        circularIsTopErrors: a === top.errors, circularIsTopWarnings: a === top.warnings,
      } : null;
      window.__circHits.push({ circular: desc(a), refSet: items.map(desc), leftTopMeta: topInfo, stack: new Error().stack });
    }
    return origErr.apply(this, args);
  };
})();`;

const ACTIONS = {
  // 横滚/布局量尺:表格列宽、scroll.x、行高、有无横滚
  measure: `(() => [...document.querySelectorAll('.ant-table')].filter(t => t.getBoundingClientRect().width > 0).map((t) => {
    const cols = [...t.querySelectorAll('colgroup')][0];
    const ths = [...t.querySelectorAll('thead th')].filter(th => th.getBoundingClientRect().width > 0).map(th => Math.round(th.getBoundingClientRect().width));
    const body = t.querySelector('.ant-table-content, .ant-table-body');
    const tbl = t.querySelector('table');
    const rows = [...t.querySelectorAll('tbody tr.ant-table-row')].slice(0, 3).map(r => Math.round(r.getBoundingClientRect().height));
    const ph = t.querySelector('tbody tr.ant-table-placeholder');
    const placeholderRowH = ph ? Math.round(ph.getBoundingClientRect().height) : null;
    const colgroup = cols ? [...cols.querySelectorAll('col')].map(c => c.style.width || c.getAttribute('width') || '') : null;
    return { tableStyleWidth: tbl && tbl.style.width, tableMinWidth: tbl && tbl.style.minWidth, ths, rows, placeholderRowH, colgroup,
      scrollW: body && body.scrollWidth, clientW: body && body.clientWidth, hScroll: body ? body.scrollWidth > body.clientWidth : null };
  }))()`,
  bannerEdit: `(() => { const b = [...document.querySelectorAll('button')].find(x => /编\\s*辑/.test(x.innerText)); if (b) { b.click(); return 'clicked'; } return 'no-edit-button'; })()`,
  operatorEdit: `(() => { const b = [...document.querySelectorAll('button, a')].find(x => /^编\\s*辑$/.test(x.innerText.trim())); if (b) { b.click(); return 'clicked'; } return 'no-edit-button'; })()`,
  formValues: `(() => [...document.querySelectorAll('form input, form textarea')].filter(i => i.id).slice(0, 40).map(i => [i.id, i.type === 'checkbox' ? i.checked : i.value]))()`,
};

async function main() {
  let targets;
  for (let i = 0; i < 40; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${DBG}/json`)).json(); break; } catch { await sleep(500); }
  }
  const results = [];
  for (const spec of PATHS) {
    const [path, ...acts] = spec.split('#');
    const tgt = await (await fetch(`http://127.0.0.1:${DBG}/json/new?about:blank`, { method: 'PUT' })).json();
    const ws = new WebSocket(tgt.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r));
    const logs = []; let id = 0; const pending = new Map();
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
      if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) {
        logs.push({ type: m.params.type, text: m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 400),
          frames: (m.params.stackTrace?.callFrames || []).slice(0, 12).map((f) => `${f.functionName || '(anon)'} @ ${f.url.replace(/^.*\/_next\//, '_next/')}:${f.lineNumber}`) });
      }
      if (m.method === 'Runtime.exceptionThrown') logs.push({ type: 'exception', text: m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text });
    });
    const send = (method, params = {}) => new Promise((res, rej) => {
      const myId = ++id;
      pending.set(myId, (m) => (m.error ? rej(new Error(`${method}: ${JSON.stringify(m.error)}`)) : res(m.result)));
      ws.send(JSON.stringify({ id: myId, method, params }));
    });
    await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
    const width = Number(process.env.VIEW_W || 1440);
    await send('Emulation.setDeviceMetricsOverride', { width, height: 1000, deviceScaleFactor: 1, mobile: false });
    await send('Network.setCookie', { name: 'bs_admin_session', value: TOKEN, domain: 'localhost', path: '/' });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
    await send('Page.navigate', { url: `http://localhost:${APP_PORT}${path}` });
    await sleep(Number(process.env.WAIT_MS || 14000));
    const evals = {};
    const ev = async (name) => (await send('Runtime.evaluate', { expression: ACTIONS[name], returnByValue: true })).result.value;
    const hitsAfterLoad = (await send('Runtime.evaluate', { expression: 'JSON.stringify(window.__circHits)', returnByValue: true })).result.value;
    const finalUrl = (await send('Runtime.evaluate', { expression: 'location.href', returnByValue: true })).result.value;
    for (const a of acts) { evals[a] = await ev(a); await sleep(a === 'measure' || a === 'formValues' ? 200 : 3000); }
    const hitsFinal = (await send('Runtime.evaluate', { expression: 'JSON.stringify(window.__circHits)', returnByValue: true })).result.value;
    results.push({ path, finalUrl, width, logs, hitsAfterLoad: JSON.parse(hitsAfterLoad || '[]').length, hits: JSON.parse(hitsFinal || '[]'), evals });
    ws.close();
    await fetch(`http://127.0.0.1:${DBG}/json/close/${tgt.id}`);
  }
  writeFileSync(OUT, JSON.stringify(results, null, 2));
  for (const r of results) {
    const circ = r.logs.filter((l) => l.text.includes('circular references')).length;
    console.log(`${r.path}  → ${r.finalUrl.replace(/^http:\/\/localhost:\d+/, '')}  w=${r.width}  console.error/warn 共 ${r.logs.length} 条,其中 circular ${circ} 条(加载阶段命中 ${r.hitsAfterLoad},含操作后 ${r.hits.length})`);
  }
  console.log('明细:', OUT);
  chrome.kill();
}
main().catch((e) => { console.error(e); chrome.kill(); process.exit(1); });
