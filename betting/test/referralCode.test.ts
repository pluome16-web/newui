import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  REFERRAL_CODE_LEN, REFERRAL_CODE_ALPHABET, REFERRAL_CODE_DIGITS, REFERRAL_CODE_LETTERS,
  isValidReferralCode, normalizeReferralCodeInput, referralCodeFrom,
  referralCodeLocalState, referralCodeSubmittable, referralCodeHint, REFERRAL_CODE_INVALID_MSG,
} from '../src/lib/referralCodeSpec';
import { repoFiles } from './scanFiles';

// 推广码新格式 + 注册时可手填(2026-09-11,PO 当日两条新需求 + 返佣盘点 #5)。
//
// 口径喂真数据跑(纪律 ②ˣ);源码扫描只钉接线(②⁗),每个落点各钉各的(②⁷)。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/** 滤掉注释行 —— 注释里解释「为什么不许写 X」是允许的,别让它把负向断言变成恒红/恒绿。 */
const code = (s: string) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).join('\n');

/**
 * 确定性的随机源(线性同余),让「大量样本」这条可复现。
 * ⚠️ 必须取**高位**:模 2^32 的线性同余,低 5 位的周期只有 32 —— 写成 `s % 32` 的话
 * 5000 个样本里大量重复,红的是测试夹具而不是生成器(第一版就是这么红的)。
 */
function lcg(seed: number) {
  let s = seed >>> 0;
  return (n: number) => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return Math.floor((s / 2 ** 32) * n); };
}

// ── 口径 ───────────────────────────────────────────────────────────────────
test('字符集:32 个、互不重复、**不含 0 / O / 1 / I**;码长 10', () => {
  assert.equal(REFERRAL_CODE_LEN, 10);
  assert.equal(REFERRAL_CODE_ALPHABET.length, 32);
  assert.equal(new Set(REFERRAL_CODE_ALPHABET).size, 32, '字符集里有重复字符');
  for (const c of ['0', 'O', '1', 'I']) {
    assert.ok(!REFERRAL_CODE_ALPHABET.includes(c), `字符集里还有易混字符 ${c} —— 口头报码 / 手输会看错`);
  }
  assert.match(REFERRAL_CODE_ALPHABET, /^[0-9A-Z]+$/, '只许数字与大写字母');
});

test('生成:5000 个样本全部合法(10 位 · 只用可用字符 · 同时含数字与字母)', () => {
  const r = lcg(20260911);
  const seen = new Set<string>();
  for (let i = 0; i < 5000; i++) {
    const c = referralCodeFrom(r);
    assert.ok(isValidReferralCode(c), `生成了不合法的码:${c}`);
    seen.add(c);
  }
  assert.ok(seen.size > 4990, `5000 个样本只有 ${seen.size} 个不同 —— 随机性出了问题`);
});

test('**随机源恒给同一类字符时,仍然是「数字和字母的组合」**', () => {
  // 恒给 0 → 每一位都是字符集第一个(数字 2)→ 必须补进一个字母
  const allDigit = referralCodeFrom(() => 0);
  assert.ok(isValidReferralCode(allDigit), `全数字没被补成组合:${allDigit}`);
  // 恒给 n−1 → 每一位都是字符集最后一个(字母 Z)→ 必须补进一个数字
  const allLetter = referralCodeFrom((n) => n - 1);
  assert.ok(isValidReferralCode(allLetter), `全字母没被补成组合:${allLetter}`);
  assert.ok([...allDigit].some((c) => REFERRAL_CODE_LETTERS.includes(c)));
  assert.ok([...allLetter].some((c) => REFERRAL_CODE_DIGITS.includes(c)));
});

test('随机源违反契约(越界 / 负数)也不会拼出短码', () => {
  for (const bad of [(n: number) => n, (n: number) => n + 7, () => -3]) {
    const c = referralCodeFrom(bad);
    assert.equal(c.length, REFERRAL_CODE_LEN, `越界时拼出了 ${c.length} 位的码`);
    assert.ok(isValidReferralCode(c), c);
  }
});

test('校验:旧格式、小写、易混字符、长度不对、纯字母、纯数字 —— 一律不合法', () => {
  assert.ok(isValidReferralCode('A2B3C4D5E6'));
  for (const bad of [
    'cmscxlij00000o7a2k1txc1ea', // 旧格式(数据库默认的 cuid)
    'a2b3c4d5e6',                // 小写(规范化之前)
    'A2B3C4D5E0', 'A2B3C4D5EO', 'A2B3C4D5E1', 'A2B3C4D5EI', // 易混字符
    'A2B3C4D5E', 'A2B3C4D5E6F',  // 9 位 / 11 位
    'ABCDEFGHJK',                // 纯字母
    '2345678923',                // 纯数字
    '', null, undefined,
  ]) {
    assert.equal(isValidReferralCode(bad as string), false, `${JSON.stringify(bad)} 不该被当成合法推广码`);
  }
});

test('输入规范化:小写转大写、去空白与连字符(玩家手输小写、从聊天里复制带空格都要认得)', () => {
  assert.equal(normalizeReferralCodeInput(' a2b3-c4d5 e6 '), 'A2B3C4D5E6');
  assert.equal(normalizeReferralCodeInput(null), '');
  assert.ok(isValidReferralCode(normalizeReferralCodeInput('a2b3c4d5e6')));
});

test('注册框的输入档位:还没敲满不报错但不许提交 · 链接带来的旧码直接判格式不对', () => {
  assert.equal(referralCodeLocalState('', false), 'empty');
  assert.equal(referralCodeLocalState('A2B3', false), 'typing');
  assert.equal(referralCodeLocalState('A2B3', true), 'malformed', '链接带进来的码不存在「还在输入」');
  assert.equal(referralCodeLocalState('CMSCXLIJ00000O7A2K1TXC1EA', true), 'malformed', '旧格式链接要当场说清');
  assert.equal(referralCodeLocalState('ABCDEFGHJK', false), 'malformed', '敲满 10 位但格式不对');
  assert.equal(referralCodeLocalState('A2B3C4D5E6', false), 'needsCheck');

  for (const s of ['empty', 'valid', 'unknown'] as const) assert.equal(referralCodeSubmittable(s), true, s);
  for (const s of ['typing', 'malformed', 'checking', 'invalid'] as const) {
    assert.equal(referralCodeSubmittable(s), false, `${s} 这一档允许注册 —— 服务端会拒,或者玩家绑不上上级`);
  }
  // PO 定「拦住,提示改正」:查不到人那一档的提示必须就是注册接口拒绝时说的那句
  assert.deepEqual(referralCodeHint('invalid'), { text: REFERRAL_CODE_INVALID_MSG, tone: 'bad' });
  assert.equal(referralCodeHint('valid').tone, 'good');
  assert.equal(referralCodeHint('malformed').tone, 'bad');
});

// ── 接线 ───────────────────────────────────────────────────────────────────
test('注册接口:玩家自己填的码先规范化;查不到人要拦下(回落来的不拦)', () => {
  const src = code(read('src/app/api/auth/register/route.ts'));
  assert.match(src, /const ref = normalizeReferralCodeInput\(parsed\.data\.ref\) \|\| undefined/,
    '注册接口没把玩家输入规范化 —— 手输小写的码会被判成查不到人');
  assert.match(src, /findReferrerByCode\(tenant\.id, refCode\)/, '注册接口没走共用的查人函数');
  assert.match(src, /else if \(ref\) return jsonError\(REFERRAL_CODE_INVALID_MSG, 400\)/,
    '玩家填的码查不到人时没拦下 —— 又回到「注册成功但没绑上上级」');
  // zod 与表单同批交付:少声明这一个键,表单提交的码会被静默剥掉(本项目栽过三次的形态)
  assert.match(src, /ref: z\.string\(\)\.max\(64\)\.optional\(\)/, '注册接口的 zod 不收邀请码了');
});

test('注册接口:新玩家拿到新格式推广码,撞码换一个重试', () => {
  const src = code(read('src/app/api/auth/register/route.ts'));
  assert.match(src, /referralCode: newReferralCode\(\)/, '注册没给推广码 —— 会落成数据库默认的旧格式');
  assert.match(src, /includes\('referralCode'\)/, '撞码时没换一个重试 —— 会直接回「注册繁忙」或抛 500');
});

test('实时校验接口:与注册接口共用同一个查人函数 · 租户按域名 · 只回答有没有 · 限流', () => {
  const src = code(read('src/app/api/auth/referral-code/route.ts'));
  assert.match(src, /findReferrerByCode\(tenant\.id, code\)/, '校验接口自己又写了一份查人逻辑');
  assert.match(src, /requireTenant\(\)/, '租户必须按访问域名解析');
  assert.doesNotMatch(src, /searchParams\.get\('tenant/, '不许接受传参指定租户');
  assert.doesNotMatch(src, /username|displayName|referrer\.id/, '校验接口把推广人是谁回出去了 —— 那是按码查人的枚举器');
  assert.match(src, /ipRateLimit\(/, '未登录可调的接口没有限流');
});

test('注册框:有手填入口 · 「有效」只来自服务端 · 不能提交的档位挡住注册', () => {
  const src = code(read('src/components/AuthForm.tsx'));
  assert.match(src, /label="邀请码\(选填\)"/, '注册框没有手填邀请码的地方');
  assert.match(src, /fetch\(`\/api\/auth\/referral-code\?code=/, '注册框没去服务端核码');
  assert.match(src, /referralCodeSubmittable\(refState\)/, '码不对也能点注册');
  assert.match(src, /referralCodeHint\(refState\)/, '提示没走共用口径');
  assert.match(src, /body\.ref = refCode/, '填的码没提交上去');
  assert.doesNotMatch(src, /已应用/, '又回到「地址里带着码就说已应用」');
  // 注册框是客户端组件:只许引纯口径。引生成器(node:crypto)会让真构建直接失败。
  assert.doesNotMatch(src, /referralCodeGen|lib\/referralCode['"]/, '客户端组件引了服务端的推广码模块');
});

test('**每个创建玩家的地方都给新格式推广码**(数据库默认值仍是旧格式,漏给一处就混进旧码)', () => {
  const files = repoFiles(/^src\/.+\.(ts|tsx)$/);
  const sites = files.filter((f) => /\.user\.(create|upsert)\(/.test(code(read(f))));
  assert.ok(sites.includes('src/app/api/auth/register/route.ts'), '前置断言:扫描面里没找到注册接口 —— 守卫在空转');
  for (const f of sites) {
    assert.match(code(read(f)), /referralCode: newReferralCode\(\)/, `${f} 建了玩家却没给推广码`);
  }
  const seed = code(read('prisma/seed.ts'));
  assert.match(seed, /create: \{[\s\S]{0,400}?referralCode: newReferralCode\(\)/, '种子建的演示玩家没给新格式推广码');
});

test('推广页接口:旧格式的码就地换新(与回填脚本同一个函数)', () => {
  const src = code(read('src/app/api/account/referrals/route.ts'));
  assert.match(src, /isValidReferralCode\(user\.referralCode\) \? user\.referralCode : await ensureReferralCode\(user\.id\)/,
    '推广页把旧格式的码原样发给玩家 —— 他分享出去的链接注册框会判格式不对');
});

test('回填脚本:默认只试跑、--write 才换、共用换码函数、跑完回头复核', () => {
  const src = code(read('scripts/referralcode-backfill.ts'));
  assert.match(src, /const WRITE = argv\.includes\('--write'\)/);
  assert.match(src, /if \(!WRITE\) \{[\s\S]{0,200}?continue;/, '试跑模式也在换码');
  assert.match(src, /await ensureReferralCode\(u\.id\)/, '回填没走共用的换码函数');
  assert.match(src, /stillOld > 0\) throw/, '跑完没复核 —— 「跑完了」不等于「换齐了」');
  const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> };
  assert.equal(pkg.scripts['referralcode:backfill'], 'tsx scripts/referralcode-backfill.ts', 'npm 命令没登记');
});
