// T11 实机:本机 Chrome headless + CDP(Node 22 自带 WebSocket),**把 /api/admin/services* 拦住不放**,
// 在接口数据回来之前读一次页头;再放行,等数据回来后再读一次,并量布局数字、收 console 报错。
//
// 用法:node t11-cdp.mjs <标签> <会话文件> <端口> <用例…>
//   用例:platform | tenant   (platform 走 admin.localhost:<端口>/platform/services,tenant 走 localhost:<端口>/admin/services)
// 会话文件是夹具 setup 的输出(PLATFORM=… / TENANT=…),只在内存里用,不打印。
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';

const [label, sessFile, port, ...cases] = process.argv.slice(2);
if (!label || !sessFile || !port || !cases.length) { console.error('用法:node t11-cdp.mjs <标签> <会话文件> <端口> platform|tenant…'); process.exit(9); }
const sess = Object.fromEntries(readFileSync(sessFile, 'utf8').split('\n').filter((l) => l.includes('=')).map((l) => l.split('=')));
const SCRATCH = '/private/tmp/claude-501/-Users-luckin-Documents-AI-betting-saas/432bb8ca-aa40-4fe7-828b-bf60bb33f04d/scratchpad';
const PROFILE = `${SCRATCH}/t11-chrome-${label}`;
const DBG = 9347;
rmSync(PROFILE, { recursive: true, force: true }); mkdirSync(PROFILE, { recursive: true });

const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${DBG}`, `--user-data-dir=${PROFILE}`, '--window-size=1350,900', '--no-first-run', 'about:blank',
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitDbg() {
  for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${DBG}/json/version`); return; } catch { await sleep(200); } }
  throw new Error('Chrome 调试端口没起来');
}

function client(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0; const pending = new Map(); const listeners = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { const { res, rej } = pending.get(m.id); pending.delete(m.id); m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result); }
    else if (m.method) for (const l of listeners) l(m);
  };
  const ready = new Promise((r) => { ws.onopen = r; });
  return {
    ready,
    send: (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params })); }),
    on: (fn) => listeners.push(fn),
    close: () => ws.close(),
  };
}

const HEADS = {
  platform: '常驻进程与全部后台定时任务的运行状态。红色代表该功能当前不工作,不是显示问题。',
  instance: '本实例常驻服务与全部后台定时任务的运行状态。红色代表该功能当前不工作,不是显示问题。',
  central: '本租户相关服务的运行状态,以及与本租户相关的定时任务(数字只算本租户)。红色代表该功能当前不工作,不是显示问题。',
};

// 页内读数:页头说的是哪一句 + 布局数字。
const PROBE = `(() => {
  const heads = ${JSON.stringify(HEADS)};
  const h = [...document.querySelectorAll('h3')].find((e) => e.textContent.trim() === '服务状况');
  const root = h ? h.parentElement.parentElement : null;
  const desc = h && h.nextElementSibling ? h.nextElementSibling.textContent.trim() : null;
  const which = Object.entries(heads).filter(([, s]) => desc === s).map(([k]) => k);
  const next = root ? root.nextElementSibling : null;
  const r = root ? root.getBoundingClientRect() : null;
  const cardTitles = [...document.querySelectorAll('.ant-card-head-title')].map((e) => e.textContent.trim());
  const cronHead = [...document.querySelectorAll('.ant-card-head')].find((e) => /^(后台定时任务|与本租户相关的定时任务)$/.test(e.querySelector('.ant-card-head-title')?.textContent.trim() ?? ''));
  let cron = null;
  if (cronHead) {
    const card = cronHead.closest('.ant-card');
    const tbl = card.querySelector('.ant-table-content > table') ?? card.querySelector('table');
    const content = card.querySelector('.ant-table-content');
    const rows = [...card.querySelectorAll('.ant-table-tbody > tr.ant-table-row')].map((tr) => Math.round(tr.getBoundingClientRect().height));
    cron = {
      title: cronHead.querySelector('.ant-card-head-title').textContent.trim(),
      extra: cronHead.querySelector('.ant-card-extra')?.textContent.trim() ?? null,
      banner: !!card.querySelector('.ant-alert') && card.querySelector('.ant-alert').textContent.includes('调度器没有在运行'),
      tableWidth: tbl ? Math.round(tbl.getBoundingClientRect().width) : null,
      tableStyleMinWidth: tbl ? tbl.style.minWidth || tbl.style.width || null : null,
      containerClient: content ? content.clientWidth : null,
      containerScroll: content ? content.scrollWidth : null,
      colWidths: [...card.querySelectorAll('.ant-table-thead > tr > th')].map((th) => Math.round(th.getBoundingClientRect().width)),
      rowCount: rows.length,
      rowHeights: [...new Set(rows)].sort((a, b) => a - b),
    };
  }
  return {
    url: location.href,
    desc, which,
    headerHeight: r ? Math.round(r.height) : null,
    headerToNextGap: r && next ? Math.round(next.getBoundingClientRect().top - r.bottom) : null,
    headerMarginBottom: root ? getComputedStyle(root).marginBottom : null,
    pageScrollWidth: document.documentElement.scrollWidth, pageClientWidth: document.documentElement.clientWidth,
    cardTitles, cron,
  };
})()`;

const out = [];
await waitDbg();
try {
  for (const c of cases) {
    const origin = c === 'platform' ? `http://admin.localhost:${port}` : `http://localhost:${port}`;
    const path = c === 'platform' ? '/platform/services' : '/admin/services';
    const token = c === 'platform' ? sess.PLATFORM : sess.TENANT;
    const t = await (await fetch(`http://127.0.0.1:${DBG}/json/new?about:blank`, { method: 'PUT' })).json();
    const cdp = client(t.webSocketDebuggerUrl); await cdp.ready;
    const logs = []; const paused = []; let apiSeen = 0;
    cdp.on((m) => {
      if (m.method === 'Fetch.requestPaused') { paused.push(m.params.requestId); apiSeen++; }
      if (m.method === 'Runtime.consoleAPICalled' && (m.params.type === 'error' || m.params.type === 'warning' || m.params.type === 'warn')) logs.push(`[console.${m.params.type}] ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 300)}`);
      if (m.method === 'Runtime.exceptionThrown') logs.push(`[exception] ${(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 300)}`);
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') logs.push(`[log.error] ${m.params.entry.text.slice(0, 300)} ${m.params.entry.url ?? ''}`);
    });
    for (const d of ['Runtime', 'Log', 'Network', 'Page']) await cdp.send(`${d}.enable`);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1350, height: 900, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Network.setCookie', { name: 'bs_admin_session', value: token, url: origin });
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: '*/api/admin/services*', requestStage: 'Request' }] });
    const loaded = new Promise((r) => cdp.on((m) => { if (m.method === 'Page.loadEventFired') r(); }));
    await cdp.send('Page.navigate', { url: origin + path });
    await Promise.race([loaded, sleep(60_000)]);
    await sleep(2500); // 等水合完成;接口请求被拦着,数据不可能回来
    const pre = (await cdp.send('Runtime.evaluate', { expression: PROBE, returnByValue: true })).result.value;
    pre.apiRequestsHeld = paused.length;
    // 放行:已拦住的逐个继续,之后不再拦
    for (const id of paused.splice(0)) await cdp.send('Fetch.continueRequest', { requestId: id }).catch(() => {});
    await cdp.send('Fetch.disable');
    let post = null;
    for (let i = 0; i < 40; i++) {
      await sleep(1000);
      post = (await cdp.send('Runtime.evaluate', { expression: PROBE, returnByValue: true })).result.value;
      if (post.cron) break;
    }
    await sleep(1500);
    post = (await cdp.send('Runtime.evaluate', { expression: PROBE, returnByValue: true })).result.value;
    const shot = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    writeFileSync(`${SCRATCH}/t11-${label}-${c}.png`, Buffer.from(shot.data, 'base64'));
    out.push({ case: c, pre, post, apiRequestsSeen: apiSeen, console: logs });
    cdp.close();
    await fetch(`http://127.0.0.1:${DBG}/json/close/${t.id}`).catch(() => {});
  }
} finally {
  chrome.kill('SIGTERM');
}
console.log(JSON.stringify({ label, results: out }, null, 2));
