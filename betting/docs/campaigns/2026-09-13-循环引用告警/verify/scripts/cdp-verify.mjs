// 方案戊实机对照(§8.2 五条):/admin/lottery-draws 建期弹窗,修前修后跑同一份。
// 每步记:误判计数(包 Set.prototype.has,栈里有 deepEqual 才计,不受 rc-util 去重影响)· 新 console ·
// 截止/开奖两个框的值 · 各项校验错误 · 预览区文字 · 开奖日期字段的 touched · 是否发过 POST。
// 改值走字段实例自己的 getControlled().onChange —— 无头里键盘提交不进 showTime 日期框(上一轮实测)。
// 用法:node cdp-verify.mjs <appPort> <token> <label>
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const [APP_PORT, TOKEN, LABEL] = process.argv.slice(2);
const DBG = 9473;
const OUT = new URL(`./verify-${LABEL}.json`, import.meta.url).pathname;
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${DBG}`, '--no-first-run', '--no-default-browser-check',
  `--user-data-dir=${new URL('./chrome-verify', import.meta.url).pathname}`, '--window-size=1440,1000', 'about:blank',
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
    const item = (label) => [...document.querySelectorAll('.ant-modal .ant-form-item')].find(x => { const l = x.querySelector('.ant-form-item-label label'); return l && l.innerText.startsWith(label); });
    const errs = (label) => { const it = item(label); return it ? [...it.querySelectorAll('.ant-form-item-explain-error')].map(e => e.innerText) : null; };
    const val = (label) => { const it = item(label); const i = it && it.querySelector('input'); return i ? i.value : null; };
    const modal = document.querySelector('.ant-modal-body');
    const preview = modal ? modal.innerText.split('\\n').filter(s => /生肖|五行|映射|年界|早于/.test(s) && !/可改/.test(s)) : null;
    const dd = window.__field('drawDate');
    const ddItem = item('开奖日期'); const ddPicker = ddItem && ddItem.querySelector('.ant-picker');
    const look = ddItem ? { itemClass: [...ddItem.classList].filter(c => /has-|status|feedback/.test(c)),
      pickerClass: ddPicker ? [...ddPicker.classList].filter(c => /status|success|error/.test(c)) : null,
      pickerBorder: ddPicker ? getComputedStyle(ddPicker).borderColor : null,
      pickerShadow: ddPicker ? getComputedStyle(ddPicker).boxShadow : null,
      feedbackIcon: !!ddItem.querySelector('.ant-form-item-feedback-icon') } : null;
    return { closeAt: val('截止投注时间'), drawDate: val('开奖日期'), issue: val('期号'), drawDateLook: look,
      errors: { issue: errs('期号'), closeAt: errs('截止投注时间'), drawDate: errs('开奖日期') },
      preview, drawDateFieldTouched: dd ? dd.touched : null, fp: window.__fp.count };
  };
  return !!window.__dayjs;
})()`;
const change = (id, text) => evalJs(`(() => { const f = window.__field(${JSON.stringify(id)}); if (!f) return 'no-field';
  f.getControlled().onChange(${text === null ? 'null' : `window.__dayjs(${JSON.stringify(text)})`}, ${JSON.stringify(text || '')}); return 'changed'; })()`);
const clickBtn = (re) => evalJs(`(() => { const b = [...document.querySelectorAll('button')].find(x => x.getBoundingClientRect().width > 0 && ${re}.test(x.innerText.replace(/\\s+/g, ''))); if (!b) return 'no-button'; b.click(); return 'clicked'; })()`);

async function main() {
  let targets;
  for (let i = 0; i < 40; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${DBG}/json`)).json(); break; } catch { await sleep(500); }
  }
  const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0; const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) logs.push(m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200));
    if (m.method === 'Runtime.exceptionThrown') logs.push('[exception] ' + (m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text).slice(0, 200));
    if (m.method === 'Network.requestWillBeSent' && m.params.request.method !== 'GET') posts.push(`${m.params.request.method} ${m.params.request.url.replace(/^http:\/\/localhost:\d+/, '')}`);
  });
  send = (method, params = {}) => new Promise((res, rej) => {
    const myId = ++id;
    pending.set(myId, (m) => (m.error ? rej(new Error(`${method}: ${JSON.stringify(m.error)}`)) : res(m.result)));
    ws.send(JSON.stringify({ id: myId, method, params }));
  });
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Network.setCookie', { name: 'bs_admin_session', value: TOKEN, domain: 'localhost', path: '/' });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
  await send('Page.navigate', { url: `http://localhost:${APP_PORT}/admin/lottery-draws` });
  await sleep(20000);

  const steps = []; let prevFp = 0; let prevLogs = 0; let prevPosts = 0;
  const step = async (name, fn) => {
    const out = await fn(); await sleep(1500);
    const snap = await evalJs('window.__snap && window.__snap()');
    steps.push({ step: name, out, fpDelta: snap && snap.fp != null ? snap.fp - prevFp : null, snap,
      consoleNew: logs.slice(prevLogs), postsNew: posts.slice(prevPosts) });
    if (snap && snap.fp != null) prevFp = snap.fp; prevLogs = logs.length; prevPosts = posts.length;
  };
  await step('准备(dayjs / 字段定位)', () => evalJs(PRE));
  // A 段:新弹窗、开奖日期**从没校验过**(误报的前提:旧 meta 的 errors 与 warnings 共用 EMPTY_ERRORS)
  await step('A·打开建期弹窗', () => clickBtn('/^建期$/'));
  await step('A·①② 截止时间第一次改值 2026-09-20 20:30 → 开奖日期自动带出', () => change('closeAt', '2026-09-20 20:30'));
  await step('A·② 截止时间第二次改值 2026-10-06 20:00 → 开奖日期跟着变', () => change('closeAt', '2026-10-06 20:00'));
  await step('A·③a 运营手改开奖日期 2026-09-21', () => change('drawDate', '2026-09-21'));
  await step('A·③b 再改截止时间 2026-09-19 19:00 → 开奖日期不被覆盖', () => change('closeAt', '2026-09-19 19:00'));
  await step('A·④b 清空截止时间 → 截止时间必填校验', () => change('closeAt', null));
  await step('A·关闭弹窗', () => clickBtn('/^(取消|Cancel)$/'));
  // B 段:**整页重载**再开弹窗 —— 实测「取消」不清表单 store(重开后开奖日期还是上次的值,修前既有行为),
  // 不重载的话开奖日期本来就有值、不会报必填,「带出后错误不残留」就验不到。
  await step('B·整页重载并重新准备', async () => {
    await send('Page.reload', { ignoreCache: false }); await sleep(20000); return evalJs(PRE);
  });
  await step('B·打开建期弹窗', () => clickBtn('/^建期$/'));
  await step('B·④a 空表点「建期(草稿)」→ 必填校验(前端拦下,不落库)', () => clickBtn('/^建期\\(草稿\\)$/'));
  await step('B·④c 截止时间改值 2026-09-20 20:30 → 开奖日期带出且错误不残留', () => change('closeAt', '2026-09-20 20:30'));
  await step('B·关闭弹窗', () => clickBtn('/^(取消|Cancel)$/'));
  writeFileSync(OUT, JSON.stringify({ steps, allConsole: logs, allNonGet: posts }, null, 2));
  for (const s of steps) {
    const n = s.snap || {};
    console.log(`${s.step}\n   out=${JSON.stringify(s.out)} 误判+${s.fpDelta} console=${JSON.stringify(s.consoleNew)} 非GET=${JSON.stringify(s.postsNew)}\n   值 截止=${JSON.stringify(n.closeAt)} 开奖=${JSON.stringify(n.drawDate)} 开奖字段touched=${n.drawDateFieldTouched} 错误=${JSON.stringify(n.errors)}\n   预览=${JSON.stringify(n.preview)}\n   开奖日期外观=${JSON.stringify(n.drawDateLook)}`);
  }
  console.log('明细:', OUT);
  ws.close(); chrome.kill();
}
main().catch((e) => { console.error(e); chrome.kill(); process.exit(1); });
