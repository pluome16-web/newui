import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { secretHealthNotice, isSecretScanEmpty } from '../src/lib/secretHealthSpec';

// 「密文还解不解得开」这条自检的守卫(2026-08-31 用户拍板加)。
//
// 它补的是本轮暴露的**根本缺口**:生产 6 条密文早已解不开,而发现它靠的是
// 一次顺手做的清点 —— 没有任何东西在定期问这个问题,而失败完全静默。

test('解不开就要报,而且说清有几条、在哪个租户', () => {
  const n = secretHealthNotice({ checked: 9, unreadable: 6, tenants: ['test1'] });
  assert.ok(n, '有解不开的却不报 —— 那正是这条自检存在的理由');
  assert.equal(n.level, 'danger', '密文废了不存在「有点问题」这一档');
  assert.match(n.title, /6 条/, '标题要给出条数,运营才知道规模');
  assert.match(n.title, /test1/, '要指名哪个租户,否则运营不知道去哪儿改');
  assert.match(n.detail, /重新填/, '必须写清处置动作,不能只报现象');
  assert.match(n.detail, /secrets:reencrypt/, '要给出能列出具体项的排查命令');
});

// **「正常的不许报」和「该报的要报」一样重要。**
// 一页里只要有一行永远亮着,整页就没人看了,真信号被埋在里面
// —— 这是 cronDegraded 那一轮已经付过学费的教训。
test('全都解得开时绝不报', () => {
  assert.equal(secretHealthNotice({ checked: 9, unreadable: 0, tenants: [] }), null);
});

test('一条密文都没有时也不报 —— 没配过不是问题', () => {
  assert.equal(secretHealthNotice({ checked: 0, unreadable: 0, tenants: [] }), null);
  assert.ok(isSecretScanEmpty({ checked: 0, unreadable: 0, tenants: [] }));
  assert.ok(!isSecretScanEmpty({ checked: 1, unreadable: 0, tenants: [] }));
});

test('多个租户都中招时逐个列出', () => {
  const n = secretHealthNotice({ checked: 12, unreadable: 3, tenants: ['a', 'b'] });
  assert.match(n!.title, /a、b/, '多个租户要都列出来,只报一个会让人以为只有一个坏了');
});

// ── 接线守卫:判定写对了但没接上,故障形态一模一样(纪律 ②⁗)────────────
test('自检真的接进了运行期提醒的产出口', () => {
  const src = readFileSync('src/lib/serviceHealth.ts', 'utf8');
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  assert.match(code, /secretNotices\(\)/, '扫描函数没被调用');
  assert.match(code, /\.\.\.\(await secretNotices\(\)\)/,
    '没有并进 runtimeNoticesAll —— 判定写对了也没人看得到');
  assert.match(code, /secretHealthNotice/, '没有用共用判定,可能又自己写了一套口径');
});

test('逐条 try:一条解不开不许中止整轮清点', () => {
  // 中止的话就退化成「连有几条都不知道」,而条数正是运维要的那个数
  // —— 迁移脚本当天刚犯过同一个错。
  // 2026-09-02:扫描实现从 `serviceHealth.secretNotices` 搬到了 `secretHealth.scanSecrets`
  //(服务状况页与定时看门狗共用一份)。**性质没变,锚点跟着搬** —— 这条守卫本身不动。
  const src = readFileSync('src/lib/secretHealth.ts', 'utf8');
  const i = src.indexOf('export async function scanSecrets');
  assert.ok(i > 0, '找不到 scanSecrets —— 这条守卫的目标没了');
  const body = src.slice(i, src.indexOf('\n}\n', i));
  assert.match(body, /try\s*\{\s*decryptSecret/, '解密没有包在 try 里,一条失败会中止整轮');
  assert.match(body, /unreadable\+\+/, '解不开时没有计数');
});

// ── 界面必须分得出「配了且好使」和「配了但废了」──────────────────────────
test('托管页把「读不出来」与「已配置」分开', () => {
  const view = readFileSync('src/lib/custody.ts', 'utf8');
  assert.match(view, /readable: false/, 'custodyView 不再区分可读性了?');
  assert.match(view, /readable = false/, 'xpub 那一半没有试解 —— 它是最承重的一项');

  const form = readFileSync('src/app/admin/config/CustodyForm.tsx', 'utf8');
  assert.match(form, /读不出来/, '界面没有把「读不出来」说出来');
  assert.match(form, /st\.readable/, 'RPC 行没有按可读性分支,又退回成一个词');
  assert.match(form, /fv\.readable/, 'xpub 那一半没有按可读性分支');
  // antd 的 <Text> 不认 markdown,星号会原样显示给运营看(本仓库已栽过一次)。
  // **先去注释再扫** —— 注释里正用星号强调着别的事,不去注释会红在一句注释上
  // (纪律 ②ʸ:扫描器分不出「渲染出去的文字」和「对它的说明」)。
  const rendered = form
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')   // JSX 注释
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/[^\n]*/g, '');
  assert.doesNotMatch(rendered, /\*\*[^*\n]+\*\*/, '后台 JSX 里出现了会被原样显示的 markdown 星号');
});
