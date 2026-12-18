// T17 实机走查:本机 Chrome headless + CDP(内置面板隐藏时 document.hidden 恒 true、截图不可用)。
// 只量不改:控制台 error / warning / 异常原文 · 各表列宽 · scroll.x(有无横滚)· 行高是否一致。
// 环境变量:BASE · CDP_PORT · ADMIN_TOKEN · ENTER_TOKEN · PLAYER_TOKEN。结果 JSON 打到 stdout。
const BASE = process.env.BASE, PORT = process.env.CDP_PORT;
const { ADMIN_TOKEN, ENTER_TOKEN, PLAYER_TOKEN } = process.env;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t = await (await fetch(`http://127.0.0.1:${PORT}/json/new?about:blank`, { method: 'PUT' })).json();
const ws = new WebSocket(t.webSocketDebuggerUrl);
let id = 0; const pending = new Map(); const consoleLog = [];
let step = '(none)';
ws.onmessage = (m) => {
  const msg = JSON.parse(m.data);
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id).res(msg); pending.delete(msg.id); return; }
  if (msg.method === 'Runtime.consoleAPICalled' && ['error', 'warning', 'assert'].includes(msg.params.type)) {
    consoleLog.push({ step, type: msg.params.type, text: msg.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 600) });
  } else if (msg.method === 'Runtime.exceptionThrown') {
    const d = msg.params.exceptionDetails;
    consoleLog.push({ step, type: 'exception', text: `${d.text} ${d.exception?.description ?? ''}`.slice(0, 600) });
  } else if (msg.method === 'Log.entryAdded' && ['error', 'warning'].includes(msg.params.entry.level)) {
    consoleLog.push({ step, type: `log-${msg.params.entry.level}`, text: `${msg.params.entry.text} ${msg.params.entry.url ?? ''}`.slice(0, 600) });
  }
};
ws.onclose = () => { for (const p of pending.values()) p.rej(new Error('ws closed')); pending.clear(); };
const keepAlive = setInterval(() => {}, 1000);
await new Promise((r) => { ws.onopen = r; });
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expr) => {
  const r = await send('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
  if (r.result?.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
  return r.result?.result?.value;
};
const waitFor = async (expr, timeout = 240000) => {
  const s = Date.now();
  while (Date.now() - s < timeout) { try { if (await ev(expr)) return true; } catch { /* 还没好 */ } await sleep(500); }
  throw new Error(`等不到:${expr}`);
};
await send('Runtime.enable'); await send('Log.enable'); await send('Page.enable'); await send('Network.enable');
const setCookie = (name, value) => send('Network.setCookie', { name, value, domain: 'localhost', path: '/' });
await setCookie('bs_admin_session', ADMIN_TOKEN);
await setCookie('bs_session', PLAYER_TOKEN);
const setWidth = (w, mobile = false) => send('Emulation.setDeviceMetricsOverride', { width: w, height: mobile ? 812 : 1000, deviceScaleFactor: 1, mobile });
const nav = async (path, ready) => {
  await send('Page.navigate', { url: BASE + path });
  await waitFor(`document.readyState === 'complete' && (${ready})`);
  await sleep(3000);
};
const hydrated = (sel) => `(() => { const e = ${sel}; return !!e && Object.keys(e).some((k) => k.startsWith('__reactProps')); })()`;
const clickTab = async (label) => {
  const sel = `[...document.querySelectorAll('.ant-tabs-tab')].find((x) => x.innerText.trim() === ${JSON.stringify(label)})?.querySelector('.ant-tabs-tab-btn')`;
  await waitFor(hydrated(sel), 60000);
  for (let i = 0; i < 5; i++) {
    await ev(`${sel}.click()`);
    await sleep(800);
    if (await ev(`document.querySelector('.ant-tabs-tab-active')?.innerText.trim() === ${JSON.stringify(label)}`)) return;
  }
  throw new Error(`页签没切过去:${label}`);
};

// 只量「可见」的表(页签里没激活的 pane 宽度为 0)。
const MEASURE = `(() => {
  const vis = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const tables = [...document.querySelectorAll('.ant-table-wrapper')].filter(vis).map((w) => {
    const tbl = w.querySelector('table');
    const c = w.querySelector('.ant-table-content') || w.querySelector('.ant-table-body');
    const rows = [...w.querySelectorAll('tbody tr.ant-table-row')].filter(vis);
    const heights = rows.map((r) => Math.round(r.getBoundingClientRect().height));
    const head = [...w.querySelectorAll('thead th')].filter(vis);
    return {
      columns: head.map((th) => (th.innerText.trim() || '(空)') + ':' + Math.round(th.getBoundingClientRect().width)).join(' | '),
      colgroup: [...(tbl?.querySelectorAll('colgroup col') ?? [])].map((c) => c.style.width || c.getAttribute('width') || '-').join(','),
      tableWidth: tbl ? Math.round(tbl.getBoundingClientRect().width) : null,
      tableStyle: tbl?.getAttribute('style') ?? null,
      containerWidth: c?.clientWidth ?? null, scrollWidth: c?.scrollWidth ?? null,
      horizontalScroll: c ? c.scrollWidth > c.clientWidth : null,
      rowCount: rows.length, rowHeights: [...new Set(heights)].join(','),
      rowHeightsDetail: heights.length ? rows.map((r, i) => (r.children[0]?.innerText.trim().slice(0, 12) ?? '') + '=' + heights[i]).join(' ') : '',
      overflowingCells: rows.flatMap((r) => [...r.children].filter((td) => td.scrollWidth > td.clientWidth + 1 && !td.querySelector('.ant-typography-ellipsis, [class*=ellipsis]') && getComputedStyle(td).textOverflow !== 'ellipsis').map((td) => (r.children[0]?.innerText.trim() ?? '') + '#' + [...r.children].indexOf(td))).slice(0, 10),
      empty: !!w.querySelector('.ant-table-placeholder'),
    };
  });
  return { width: innerWidth, docOverflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth, tables };
})()`;

const report = { admin: {}, player: {}, forbidden: null, lastStep: null };
const consoleOf = (s) => consoleLog.filter((c) => c.step === s);
// 每 2 秒把中间结果落盘:中途某一步等不到时,前面量到的不丢。
const { writeFileSync } = await import('node:fs');
const flush = () => { if (process.env.OUT) writeFileSync(process.env.OUT, JSON.stringify({ ...report, lastStep: step, console: consoleLog }, null, 2)); };
setInterval(flush, 2000);
process.on('exit', flush);

for (const w of [1350, 1920]) {
  await setWidth(w);
  const r = {};
  report.admin[w] = r;
  step = `期次管理@${w}`;
  await nav('/admin/lottery-draws', "!!document.querySelector('.ant-table tbody tr.ant-table-row')");
  r.draws = await ev(MEASURE);

  step = `开奖管理·开奖录入审核@${w}`;
  await nav('/admin/lottery', "!!document.querySelector('.ant-table tbody tr.ant-table-row')");
  r.review = await ev(MEASURE);
  step = `开奖管理·历史开奖@${w}`;
  await clickTab('历史开奖');
  await waitFor("[...document.querySelectorAll('.ant-tabs-tabpane-active .ant-table tbody tr.ant-table-row')].length > 0", 90000);
  await sleep(2500);
  r.history = await ev(MEASURE);

  step = `注单@${w}`;
  await nav('/admin/lottery-bets', "!!document.querySelector('.ant-table tbody tr.ant-table-row')");
  r.bets = await ev(MEASURE);
  // 「盘中敞口看板」在这一页是**折叠面板**(默认收起),不是页签。
  step = `注单·盘中敞口看板@${w}`;
  const expHeader = "[...document.querySelectorAll('.ant-collapse-header')].find((h) => h.innerText.includes('盘中敞口看板'))";
  await waitFor(hydrated(expHeader), 60000);
  for (let i = 0; i < 5 && !(await ev(`!!${expHeader}.closest('.ant-collapse-item-active')`)); i++) { await ev(`${expHeader}.click()`); await sleep(1000); }
  await sleep(10000);
  r.exposure = await ev(`(() => { const m = ${MEASURE}; m.paneText = document.querySelector('.ant-collapse-item-active .ant-collapse-content')?.innerText.slice(0, 400); return m; })()`);

  step = `六合彩配置·彩种与限额@${w}`;
  await nav('/admin/lottery-config', "!!document.querySelector('.ant-tabs-tab')");
  await sleep(4000);
  r.configSettings = await ev(MEASURE);
  step = `六合彩配置·默认赔率模板@${w}`;
  await clickTab('默认赔率模板');
  await sleep(3000);
  r.configOdds = await ev(MEASURE);
  step = `六合彩配置·玩法规则@${w}`;
  await clickTab('玩法规则');
  await waitFor("!!document.querySelector('.ant-tabs-tabpane-active textarea')", 60000);
  await sleep(3000);
  r.configRules = await ev(`(() => { const m = ${MEASURE}; const p = document.querySelector('.ant-tabs-tabpane-active'); m.textareaLen = p.querySelector('textarea')?.value.length; m.previewTables = p.querySelectorAll('table').length; return m; })()`);
  report.admin[w] = r;
}

// roadmap「首页报 FORBIDDEN」那条:只有录号权的账号手输期次管理地址。
await setWidth(1350);
step = '只有录号权·手输期次管理';
await setCookie('bs_admin_session', ENTER_TOKEN);
await send('Page.navigate', { url: BASE + '/admin/lottery-draws' });
await sleep(15000);
report.forbidden = await ev("({ href: location.href, title: document.title, text: document.body.innerText.slice(0, 400) })");
await setCookie('bs_admin_session', ADMIN_TOKEN);

const PLAYER_READY = "!!document.querySelector('h1') && [...document.querySelectorAll('button')].some((b) => b.innerText.trim() === '玩法规则')";
const dialogOpen = (title) => `[...document.querySelectorAll('[role=dialog]')].some((d) => d.innerText.includes(${JSON.stringify(title)}))`;
const closeDialog = async () => {
  await ev(`(() => { const d = [...document.querySelectorAll('[role=dialog]')].pop(); const b = d && [...d.querySelectorAll('button')].find((x) => /关闭|close/i.test(x.getAttribute('aria-label') ?? '')); if (b) { b.click(); return 'button'; } document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return 'esc'; })()`);
  await sleep(1200);
};
for (const [w, mobile] of [[375, true], [1440, false]]) {
  for (const mode of ['dark', 'light']) {
    await setWidth(w, mobile);
    const key = `${w}-${mode}`;
    step = `玩家·六合彩页@${key}`;
    await send('Page.navigate', { url: BASE + '/lottery/hk6' });
    await waitFor("document.readyState === 'complete'");
    await ev(`localStorage.setItem('au-mode', '${mode}')`);
    await nav('/lottery/hk6', PLAYER_READY);
    const base = await ev(`({ dataMode: document.documentElement.getAttribute('data-mode'), h1: [...document.querySelectorAll('h1')].map((h) => h.innerText).join(' / '), docOverflowX: document.documentElement.scrollWidth > innerWidth, scrollWidth: document.documentElement.scrollWidth })`);
    step = `玩家·玩法规则弹层@${key}`;
    const rulesBtn = "[...document.querySelectorAll('button')].find((b) => b.innerText.trim() === '玩法规则')";
    await waitFor(hydrated(rulesBtn), 60000);
    await ev(`${rulesBtn}.click()`);
    await waitFor(`${dialogOpen('玩法规则')} && [...document.querySelectorAll('[role=dialog]')].some((d) => d.querySelector('table'))`, 60000);
    await sleep(1500);
    const rules = await ev(`(() => { const d = [...document.querySelectorAll('[role=dialog]')].find((x) => x.innerText.includes('玩法规则')); const r = d.getBoundingClientRect(); const tb = d.querySelector('table'); return { panel: Math.round(r.width) + 'x' + Math.round(r.height), bottom: Math.round(innerHeight - r.bottom), tables: d.querySelectorAll('table').length, tableW: tb ? Math.round(tb.getBoundingClientRect().width) : null, docOverflowX: document.documentElement.scrollWidth > innerWidth }; })()`);
    await closeDialog();
    step = `玩家·历史开奖弹窗@${key}`;
    const histBtn = mobile ? "document.querySelector('button[aria-label=\"查看更多历史开奖\"]')" : "[...document.querySelectorAll('button')].find((b) => b.innerText.trim() === '查看更多')";
    await waitFor(`(() => { const b = ${histBtn}; return !!b && b.getBoundingClientRect().width > 0; })()`, 60000);
    await ev(`${histBtn}.click()`);
    await waitFor(dialogOpen('历史开奖'), 60000);
    await sleep(2000);
    const history = await ev(`(() => { const d = [...document.querySelectorAll('[role=dialog]')].find((x) => x.innerText.includes('历史开奖')); const r = d.getBoundingClientRect(); return { panel: Math.round(r.width) + 'x' + Math.round(r.height), text: d.innerText.replace(/\\n+/g, ' ').slice(0, 260), docOverflowX: document.documentElement.scrollWidth > innerWidth }; })()`);
    await closeDialog();
    report.player[key] = { base, rules, history };
  }
}

report.console = consoleLog;
report.consoleCountByStep = Object.fromEntries([...new Set(consoleLog.map((c) => c.step))].map((s) => [s, consoleOf(s).length]));
console.log(JSON.stringify(report, null, 2));
clearInterval(keepAlive);
ws.close();
process.exit(0);
