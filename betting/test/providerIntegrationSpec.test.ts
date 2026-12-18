import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PROVIDER_FIELDS, OUTBOUND_CLASS, PROVIDER_DISABLE_REASONS,
  missingRequired, integrationState, canOpenNewRounds, parseForceOff, maskSecret, redactConfig,
  isRegisteredProvider, isProviderDisableReason, playerFacingWhenDisabled, validateToggle, runsWhenDisabled,
} from '../src/lib/providerIntegrationSpec';
import { PROVIDER_CAPS } from '../src/lib/providerCapabilities';
import { DISABLE_REASONS, MASKED_DISABLE_REASON } from '../src/lib/gameStateSpec';

// 游戏供应商接入面 · 纯层(task-01,2026-09-04)。PRD `2026-09-03-provider-integration-console.md`。
// 本组全部**喂真实数据形状跑**,不 grep 源码判口径(②ˣ);源码只用来做「登记齐不齐」的结构守卫。

const SPEC_PATH = 'src/lib/providerIntegrationSpec.ts';

/** `providerGames.ts` 里每个 `*_PROVIDER` 常量 —— 与 `test/providerCapabilities.test.ts:43` 同一形状。 */
function providerConsts(): string[] {
  const src = readFileSync('src/lib/providerGames.ts', 'utf8');
  const consts = [...src.matchAll(/export const \w*_PROVIDER = '([^']+)'/g)].map((m) => m[1]);
  assert.ok(consts.length >= 2, `前置断言:只扫到 ${consts.length} 个供应商常量,扫描面塌了`);
  return consts;
}

/** 调度器里全部 job key(含嵌套告警 key,后面用前缀过滤)。 */
function schedulerJobKeys(): string[] {
  const src = readFileSync('src/lib/scheduler.ts', 'utf8');
  const keys = [...src.matchAll(/^\s+key: '([^']+)'/gm)].map((m) => m[1]);
  assert.ok(keys.length >= 30, `前置断言:只扫到 ${keys.length} 条任务,扫描面塌了`);
  return keys;
}

/** 每家各一份**配齐**的样例,后面逐项挖掉用。 */
const FULL: Record<string, Record<string, string>> = {
  cryptogame: { apiBase: 'https://cg.example', operatorId: 'op1', secretKey: 'enc:def', currency: 'USD' },
  elitehubz: { apiUrl: 'https://eh.example', siteCode: 'S1', apiKey: 'enc:ghi', currency: 'MYR', gameHost: 'https://g.example' },
};

// ── 模块形态 ──────────────────────────────────────────────────────────────────
test('**纯模块:无 server-only、无 IO import**(带 server-only 的文件在 tsx --test 下 import 即中止 → 零执行)', () => {
  const src = readFileSync(SPEC_PATH, 'utf8');
  // 先挖掉块注释再挖行注释 —— 只按行首过滤的话,单行 `/** … */` 里提到的 `process.env` 会被当成代码命中
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  assert.doesNotMatch(code, /server-only/, '出现了 server-only');
  assert.doesNotMatch(code, /from '\.\/prisma'|@prisma\/client|node:|process\.env|fetch\(/, '出现了 IO / 环境读取');
  const imports = [...code.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
  // **白名单是穷举的,不是前缀匹配** —— 加一个 import 就必须来这里加一行,
  // 而加的那一刻要回答「它是不是也纯」。松成「只要不含 server-only 就放行」的话,
  // 这份模块被客户端组件引着,哪天顺手引进一个带 prisma 的文件,后台卡片当场白屏。
  // 2026-09-06(T05)加了三条:都是同族的无 IO 判定层,只为把**默认值取过来插值**,
  // 让界面上那句「留空 = 平台默认 N」不必手抄一份数字。
  const ALLOWED = ['./gameStateSpec', './unanchoredCreditSpec', './fundsHoldSpec', './providerLimitsSpec'];
  assert.deepEqual(imports, ALLOWED, `只允许引这几个纯层,实际:${imports.join(', ')}`);
});

// ── 两张登记表与在库供应商 ────────────────────────────────────────────────────
test('**PROVIDER_FIELDS 的键集 == PROVIDER_CAPS 的键集**(两表不许漂)', () => {
  assert.deepEqual(Object.keys(PROVIDER_FIELDS).sort(), Object.keys(PROVIDER_CAPS).sort());
});

test('**providerGames 里每个 *_PROVIDER 常量都在 PROVIDER_FIELDS 里**(动态枚举 · 逐个断言 · 不用 some)', () => {
  for (const p of providerConsts()) {
    assert.ok(isRegisteredProvider(p),
      `供应商 ${p} 没有登记在 PROVIDER_FIELDS(providerIntegrationSpec.ts)—— 接新厂商先登记字段清单,否则它永远是「未配置」`);
    assert.ok(PROVIDER_FIELDS[p].length >= 2, `供应商 ${p} 的字段清单少于 2 项,像是占位`);
    assert.ok(PROVIDER_FIELDS[p].some((f) => f.secret), `供应商 ${p} 没有任何密钥项 —— 三方钱包都是签名的,不可能没有`);
    assert.ok(PROVIDER_FIELDS[p].some((f) => f.required), `供应商 ${p} 没有任何必填项 —— 空配置会被判成已配置`);
  }
});

test('**providerGames 里每个 *_PROVIDER 常量都在 OUTBOUND_CLASS 里有一段**(空对象也算,缺一段是「忘了想」)', () => {
  for (const p of providerConsts()) {
    assert.ok(Object.prototype.hasOwnProperty.call(OUTBOUND_CLASS, p),
      `供应商 ${p} 没有登记在 OUTBOUND_CLASS(providerIntegrationSpec.ts)—— 它的定时任务在关闭时该停该跑没人定;没有任务也要写一个空对象`);
  }
});

test('**每家的字段键不重复、legacyEnv 前缀属于该家**', () => {
  for (const [p, fields] of Object.entries(PROVIDER_FIELDS)) {
    const keys = fields.map((f) => f.key);
    assert.equal(new Set(keys).size, keys.length, `${p} 字段键重复:${keys.join(',')}`);
    for (const f of fields) {
      // `null` = 这一项不是从 env 迁来的(接入面之后新加的配置项,如同步周期)。
      // **不许拿一个像 env 键的名字占位** —— 那个名字会被自愈导入当真键去读,也会被部署清单守卫要求登记。
      if (f.legacyEnv === null) continue;
      assert.match(f.legacyEnv, /^[A-Z][A-Z0-9_]+$/, `${p}.${f.key} 的 legacyEnv 不像 env 键:${f.legacyEnv}`);
      assert.ok(f.legacyEnv.startsWith(`${p.toUpperCase()}_`),
        `${p}.${f.key} 的 legacyEnv (${f.legacyEnv}) 前缀不属于这家`);
    }
  }
});

// ── 必填判定:每家各自的必填集合 + 逐项缺失 ──────────────────────────────────
test('**每家各自的必填项集合**(照抄迁移前的 cgConfigured / ehConfigured)', () => {
  const req = (p: string) => PROVIDER_FIELDS[p].filter((f) => f.required).map((f) => f.key).sort();
  assert.deepEqual(req('cryptogame'), ['apiBase', 'operatorId', 'secretKey'].sort());
  assert.deepEqual(req('elitehubz'), ['apiKey', 'apiUrl', 'currency', 'siteCode'].sort(),
    'EliteHubz 币种是必填(ehConfigured 含它:错配一档金额差两个数量级);gameHost 留空=不拼前缀,选填');
});

test('**配齐 → 缺失为空;逐个挖掉每个必填项 → 恰好报那一项**(每家每项各一条断言)', () => {
  for (const [p, full] of Object.entries(FULL)) {
    assert.deepEqual(missingRequired(p, full), [], `${p} 配齐了还报缺`);
    for (const f of PROVIDER_FIELDS[p]) {
      const { [f.key]: _drop, ...without } = full;
      const missing = missingRequired(p, without);
      if (f.required) assert.deepEqual(missing, [f.key], `${p} 挖掉 ${f.key} 应恰好报它`);
      else assert.deepEqual(missing, [], `${p} 挖掉选填项 ${f.key} 不该报缺`);
    }
  }
});

test('**空串 / 纯空白 / 非字符串 都算缺**(表单留空提交的形态就是空串)', () => {
  assert.deepEqual(missingRequired('cryptogame', { ...FULL.cryptogame, secretKey: '' }), ['secretKey']);
  assert.deepEqual(missingRequired('cryptogame', { ...FULL.cryptogame, secretKey: '   ' }), ['secretKey']);
  assert.deepEqual(missingRequired('cryptogame', { ...FULL.cryptogame, operatorId: 123 }), ['operatorId']);
  assert.deepEqual(missingRequired('cryptogame', null).sort(), ['apiBase', 'operatorId', 'secretKey']);
});

test('**未登记的供应商:missingRequired 抛错,不返回「没缺」**', () => {
  assert.throws(() => missingRequired('fourth', {}), /未在 PROVIDER_FIELDS 登记/);
});

// ── 四态判定 ──────────────────────────────────────────────────────────────────
test('四态 · **enabled**:配齐 + 开关开 + 总闸没命中', () => {
  const s = integrationState({ provider: 'elitehubz', enabled: true, config: FULL.elitehubz, forceOffRaw: '' });
  assert.equal(s, 'enabled');
  assert.equal(canOpenNewRounds(s), true);
});

test('四态 · **disabled**:配齐 + 开关关', () => {
  const s = integrationState({ provider: 'elitehubz', enabled: false, config: FULL.elitehubz, forceOffRaw: undefined });
  assert.equal(s, 'disabled');
  assert.equal(canOpenNewRounds(s), false);
});

test('四态 · **unconfigured**:缺任一必填项,**开关开着也算**(fail-closed);每家每个必填项各一条', () => {
  for (const [p, full] of Object.entries(FULL)) {
    for (const f of PROVIDER_FIELDS[p].filter((x) => x.required)) {
      const { [f.key]: _drop, ...without } = full;
      const s = integrationState({ provider: p, enabled: true, config: without, forceOffRaw: '' });
      assert.equal(s, 'unconfigured', `${p} 缺 ${f.key} 且开关开着,必须判 unconfigured 而不是 enabled`);
      assert.equal(canOpenNewRounds(s), false);
    }
  }
  assert.equal(integrationState({ provider: 'cryptogame', enabled: false, config: {}, forceOffRaw: '' }), 'unconfigured',
    '缺项 + 关着 → 先说「未配置」:它告诉运营下一步干什么;说「已关闭」运营会去点开关,点了才发现开不了');
  assert.equal(integrationState({ provider: 'cryptogame', enabled: true, config: null, forceOffRaw: '' }), 'unconfigured', '行不存在(config=null)');
});

test('四态 · **unconfigured**:未登记的供应商走 fail-closed,不抛、不放行', () => {
  assert.equal(integrationState({ provider: 'fourth', enabled: true, config: { anything: 'x' }, forceOffRaw: '' }), 'unconfigured');
});

test('四态 · **forced-off**:总闸命中,**优先级最高**(配齐 + 开着也是关)', () => {
  const s = integrationState({ provider: 'elitehubz', enabled: true, config: FULL.elitehubz, forceOffRaw: 'cryptogame,elitehubz' });
  assert.equal(s, 'forced-off');
  assert.equal(canOpenNewRounds(s), false);
  // 总闸压过 unconfigured:界面要显示「最根本的那个原因」
  assert.equal(integrationState({ provider: 'elitehubz', enabled: false, config: {}, forceOffRaw: 'elitehubz' }), 'forced-off');
  // 没被点名的那家不受影响
  assert.equal(integrationState({ provider: 'cryptogame', enabled: true, config: FULL.cryptogame, forceOffRaw: 'fourth,elitehubz' }), 'enabled');
});

test('**总闸解析:大小写不敏感、忽略空白与空项;空 / 未设 = 一家都不关**', () => {
  assert.deepEqual([...parseForceOff(' EliteHubz , ,cryptogame ')].sort(), ['cryptogame', 'elitehubz']);
  assert.equal(parseForceOff(undefined).size, 0);
  assert.equal(parseForceOff('').size, 0);
  assert.equal(integrationState({ provider: 'elitehubz', enabled: true, config: FULL.elitehubz, forceOffRaw: ' ELITEHUBZ ' }), 'forced-off');
});

// ── 关闭原因:复用四档 ─────────────────────────────────────────────────────────
test('**disabledReason 的取值来源就是 gameStateSpec.DISABLE_REASONS 这一个对象**(同一引用,不是抄了一份)', () => {
  assert.equal(PROVIDER_DISABLE_REASONS, DISABLE_REASONS);
  for (const r of DISABLE_REASONS) assert.ok(isProviderDisableReason(r.key), r.key);
  assert.equal(isProviderDisableReason('gone'), false);
  assert.equal(isProviderDisableReason(undefined), false);
});

test('**四档 → 玩家端遮罩还是消失,逐档断言**(R6:上游维护=遮罩,其余整卡消失)', () => {
  assert.equal(playerFacingWhenDisabled('maintenance'), 'mask');
  assert.equal(playerFacingWhenDisabled('compliance'), 'hide');
  assert.equal(playerFacingWhenDisabled('commercial'), 'hide');
  assert.equal(playerFacingWhenDisabled('other'), 'hide');
  assert.equal(playerFacingWhenDisabled(MASKED_DISABLE_REASON), 'mask', '遮罩那一档必须与单款停用用同一个常量');
});

test('**开关写入校验:关闭必填原因(四档之一);开启不许带原因**', () => {
  assert.equal(validateToggle({ enabled: false, disabledReason: 'maintenance' }), null);
  assert.match(validateToggle({ enabled: false, disabledReason: undefined }) ?? '', /必须选一个原因/);
  assert.match(validateToggle({ enabled: false, disabledReason: 'whatever' }) ?? '', /必须选一个原因/);
  assert.equal(validateToggle({ enabled: true, disabledReason: null }), null);
  assert.equal(validateToggle({ enabled: true, disabledReason: '' }), null);
  assert.match(validateToggle({ enabled: true, disabledReason: 'maintenance' }) ?? '', /不能带关闭原因/);
});

// ── 掩码与脱敏视图 ────────────────────────────────────────────────────────────
test('**掩码不泄露长度以外的信息**:任意长度 → 同一串定长圆点;空 → 空串', () => {
  const a = maskSecret('x');
  const b = maskSecret('a-very-long-secret-key-with-64-chars-0123456789abcdef0123456789abcdef');
  assert.equal(a, b, '不同长度的密钥掩码必须一模一样');
  assert.doesNotMatch(a, /[A-Za-z0-9]/, '掩码里不许出现任何字母数字');
  assert.equal(maskSecret(''), '');
  assert.equal(maskSecret('   '), '');
  assert.equal(maskSecret(null), '');
  assert.equal(maskSecret(undefined), '');
});

test('**脱敏视图:非密钥原样、密钥只剩掩码 + configured;JSON 里 grep 不到密钥值**', () => {
  const view = redactConfig('elitehubz', FULL.elitehubz);
  assert.deepEqual(view.map((v) => v.key), PROVIDER_FIELDS.elitehubz.map((f) => f.key), '顺序与字段清单一致');
  const apiKey = view.find((v) => v.key === 'apiKey')!;
  assert.equal(apiKey.secret, true);
  assert.equal(apiKey.configured, true);
  assert.equal(apiKey.value, maskSecret('anything'));
  assert.equal(view.find((v) => v.key === 'siteCode')!.value, 'S1');
  assert.doesNotMatch(JSON.stringify(view), /enc:ghi/, '密钥值(哪怕是密文)进了视图');
  // 未配置的密钥
  const none = redactConfig('elitehubz', { ...FULL.elitehubz, apiKey: '' }).find((v) => v.key === 'apiKey')!;
  assert.equal(none.configured, false);
  assert.equal(none.value, '');
});

// ── 出站分类表:逐条断言 + 与调度器对齐 ───────────────────────────────────────
const EXPECTED_SIDE: Record<string, 'play' | 'settle'> = {
  // 结清侧(继续):结的是已经发生的历史
  'cryptogame-order-pull': 'settle',        // 拉昨天的注单明细(客服争议证据)
  'cryptogame-orphan-sweep': 'settle',      // 已扣款的注查终态、refundable 才退 —— 停它玩家的钱挂着没人退
  'cryptogame-daily-statement': 'settle',   // 日对账单,财务口径,断了要人工补
  'elitehubz-betdata-pull': 'settle',       // 拉对方昨天的注单当第二份账(T12)—— 关掉那几天的账正是要对平的那几天
  // 玩法侧(停):为开新局服务
  'cryptogame-status-probe': 'play',        // 拨对方在不在线,关了的供应商在不在线与我方无关
  'cryptogame-game-sync': 'play',           // game/list 写 upstreamEnabled,目录是给开新局用的
  'elitehubz-catalog-sync': 'play',         // 拉 2000+ 款目录写 ProviderGame
  'elitehubz-status-probe': 'play',         // 拨对方在不在线(task-08),与 cryptogame 拨测同类
};

test('**出站分类表逐条断言:8 条任务每条归哪一侧**', () => {
  const flat: Record<string, { side: string }> = Object.assign({}, ...Object.values(OUTBOUND_CLASS));
  for (const [job, side] of Object.entries(EXPECTED_SIDE)) {
    assert.ok(flat[job], `${job} 不在 OUTBOUND_CLASS 里`);
    assert.equal(flat[job].side, side, `${job} 应归 ${side}`);
  }
  assert.equal(Object.keys(flat).length, Object.keys(EXPECTED_SIDE).length, '表里多出了未在本测试逐条确认的任务 —— 新增任务要来这里加一行');
});

test('**结清侧关闭时继续跑、玩法侧停;未登记的任务默认继续(归错代价不对称)**', () => {
  assert.equal(runsWhenDisabled('cryptogame', 'cryptogame-daily-statement'), true);
  assert.equal(runsWhenDisabled('cryptogame', 'cryptogame-orphan-sweep'), true);
  assert.equal(runsWhenDisabled('cryptogame', 'cryptogame-order-pull'), true);
  assert.equal(runsWhenDisabled('cryptogame', 'cryptogame-game-sync'), false);
  assert.equal(runsWhenDisabled('cryptogame', 'cryptogame-status-probe'), false);
  assert.equal(runsWhenDisabled('elitehubz', 'elitehubz-catalog-sync'), false);
  assert.equal(runsWhenDisabled('elitehubz', 'elitehubz-status-probe'), false);
  assert.equal(runsWhenDisabled('cryptogame', 'cryptogame-something-new'), true, '漏登记宁可多跑,不许静默断掉结清');
  assert.equal(runsWhenDisabled('fourth', 'fourth-anything'), true);
});

test('**每条登记的任务都真实存在于 scheduler.ts;每个 `<provider>-*` 任务都登记了**(两个方向,按供应商逐个)', () => {
  const keys = schedulerJobKeys();
  for (const p of providerConsts()) {
    const mine = keys.filter((k) => k.startsWith(`${p}-`));
    const table = OUTBOUND_CLASS[p] ?? {};
    for (const job of mine) {
      assert.ok(table[job], `调度器里的 ${job} 没在 OUTBOUND_CLASS.${p} 登记 —— 关闭时该停该跑没人定(拿不准归 settle)`);
    }
    for (const job of Object.keys(table)) {
      assert.ok(keys.includes(job), `OUTBOUND_CLASS.${p} 里的 ${job} 在 scheduler.ts 里不存在 —— 任务改名了,表要跟`);
      assert.ok(job.startsWith(`${p}-`), `OUTBOUND_CLASS.${p} 里的 ${job} 不以 ${p}- 开头,登错了家`);
      assert.ok((table[job].why ?? '').length >= 20, `${job} 的 why 太短,写清为什么归这一侧`);
    }
  }
  const registered = new Set(Object.keys(OUTBOUND_CLASS));
  for (const p of registered) assert.ok(isRegisteredProvider(p), `OUTBOUND_CLASS 里的 ${p} 不在 PROVIDER_FIELDS 里`);
});
