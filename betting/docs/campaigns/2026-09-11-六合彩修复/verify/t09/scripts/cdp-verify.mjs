// T09 修后实机:headless Chrome + CDP(内置面板 document.hidden 恒 true,期号搜索的防抖定时器被节流)。
import { writeFileSync } from 'node:fs';
const PORT = 9333, BASE = 'http://localhost:3109', TOKEN = process.env.T09_TOKEN, OUT = process.env.T09_OUTDIR;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json();
const ws = new WebSocket(t.webSocketDebuggerUrl);
let id = 0; const pending = new Map(); const consoleErrors = [];
let page = '(none)';
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id); return; }
  if (msg.method === 'Runtime.consoleAPICalled' && (msg.params.type === 'error' || msg.params.type === 'warning' || msg.params.type === 'assert')) {
    consoleErrors.push({ page, type: msg.params.type, text: msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 400) });
  } else if (msg.method === 'Runtime.exceptionThrown') {
    consoleErrors.push({ page, type: 'exception', text: JSON.stringify(msg.params.exceptionDetails).slice(0, 400) });
  } else if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') {
    consoleErrors.push({ page, type: 'log', text: `${msg.params.entry.text} ${msg.params.entry.url ?? ''}`.slice(0, 400) });
  }
};
await new Promise((r) => { ws.onopen = r; });
const send = (method, params = {}) => new Promise((res) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
  return r.result?.result?.value;
};
const waitFor = async (expr, timeout = 180000) => {
  const s = Date.now();
  while (Date.now() - s < timeout) { try { if (await ev(expr)) return true; } catch { /* 页面还没好 */ } await sleep(500); }
  throw new Error(`等不到:${expr}`);
};
const shot = async (name) => {
  const r = await send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(`${OUT}/${name}.png`, Buffer.from(r.result.data, 'base64'));
};
await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable'); await send('Network.enable');
await send('Network.setCookie', { name: 'bs_admin_session', value: TOKEN, domain: 'localhost', path: '/' });
const setWidth = (w) => send('Emulation.setDeviceMetricsOverride', { width: w, height: 1000, deviceScaleFactor: 1, mobile: false });
const nav = async (path) => {
  page = path;
  await send('Page.navigate', { url: BASE + path });
  // 三页在夹具下都有数据行:等到行出来(空态那一帧是取数前的,不能当「加载完」)。
  await waitFor("document.readyState === 'complete' && !!document.querySelector('.ant-table tbody tr.ant-table-row')");
  await sleep(2000);
};

const MEASURE = `(() => {
  const t = document.querySelector('.ant-table');
  const tbl = t.querySelector('table');
  const c = t.querySelector('.ant-table-content') || t.querySelector('.ant-table-body');
  const rows = [...t.querySelectorAll('tbody tr.ant-table-row')];
  const heights = rows.map((r) => Math.round(r.getBoundingClientRect().height));
  return {
    width: innerWidth,
    columns: [...t.querySelectorAll('thead th')].map((th) => th.innerText.trim() + ':' + Math.round(th.getBoundingClientRect().width)).join(' | '),
    tableWidth: Math.round(tbl.getBoundingClientRect().width), tableStyle: tbl.getAttribute('style'),
    containerWidth: c.clientWidth, scrollWidth: c.scrollWidth, horizontalScroll: c.scrollWidth > c.clientWidth,
    rowCount: rows.length, rowHeights: [...new Set(heights)].join(','),
    rowHeightByIssue: rows.map((r, i) => r.children[0].innerText.trim() + '=' + heights[i]).join(' '),
    overflowingCells: rows.flatMap((r) => [...r.children].filter((td) => td.scrollWidth > td.clientWidth + 1).map((td) => r.children[0].innerText.trim() + '#' + [...r.children].indexOf(td))),
    pager: document.querySelector('.ant-pagination')?.innerText.replace(/\\n/g, ' ') ?? null,
    newButtonInToolbar: [...document.querySelectorAll('button')].filter((b) => b.innerText.replace(/\\s/g, '') === '建期').map((b) => !!b.closest('.ant-pro-table-list-toolbar')),
  };
})()`;

const report = {};
for (const w of [1350, 1920]) {
  await setWidth(w);
  const r = {};
  // ── 期次管理 ──
  await nav('/admin/lottery-draws');
  r.drawsPage1 = await ev(MEASURE);
  await shot(`after-draws-p1-${w}`);
  await ev("document.querySelector('.ant-pagination-item-7').click()");
  await waitFor("[...document.querySelectorAll('.ant-table tbody tr.ant-table-row')].some((r) => r.children[0].innerText.trim() === 'L-0001')", 30000);
  await sleep(800);
  r.drawsLastPage = await ev(`(() => { const m = ${MEASURE}; const rows = [...document.querySelectorAll('.ant-table tbody tr.ant-table-row')];
    m.rows = rows.map((x) => x.children[0].innerText.trim() + '[' + x.children[1].innerText.trim() + '] ops=' + x.lastElementChild.innerText.replace(/\\n/g, ' / ')).join(' ; '); return m; })()`);
  await shot(`after-draws-last-${w}`);
  if (w === 1350) {
    await ev(`(() => { document.querySelector('.ant-pagination-options .ant-select-selector').dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); })()`);
    await waitFor("[...document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')].some((o) => o.innerText.includes('50'))", 10000);
    await ev("[...document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')].find((o) => o.innerText.includes('50')).click()");
    // 停在第 7 页切到每页 50:132 期只有 3 页,antd 会把页码夹到末页(第 3 页)再回调 —— 等页码器变成 3 页。
    await waitFor("document.querySelectorAll('.ant-pagination-item').length === 3 && document.querySelectorAll('.ant-table tbody tr.ant-table-row').length > 0", 30000);
    await sleep(1500);
    const pagerState = `(() => { const rows = [...document.querySelectorAll('.ant-table tbody tr.ant-table-row')];
      return { pager: document.querySelector('.ant-pagination').innerText.replace(/\\n/g, ' '), active: document.querySelector('.ant-pagination-item-active')?.innerText, rowCount: rows.length, first: rows[0].children[0].innerText, last: rows[rows.length - 1].children[0].innerText }; })()`;
    r.drawsPageSize50RightAfterSwitch = await ev(pagerState);
    await ev("document.querySelector('.ant-pagination-item-1').click()");
    await waitFor("document.querySelectorAll('.ant-table tbody tr.ant-table-row').length === 50", 30000);
    await sleep(800);
    r.drawsPageSize50 = await ev(pagerState);
    await ev("document.querySelector('.ant-pagination-item-3').click()");
    await waitFor("[...document.querySelectorAll('.ant-table tbody tr.ant-table-row')].some((r) => r.children[0].innerText.trim() === 'L-0001')", 30000);
    r.drawsPageSize50Last = await ev(`(() => { const rows = [...document.querySelectorAll('.ant-table tbody tr.ant-table-row')];
      return { pager: document.querySelector('.ant-pagination').innerText.replace(/\\n/g, ' '), rowCount: rows.length, first: rows[0].children[0].innerText, last: rows[rows.length - 1].children[0].innerText }; })()`);
  }
  // ── 开奖管理 ──
  await nav('/admin/lottery');
  r.review = await ev(`(() => { const m = ${MEASURE}; const rows = [...document.querySelectorAll('.ant-table tbody tr.ant-table-row')];
    m.rows = rows.map((x) => x.children[0].innerText.trim() + '[' + x.children[1].innerText.trim() + '] ops=' + x.lastElementChild.innerText.replace(/\\n/g, ' / ')).join(' ; '); return m; })()`);
  await shot(`after-review-${w}`);
  // ── 注单页 ──
  await nav('/admin/lottery-bets');
  r.bets = await ev(MEASURE);
  if (w === 1350) {
    const openDrawSelect = `(() => { const s = [...document.querySelectorAll('.ant-select')].find((x) => x.innerText.includes('期号') || x.querySelector('.ant-select-selection-placeholder')?.innerText.includes('期号'));
      s.querySelector('.ant-select-selector').dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); s.querySelector('input').focus(); return true; })()`;
    await ev(openDrawSelect);
    await waitFor("document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item').length > 0", 15000);
    r.betsDropdownBlank = await ev(`new Promise((res) => { const h = document.querySelector('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .rc-virtual-list-holder'); const first = [...document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item')].map((o) => o.innerText).slice(0, 3);
      if (h) h.scrollTop = 99999; setTimeout(() => res({ first, bottom: [...document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item')].map((o) => o.innerText).slice(-2) }), 800); })`);
    await shot('after-bets-dropdown-blank-1350');
    await send('Input.insertText', { text: 'L-0001' });
    await waitFor("[...document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')].some((o) => o.innerText.trim() === 'L-0001')", 20000);
    r.betsDropdownSearch = await ev("[...document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item')].map((o) => o.innerText)");
    await shot('after-bets-dropdown-search-1350');
    await ev("[...document.querySelectorAll('.ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option')].find((o) => o.innerText.trim() === 'L-0001').click()");
    await waitFor("(() => { const rows = [...document.querySelectorAll('.ant-table tbody tr.ant-table-row')]; return rows.length > 0 && rows.every((r) => r.children[1].innerText.trim() === 'L-0001'); })()", 20000);
    await sleep(800);
    r.betsFilteredByEarliest = await ev(`(() => { const m = ${MEASURE}; m.selected = [...document.querySelectorAll('.ant-select-selection-item')].map((x) => x.innerText);
      m.rows = [...document.querySelectorAll('.ant-table tbody tr.ant-table-row')].map((x) => x.children[1].innerText + '/' + x.children[3].innerText + '/' + x.children[4].innerText + '/' + x.children[6].innerText).join(' ; '); return m; })()`);
    await shot('after-bets-filtered-1350');
  }
  report[w] = r;
}
report.consoleErrors = consoleErrors;
console.log(JSON.stringify(report, null, 2));
ws.close();
process.exit(0);
