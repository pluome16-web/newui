import test from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_ITEMS, configItemsFor, declaredEnvKeys, ENV_NOT_CONFIG } from '../src/lib/deploymentConfig';
import { perNetworkEnvKeys } from '../src/lib/networkSpec';
import { detectIpTopology } from '../src/lib/clientIpSpec';
import { ehDemoServerGate } from '../src/lib/ehDemoSpec';
import { PROVIDER_FIELDS, legacyEnvKeys } from '../src/lib/providerIntegrationSpec';

const ROOT = join(__dirname, '..');

// 部署配置清单的**对账守卫**。
//
// 这张清单唯一的失效方式是**漏项**:有人加了一个 `process.env.XXX`,清单没跟 ——
// 于是部署指南少列一条,运维照着配完却起不来/静默不工作,而页面显示"全绿"。
// 这正是本项目反复吃过的形态(文档说有、实际没有的镜像面)。
//
// 所以判据不是"清单写得好不好",而是**清单与代码实际读取的 env 逐个对得上**:
//   代码读了 → 清单必须有(或在豁免表里,且写明理由)
//   清单有   → 代码必须读(防清单里堆着早已删掉的变量,那会误导运维去配一个没用的值)

/** 代码里实际出现的 `process.env.X`。用 grep 而非静态分析:够用且不引依赖。 */
function envKeysUsedInCode(): Set<string> {
  const out = execSync(
    `grep -rhoE "process\\.env\\.[A-Z_0-9]+" src/ scripts/ 2>/dev/null | sed 's/process\\.env\\.//' | sort -u`,
    { encoding: 'utf8', shell: '/bin/bash' },
  ).trim();
  const keys = new Set(out ? out.split('\n') : []);

  // **模板字符串拼出来的 env 也算「代码在读」**(2026-08-03 盘点补)。
  // 上面那条 grep 只认字面的点号写法,而 `networks.ts` 是按链后缀拼名字的 ——
  // 于是合约地址 / 精度 / 确认数 / 各家节点地址这一整族**逃出了双向对账**,
  // 其中合约地址决定扫链把哪个代币当成真钱入账,是资损级开关。
  //
  // 展开**不用 grep 猜**,而是调 `perNetworkEnvKeys()` 真跑一遍(纪律 ②ˣ:
  // 判定口径要抽成能喂真实数据的纯函数)。第一版用「前缀 × 后缀」笛卡尔积,
  // 当场造出 ALCHEMY_URL_TRON 这种根本不存在的组合 —— 守卫会因为「清单缺了
  // 不存在的东西」恒红,最后被人关掉。按 family 分叉的逻辑只有那个函数知道。
  for (const k of perNetworkEnvKeys()) keys.add(k);

  // **被纯函数收成参数的 env 也算「代码在读」**(2026-08-14 补,当时的载体是已退役的 PP 演示厅)。
  // 上面那条 grep 只认 `process.env.X` 的字面写法。试玩/演示这类总闸的判定被抽进了纯层
  // `ehDemoServerGate(env)` —— env 是**参数**,整个 src/ 里再没有那个键的字面写法,
  // 于是它逃出了双向对账,守卫反过来说它是「废项、可以从部署清单删掉」。
  // 真删了的结果:运维照着清单配完,这道服务器总闸没人知道它存在。
  //
  // 同样**不用 grep 再猜一种写法**(纪律 ②ˣ:grep 证明不了符号此刻指什么),
  // 而是喂两组只差这一个值的数据跑一遍 —— 函数对它有反应,才算它在读。
  // 判定哪天被架空(比如常量短路),这里会安静地不再加入,而「清单不留废项」立刻红。
  for (const k of envKeysProbedByPureGates()) keys.add(k);
  return keys;
}

/** 用「改一个值,结果会不会变」证明纯层判定真的在读某个 env。 */
function envKeysProbedByPureGates(): string[] {
  const out: string[] = [];
  // DEPLOYMENT_MODE 不设 = 非自建,能走到总闸那一条。
  // EliteHubz 试玩总闸 2026-09-04(task-07)收进纯层(`ehDemoServerGate(env)`),src/ 里不再有
  // `process.env.ELITEHUBZ_DEMO` 的字面写法 —— 所以只能这样证明「它真的在被读」。
  if (ehDemoServerGate({ ELITEHUBZ_DEMO: '1' }) !== ehDemoServerGate({ ELITEHUBZ_DEMO: '0' })) out.push('ELITEHUBZ_DEMO');
  // TRUSTED_PROXY 同理:2026-09-05 取 IP 的口径收进纯层 `clientIpSpec.detectIpTopology(env)`,
  // src/ 里不再有 `process.env.TRUSTED_PROXY` 的字面写法。**不能因此把它从清单里划掉** ——
  // 自托管实例仍然全靠它决定信不信转发头(Fly 上才是平台事实、不用配)。
  if (detectIpTopology({ TRUSTED_PROXY: '1' }).trustForwarded !== detectIpTopology({ TRUSTED_PROXY: '0' }).trustForwarded) out.push('TRUSTED_PROXY');
  return out;
}

/**
 * 各家供应商的凭据键(2026-09-04 供应商接入面 task-03 起)**代码不再按字面读**:
 * 取值全部来自平台后台;唯一还碰这些 env 的地方是首次读取时的自愈导入
 * (`providerIntegration.ts` 的 `process.env[f.legacyEnv]`,动态键名,grep 看不见)。
 * 它们在部署清单里的**归属档由 task-12 定**(继续列为 env 迁移项,还是改指后台页)——
 * 本守卫只在「废项」那个方向豁免它们,**不**把它们算成「代码在读」:
 * 后者会在 task-12 把归属改成后台页之后反过来红在「漏项」上。
 */
function legacyProviderEnvKeys(): Set<string> {
  return new Set(legacyEnvKeys());
}

test('清单不漏项:代码读的每个 env 都已登记或显式豁免', () => {
  const used = envKeysUsedInCode();
  // **前置断言**:扫不到目标时必须红,而不是"零缺失"式通过(守卫空转是本项目的老陷阱)。
  assert.ok(used.size >= 40, `只扫到 ${used.size} 个 env,grep 多半没匹配上 —— 守卫会空转`);

  const declared = new Set(declaredEnvKeys());
  const missing = [...used].filter((k) => !declared.has(k) && !(k in ENV_NOT_CONFIG));
  assert.deepEqual(missing, [],
    `这些 env 代码在读、清单里没有 —— 部署指南会漏列,运维照着配完仍起不来:${missing.join(', ')}`);
});

test('清单不留废项:登记的 env 代码里都还在读', () => {
  const used = envKeysUsedInCode();
  const legacy = legacyProviderEnvKeys();
  // 下限跟着在册家数走:2026-09-04 直连 PP 电子退役带走 4 个 legacy env(13 → 9)。
  assert.ok(legacy.size >= 8, `供应商字段清单塌了:只有 ${legacy.size} 个 legacy env`);
  const stale = declaredEnvKeys().filter((k) => !used.has(k) && !legacy.has(k));
  assert.deepEqual(stale, [],
    `这些 env 清单里有、代码已不读 —— 会让运维去配一个没有任何作用的值:${stale.join(', ')}`);
});

test('豁免表每一条都要有理由,且不能拿它藏真配置', () => {
  for (const [k, why] of Object.entries(ENV_NOT_CONFIG)) {
    assert.ok(why.length >= 6, `豁免 ${k} 必须写明理由`);
  }
  // 机密类命名(KEY/SECRET/TOKEN/PASSWORD)绝不许走豁免 —— 那正是最该出现在部署清单里的东西。
  const smuggled = Object.keys(ENV_NOT_CONFIG).filter((k) => /(KEY|SECRET|TOKEN|PASSWORD|PRIVATE)/.test(k));
  assert.deepEqual(smuggled, [], `机密类变量不得走豁免:${smuggled.join(', ')}`);
});

test('每项都说清"不配会怎样",后台项都能跳转', () => {
  for (const c of CONFIG_ITEMS) {
    assert.ok(c.impact && c.impact.length >= 4, `${c.key} 缺少 impact(不配会怎样)`);
    assert.ok(c.group && c.label, `${c.key} 缺少分组或标签`);
    // 后台项必须给跳转路径 —— 用户确认的需求点①:租户看到清单要能直接点进去配。
    //
    // 2026-08-13 起后台分成两侧,所以还要多守一件事:**`where` 说这项给谁看,
    // href 就必须落在那一侧**。平台项指到 `/admin/...` 的话,平台运营点进去会被
    // 准入闸弹回自己首页 —— 表现是「部署指南上的链接点了没反应」,而清单本身看着完全正常。
    if (c.where === 'platform-admin' || c.where === 'tenant-admin') {
      assert.ok(c.href, `${c.key} 是后台配置项,必须给 href 才能跳转`);
      const want = c.where === 'platform-admin' ? '/platform/' : '/admin/';
      const ok = c.href!.startsWith(want);
      if (!ok) {
        // **唯一允许的例外,而且它会自己过期**:共用页(两侧各一份)还没拆完时,
        // 平台项只能先指老地址。判据不是一张手写白名单 —— 是「那一侧还没有这一页」。
        // 批 C 把 `/platform/games` 建出来的那一刻,这条例外自动失效、守卫立刻红,
        // 逼着 href 跟着改(白名单会烂,「文件在不在」不会)。
        const split = c.href!.replace('/admin/', '/platform/');
        assert.ok(
          c.where === 'platform-admin' && !existsSync(join(ROOT, 'src/app', split, 'page.tsx')),
          `${c.key} 的 href ${c.href} 不在 ${c.where} 那一侧(该以 ${want} 开头)—— ` +
          `${split} 已经存在,例外已到期,把 href 改过去`,
        );
      }
    }
  }
});

test('运营看的文案里不许有 markdown 星号', () => {
  // 这些字符串经 antd <Text> 原样渲染,`**粗体**` 会显示成字面星号 ——
  // 本项目记录在案的老坑(机制预算配置面踩过一次),而且 typecheck 与单测都不看字符串,
  // 只有实机才发现。这条把它变成会红的东西(2026-07-25 实机又抓到 12 处,故补此守卫)。
  const offenders = CONFIG_ITEMS
    .flatMap((c) => [c.label, c.impact, c.note ?? ''].map((t) => ({ key: c.key, t })))
    .filter(({ t }) => t.includes('**') || /\[.+\]\(.+\)/.test(t));
  assert.deepEqual(offenders.map((o) => o.key), [],
    `这些配置项的文案含 markdown,会在后台显示成字面符号:${offenders.map((o) => o.key).join(', ')}`);
});

test('租户视图只含租户自己的项(不泄露平台配置面)', () => {
  const tenantView = configItemsFor('tenant');
  assert.ok(tenantView.length > 0);
  assert.deepEqual(tenantView.filter((c) => c.owner !== 'tenant'), [],
    '租户后台不得出现平台配置项 —— 那是平台运维的事,列出来只会让租户去找一个他打不开的地方');
  // 平台视图是全集(平台自己的 + 租户项总览,用于"各租户完成度")
  assert.equal(configItemsFor('platform').length, CONFIG_ITEMS.length);
});

test('关键必须项在册(防有人把清单删空后测试仍绿)', () => {
  const requiredKeys = CONFIG_ITEMS.filter((c) => c.required).map((c) => c.key);
  // `AUTH_SECRET` 于 2026-08-31 摘除(无消费方,见 deploymentConfig 里的说明)。
  for (const k of ['DATABASE_URL', 'CUSTODY_ENC_KEY', 'WATCH_TICK_SECRET', 'proc.watch', 'custody.xpub', 'games.shelf', 'risk.rules']) {
    assert.ok(requiredKeys.includes(k), `必须项 ${k} 不在清单里`);
  }
});

/**
 * **必填的 env 项必须出现在 `.env.example` 里。**
 *
 * 这条是「数同类」的产物,不是为某一项写的:`.env.example` 缺项这个缺陷类此前是**逐批手工补**的
 * —— 2026-08-03 补过 `CUSTODY_ENC_KEY`(缺它会串出一条不可逆的资损路径),
 * 2026-08-07 补过 4 个 `CRYPTOGAME_*`,每次都是盘点时偶然发现的。
 *
 * 失败形态永远一样:**照着 `.env.example` 配的人不知道这一项存在**,而系统照常启动,
 * 缺的那道闸静默地不生效。判据机械:**必填 = 不配就出事,那就必须在样例里。**
 * 可选项不在此列(不配也能跑,60 个可选项全塞进样例只会让必填项被淹没)。
 */
test('**每个必填的 env 项都要在 .env.example 里** —— 照着样例配的人才知道它存在', () => {
  const env = readFileSync(join(ROOT, '.env.example'), 'utf8');
  const required = CONFIG_ITEMS.filter((i) => i.where === 'env' && i.required);

  // 前置断言:清单被清空 / where 值改名时,下面的循环会空转而全绿(纪律 ②ᶻ″)。
  assert.ok(required.length >= 5, `只找到 ${required.length} 个必填 env 项,清单或 where 口径可能变了`);

  const missing = required.filter((i) => !new RegExp(`^${i.key}=`, 'm').test(env));
  assert.deepEqual(missing.map((i) => i.key), [],
    '这些必填项没在 .env.example 里 —— 新部署的人照着样例配完,它们仍然是空的,而系统不会报错');
});

/**
 * 后台域名分离的**三处口径必须一致**。
 *
 * 2026-08-12 查出:机制(`adminHost.ts`)早就实现并接线了(登录时 + 每次取会话时都校验),
 * 而它在 `PLATFORM_ADMIN_HOST` 未设时**整条短路成放行**。当时的三处状态是:
 * 配置清单标「可选」· `.env.example` 里根本没有 · roadmap 与 CHANGELOG 写着「生产必须设」。
 * 三处互相矛盾的结果就是**没人去配** —— 「开关建好没开 = 没建」。
 *
 * 这条按本项单独钉(不并进上面那条通用断言):通用断言只保证「必填项在样例里」,
 * 而这一项的风险在于**有人把它改回可选**,那样通用断言会跟着放过它,静默回到原状。
 */
test('后台域名分离:清单必填 · .env.example 有 · 部署自检清单里能看见', () => {
  const item = CONFIG_ITEMS.find((i) => i.key === 'PLATFORM_ADMIN_HOST');
  assert.ok(item, 'PLATFORM_ADMIN_HOST 从配置清单里消失了');
  assert.equal(item.required, true,
    'PLATFORM_ADMIN_HOST 被改回可选了 —— 不设它就没有域隔离,平台与租户后台同域名共用会话');

  const env = readFileSync(join(ROOT, '.env.example'), 'utf8');
  assert.match(env, /^PLATFORM_ADMIN_HOST=/m, '.env.example 里没有它');

  // 部署指南的平台自检清单要能看见它 —— 否则那一页会对一个没有域隔离的部署显示全绿。
  const guide = readFileSync(join(ROOT, 'src/app/api/admin/deployment-guide/route.ts'), 'utf8');
  assert.match(guide, /has\('PLATFORM_ADMIN_HOST'\)/,
    '部署自检的平台清单没有读它 —— 那一页会对「没有域隔离」的部署显示全绿');
});
