// T22 实机探针②:赔率弹窗的两档形态(本单把「本期还没开卖」的判定从页面自己列的状态集合
// 换成了问动作表 —— 改的是**动作可用性**,必须打开看一眼:草稿期要有「确认赔率并开盘」,
// 投注中那期不许有。顺带收 console。
// 用法:node probe-odds.mjs <cookie值> [端口]
import { spawn } from 'node:child_process';
import WebSocket from 'ws';
const COOKIE = process.argv[2]; const APP = process.argv[3] ?? '3007';
const CDP = 9352;
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${CDP}`, '--no-first-run', '--no-default-browser-check',
  '--user-data-dir=/tmp/t22-chrome-odds', '--window-size=1440,1100', 'about:blank'], { stdio: 'ignore' });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  let targets;
  for (let i = 0; i < 40; i++) { try { targets = await (await fetch(`http://127.0.0.1:${CDP}/json`)).json(); break; } catch { await sleep(500); } }
  const ws = new WebSocket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise((r) => ws.on('open', r));
  let problems = []; let id = 0; const pending = new Map();
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
    if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type))
      problems.push(`[console.${m.params.type}] ${m.params.args.map((a) => a.value ?? a.description ?? '').join(' ')}`);
    if (m.method === 'Runtime.exceptionThrown')
      problems.push(`[exception] ${m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text}`);
  });
  const send = (method, params = {}) => new Promise((res, rej) => {
    const myId = ++id; pending.set(myId, (m) => (m.error ? rej(new Error(`${method}: ${JSON.stringify(m.error)}`)) : res(m.result)));
    ws.send(JSON.stringify({ id: myId, method, params }));
  });
  const evalJs = async (e) => (await send('Runtime.evaluate', { expression: e, returnByValue: true, awaitPromise: true })).result.value;

  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1100, deviceScaleFactor: 1, mobile: false });
  await send('Network.setCookie', { name: 'bs_admin_session', value: COOKIE, domain: 'localhost', path: '/' });
  await send('Page.navigate', { url: `http://localhost:${APP}/admin/lottery-draws` });
  await sleep(10000);

  const open = async (issue) => evalJs(`(async () => {
    const esc = document.querySelector('.ant-modal-close');
    if (esc) { esc.click(); await new Promise((r) => setTimeout(r, 600)); }
    const tr = [...document.querySelectorAll('.ant-table-tbody tr.ant-table-row')].find((r) => r.innerText.includes('${issue}'));
    if (!tr) return { err: '没找到 ${issue}' };
    const btn = [...tr.lastElementChild.querySelectorAll('button')]
      .find((b) => /赔率/.test(b.innerText));
    if (!btn) return { err: '${issue} 这一行没有赔率按钮', cell: tr.lastElementChild.innerText.trim().replace(/\\s+/g, ' ') };
    btn.click();
    await new Promise((r) => setTimeout(r, 1500));
    const modal = document.querySelector('.ant-modal-content');
    if (!modal) return { err: '弹窗没打开' };
    return {
      title: modal.querySelector('.ant-modal-title')?.innerText.trim(),
      tag: modal.querySelector('.ant-tag')?.innerText.trim().replace(/\\s+/g, ' '),
      buttons: [...modal.querySelectorAll('button')].map((b) => b.innerText.trim()).filter(Boolean),
    };
  })()`);

  const out = { draft: await open('T22-001'), open: await open('T22-003'), console: problems };
  console.log(JSON.stringify(out, null, 2));
  ws.close(); chrome.kill();
}
main().catch((e) => { console.error(e); chrome.kill(); process.exit(1); });
