import test from 'node:test';
import assert from 'node:assert/strict';
import { clockNotices } from '../src/lib/deploymentConfig';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';

// 进程钟 / 数据库会话时区的自检(ADR-42 批二)。
// **两个方向都钉**:该喊的要喊 · 正常状态不许喊 —— 一页里只要有一条永远亮着的告警,
// 整页就没人看了,真信号被埋在里面(纪律:cronDegraded 那次的教训)。

test('**都是 UTC 时一条都不许喊** —— 永远亮着的告警等于没有告警', () => {
  assert.deepEqual(clockNotices({ processOffsetMin: 0, dbTimeZone: 'UTC' }), []);
  // 大小写不敏感:`SHOW timezone` 在某些版本返回小写。
  assert.deepEqual(clockNotices({ processOffsetMin: 0, dbTimeZone: 'utc' }), []);
  assert.deepEqual(clockNotices({ processOffsetMin: 0, dbTimeZone: '  UTC  ' }), []);
});

test('进程钟不是 UTC 要喊,并且要说出**当前是什么**', () => {
  // `getTimezoneOffset()` 的符号与习惯写法相反:UTC+8 的机器上它是 -480。
  const n = clockNotices({ processOffsetMin: -480, dbTimeZone: 'UTC' });
  assert.equal(n.length, 1);
  assert.equal(n[0].key, 'TZ');
  assert.match(n[0].title, /UTC\+8/, '只说「不是 UTC」而不说当前是什么,运维得自己去查');
  assert.match(n[0].detail, /TZ=UTC/, '要给出具体修法');
});

test('西半球的机器符号不要弄反', () => {
  const n = clockNotices({ processOffsetMin: 300, dbTimeZone: 'UTC' });
  assert.match(n[0].title, /UTC-5/, 'offset=+300 是 UTC-5,不是 UTC+5');
});

test('半小时时区要显示成 UTC+5:30,不是 UTC+5.5', () => {
  const n = clockNotices({ processOffsetMin: -330, dbTimeZone: 'UTC' });
  assert.match(n[0].title, /UTC\+5:30/);
});

test('数据库会话时区不是 UTC 要喊,并且给出**需要重连**的修法', () => {
  const n = clockNotices({ processOffsetMin: 0, dbTimeZone: 'Asia/Kuala_Lumpur' });
  assert.equal(n.length, 1);
  assert.equal(n[0].key, 'DB_TIMEZONE');
  assert.match(n[0].title, /Asia\/Kuala_Lumpur/, '要说出当前值');
  assert.match(n[0].detail, /ALTER DATABASE/, '要给出具体命令');
  assert.match(n[0].detail, /重启|重连/, '不说要重连的话,运维会以为改完就生效了');
});

test('两个都不对时喊两条 —— 它们是两处独立配置,合成一条会让人只改一半', () => {
  const n = clockNotices({ processOffsetMin: -480, dbTimeZone: 'Asia/Shanghai' });
  assert.deepEqual(n.map((x) => x.key).sort(), ['DB_TIMEZONE', 'TZ']);
});

test('**查不到数据库时区不算配置问题**,不许因此常亮一条红', () => {
  // null = `SHOW timezone` 这条查询本身失败(权限/连接)。那是另一件事,
  // 混进来的话它会在任何查询异常时亮着,而看的人会以为是时区没配。
  assert.deepEqual(clockNotices({ processOffsetMin: 0, dbTimeZone: null }), []);
  assert.deepEqual(clockNotices({ processOffsetMin: 0, dbTimeZone: '' }), []);
});

test('级别是提醒不是告警 —— 现在不影响算账,但它是上线前该清的债', () => {
  for (const n of clockNotices({ processOffsetMin: -480, dbTimeZone: 'Asia/Shanghai' })) {
    assert.equal(n.level, 'warn', `${n.key} 用了 danger —— 会与「正在亏钱」那种真事故混为一谈`);
  }
});

// ── 运行期提醒的「谁看得到」(2026-08-31) ────────────────────────────────
// 这几条钉的不是 clockNotices 自己,是**它产出的东西有没有送到该看的人眼前**。
// `serviceHealth.ts` 顶部有 `server-only`,tsx 下 import 会让整个测试文件中止,
// 所以只能做源码守卫 —— 那就必须钉「结构」而不是「某个名字出现过」。
{
  const src = readFileSync('src/lib/serviceHealth.ts', 'utf8');
  const code = src.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');

  test('运行期提醒只有一个产出口 —— 两处各拼一遍的话,新增一条只会想起改一处', () => {
    // 前置:三个来源都还在(改名/删掉时守卫要喊,而不是静默通过)。
    for (const fn of ['runtimeNotices(', 'clockNotices(', 'ipNotices(']) {
      assert.ok(code.includes(fn), `没找到提醒来源 ${fn} —— 守卫已失去目标`);
      // 每个来源在整个文件里**只许被调用一次**(即只在 runtimeNoticesAll 里)。
      // 第二处调用 = 有人在某个视图里手拼了一份,而两份必然漂。
      // 只数**调用**:`ipNotices` 是本文件定义的,它的声明行长得和调用一模一样
      //(第一版守卫就红在这上面)。按行滤掉 `function xxx(` 那一行。
      const hits = code.split('\n').filter((l) => !/\bfunction\s+\w+\s*\(/.test(l))
        .join('\n').split(fn).length - 1;
      assert.equal(hits, 1, `${fn} 被调用了 ${hits} 次 —— 提醒的产出口不止一个`);
    }
  });

  test('平台视图与自托管租户视图都要拿到提醒 —— 自托管的实例是租户自己在跑', () => {
    for (const [fn, label] of [['platformServiceHealth', '平台'], ['tenantServiceHealth', '自托管租户']] as const) {
      const region = regionFrom(code, `export async function ${fn}`, '\n}\n', `${label}视图`);
      assert.match(region, /runtimeNoticesAll\(\)/,
        `${label}视图没有接提醒 —— 那些提醒全是「不报错、只是能力静默消失」那一类,看不到等于没有`);
    }
  });

  test('中心托管的租户不给实例级提醒 —— 实例是平台跑的,给了他也动不了', () => {
    // 反方向同样承重:把 env 缺配 / 时钟 / 取不到 IP 推给管不着实例的人,
    // 结果是那张卡永远亮着 —— 而一页里有一条永远亮的,整页就没人看了。
    const region = regionFrom(code, 'export async function tenantServiceHealth', '\n}\n', '租户视图');
    // ⚠️ **不能只断言出现过 `SELF_HOSTED`** —— 它在这个函数里本来就出现在扫链命令那行,
    // 把整条分流删掉照样绿(第一版守卫就是这么写的,证伪时当场抓到)。
    // 钉的是**分支结构**:必须有一条「按部署形态提前返回、且那条返回不带 notices」的路。
    const early = region.split('\n').filter((l) => /SELF_HOSTED/.test(l) && /\breturn\b/.test(l));
    assert.equal(early.length, 1, '租户视图里没有(或有多条)按部署形态的返回分流');
    assert.doesNotMatch(early[0], /notices/, '提前返回那条也带上了 notices —— 分流等于没分');
  });
}
