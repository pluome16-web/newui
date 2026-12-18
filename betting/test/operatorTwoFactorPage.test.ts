import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';

// 「我的账号安全」两步验证页的**呈现守卫**(战役「风控与审计整改」TW4,走查 #19 #20 #21)。
// 判定在 `operatorSecuritySpec`(纯层)、接线在 `operatorSecurityWiring`;这里只钉这一页**长什么样、说什么话**:
//   · 强制态是每个超管必经的一步,不是出错 —— 提示不许是 error 样式(#20);
//   · 二维码只在浏览器本地画,**不许**把那条带着密钥的 otpauth 地址交给任何接口 / 第三方二维码服务(#21);
//   · 提示里指的按钮必须真的存在,「重新生成」与「开始设置」调同一个函数(#21);
//   · 已开启的超管那句话只说一遍(#19)。
// 这一页是表单不是表格,呈现类缺陷只有浏览器看得见 —— 实机记录在 verify/tw4/,这里钉的是文本形状。

const ROOT = join(__dirname, '..');
const COMP = 'src/app/admin/security/AdminTwoFactor.tsx';

/** 剥注释:块注释保留换行、整行 `//` 清空。负向断言命中注释就是恒红 / 恒真的空转(纪律 ②′)。 */
function code(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ''))
    .split('\n')
    .map((l) => (l.trim().startsWith('//') ? '' : l))
    .join('\n');
}
const comp = () => code(readFileSync(join(ROOT, COMP), 'utf8'));

/**
 * 这份组件源码里,**有没有把密钥 / otpauth 地址往外送的写法**。返回每一条违规的说明(空 = 干净)。
 * 判据按「能往外送的通道」逐条列,而不是只认几个已知的第三方域名 —— 换一家二维码服务照样送出去:
 *   ① 任何 `http(s)://` 字面量(本页所有请求都是同源的 `/api/admin/...`,没有理由出现绝对地址);
 *   ② 任何 `<img` / `<Image` / `new Image(`(二维码只许用本地渲染的 `QRCodeSVG`);
 *   ③ 任何 `fetch(` 的目标不是同源的 `/api/admin/` 字面量、也不是 `path` 变量。
 */
function qrLeaks(source: string): string[] {
  const s = code(source);
  const out: string[] = [];
  const url = s.match(/https?:\/\/[^\s'"`)]*/g);
  if (url) out.push(`出现了绝对地址 ${url.join(' , ')} —— 本页所有请求都该是同源的 /api/admin/...`);
  if (/<img[\s>]|<Image[\s>]|new Image\(/.test(s)) out.push('出现了 <img> / <Image> / new Image( —— 二维码只许用本地渲染的 QRCodeSVG,图片地址会把 otpauth 里的密钥带出去');
  for (const m of s.matchAll(/fetch\(\s*([^,)]+)/g)) {
    const target = m[1].trim();
    if (!/^['"`]\/api\/admin\//.test(target) && target !== 'path') out.push(`fetch 的目标 ${target} 不是同源的 /api/admin/ 也不是 path 变量`);
  }
  return out;
}

// ── #21 二维码不外送 ───────────────────────────────────────────────────────

test('#21 本页没有对外请求二维码的写法(对真实组件源码)', () => {
  assert.deepEqual(qrLeaks(readFileSync(join(ROOT, COMP), 'utf8')), []);
});

test('#21 守卫本身会红:换成第三方二维码服务 / <img> / 别的域名 / 别的 fetch 目标,各自被点名', () => {
  const bad: Array<[string, RegExp]> = [
    ['<img src={`https://api.qrserver.com/v1/create-qr-code/?data=${otpauth}`} />', /绝对地址[\s\S]*qrserver/],
    ['<img src={`https://chart.googleapis.com/chart?cht=qr&chl=${otpauth}`} />', /chart\.googleapis/],
    ['const u = "https://qr.example.test/?d=" + otpauth;', /绝对地址[\s\S]*example\.test/],
    ['<img src={otpauth} />', /<img>/],
    ['const i = new Image(); i.src = otpauth;', /new Image\(/],
    ['await fetch(`/qr?d=${otpauth}`)', /fetch 的目标/],
    ['await fetch(qrUrl)', /fetch 的目标 qrUrl/],
  ];
  for (const [snippet, want] of bad) {
    const hits = qrLeaks(`export function X() { ${snippet} }`).join('\n');
    assert.match(hits, want, `没抓住:${snippet}`);
  }
  // 注释里提到这些名字不算(组件头部注释就写着「不许 <img src> 指向第三方」)
  assert.deepEqual(qrLeaks('// 不许 <img src="https://api.qrserver.com/"> \nexport const a = 1;'), []);
  // 正常写法不误伤
  assert.deepEqual(qrLeaks("const r = await fetch('/api/admin/2fa'); await fetch(path, { method: 'POST' });"), []);
});

test('#21 二维码是本地渲染的 QRCodeSVG,内容就是 otpauth 那条地址;手输密钥仍在页面上', () => {
  const s = comp();
  assert.match(s, /import \{ QRCodeSVG \} from 'qrcode\.react';/);
  assert.match(s, /<QRCodeSVG value=\{otpauth\}/, '二维码的内容不是 otpauth 地址');
  assert.match(s, /<Input\.TextArea value=\{secret\} readOnly/, '手输密钥没了 —— 扫不了码的人就没有别的办法');
});

// ── #21 重新生成:提示里指的按钮真的存在、调同一个函数 ─────────────────────────

test('#21 「重新生成」按钮存在,与「开始设置」调同一个函数 begin;接口调用只有一份', () => {
  const s = comp();
  assert.match(s, /<Button[^>]*onClick=\{begin\}>重新生成<\/Button>/, '「重新生成」按钮不存在或没接 begin');
  assert.match(s, /<Button[^>]*onClick=\{begin\}>开始设置<\/Button>/, '「开始设置」不再是 begin');
  assert.equal((s.match(/\/api\/admin\/2fa\/setup/g) ?? []).length, 1, '换密钥的接口调用出现了不止一处 —— 应该只有 begin 里那一份');
});

test('#21 重新生成后码框清空(旧密钥作废,旧码框里填的码没有意义)', () => {
  const begin = regionFrom(comp(), 'async function begin()', 'async function confirm()', 'begin');
  assert.match(begin, /setCode\(''\)/);
  assert.match(begin, /setSecret\(String\(d\.secret\)\)/);
});

test('#21 提示里不再指向不存在的按钮:「再点一次「开始设置」」没了,改指「重新生成」', () => {
  const s = comp();
  assert.doesNotMatch(s, /再点一次「开始设置」/, '这句话指向一个此时页面上已经没有的按钮');
  assert.match(s, /点「重新生成」会换一个新的,旧的作废/);
});

// ── #20 强制态:提示不是 error,标题说下一步,丢了验证器分两半说 ───────────────

test('#20 强制态提示是 warning / info 样式,不是 error(F3 靶子)', () => {
  const region = regionFrom(comp(), '{forced && (', '<AdminPageHeader', '强制态提示框');
  assert.match(region, /<Alert/);
  assert.match(region, /type="(warning|info)"/, '强制态提示没有 warning / info 样式');
  assert.doesNotMatch(region, /type="error"/, '强制态提示又成了红色 error —— 第一次遇到的超管会以为出错了');
});

test('#20 强制态标题说下一步做什么(读共用常量,不是一句「必须……才能使用后台」的告知)', async () => {
  const { FORCE_BIND_NOTICE } = await import('../src/lib/operatorSecuritySpec');
  assert.equal(FORCE_BIND_NOTICE, '请先完成两步验证绑定');
  assert.match(regionFrom(comp(), '{forced && (', '<AdminPageHeader', '强制态提示框'), /message=\{FORCE_BIND_NOTICE\}/);
});

test('#20 「丢了验证器」两半都写出来,且不承诺没做的能力(平台代重置不存在)', () => {
  const region = regionFrom(comp(), '{forced && (', '<AdminPageHeader', '强制态提示框');
  assert.match(region, /有其他管理员的话,请他在「操作员管理」里替你重置/);
  assert.match(region, /只有你一位超管时,请联系平台方处理/);
  assert.doesNotMatch(region, /平台(方)?(会|将|来)?(替你|帮你|代)/, '承诺了平台代重置 —— 这个能力目前不存在');
});

// ── #19 已开启的超管那句话只说一遍 ─────────────────────────────────────────

test('#19 已开启的超管:一句话说清,不再把接口拒绝话术拼在后面重复一遍', () => {
  const s = comp();
  const region = regionFrom(s, '{enabled && isSuper && (', '{enabled && !isSuper && (', '超管已开启态');
  // 2026-09-24 起「下次登录…」这半句按后台两步验证开关二选一(`nextLogin`),开关开着时仍是原话(PRD 2026-09-24-operator-2fa-switch)。
  assert.match(region, /\{nextLogin\}超级管理员的两步验证不能自己关闭,需要另一位管理员在「操作员管理」里替你重置。/);
  assert.match(s, /const nextLogin = twoFactorOn \? '下次登录会多问你一次动态码。' : '/, '开关开着时那半句不再是原话');
  assert.doesNotMatch(s, /SUPER_DISABLE_REJECT/, '页面又引了接口拒绝话术 —— 同一个意思会说两遍');
  assert.equal((region.match(/替你重置/g) ?? []).length, 1);
});

// ── 通用 ───────────────────────────────────────────────────────────────────

test('文案:不写 markdown 记号、不写方位词(后台文案不指方位,说入口的名字)', () => {
  const s = comp();
  assert.doesNotMatch(s, /右下角|左上角|左边|右边|上方|下方|左侧|右侧|下面|上面/, '页面文案里有方位词');
  assert.doesNotMatch(s, /\*\*[^*\n]+\*\*/, '页面文案里有 markdown 加粗记号');
});
