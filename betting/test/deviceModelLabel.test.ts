import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  deviceModelLabel, androidModelCode, osVersionLabel, deviceIdentity,
} from '../src/lib/loginDeviceSpec';
import { androidModelName, ANDROID_MODEL_NAMES } from '../src/lib/androidModelNames';

// 注单页「启动本局时的设备」的口径守卫(2026-09-14,PO 要求显示机器型号)。
//
// 这一层最容易做错的不是解析,是**把「说不出型号」画成型号**:
// 所有 iPhone 的 UA 都只报 `iPhone`,电脑根本没有型号字段 —— 把它们显示成
// 「型号」会让风控以为两台不同的机器是同一台。所以 `kind` 这一维与 `label` 同等承重。

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

const UA = {
  androidSamsung: 'Mozilla/5.0 (Linux; Android 13; SM-S911B Build/TP1A.220624.014) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36',
  androidPixel: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/127.0.0.0 Mobile Safari/537.36',
  androidSlim: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
  ipad: 'Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1',
  win: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36',
};

// ── 三类设备各自能说到什么(这是本层的核心口径)──────────────────────────────

test('安卓:**拿得到真机型** → kind=model,并翻成人话', () => {
  const d = deviceModelLabel(UA.androidSamsung);
  assert.equal(d.kind, 'model');
  assert.equal(d.modelCode, 'SM-S911B');
  assert.match(d.label, /Galaxy S23/);
  assert.match(d.label, /Android 13/);
  assert.match(d.label, /Chrome/);
});

test('安卓:**认不出的机型码原样显示,不许换成「未知」** —— 码本身就是有用的信息', () => {
  const d = deviceModelLabel('Mozilla/5.0 (Linux; Android 12; ABC-XYZ999 Build/x) Chrome/120.0.0.0 Mobile Safari/537.36');
  assert.equal(d.kind, 'model');
  assert.equal(d.modelCode, 'ABC-XYZ999');
  assert.match(d.label, /ABC-XYZ999/, '认不出就该原样显示机型码,不是「未知机型」');
});

test('iPhone:**苹果不给型号** → kind=category,不许假装知道是几代', () => {
  const d = deviceModelLabel(UA.iphone);
  assert.equal(d.kind, 'category', 'iPhone 拿不到型号,不能标成 model');
  assert.equal(d.modelCode, null);
  assert.match(d.label, /iPhone/);
  assert.match(d.label, /iOS 17/);
  // 反向:不许冒出一个具体代号
  assert.doesNotMatch(d.label, /iPhone\s*1[0-9]\b/, 'UA 里没有代号,出现了就是编的');
});

test('电脑:**根本没有型号字段** → kind=category,说到系统+浏览器为止', () => {
  for (const [name, ua] of [['Windows', UA.win], ['Mac', UA.mac]] as const) {
    const d = deviceModelLabel(ua);
    assert.equal(d.kind, 'category', `${name} 不该被标成 model`);
    assert.equal(d.modelCode, null);
    assert.match(d.label, /电脑/);
  }
});

test('**Windows 10 与 11 在 UA 里分不开** —— 不许写死成「Windows 10」', () => {
  const d = deviceModelLabel(UA.win);
  assert.match(d.label, /Windows 10\/11/,
    'UA 里 Win10 与 Win11 都是 NT 10.0,写成「Windows 10」是一句会骗人的话');
  assert.doesNotMatch(d.label, /Windows 10 · /, '不许把 10/11 写成确定的 10');
});

test('Client Hints 能把 Windows 10 / 11 分开(UA 分不开的那一维)', () => {
  const win11 = deviceModelLabel(UA.win, { platform: '"Windows"', platformVersion: '"15.0.0"' });
  const win10 = deviceModelLabel(UA.win, { platform: '"Windows"', platformVersion: '"10.0.0"' });
  assert.match(win11.label, /Windows 11/);
  assert.match(win10.label, /Windows 10\b/);
  assert.doesNotMatch(win10.label, /Windows 11/);
});

test('Client Hints 给了机型 → 用它(比从 UA 里抠可靠)', () => {
  const d = deviceModelLabel(UA.androidSlim, { model: '"SM-A546E"', platform: '"Android"', platformVersion: '"14"' });
  assert.equal(d.kind, 'model');
  assert.match(d.label, /Galaxy A54/, 'Client Hints 的机型没被用上');
});

// ── 兜底:少什么都不许炸,也不许给空串 ────────────────────────────────────────

test('**任意输入都不许抛,也不许返回空 label**(启动路径上跑,炸了玩家就打不开游戏)', () => {
  const evil: unknown[] = [null, undefined, '', '   ', 'x', 123, {}, [], 'Mozilla/5.0',
    // NUL 用转义写，**不许写真的那个字节**：源文件里出现裸 NUL 会让 grep/file 把它当二进制，
    // 全仓扫描的守卫会在这个文件上出现盲区（`test/capture.test.ts` 钉着，2026-09-14 当场逮到）。
    '\u0000'];
  for (const v of evil) {
    let d: ReturnType<typeof deviceModelLabel> | undefined;
    assert.doesNotThrow(() => { d = deviceModelLabel(v as string); }, `输入 ${JSON.stringify(v)} 抛了`);
    assert.ok(d && d.label.length > 0, `输入 ${JSON.stringify(v)} 给了空 label`);
  }
  // Client Hints 全是垃圾也要活着
  assert.doesNotThrow(() => deviceModelLabel(UA.win, { model: null, platform: undefined, platformVersion: '""' }));
});

test('完全没有 UA、也没有 Client Hints → 「未知设备」,kind=unknown', () => {
  const d = deviceModelLabel('');
  assert.equal(d.kind, 'unknown');
  assert.equal(d.label, '未知设备');
});

test('安卓 UA 精简后那个 `K` 不是机型(Chrome 110+ 会这么发)', () => {
  assert.equal(androidModelCode(UA.androidSlim), null, '`K` 被当成机型码了');
  const d = deviceModelLabel(UA.androidSlim);
  assert.equal(d.kind, 'category', '取不到机型时该退成「安卓设备」这一档');
  assert.match(d.label, /安卓设备/);
});

test('Pixel 的 UA 里本来就是人话,不该被切坏', () => {
  assert.equal(androidModelCode(UA.androidPixel), 'Pixel 8');
  assert.match(deviceModelLabel(UA.androidPixel).label, /Pixel 8/);
});

test('iPad 与 iPhone 要分得开', () => {
  assert.match(deviceModelLabel(UA.ipad).label, /iPad/);
  assert.match(deviceModelLabel(UA.iphone).label, /iPhone/);
});

test('系统版本:macOS 只说到大版本(Safari 永久上报 10_15_7,装作知道小版本是骗人)', () => {
  assert.equal(osVersionLabel(UA.mac), 'macOS 10.15+');
  assert.equal(osVersionLabel(UA.iphone), 'iOS 17');
  assert.equal(osVersionLabel(UA.androidSamsung), 'Android 13');
  assert.equal(osVersionLabel('完全不认识'), null);
});

// ── 对照表 ──────────────────────────────────────────────────────────────────

test('机型对照表:**长前缀优先**(S23 Ultra 不许被认成 S23)', () => {
  assert.match(androidModelName('SM-S918B'), /S23 Ultra/);
  assert.match(androidModelName('SM-S911B'), /Galaxy S23$/);
  // 地区后缀不影响
  assert.equal(androidModelName('SM-S911U'), androidModelName('SM-S911B'));
});

test('机型对照表:认不出原样返回,空值返回空串', () => {
  assert.equal(androidModelName('NEVER-SEEN-1'), 'NEVER-SEEN-1');
  assert.equal(androidModelName(''), '');
  assert.equal(androidModelName(null), '');
});

test('前置断言:对照表不是空的(扫描面塌了会让上面几条空转)', () => {
  assert.ok(Object.keys(ANDROID_MODEL_NAMES).length >= 10);
});

// ── 不许扰动登录提醒的指纹 ──────────────────────────────────────────────────

test('**红线:本层不许改 deviceIdentity 的指纹** —— 那是登录提醒判「新设备」的依据', () => {
  // 同一台设备,不管 Client Hints 给什么,指纹必须一样
  const a = deviceIdentity(UA.androidSamsung).hash;
  const b = deviceIdentity(UA.androidSamsung).hash;
  assert.equal(a, b);
  // 机型进了 label,但**不许进 hash** —— 否则每个安卓玩家换台手机就多一个「新设备」,
  // 而那个函数的文件头写着「真正要防的是判出太多新设备」
  const sameModelDifferentBuild = UA.androidSamsung.replace('TP1A.220624.014', 'ZZZZ.999999.999');
  assert.equal(deviceIdentity(sameModelDifferentBuild).hash, a,
    'UA 里的构建号变了指纹就变 —— 那会让玩家每次系统小更新都被提醒一次');
});

// ── 接线 ────────────────────────────────────────────────────────────────────

test('接线:启动页真的把设备一行字传下去了,且读了 Client Hints', () => {
  const src = read('src/app/games/launch/[code]/page.tsx');
  assert.match(src, /deviceModelLabel\(/, '启动页没算设备标签');
  assert.match(src, /sec-ch-ua-model/, '没读 Client Hints 的机型');
  assert.match(src, /deviceLabel:/, '算了却没传下去');
});

test('接线:铸票时存的是**人话那一行**,不是 web/mobile', () => {
  const src = read('src/integrations/elitehubz/client.ts');
  assert.match(src, /launchDevice:\s*args\.deviceLabel/,
    '铸票存的还是 platform —— 运营只会看到「web」');
});

test('接线:响应头申请了 Client Hints,且**没有把原有的权限声明弄丢**', () => {
  const src = read('next.config.mjs');
  assert.match(src, /Accept-CH/, '没申请 Client Hints,浏览器不会发');
  for (const must of ['Sec-CH-UA-Model', 'Sec-CH-UA-Platform-Version']) {
    assert.ok(src.includes(must), `Accept-CH 里缺 ${must}`);
  }
  // ⚠️ 两张表里都有 Permissions-Policy,后写的覆盖前面那条。
  // 新那条必须**包含**原有三项,否则加这个功能会顺手把摄像头/麦克风/定位的关闭声明弄丢。
  const at = src.lastIndexOf("key: 'Permissions-Policy'");
  const line = src.slice(at, src.indexOf('\n', at));
  for (const must of ['camera=()', 'microphone=()', 'geolocation=()']) {
    assert.ok(line.includes(must),
      `最后那条 Permissions-Policy 少了 ${must} —— 它会覆盖前面那条,等于把这项关闭声明删了`);
  }
});

// ── UA 与 Client Hints 冲突时以 UA 为准(2026-09-15 线上实撞)──────────────────
//
// 线上出现过 `Google Pixel 8 · macOS · Chrome` —— 一台不存在的机器。
// 原因:我方让 Client Hints 无条件压过 UA,而两者可能来自不同机器
// (开发者工具的设备模拟最常见:UA 换成 Pixel,hints 仍是宿主 Mac;代理/隐私插件同理)。
// 这比原来那个 `web` 更糟:`web` 是没信息,自相矛盾的一行**是错信息,而看的人会信**。

test('**UA 与 Client Hints 说的系统不是一家时,以 UA 为准**(不许拼出一台不存在的机器)', () => {
  const d = deviceModelLabel(UA.androidPixel, { platform: '"macOS"', platformVersion: '"14.5.0"' });
  assert.match(d.label, /Android/, '安卓 UA 配 Mac 的 hints,系统该跟 UA 走');
  assert.doesNotMatch(d.label, /macOS/,
    '拼出了「Pixel 8 · macOS」这种不存在的机器 —— 2026-09-15 线上就是这么出的');
  // iPhone UA 配 Windows hints,同理
  const d2 = deviceModelLabel(UA.iphone, { platform: '"Windows"', platformVersion: '"15.0.0"' });
  assert.doesNotMatch(d2.label, /Windows/, 'iPhone 不可能是 Windows');
});

test('同一家系统时**仍然用 Client Hints**(它更细:UA 分不出 Win10 / Win11)', () => {
  const d = deviceModelLabel(UA.win, { platform: '"Windows"', platformVersion: '"15.0.0"' });
  assert.match(d.label, /Windows 11/, '同家时该用更细的 hints,否则第二步白做');
  assert.doesNotMatch(d.label, /Windows 10\/11/, '退回 UA 那份就丢掉了 10/11 的区分');
});

test('只有一边说得出系统时,用那一边(不许因为另一边缺就整格空掉)', () => {
  // 只有 hints
  assert.match(deviceModelLabel('Mozilla/5.0', { platform: '"Windows"', platformVersion: '"15.0.0"' }).label,
    /Windows 11/);
  // 只有 UA
  assert.match(deviceModelLabel(UA.mac).label, /macOS/);
});
