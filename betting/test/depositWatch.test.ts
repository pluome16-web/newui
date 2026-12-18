import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';

// 充值监听面的两条守卫(2026-08-31 用户拍板,均由生产实撞开出)。
//
// 两条都属于**静默**那一类:扫链一切正常、日志干净、页面不报错,
// 而玩家的钱不到账 / 运营的钱变成玩家余额。只有真的转一笔才看得见。

test('入过账的地址永久监听 —— 老玩家直接转账不该掉进缝里', () => {
  const src = readFileSync('src/lib/deposits.ts', 'utf8');

  // 口径本身:必须有一个「永久」的锚,而不是又一个 TTL。
  assert.match(src, /const PERMANENT_WATCH = new Date\('9999-/,
    '永久监听的锚没了 —— 回到 TTL 的话,冷地址不扫这个缺陷就复活了');

  // **接线**:真正落在「有转入落地」那一处,而不是只定义了常量(纪律 ②⁗)。
  const credit = regionFrom(src, '真的有一笔转入落在这个地址上', '.catch(() => {});',
    'deposits.ts 入账时刷新监听期');
  assert.match(credit, /watchUntil: PERMANENT_WATCH/,
    '入账那一处没有改成永久监听 —— 常量定义了但没接上,故障形态一模一样');
  assert.doesNotMatch(credit, /WATCH_TTL_MS/,
    '入账那一处又退回按 TTL 续期了');

  // 反向:**没有转入的地址仍然按 TTL**,否则扫描面随注册用户无上限增长,
  // 10 万日活下 RPC 配额会爆(这是选「入过账才永久」而不是「全部永久」的理由)。
  assert.match(src, /const WATCH_TTL_MS = /, 'TTL 被整个删掉了?普通地址仍应按 TTL 收敛');
  const issue = regionFrom(src, 'export async function getOrCreateDepositAddress', '\n}\n',
    'deposits.ts 发地址');
  assert.match(issue, /WATCH_TTL_MS/, '发地址那一处不该用永久 —— 那等于「全部永久」');
});

test('托管页的校验地址必须写明「请勿转账」', () => {
  const form = readFileSync('src/app/admin/config/CustodyForm.tsx', 'utf8');
  // 0 号地址同时是第一个玩家的充值地址(ADR-44 维持现状),这句话是唯一的缓解。
  // 收尾锚用「我已在自有钱包确认此地址属于我」那颗按钮 —— antd 的 Alert 是自闭合的,
  // 没有 `</Alert>` 可锚(第一版锚在那里,守卫当场红在「找不到终点锚点」上,
  // 而那正是 `regionFrom` 该有的行为:切不到就炸,不返回空串)。
  const alert = regionFrom(form, 'message="派生地址校验(0 号地址)"', '我已在自有钱包确认此地址属于我',
    'CustodyForm 校验地址那块');
  assert.match(alert, /请勿向此地址转账/, '校验地址旁边没有「请勿转账」——那是 ADR-44 唯一的防线');
  assert.match(alert, /type="danger"/, '警示不是危险色,会被当成普通说明读过去');
  assert.match(alert, /第一个玩家的充值地址/, '没说清「为什么不能转」,只写禁止的话没人当真');
  // antd 的 <Text> 不认 markdown,星号会原样显示(本仓库栽过)。先去注释再扫。
  const rendered = form.replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.doesNotMatch(rendered, /\*\*[^*\n]+\*\*/, '后台 JSX 里出现了会被原样显示的 markdown 星号');
});
