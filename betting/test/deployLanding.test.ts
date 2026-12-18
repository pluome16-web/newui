import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { CONFIG_ITEMS, type ConfigItem } from '../src/lib/deploymentConfig';
import {
  parseFlyEnvKeys, landingOf, landingLabel, centralEnvGaps, CENTRAL_ENV_EXEMPT, bareIpDeployment,
} from '../src/lib/deployLandingSpec';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const flyKeys = parseFlyEnvKeys(read('fly.toml'));
const item = (k: string): ConfigItem => {
  const i = CONFIG_ITEMS.find((x) => x.key === k);
  assert.ok(i, `清单里没有 ${k} —— 守卫的锚没了`);
  return i;
};

// ── 判定口径:喂真实形状跑一遍,不 grep 源码(纪律 ②ˣ)────────────────────────

test('① fly.toml 的 [env] 解析:只认段内、非注释的赋值', () => {
  assert.ok(flyKeys.size >= 5, `只解析出 ${flyKeys.size} 个键 —— 段名改了还是解析坏了`);
  assert.ok(flyKeys.has('TRUSTED_PROXY') && flyKeys.has('APP_URL'));
  // [processes] 段的 web/worker 是小写,而且在 [env] 之后 —— 不许被算进来
  assert.ok(!flyKeys.has('web') && !flyKeys.has('worker'), '越过段边界了,把 [processes] 也算进来了');

  // **注释掉的开关不算已声明**。这是最坏的错法:守卫会对一个实际没生效的配置放行。
  const commented = parseFlyEnvKeys('[env]\n  # FOO = "1"\n  BAR = "2"\n');
  assert.deepEqual([...commented], ['BAR'], '把注释掉的赋值当成了已声明');

  // 没有 [env] 段时返回空集,不抛 —— 但生成器会因为空集而拒绝生成(见 gen 里的前置判断)
  assert.equal(parseFlyEnvKeys('[build]\n  x = 1\n').size, 0);
});

test('② env 项的落点:两种形态各说各的,且中心托管那半是算出来的', () => {
  // 已写进 fly.toml [env] 的非密钥
  assert.equal(landingOf(item('TRUSTED_PROXY'), 'central', flyKeys).label, 'fly.toml [env]');
  assert.equal(landingOf(item('TRUSTED_PROXY'), 'instance', flyKeys).label, '服务器 .env');
  // 密钥
  assert.equal(landingOf(item('DATABASE_URL'), 'central', flyKeys).label, 'fly secrets');
  // 非密钥、fly.toml 里没有 —— 这一档必须**说出来**,不能糊成「服务器 .env」
  assert.equal(landingOf(item('PLATFORM_ADMIN_HOST'), 'central', flyKeys).label, 'fly.toml 未声明');

  // 不传键集合(页面那条路,fly.toml 不在运行镜像里)→ 粗一档但仍然正确
  assert.equal(landingOf(item('TRUSTED_PROXY'), 'central').label, '实例环境变量');
  assert.notEqual(landingOf(item('TRUSTED_PROXY'), 'central').label, '服务器 .env',
    '页面又把中心托管说成「服务器 .env」了 —— 那是自托管的视角');
});

test('③ 常驻进程按形态分支:中心托管下运维不用动手', () => {
  // 这三项此前一律写着自托管的做法,而中心托管下它们是 fly.toml 的进程组、随部署自动起 ——
  // 清单在教运维跑一条他不需要跑的命令。
  for (const k of ['proc.app', 'proc.watch']) {
    assert.equal(landingOf(item(k), 'central').manual, false, `${k} 在中心托管下仍被标成要人工`);
    assert.equal(landingOf(item(k), 'instance').manual, true, `${k} 在自托管下反而不用人工了?`);
    assert.notEqual(landingOf(item(k), 'central').label, landingOf(item(k), 'instance').label,
      `${k} 两种形态说的是同一句话 —— 那就是没有真的分支`);
  }
  // 仅自托管才存在的项:中心托管下要明说「不适用」,而不是让人去找一个不存在的东西
  assert.match(landingOf(item('proc.report'), 'central').label, /不适用/);
  assert.equal(item('proc.report').instanceOnly, true);

  // **形态不许再写回标签里**:那正是这次要修的症状(模型缺一维,就从自由文本里渗出来)
  for (const k of ['proc.app', 'proc.watch', 'proc.report']) {
    assert.doesNotMatch(item(k).label, /自托管|仅.*实例|npm run/,
      `「${item(k).label}」把部署形态或命令写进了名字里 —— 那是 landing / note 的事`);
  }
});

test('④ 后台配置面不受形态影响,不许被并列成两句', () => {
  // 租户后台就是租户后台,两种形态同一个地方。并列会凭空制造"这里也有两种情况"的印象。
  const t = CONFIG_ITEMS.find((i) => i.where === 'tenant-admin')!;
  assert.ok(!landingLabel(t, flyKeys).includes('·'), `后台项被并列成了两形态:${landingLabel(t, flyKeys)}`);
  // env 项则必须并列(除非两边真的一样,而它们从来不一样)
  assert.match(landingLabel(item('TRUSTED_PROXY'), flyKeys), /^Fly:.+ · 自托管:.+$/);
});

// ── 这一条是本次的真正目的:让「在 Fly 上没有可见来源」会红 ────────────────────
//
// `TRUSTED_PROXY` 就是这么漏的:标着必配、清单说去「服务器 .env」,而 Fly 上运维
// 既不登服务器也不跑 flyctl —— 于是它一直没配,而后果三样都不报错。
// 已有的守卫只钉了 `.env.example`(自托管那条路),中心托管那条路一道闸都没有。
test('⑤ 必填的非密钥项,在中心托管形态下必须有仓库里看得见的来源', () => {
  const gaps = centralEnvGaps(CONFIG_ITEMS, flyKeys);
  assert.deepEqual(gaps, [],
    `这些项标着「必须」、不是密钥,却不在 fly.toml 的 [env] 里:${gaps.join('、')}。\n`
    + '要么写进 fly.toml(跟代码走、能被 code review 看见),\n'
    + '要么进 CENTRAL_ENV_EXEMPT 并写清「漏配了谁会看见」—— 不许只是放着。');

  // 例外表不许留死键(项目删了、例外还在,下一个人会以为它还被管着)
  for (const [k, v] of Object.entries(CENTRAL_ENV_EXEMPT)) {
    assert.ok(CONFIG_ITEMS.some((i) => i.key === k), `例外表里的 ${k} 已不在配置清单里 —— 死键`);
    assert.ok(v.why.length > 15, `${k} 的例外理由太短 —— 要写清为什么现在不能配`);
    // **没有解除条件的不是例外,是待办**。待办藏进守卫的例外表 = 永远不会有人回来看。
    assert.ok(v.unblockWhen.length > 15,
      `${k} 没写解除条件 —— 那它就不是"前提不成立",只是"还没顾上",不该在例外表里`);
  }
  // **例外的理由必须是真的**(2026-08-31 立这条时当场差点栽):理由里写着
  // 「上线闸也有一行钉着它」,而写下那句话的时候上线闸里**根本没有那一行** ——
  // 一句没验证过的话被钉进守卫,正是本仓库今天已经栽过一次的形态。所以在这里验它。
  for (const k of Object.keys(CENTRAL_ENV_EXEMPT)) {
    assert.match(read('docs/handover/golive-gate.md'), new RegExp(k),
      `${k} 说自己被上线闸钉着,而上线闸里找不到它 —— 例外的理由是编的`);
  }

  // 例外是给"值待定"留的口子,不是垃圾桶。多了就该回来重新看。
  assert.ok(Object.keys(CENTRAL_ENV_EXEMPT).length <= 3,
    `例外已经攒到 ${Object.keys(CENTRAL_ENV_EXEMPT).length} 条 —— 这道闸正在变成摆设`);
});

// ── 例外的解除条件必须真的会到期 ──────────────────────────────────────────
//
// 本仓库的判据:「登记里写『下次必须做 X』等于没写 —— 要把 X 挂到那一刻**必然会被打开**
// 的东西上」。`PLATFORM_ADMIN_HOST` 挂的是 `APP_URL`:站点从裸 IP 换到域名时它必须跟着改
// (Cookie 的 Secure 属性按它判),那一步跑不掉 —— 而那一刻正是域名分离的前提成立的时刻。
test('⑦ PLATFORM_ADMIN_HOST 的例外会在站点拿到域名时自动失效', () => {
  const fly = read('fly.toml');
  // 现状:裸 IP → 例外成立
  assert.equal(bareIpDeployment(fly), true,
    'APP_URL 已经不是裸 IP 了 —— 域名分离的前提成立,PLATFORM_ADMIN_HOST 该定下来并写进 fly.toml,'
    + '然后把它从 CENTRAL_ENV_EXEMPT 里删掉');

  // 判定本身:喂真实形状跑一遍
  assert.equal(bareIpDeployment('[env]\n  APP_URL = "http://137.66.5.186"\n'), true);
  assert.equal(bareIpDeployment('[env]\n  APP_URL = "https://1.2.3.4:8080"\n'), true);
  assert.equal(bareIpDeployment('[env]\n  APP_URL = "https://admin.example.com"\n'), false,
    '换成域名之后还判成裸 IP —— 例外就永远不会到期了');
  // 读不出来时倒向"已有域名"(宁可误红也不放过) —— 与守卫的其他倒向保持一致
  assert.equal(bareIpDeployment('[env]\n  TZ = "UTC"\n'), false);

  // 例外只对这一项有效:别的项想搭这趟车要自己写解除条件
  assert.deepEqual(Object.keys(CENTRAL_ENV_EXEMPT), ['PLATFORM_ADMIN_HOST'],
    '例外表变了 —— 新增的那条有没有自己的解除条件?不许共用这一条');
});

test('⑥ 接线:文档生成器读 fly.toml,页面按本实例形态给落点', () => {
  // 纯函数写对、接错地方,故障形态一模一样(纪律 ②⁗)。
  const gen = read('docs/deployment-config.gen.ts');
  assert.match(gen, /parseFlyEnvKeys\(readFileSync\(/, '生成器没有真的去读 fly.toml');
  assert.match(gen, /landingLabel\(c, flyEnvKeys\)/, '生成器没用推导出来的落点');
  assert.match(gen, /flyEnvKeys\.size === 0/,
    '解析为空时没有拒绝生成 —— 会静默产出一份"全都写着未声明"的文档,看起来像真实盘点结果');

  const route = read('src/app/api/admin/deployment-guide/route.ts');
  assert.match(route, /landingOf\(c, deployMode\)/, '接口没给落点,页面只能显示兜底标签');
  assert.match(route, /isInstanceMode\(\) \? 'instance' : 'central'/, '接口没按本实例形态判');

  // 生成物里必须真的出现两形态并列 —— 只断言代码调了函数,改坏渲染照样绿
  const md = read('docs/deployment-config.md');
  assert.match(md, /Fly:fly\.toml \[env\] · 自托管:服务器 \.env/, '生成的文档里没有按形态并列的落点');
  assert.doesNotMatch(md, /\| 服务器 \.env \|/, '文档里还留着一律写「服务器 .env」的旧格子');
});
