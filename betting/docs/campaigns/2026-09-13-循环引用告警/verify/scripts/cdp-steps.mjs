// 循环引用告警:按步骤真交互(CDP 真鼠标 / 真键盘),每步之后数一次「isEqual 里误判成循环」的次数。
// 计数**不经 console**(rc-util 按消息去重,每次页面加载只打一条):包 Set.prototype.has,
// 命中对象且调用栈里有 deepEqual 才算,并记下 refSet 内容与栈(前 30 条)。
// 同时照常收 console.error 原文,便于和「控制台看到几条」对照。
// 用法:node cdp-steps.mjs <appPort> <token> <label> <flow>
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const [APP_PORT, TOKEN, LABEL, FLOW] = process.argv.slice(2);
const DBG = 9472;
const OUT = new URL(`./steps-${LABEL}-${FLOW}.json`, import.meta.url).pathname;
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${DBG}`, '--no-first-run', '--no-default-browser-check',
  `--user-data-dir=${new URL('./chrome-steps', import.meta.url).pathname}`, '--window-size=1440,1000', 'about:blank',
], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const INIT = `(() => {
  const origHas = Set.prototype.has;
  window.__fp = { count: 0, samples: [] };
  const desc = (o) => Array.isArray(o) ? 'array(len=' + o.length + ')' :
    (o && typeof o === 'object') ? 'object{' + Object.keys(o).slice(0, 8).join(',') + '}' : typeof o;
  Set.prototype.has = function (v) {
    const r = origHas.call(this, v);
    if (r && v && typeof v === 'object') {
      const st = new Error().stack || '';
      if (st.includes('deepEqual')) {
        window.__fp.count++;
        if (window.__fp.samples.length < 30) {
          const items = [...this];
          const top = items[0];
          const meta = top && typeof top === 'object' && !Array.isArray(top) && 'errors' in top && 'warnings' in top;
          window.__fp.samples.push({
            circular: desc(v), refSet: items.map(desc),
            comparingMeta: !!meta,
            leftMeta: meta ? { touched: top.touched, validating: top.validating, errorsIsWarnings: top.errors === top.warnings,
              errorsLen: top.errors.length, circularIsErrors: v === top.errors, circularIsWarnings: v === top.warnings } : null,
            stack: st.split('\\n').slice(2, 10).map(s => s.trim().replace(/\\(?https?:\\/\\/[^)]*\\/_next\\//, '(_next/')),
          });
        }
      }
    }
    return r;
  };
})();`;

let send; let logs = [];
const evalJs = async (expr) => (await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true })).result.value;
const rectOf = (js) => evalJs(`(() => { const el = ${js}; if (!el) return null; el.scrollIntoView({block:'center'}); const r = el.getBoundingClientRect(); return {x: r.x + r.width/2, y: r.y + r.height/2}; })()`);
async function click(js, label) {
  const p = await rectOf(js);
  if (!p) throw new Error(`找不到可点元素:${label}`);
  const hit = await evalJs(`(() => { const e = document.elementFromPoint(${p.x}, ${p.y}); return e ? e.outerHTML.slice(0, 120) : null; })()`);
  for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased']) {
    await send('Input.dispatchMouseEvent', { type, x: p.x, y: p.y, button: 'left', clickCount: 1 });
  }
  return hit;
}
const typeText = (text) => send('Input.insertText', { text });
async function key(k, code, vk) {
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: k, code, windowsVirtualKeyCode: vk });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code, windowsVirtualKeyCode: vk });
}
const fp = () => evalJs('window.__fp.count');
const btnByText = (re) => `[...document.querySelectorAll('button')].find(b => b.getBoundingClientRect().width > 0 && ${re}.test(b.innerText.replace(/\\s+/g, '')))`;
const itemInput = (label) => `(() => { const l = [...document.querySelectorAll('.ant-modal .ant-form-item-label label')].find(x => x.innerText.startsWith(${JSON.stringify(label)})); return l && l.closest('.ant-form-item').querySelector('input'); })()`;

// 在页面里拿 webpack 的 require(dev 下模块 id 就是路径),找出页面真正加载的那份模块
const REQ = `(() => { if (window.__req) return true; const ch = window.webpackChunk_N_E; if (!ch) return false;
  ch.push([[Symbol('probe')], {}, (r) => { window.__req = r; }]); return !!window.__req; })()`;
const findMod = (pathRe) => `(() => { const r = window.__req; const ids = Object.keys(r.m).filter(k => ${pathRe}.test(k)); return ids; })()`;

const FLOWS = {
  // 测量工具自检:直接喂离线脚本里会误报的形状(例子 C),计数器必须 +1、控制台必须出现告警
  selftest: async (step) => {
    await step('拿 webpack require', () => evalJs(REQ));
    await step('找 isEqual / Field 模块', () => evalJs(`({ isEqual: ${findMod('/rc-util[\\\\/]es[\\\\/]isEqual\\.js/')}, field: ${findMod('/rc-field-form[\\\\/]es[\\\\/]Field\\.js/')} })`));
    await step('例子 A:缓存(E,E)→新(E,E),不应误判', () => evalJs(`(() => { const r = window.__req; const id = Object.keys(r.m).find(k => /rc-util[\\\\/]es[\\\\/]isEqual\\.js/.test(k)); const isEqual = r(id).default;
      const E = []; const name = ['f']; const m = (e, w) => ({ touched: true, validating: false, errors: e, warnings: w, name, validated: true, destroy: undefined });
      return isEqual(m(E, E), m(E, E)); })()`));
    await step('例子 C:缓存(E,E)→新([],[]),应误判一次', () => evalJs(`(() => { const r = window.__req; const id = Object.keys(r.m).find(k => /rc-util[\\\\/]es[\\\\/]isEqual\\.js/.test(k)); const isEqual = r(id).default;
      const E = []; const name = ['f']; const m = (e, w) => ({ touched: true, validating: false, errors: e, warnings: w, name, validated: true, destroy: undefined });
      return isEqual(m(E, E), m([], [])); })()`));
  },

  // T21 的路径:建期弹窗 → 截止时间(onValuesChange → setFieldValue('drawDate'))→ 期号输入再清空(触发校验)
  lottery: async (step) => {
    await step('打开建期弹窗', () => click(btnByText('/^建期$/'), '建期按钮'));
    const readDates = () => evalJs(`[${itemInput('截止投注时间')}, ${itemInput('开奖日期')}].map(i => i && i.value)`);
    const pickerOk = () => evalJs(`(() => { const b = [...document.querySelectorAll('.ant-picker-dropdown .ant-picker-ok button')].find(x => x.getBoundingClientRect().width > 0); if (!b) return 'no-ok'; b.click(); return 'ok-clicked'; })()`);
    await step('截止投注时间:输入并点确定', async () => {
      await click(itemInput('截止投注时间'), '截止输入框');
      await sleep(800); await typeText('2026-09-20 20:30'); await sleep(800);
      const ok = await pickerOk(); await sleep(1000);
      return [ok, await readDates()];
    });
    await step('截止投注时间:改第二次并点确定', async () => {
      await click(itemInput('截止投注时间'), '截止输入框');
      await sleep(800);
      await evalJs(`(() => { const i = ${itemInput('截止投注时间')}; i.select(); return true; })()`);
      await typeText('2026-10-06 20:00'); await sleep(800);
      const ok = await pickerOk(); await sleep(1000);
      return [ok, await readDates()];
    });
    // 键盘输入在无头里提交不进 showTime 日期框 —— 改走「字段自己的 onChange」,与用户在面板里选定走同一段代码
    const fieldOnChange = (id, text) => evalJs(`(() => {
      if (!window.__req) { const ch = window.webpackChunk_N_E; ch.push([[Symbol('p')], {}, (r) => { window.__req = r; }]); }
      const r = window.__req; const did = Object.keys(r.m).find(k => /dayjs[\\\\/]dayjs\\.min\\.js/.test(k));
      const dayjs = r(did); const mk = dayjs.default || dayjs;
      const el = document.getElementById(${JSON.stringify(id)}); if (!el) return 'no-input';
      const fk = Object.keys(el).find(k => k.startsWith('__reactFiber$')); let f = el[fk];
      const trail = [];
      while (f && !(f.stateNode && typeof f.stateNode.getControlled === 'function' && [].concat(f.stateNode.props.name).join('.') === ${JSON.stringify(id)})) {
        if (trail.length < 40) trail.push([typeof f.type === 'string' ? f.type : (f.type && (f.type.displayName || f.type.name)) || '?',
          !!(f.stateNode && f.stateNode.getControlled), f.stateNode && f.stateNode.props ? JSON.stringify(f.stateNode.props.name) : null]);
        f = f.return;
      }
      if (!f) return { miss: 'no-field', fiberKey: fk || null, trail };
      f.stateNode.getControlled().onChange(mk(${JSON.stringify(text)}), ${JSON.stringify(text)});
      return 'changed';
    })()`);
    await step('截止投注时间:字段 onChange(第一次)', async () => { const r = await fieldOnChange('closeAt', '2026-09-20 20:30'); await sleep(1000); return [r, await readDates()]; });
    await step('截止投注时间:字段 onChange(第二次)', async () => { const r = await fieldOnChange('closeAt', '2026-10-06 20:00'); await sleep(1000); return [r, await readDates()]; });
    await step('期号:输入 X', async () => { await click(itemInput('期号'), '期号'); await typeText('X'); });
    await step('期号:清空(必填校验出错)', async () => { await key('Backspace', 'Backspace', 8); });
    await step('期号:再输入 Y(校验通过)', async () => { await typeText('Y'); });
    await step('期号:再清空', async () => { await key('Backspace', 'Backspace', 8); });
    await step('点「建期(草稿)」(期号空,前端拦下,不落库)', async () => {
      const h = await click(btnByText('/^建期\\(草稿\\)$/'), '提交按钮');
      await sleep(1500);
      return [h && h.slice(0, 60), await evalJs(`[...document.querySelectorAll('.ant-modal .ant-form-item-explain-error')].map(e => e.innerText)`)];
    });
    await step('读表单值', () => evalJs(`[...document.querySelectorAll('.ant-modal form input')].map(i => i.value)`));
  },
};

async function main() {
  let targets;
  for (let i = 0; i < 40; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${DBG}/json`)).json(); break; } catch { await sleep(500); }
  }
  const tgt = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(tgt.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  let id = 0; const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) {
      logs.push(m.params.args.map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 200));
    }
  });
  send = (method, params = {}) => new Promise((res, rej) => {
    const myId = ++id;
    pending.set(myId, (m) => (m.error ? rej(new Error(`${method}: ${JSON.stringify(m.error)}`)) : res(m.result)));
    ws.send(JSON.stringify({ id: myId, method, params }));
  });
  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Network.enable');
  await send('Network.setCookie', { name: 'bs_admin_session', value: TOKEN, domain: 'localhost', path: '/' });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: INIT });
  const path = { lottery: '/admin/lottery-draws', selftest: '/admin/lottery-draws' }[FLOW];
  await send('Page.navigate', { url: `http://localhost:${APP_PORT}${path}` });
  await sleep(18000);

  const steps = [];
  let prev = await fp(); let prevLogs = logs.length;
  steps.push({ step: '页面加载完', fpDelta: prev, consoleNew: logs.slice(0) });
  const step = async (name, fn) => {
    let out; let err;
    try { out = await fn(); } catch (e) { err = String(e); }
    await sleep(1500);
    const now = await fp();
    steps.push({ step: name, fpDelta: now - prev, out, err, consoleNew: logs.slice(prevLogs) });
    prev = now; prevLogs = logs.length;
  };
  await FLOWS[FLOW](step);
  const samples = await evalJs('window.__fp.samples');
  writeFileSync(OUT, JSON.stringify({ steps, samples }, null, 2));
  for (const s of steps) console.log(`${s.step.padEnd(28)} 误判次数 +${s.fpDelta}  新 console ${s.consoleNew.length} 条${s.err ? '  ❌ ' + s.err : ''}`);
  console.log('明细:', OUT);
  ws.close(); chrome.kill();
}
main().catch((e) => { console.error(e); chrome.kill(); process.exit(1); });
