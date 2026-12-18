// T99:拿 CDP 逐页照一遍后台控制台。**只扫不修**。
//
// 为什么要有这么一个脚本(而不是逐页人工看):后台有 62 个菜单地址,而 React 18 的
// **水合不匹配警告是一次性的**(`react-dom` 里模块级的 `didWarnInvalidHydration`,
// 同一次页面加载只报第一条)—— 所以必须**逐页刷新逐页看**,不能在同一个标签页里翻历史。
//
// 三条口径,都是上一轮那个探针**自曝**出来的坑,别改掉:
// ① **归属按「哪个文档发的」算(executionContextId),不按到达顺序、也不按时间戳算。**
//    上一页迟到的 console 事件会在下一页的 navigate 之后才送达 —— 按到达顺序会记到下一页头上,
//    「前面每页结论全部作废」就是这么来的。
//    ⚠️ **时间戳同样不够**,这是本轮实测出来的(第一版就是按时间戳写的,被自己的自证打红):
//    页面边界是「我发出 navigate 命令的那一刻」,而**旧文档在新响应到达前还活着**,
//    它在这中间发出的错误时间戳已经晚于下一页的标记 —— 于是按时间戳照样归到下一页。
//    实测:B 页延后 15ms 发一条错误,按时间戳落在 C 页(证伪日志见 §归属自证)。
//    正确的锚是**执行上下文**:`Runtime.executionContextCreated` 在每次导航后各建一个,
//    把它绑到当时那一页,之后凡带这个 contextId 的事件都归它,与到达时刻、时间戳都无关。
//    脚本同时记 `byCtx` / `byTs` / `byArrival` 三种归属,不一致的条数打印出来 ——
//    那个数 > 0 正是上下文归属**真的在纠错**的证据。
// ② **静默窗口**:每页 settle 之后再等 `--quiet` 毫秒才导航去下一页,让绝大多数迟到事件
//    在本页窗口内落地;时间戳归属是兜底,不是替代。
// ③ **收尾按 user-data-dir 精确清自己那批 Chrome**,绝不 `pkill Chrome`(用户自己开着几十个)。
//    脚本正常/异常出口都杀;目录名写在 stdout 上,外面可据它核残留。
//
// 用法:
//   node scripts/t99-console-sweep.mjs --base http://localhost:3111 --plan <plan.json> --out <out.json> [--quiet 2000]
//   node scripts/t99-console-sweep.mjs ... --attrib-check     # 归属正确性自证(见 ①)
//
// plan.json: { cookies: {name: value}, pages: [{ id, url, cookie, label, steps? }] }
//   steps: [{ label, js, waitMs, capture }] —— `js` 在页面里求值(点按钮),
//          `capture` 求值结果记进 `captures`(读表单里的值对不对)。
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';
import WebSocket from 'ws';

const arg = (n, d) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : d; };
const has = (n) => process.argv.includes(n);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BASE = arg('--base', 'http://localhost:3111');
const PLAN = JSON.parse(readFileSync(arg('--plan'), 'utf8'));
const OUT = arg('--out', 't99-out.json');
const QUIET = Number(arg('--quiet', '2000'));
const SETTLE = Number(arg('--settle', '2500'));
const PORT = Number(arg('--cdp-port', '9411'));
const PROFILE = arg('--profile', `/tmp/t99-chrome-${process.pid}`);

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
let chrome = null;
function killChrome() {
  if (chrome && !chrome.killed) { try { chrome.kill('SIGTERM'); } catch {} }
  try { rmSync(PROFILE, { recursive: true, force: true }); } catch {}
}
process.on('exit', killChrome);
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { killChrome(); process.exit(130); });

async function main() {
  console.log(`[t99] chrome user-data-dir = ${PROFILE}`);
  chrome = spawn(CHROME, [
    '--headless=new', `--remote-debugging-port=${PORT}`, '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${PROFILE}`, '--window-size=1440,1000', '--disable-features=Translate',
    'about:blank',
  ], { stdio: 'ignore' });

  let targets;
  for (let i = 0; i < 60; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); if (targets.some((t) => t.type === 'page')) break; } catch {}
    await sleep(400);
  }
  const target = targets.find((t) => t.type === 'page');
  if (!target) throw new Error('CDP: 没拿到 page target');
  const ws = new WebSocket(target.webSocketDebuggerUrl, { perMessageDeflate: false, maxPayload: 64 * 1024 * 1024 });
  await new Promise((r, j) => { ws.on('open', r); ws.on('error', j); });

  let id = 0;
  const pending = new Map();
  const send = (method, params = {}) => new Promise((res, rej) => {
    const myId = ++id;
    pending.set(myId, (m) => (m.error ? rej(new Error(`${method}: ${JSON.stringify(m.error)}`)) : res(m.result)));
    ws.send(JSON.stringify({ id: myId, method, params }));
  });

  // ── 事件收集 ─────────────────────────────────────────────────────────────
  /** 时间轴上的标记:导航或步骤。 */
  const marks = [];            // { pageId, label, t }
  let cursor = -1;             // 到达顺序归属用:此刻是第几个标记
  const events = [];
  /** executionContextId → 建立它的那一刻游标指向的标记下标。这是**权威**归属。 */
  const ctxToMark = new Map();

  const markByTs = (ts) => {
    let k = -1;
    for (let i = 0; i < marks.length; i++) if (marks[i].t <= ts) k = i; else break;
    return k;
  };
  const push = (kind, text, ts, ctxId) => {
    const byTs = markByTs(ts);
    const byCtx = ctxId !== undefined && ctxToMark.has(ctxId) ? ctxToMark.get(ctxId) : null;
    events.push({ kind, text, ts, byTs, byArrival: cursor, byCtx });
  };
  const flat = (args) => args.map((a) => a.value ?? a.description ?? (a.preview ? JSON.stringify(a.preview) : a.type)).join(' ');

  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (m.method === 'Runtime.executionContextCreated') {
      // 新文档 = 新上下文。绑到**此刻**那一页 —— 导航命令已经发出、旧文档可能还活着,
      // 但新上下文只会由新文档建立,所以这个绑定是准的。
      ctxToMark.set(m.params.context.id, cursor);
    } else if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning', 'assert'].includes(m.params.type)) {
      push(`console.${m.params.type}`, flat(m.params.args), m.params.timestamp, m.params.executionContextId);
    } else if (m.method === 'Runtime.exceptionThrown') {
      const d = m.params.exceptionDetails;
      push('exception', d.exception?.description ?? d.text, m.params.timestamp, d.executionContextId);
    } else if (m.method === 'Log.entryAdded' && ['error', 'warning'].includes(m.params.entry.level)) {
      const e = m.params.entry;
      push(`log.${e.level}`, `${e.text}${e.url ? ` <${e.url}>` : ''}`, e.timestamp);
    }
  });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

  const mark = (pageId, label) => { marks.push({ pageId, label, t: Date.now() }); cursor = marks.length - 1; };
  const captures = {};

  for (const p of PLAN.pages) {
    const cookie = PLAN.cookies[p.cookie];
    await send('Network.clearBrowserCookies');
    await send('Network.setCookie', { name: 'bs_admin_session', value: cookie, domain: 'localhost', path: '/' });

    mark(p.id, 'load');
    await send('Page.navigate', { url: `${BASE}${p.url}` });
    await sleep(SETTLE);

    for (const s of p.steps ?? []) {
      mark(p.id, s.label);
      if (s.js) {
        try {
          const r = await send('Runtime.evaluate', { expression: s.js, awaitPromise: true, returnByValue: true });
          // 动作本身干成没干成要记下来 —— 「按钮没找到」和「点了但弹窗没开」在截图上长得一样,
          // 而只看 capture 的话两者都表现为一串 null(本轮实撞:两个弹窗的 null 其实是没点着)。
          captures[`${p.id}/${s.label}#js`] = r.exceptionDetails ? `EXC ${r.exceptionDetails.text}` : r.result.value;
          if (r.exceptionDetails) push('step-error', `[${p.id}/${s.label}] ${r.exceptionDetails.text} ${r.exceptionDetails.exception?.description ?? ''}`, Date.now());
        } catch (e) { push('step-error', `[${p.id}/${s.label}] ${e.message}`, Date.now()); }
      }
      await sleep(s.waitMs ?? 1200);
      if (s.capture) {
        try {
          const r = await send('Runtime.evaluate', { expression: s.capture, awaitPromise: true, returnByValue: true });
          captures[`${p.id}/${s.label}`] = r.exceptionDetails ? { error: r.exceptionDetails.text } : r.result.value;
        } catch (e) { captures[`${p.id}/${s.label}`] = { error: e.message }; }
      }
    }

    if (p.attribProbe) {
      // 归属自证:让本页在 `attribProbeDelayMs` 之后才发这条错误,而我们**立刻**导航去下一页。
      // 旧文档在新响应的首字节到达前还活着,所以定时器照样触发 —— 但那一刻游标已经指向下一页,
      // 于是「按到达顺序」必然归错、「按时间戳」必须仍落在本页。两者不一致才算这条自证生效
      // (misattributed 计数 > 0),一致只说明消息没迟到、什么都没证明。
      await send('Runtime.evaluate', {
        expression: `setTimeout(() => console.error(${JSON.stringify(p.attribProbe)}), ${p.attribProbeDelayMs ?? 150})`,
      });
    } else {
      await sleep(QUIET);
    }
  }

  // 收尾:最后一页也要留静默窗口,否则它的迟到事件谁也收不到
  mark('__end__', 'drain');
  await sleep(Math.max(QUIET, 3000));

  const byPage = {};
  for (const p of PLAN.pages) byPage[p.id] = { id: p.id, url: p.url, label: p.label, cookie: p.cookie, events: [] };
  byPage.__pre__ = { id: '__pre__', url: '', label: '(导航之前)', events: [] };
  byPage.__end__ = { id: '__end__', url: '', label: '(全部导航之后)', events: [] };

  // 归属:有上下文的用上下文(权威),没有的(Log.entryAdded 是浏览器级、不带上下文)退回时间戳。
  // **页内再按时间戳细分到步骤**:上下文只认得出「哪一页」,认不出「点开弹窗之前还是之后」——
  // 同一页之内没有导航在赛跑,时间戳是可靠的,所以只在「时间戳指向的标记与上下文同页」时才采纳。
  const refine = (e) => {
    const k = e.byCtx !== null && e.byCtx !== undefined ? e.byCtx : e.byTs;
    if (k < 0 || e.byTs < 0 || e.byTs <= k) return k;
    return marks[e.byTs].pageId === marks[k].pageId ? e.byTs : k;
  };
  let fixedVsArrival = 0, fixedVsTs = 0;
  for (const e of events) {
    const k = refine(e);
    const m = k >= 0 ? marks[k] : null;
    const pid = m ? m.pageId : '__pre__';
    (byPage[pid] ?? byPage.__end__).events.push({
      kind: e.kind, mark: m ? m.label : '(pre)', text: e.text, ts: e.ts,
      by: e.byCtx !== null && e.byCtx !== undefined ? 'ctx' : 'ts',
    });
    if (k !== e.byArrival) fixedVsArrival++;
    if (e.byCtx !== null && e.byCtx !== undefined && e.byCtx !== e.byTs) fixedVsTs++;
  }
  const misattributed = fixedVsArrival;

  const out = { base: BASE, profile: PROFILE, quietMs: QUIET, settleMs: SETTLE,
    totals: { pages: PLAN.pages.length, events: events.length, misattributed, fixedVsArrival, fixedVsTs },
    captures, pages: Object.values(byPage) };
  writeFileSync(OUT, JSON.stringify(out, null, 2));
  console.log(`[t99] 扫了 ${PLAN.pages.length} 页,收到 ${events.length} 条事件;` +
    `按到达顺序会归错 ${fixedVsArrival} 条,按时间戳会归错 ${fixedVsTs} 条`);
  console.log(`[t99] 结果 → ${OUT}`);

  ws.close();
  killChrome();
  await sleep(300);
  process.exit(0);
}

main().catch((e) => { console.error(e); killChrome(); process.exit(1); });
