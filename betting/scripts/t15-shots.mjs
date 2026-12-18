// T15 实机验收出图:本机 Chrome headless + CDP,落 PNG 到指定目录。
//
// 为什么不用内置浏览器面板:面板被隐藏时**页面根本不渲染**,截图动作会超时
//(本会话实撞)。CDP 这条路不依赖面板可见,还能顺带做两件面板做不到的事:
//   · 注入会话 cookie(不走密码);
//   · 用 `Emulation.setEmulatedMedia` 切 `prefers-color-scheme`,昼夜各出一张。
//
// 用法:node scripts/t15-shots.mjs <出图目录> <cookie值>
import { spawn } from 'node:child_process';
import { writeFileSync, mkdirSync } from 'node:fs';
import WebSocket from 'ws';

const OUT = process.argv[2];
const COOKIE = process.argv[3];
if (!OUT || !COOKIE) { console.error('用法: node scripts/t15-shots.mjs <出图目录> <cookie值>'); process.exit(1); }
mkdirSync(OUT, { recursive: true });

const PORT = 9333;
const chrome = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', [
  '--headless=new', `--remote-debugging-port=${PORT}`, '--no-first-run', '--no-default-browser-check',
  '--user-data-dir=/tmp/t15-chrome-profile', '--window-size=1440,1000', 'about:blank',
], { stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  // 等 CDP 端口起来
  let targets;
  for (let i = 0; i < 40; i++) {
    try { targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json(); break; } catch { await sleep(500); }
  }
  if (!targets) throw new Error('Chrome 的调试端口没起来');
  const page = targets.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl, { perMessageDeflate: false });
  await new Promise((r) => ws.on('open', r));

  let id = 0;
  const pending = new Map();
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  });
  const send = (method, params = {}) => new Promise((res, rej) => {
    const myId = ++id;
    pending.set(myId, (m) => (m.error ? rej(new Error(`${method}: ${JSON.stringify(m.error)}`)) : res(m.result)));
    ws.send(JSON.stringify({ id: myId, method, params }));
  });

  await send('Page.enable');
  await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', {
    width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false,
  });
  await send('Network.setCookie', {
    name: 'bs_admin_session', value: COOKIE, domain: 'localhost', path: '/',
  });

  /** 进页面 → 跑一段脚本摆好状态 → 出图。 */
  async function shot(name, url, setup, scheme) {
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
    await send('Page.navigate', { url });
    await sleep(5000);
    if (setup) {
      await send('Runtime.evaluate', { expression: setup, awaitPromise: true, returnByValue: true });
      await sleep(3500);
    }
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    const file = `${OUT}/${name}.png`;
    writeFileSync(file, Buffer.from(data, 'base64'));
    console.log(file);
  }

  const BASE = 'http://localhost:3102';
  // 厂商筛选:antd Select 在 portal 里,直接派发事件比点坐标可靠
  const pickVendor = (label) => `(async () => {
    const s = [...document.querySelectorAll('.ant-select-selector')].find(e => e.textContent.includes('厂商'));
    s.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); s.click();
    await new Promise(r => setTimeout(r, 1200));
    const t = [...document.querySelectorAll('.ant-select-item-option')].find(e => e.textContent.includes(${JSON.stringify(label)}));
    if (t) t.click();
    await new Promise(r => setTimeout(r, 2500));
    document.querySelector('.ant-table-body, .ant-table')?.scrollIntoView();
  })()`;
  /**
   * 上架状态筛选。**页面上有两个写着「全部状态」的下拉**(上架状态 / 游戏状态),
   * 第一版按文字找,抓到的是后者 —— 截图里开的是「维护中 / 疑似退市」那一栏,
   * 而我要的那一栏根本没动过。这里按**选项文字**定位:只有上架状态那个下拉里有「已上架」。
   *
   * 为什么必须筛:「未上架」这一档的判定是 `!published && allowed !== false`,
   * 也就是**平台已授权、还没上架** —— 那正是「此刻唯一能禁用开关的只剩币种闸」的那批行。
   * 不筛的话截图里全是「未授权」的行,而未授权自己就会禁用开关,**证明不了是币种闸干的**。
   */
  const pickStatus = (label) => `(async () => {
    for (const s of document.querySelectorAll('.ant-select-selector')) {
      s.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })); s.click();
      await new Promise(r => setTimeout(r, 900));
      const opts = [...document.querySelectorAll('.ant-select-item-option')];
      const t = opts.find(e => e.textContent.trim() === ${JSON.stringify('')} + ${JSON.stringify(label)});
      if (t) { t.click(); await new Promise(r => setTimeout(r, 2500)); return 'picked'; }
      document.querySelector('.ant-table')?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      await new Promise(r => setTimeout(r, 300));
    }
    return 'not found';
  })()`;

  const vendorThenStatus = (v, st) => `${pickVendor(v)}.then(() => ${pickStatus(st)})`;

  // ① 不支持 + 平台已授权 + 未上架 → 灰显、开关点不动,**归因唯一**
  await shot('01-prgm-unsupported-light', `${BASE}/admin/games`, vendorThenStatus('Pragmatic Play', '未上架'), 'light');
  // ② 不支持 + 已上架(存量)→ 标黄不动
  await shot('02-prgm-legacy-published-light', `${BASE}/admin/games`, vendorThenStatus('Pragmatic Play', '已上架'), 'light');
  // ③ 支持 USD 的那家 → 照常,开关点得动(证明闸不是「一律拒」)
  await shot('03-jili-ok-light', `${BASE}/admin/games`, vendorThenStatus('JILI', '未上架'), 'light');
  // ④ 清单里没有这家 → 「币种未同步」,**照常放行**(fail-open 那一档)
  await shot('04-spribe-unknown-light', `${BASE}/admin/games`, vendorThenStatus('Spribe', '未上架'), 'light');
  // ⑤ 同一屏的暗色偏好(后台是浅色内容区,这一张是为了确认深色偏好下不塌)
  await shot('05-prgm-unsupported-dark', `${BASE}/admin/games`, vendorThenStatus('Pragmatic Play', '未上架'), 'dark');

  ws.close();
  chrome.kill();
}

main().catch((e) => { console.error(e); chrome.kill(); process.exit(1); });
