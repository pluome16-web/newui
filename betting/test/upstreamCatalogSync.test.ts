import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { newlyOpenedCodes, type UpstreamGame } from '../src/lib/upstreamCatalog';
import { regionFrom } from './sliceAt';
import { providerConsts, landingOf, noneReason } from './providerLandings';

// 去掉注释行 —— 否则「注释里解释了为什么这么做」会让全文 grep 恒真(踩过三次)。
const code = (f: string) => readFileSync(f, 'utf8')
  .split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

test('新游戏告警只报「对方已开放且我方没有」的 —— 用真实数据形状跑', () => {
  // **这条必须是真的跑一遍,不能 grep 源码**。原来那条守卫钉的是字符串 `enabled &&`,
  // 而缺陷的形态恰恰是「字符串还在,指的东西变了」(遍历解构出的是整个对象,恒为真),
  // 它照样绿 —— 我据此宣布修好了,而生产上的告警一直常亮着。见 upstreamCatalog.ts 顶部。
  const ourExternal = new Set(['sanguo', 'pachinko', 'dragontiger']);

  // 对方 2026-07-31 沙箱的真实形状:全量清单,未开放的那款也在里面(enabled=false)。
  const theirs = new Map<string, UpstreamGame>([
    ['sanguo', { enabled: true, name: '三国无双' }],
    ['pachinko', { enabled: true, name: '疯狂小钢珠' }],
    ['dragontiger', { enabled: true, name: '指数龙虎斗' }],
    ['threedragons', { enabled: false, name: '三龙会' }], // 在清单里但未对我方开放
  ]);

  assert.deepEqual(newlyOpenedCodes(theirs, ourExternal), [],
    '未开放的游戏被当成了新增 —— 告警会每 10 分钟常亮一次(生产上真发生过)');

  // 对方真开放一款新的,才该报。
  theirs.set('newgame', { enabled: true, name: '新游戏' });
  assert.deepEqual(newlyOpenedCodes(theirs, ourExternal), ['newgame'],
    '对方真开放了新游戏却不报 —— 闸关死了,新游戏永远进不来也没人知道');

  // 边界:我方已收录的,即使对方刚开放也不算「新增」。
  assert.deepEqual(newlyOpenedCodes(new Map([['sanguo', { enabled: true }]]), ourExternal), []);
});

test('同步真的调用了这条判定,而不是自己另写一遍', () => {
  // 纯函数写对、接错地方,故障形态一模一样(项目规则「纯函数守卫不覆盖接线」)。
  const s = code('src/lib/cryptogameHealth.ts');
  assert.match(s, /newlyOpenedCodes\(/, '同步没调共享判定 —— 口径又会分叉出第二份');
  assert.ok(!/unknownToUs\.push\(code\)/.test(s),
    '同步里还留着自己判「新增」的写法 —— 两份口径必然漂移');
});

test('名称以对方为准,但空名不写', () => {
  const s = code('src/lib/cryptogameHealth.ts');
  assert.match(s, /result\.renamed\.push/, '没有跟随对方改名');
  // 空名过滤必须在**取值处**,不是在写入处判一次就算 —— 取值处过滤才能保证所有下游一致
  assert.match(s, /typeof g\.name === 'string' && g\.name\.trim\(\)/,
    '没有过滤空名 —— 对方一次坏响应会把玩家大厅的游戏名刷成空白');
});

// ── 按落点登记动态枚举(task-14,2026-09-04)────────────────────────────────────
// 原来这条只钉了 `CRYPTOGAME_PROVIDER` 那一处 upsert:第四家若也是「种子建行 + 跟随对方目录」,
// 它把 name 写进 update 段照样全绿,而后果是每 10 分钟把对方同步来的新名刷回代码里的旧名。
//
// 判定面 = **同时有种子表和上游目录同步的那几家**。只有种子表(PP)不在判定内 ——
// 没有对方目录可跟随时,种子表本来就是名称的权威来源,禁止它写 name 是错的。
test('有上游目录的那几家,种子表不覆盖已同步的名称(按落点登记动态枚举)', () => {
  const s = code('src/lib/providerGames.ts');
  let checked = 0;
  for (const c of providerConsts()) {
    const l = landingOf(c.value);
    if (noneReason(l.seedTable, `${c.value} 的 seedTable`)) continue;
    if (noneReason(l.upstreamSync, `${c.value} 的 upstreamSync`)) continue;
    // 外层原来有前置断言,**内层那一刀没有** —— upsert 里的 `update:` 键一重排,
    // 切出空串、`!/name:/` 恒真(2026-08-09 证伪实测:本文件 6 条全绿)。
    const upsert = regionFrom(s, `provider_externalCode: { provider: ${c.name}`, null,
      `${c.value} 的种子表 upsert`).slice(0, 400);
    const update = regionFrom(upsert, 'update:', 'create:', `${c.value} 的种子表 upsert 的 update 段`);
    assert.ok(!/name:/.test(update),
      `${c.value} 的种子表 upsert 仍在 update 里写 name —— 每次跑都会把对方同步来的新名刷回代码里的旧名`);
    checked += 1;
  }
  assert.ok(checked >= 1,
    `前置断言:一家「既有种子表又跟随对方目录」的供应商都没核到(${checked})—— 落点登记塌了`);
});

test('封面拉取的 SSRF 硬闸:必须 https + 非私网 + 解析后仍非私网', () => {
  // 这是「服务端按外部输入发起请求」的路径,URL 由供应商响应决定,而我方服务器能访问内网。
  // 对方的沙箱地址正好是 192.168.0.114 —— 不挡就是让对方能指挥我方服务器扫内网。
  const s = code('src/lib/upstreamCover.ts');
  assert.match(s, /u\.protocol !== 'https:'/, '没强制 https');
  assert.match(s, /isPrivateHost\(u\.hostname\)/, '没挡私网主机名');
  assert.match(s, /lookup\(u\.hostname/, '没做 DNS 解析复核 —— 公网域名可以 A 记录指向内网');
  assert.match(s, /isPrivateHost\(a\.address\)/, '解析出来的地址没再判一次私网');
  // 169.254.169.254(云元数据)必须落在私网判定里
  assert.match(s, /a === 169 && b === 254/, '没挡链路本地段(云厂商元数据地址在此)');
  assert.match(s, /redirect: 'error'/, '允许跟随重定向 —— 重定向可以把请求带回内网,绕过前面所有闸');
});

test('运营手动上传的封面不被自动同步覆盖', () => {
  const s = code('src/lib/upstreamCover.ts');
  assert.match(s, /existing\.source === 'MANUAL'/,
    '自动同步会覆盖运营手传的封面 —— 与「我方开关不被对方状态覆盖」同一条原则');
});
