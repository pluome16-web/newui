import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';

const ROOT = join(__dirname, '..');
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8');

/**
 * ── `Tenant.config` 的写入必须收在一个入口(2026-09-01 盘点 #2)─────────────
 *
 * config 是一个整包 jsonb,品牌、提现规则、风控、VIP、签到、返佣、AI 供应商、邮件、
 * **资金托管**全塞在里面。写它的动作一律是「读整包 → 改一格 → 写回整包」——
 * 两个人同时保存不同页面时,后写回的会拿他读到的**旧整包**覆盖掉对方的改动。
 * 两边页面都显示保存成功,没有报错,值悄悄回滚。
 *
 * 2026-07-23(#224)为此建了 `updateTenantConfig`(事务内 `FOR UPDATE` 后读再写),
 * 但到 2026-09-01 盘点时**只有 1 个写入点在用它,另外 7 个还是老写法** ——
 * 其中包括出款密钥 / xpub / 国库地址。知识写在注释里,而注释挡不住第 8 个写者。
 *
 * 所以钉两条,**缺任一条都只修了一半**:
 *   ① 形状:全仓不许再出现事务外的「读 config → 改 → 写回 config」;
 *   ② 层次:子对象的读也必须在锁内 —— 只把写搬进去的话,同一顶层键内部照样互相覆盖。
 */

// ── 显式豁免清单(**不用注释豁免** —— 随手可加的白名单等于没有守卫)─────────
const EXEMPT: { file: string; why: string }[] = [
  { file: 'src/lib/tenant.ts', why: '它就是那个安全入口本身(updateTenantConfig)' },
  { file: 'scripts/e2e-profile-summary.ts', why: '测试夹具:跑前存一份 config、跑完整包还原,单进程串行,不存在并发写者' },
  { file: 'scripts/e2e-llm.ts', why: '测试夹具:跑前存一份 config、跑完整包还原,单进程串行,不存在并发写者' },
  { file: 'scripts/e2e-lottery.ts', why: '测试夹具:直接写一份完整 config 字面量,不是读改写' },
  { file: 'scripts/fixtures-support-dataapi.ts', why: '测试夹具:一次性写入演示用的客服配置,不与运营的保存动作并存' },
];

test('①形状:全仓不许再出现事务外的 config 读改写', () => {
  const files = repoFiles(/^(src|scripts)\/.*\.tsx?$/);
  assert.ok(files.length > 300, `只扫到 ${files.length} 个文件 —— 扫描面塌了`);
  // 前置断言:本批新改过的文件真的在扫描面里(纪律 ②ᶻ′ —— 未 add 的新文件曾让守卫全瞎)
  for (const f of ['src/lib/custody.ts', 'src/lib/llm/config.ts', 'src/lib/mailer.ts']) {
    assert.ok(files.includes(f), `${f} 不在扫描面里 —— 这条守卫对本批改动是瞎的`);
  }

  const exempt = new Set(EXEMPT.map((e) => e.file));
  const bad: string[] = [];
  for (const f of files) {
    if (exempt.has(f)) continue;
    const lines = read(f).split('\n');
    for (const [i, line] of lines.entries()) {
      if (line.trimStart().startsWith('//') || line.trimStart().startsWith('*')) continue;
      if (!/(prisma|tx)\.tenant\.update/.test(line)) continue;
      // 只看写 config 的(写 name / status / defaultCurrency 这类标量列不参与整包丢更新)
      const win = lines.slice(i, i + 6).join('\n');
      if (!/config:/.test(win)) continue;
      const before = lines.slice(Math.max(0, i - 14), i).join('\n');
      const isRmw = /findUnique|findFirst|findMany/.test(before) && /config/.test(before);
      if (isRmw) bad.push(`${f}:${i + 1}`);
    }
  }
  assert.deepEqual(bad, [],
    '这些地方在事务外读改写 Tenant.config —— 与别的写者并发时会整包互相覆盖(静默,页面显示保存成功)。'
    + '改走 updateTenantConfig;真要豁免就进本文件的 EXEMPT 并写清理由');
});

test('①b 豁免清单必须指向真实文件,且各带理由(白名单不许腐化)', () => {
  for (const e of EXEMPT) {
    assert.ok(e.why.trim().length >= 8, `${e.file} 的豁免理由太短 —— 写不出理由就不该豁免`);
    assert.doesNotThrow(() => read(e.file), `豁免清单指向不存在的文件 ${e.file} —— 改名后白名单会静默扩大`);
  }
});

/**
 * ── ②层次:子对象的读也必须在锁内 ──────────────────────────────────────────
 *
 * 这一条是本批**二审 R1** 查出来的:初稿的修法只把**写**搬进锁内,而调用形状是
 *   锁外 findUnique → readCustody(tenant) → 改自己那一格 → 把整个对象传进去写
 * 于是外层不再互相覆盖,**同一个顶层键内部照样覆盖** —— 同时改「出款密钥」和「xpub」,
 * 后写的把前一个打回旧值。与 `llm/config.ts` 曾经那句「必须重读当前 config」的错误
 * 互为镜像(那是"重读了但没上锁",这是"上锁了但读在锁外")。
 */
test('②层次:custody / llm / mail 的子对象在锁内读(不是锁外快照)', () => {
  const custody = read('src/lib/custody.ts');
  assert.match(custody, /async function patchCustody\(tenantId: string, mutate: \(c: CustodyConfig\) => void\)/,
    'custody 没有 patch 形式的写入口 —— 传"构造好的对象"就意味着它是锁外拼的');
  assert.match(custody, /const c = \(\(cfg\.custody as CustodyConfig \| undefined\) \?\? \{\}\)/,
    'patchCustody 没有从锁内的 cfg 读 custody —— 回调拿到的还是锁外快照');
  assert.doesNotMatch(custody, /\bwriteCustody\b/, 'writeCustody 又回来了(它是锁外整包写的那个)');

  const llm = read('src/lib/llm/config.ts');
  assert.match(llm, /async function patchLlm\(tenantId: string, mutate: \(c: LlmConfig\) => void\)/,
    'llm 没有 patch 形式的写入口');
  assert.match(llm, /const c = \(\(cfg\.llm as LlmConfig \| undefined\) \?\? \{\}\)/,
    'patchLlm 没有从锁内的 cfg 读 llm');
  assert.doesNotMatch(llm, /\bwriteLlm\b/, 'writeLlm 又回来了');

  const mailer = read('src/lib/mailer.ts');
  assert.match(mailer, /updateTenantConfig\(tenantId, \(cfg\) => \{/, 'setMailConfig 没走安全入口');
  assert.match(mailer, /const prev = \(cfg\.mail as StoredMail \| undefined\)/,
    '`prev` 不是从锁内的 cfg 读的 —— 「留空 = 保持原值」整条规则建立在它上面,'
    + '拿锁外快照会把别人刚设的账号密码写回旧值');
});

test('②b 三个文件里不许再出现裸的 tenant.update(那是绕过入口的唯一方式)', () => {
  // 逐个文件各钉一条 —— 合并成 "都不许" 的话,删掉其中一处照样绿(纪律 ②⁷)
  for (const f of ['src/lib/custody.ts', 'src/lib/llm/config.ts', 'src/lib/mailer.ts']) {
    assert.doesNotMatch(read(f), /prisma\.tenant\.update/, `${f} 又在直接写 tenant 行`);
  }
});

test('③ 缓存失效只由入口承担,调用方不再各自 bump(同一件事写两遍必漂)', () => {
  assert.match(read('src/lib/tenant.ts'), /bumpTenantCache\(\)/, '入口自己不 bump 的话,收口反而让缓存失效丢了');
  for (const f of ['src/lib/custody.ts', 'src/lib/llm/config.ts', 'src/lib/mailer.ts']) {
    assert.doesNotMatch(read(f), /bumpTenantCache\(\)/, `${f} 还在自己 bump —— 与入口重复`);
  }
});
