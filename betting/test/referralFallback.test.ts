import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import {
  referralCodeFromTouch, REFERRAL_FALLBACK_DAYS, REFERRAL_CHANNEL, MAX_REF_LEN,
} from '../src/lib/acquisitionSpec';
import { EVENT_TYPES } from '../src/lib/eventTypes';

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const code = (s: string) => s.split('\n').filter((l) => {
  const t = l.trim();
  return !t.startsWith('//') && !t.startsWith('*') && !t.startsWith('/*');
}).join('\n');

// 代理归属回落(2026-08-05,30 天窗口 · 不回填存量)。
//
// 这一批动的是**分佣依据**:回落判错 = 把佣金记到另一个推广员头上,
// 而两边都是合法的人、金额也对得上账,事后除了逐条翻 touch 表没有任何办法发现。
// 所以判定是纯函数,边界逐条喂真值跑。

const DAY = 86_400_000;
const T0 = new Date('2026-08-05T12:00:00Z');
const touch = (over: Partial<{ utmSource: string | null; utmCampaign: string | null; createdAt: Date }> = {}) => ({
  utmSource: REFERRAL_CHANNEL, utmCampaign: 'AGENT7', createdAt: new Date(T0.getTime() - DAY), ...over,
});

test('窗口内的推广来源 → 取回推广码', () => {
  assert.equal(referralCodeFromTouch(touch(), T0), 'AGENT7');
});

test('**窗口边界:整 30 天仍算数,超一点就不算**', () => {
  const at30 = new Date(T0.getTime() - REFERRAL_FALLBACK_DAYS * DAY);
  assert.equal(referralCodeFromTouch(touch({ createdAt: at30 }), T0), 'AGENT7',
    '刚好第 30 天被判出局 —— 边界上少算一天,受影响的是每一个卡在窗口末尾的代理');
  assert.equal(referralCodeFromTouch(touch({ createdAt: new Date(at30.getTime() - 1000) }), T0), null,
    '超出 30 天还在回落 —— 半年前点过一次链接不该决定今天的分佣归属');
});

test('刚点完链接就注册也要认(不许为了防时钟偏差加一道下界闸)', () => {
  // touch 的时间戳来自我方数据库,不是玩家可控输入;差几毫秒的「未来」是正常现象。
  // 行为特征那批的 d90 窗口刚栽过同型的一次:毫秒级比较让整个窗口永远不可用。
  assert.equal(referralCodeFromTouch(touch({ createdAt: new Date(T0.getTime() + 5) }), T0), 'AGENT7');
});

test('**不是推广来源的 touch 一律不回落**(UTM 链接的活动位不是推广码)', () => {
  assert.equal(referralCodeFromTouch(touch({ utmSource: 'telegram' }), T0), null,
    '把 UTM 活动名当成推广码去查代理 —— 查得到才是灾难(某个代理的推广码恰好等于活动名)');
  assert.equal(referralCodeFromTouch(touch({ utmSource: null }), T0), null);
});

test('空推广码不算数(URL 拼接事故会产出 `?ref=`)', () => {
  assert.equal(referralCodeFromTouch(touch({ utmCampaign: null }), T0), null);
  assert.equal(referralCodeFromTouch(touch({ utmCampaign: '   ' }), T0), null,
    '全空白被当成推广码 —— 会去查一个叫「空」的代理');
});

test('没有 touch / 传 null 都返回 null,不抛(注册路径上不许因为分析组件挂掉)', () => {
  assert.equal(referralCodeFromTouch(null, T0), null);
  assert.equal(referralCodeFromTouch(undefined, T0), null);
});

test('推广码按上限截断,与采集侧同一个常量', () => {
  const long = 'X'.repeat(MAX_REF_LEN + 20);
  assert.equal(referralCodeFromTouch(touch({ utmCampaign: long }), T0), 'X'.repeat(MAX_REF_LEN));
});

// ── 接线(纯函数守卫不覆盖调用点,纪律 ②⁗)─────────────────────────────────

test('**显式推广码永远优先于回落**(玩家此刻用的链接比历史更近)', () => {
  const src = code(read('src/app/api/auth/register/route.ts'));
  // 2026-09-28:回落码先算成 `touchCode`(注册框预填的码提交上来时要拿它核「是不是来自回落」),
  // 守的事实没变 —— 带了显式码就不回落。
  assert.match(src, /const touchCode = referralCodeFromTouch\(acq\.touch,/, '回落码不是从同一条 touch 算出来的');
  assert.match(src, /const fallbackCode = ref \? null : touchCode/,
    '回落没有让位给显式推广码 —— 带着 A 的链接注册却被归给 B,是分佣纠纷的直接来源');
  assert.match(src, /const refCode = ref \?\? fallbackCode/, '归属取值不是「先显式后回落」');
  // 2026-09-11:查代理收进共用函数 `findReferrerByCode`(注册框的实时校验接口调同一个)。
  // 本条原来钉的是 `referralCode: refCode` 那句 where —— 那句搬进了共用函数,**守的事实没变**:
  // 查人时喂的必须是 `refCode`(显式优先、回落兜底之后的那个),不是原始 `ref`。
  assert.match(src, /findReferrerByCode\(tenant\.id, refCode\)/, '查代理时用的还是原始 ref —— 回落算出来的码没被用上,等于白做');
});

test('**归属与来源看的是同一条 touch**(查两次会各看到不同的一次访问)', () => {
  const src = code(read('src/app/api/auth/register/route.ts'));
  const lookups = src.match(/lastTouchFor\(/g) ?? [];
  assert.equal(lookups.length, 1,
    `注册路由里查了 ${lookups.length} 次最后来源 —— 两次之间又来一次访问的话,`
    + '分佣归属与渠道效果会记到不同的来源上,而两条记录各自看都是对的');
});

test('**回落有没有在跑,必须看得见**(否则这个机制是死是活没人知道)', () => {
  const spec = EVENT_TYPES['user.registered'];
  const ok = spec.payload.safeParse({ referred: true, referredVia: 'lastTouch' });
  assert.equal(ok.success, true, '注册事件不收「归属来自哪里」—— 回落成功与玩家自己带码在库里长得一模一样');
  assert.equal(spec.payload.safeParse({ referred: false, referredVia: 'guess' }).success, false,
    '归属来源没有被枚举锁住,拼错了不会红');
  // 老事件不带这个键,必须仍然合法(可选字段不 bump 版本的前提)
  assert.equal(spec.payload.safeParse({ referred: false }).success, true,
    '老形状的注册事件被判非法 —— 那就该 bump 版本,而不是让存量事件突然不合法');

  const src = code(read('src/app/api/auth/register/route.ts'));
  assert.match(src, /referredVia,/, '算出来的归属方式没传进埋点 —— 信号断在最后一步');
  assert.match(src, /referredById == null \? undefined :/,
    '推广码查不到人时也记了一次「回落」—— 那是过期/写错的码,不是一次成功的归属回落');
});

test('**不回填存量玩家**:归属只在注册那一刻写一次,没有第二个写入点', () => {
  // 用户 2026-08-05 定的口径:不回填。改已注册玩家的归属 = 改分佣依据,
  // 而佣金已经按旧归属算过、发过钱了 —— 回填会让账对不上,且没有任何一侧会报错。
  //
  // 判据钉在「谁写 referredById」上,扫**全部被跟踪的源码**(不靠我记得有哪些文件,
  // 纪律 ②ᶻ:范围由记忆决定时,漏的永远是同一批)。
  // 扫描面用共享取法:**含未跟踪的新文件** —— 按 git 跟踪状态取集合的话,
  // 新加的写入点永远逃过这道「不回填存量」的检查(2026-08-05 实测栽过)。
  const files = repoFiles(/^(src|scripts)\/.+\.(ts|tsx)$/);
  assert.ok(files.length > 100, `只扫到 ${files.length} 个源文件 —— 扫描面塌了,这时的「绿」没有意义`);

  // 判据是「**改**归属」,不是「提到归属」—— 读侧(select / where / 返佣链查询)到处都有,
  // 一律算进来的话守卫从第一天起就是红的,而红的守卫等于没有守卫。
  // 所以逐个 `user.update(...)` 块看它的 data 里有没有这个字段。
  const updates: string[] = [];
  let scanned = 0;
  for (const f of files) {
    const src = code(read(f));
    for (const m of src.matchAll(/\b(?:prisma|tx|db|client)\.user\.update(?:Many)?\(/g)) {
      scanned++;
      // 取到该调用之后的一段:update 的 data 都在这个范围里
      if (/referredById/.test(src.slice(m.index, m.index + 500))) updates.push(`${f} @${m.index}`);
    }
  }
  assert.ok(scanned >= 10, `只扫到 ${scanned} 处用户更新 —— 匹配式大概烂了,这时的「绿」没有意义`);
  assert.deepEqual(updates, [],
    `有地方在**改**已注册玩家的推广归属:${updates.join(', ')} —— `
    + '归属是分佣依据,佣金已按旧归属算过、发过钱;改它两边各自看都正常,只有人工对账才发现');

  // 另一半:注册路由必须真的在 create 里写它(不然「只在注册时写一次」是空的)
  const reg = code(read('src/app/api/auth/register/route.ts'));
  assert.match(reg, /prisma\.user\.create\(\{[\s\S]{0,600}referredById/, '注册时不再写归属了');
});

// ── 注册框预填回落码(PO 2026-09-28:「回落归属可以,但邀请码文本框要自动填上」)────────

test('**预填接口与注册回落是同一套判定**(框里的码 ≠ 注册后绑上的人,就是这条要防的)', () => {
  const src = code(read('src/app/api/auth/referral-code/prefill/route.ts'));
  assert.match(src, /lastTouchFor\(tenant\.id, visitorId\)/, '预填没按「本租户 + 本访客」取最后一次来源');
  assert.match(src, /referralCodeFromTouch\(touch,/, '预填自己又写了一份回落判定(窗口 / 是不是推广来源)');
  assert.match(src, /findReferrerByCode\(tenant\.id, code\)/, '预填没核推广人在不在 —— 过期的码会被填进框里、再被注册框判成「不存在」挡住注册');
  assert.match(src, /cookies\(\)\.get\(VISITOR_COOKIE\)/, '访客必须只认自己的 cookie');
  assert.match(src, /requireTenant\(\)/, '租户必须按访问域名解析');
  assert.doesNotMatch(src, /searchParams/, '预填接口不许收任何传参(按参数查别人的来源 = 枚举器)');
  assert.doesNotMatch(src, /username|displayName|referrer\.id/, '预填接口把推广人是谁回出去了');
  assert.match(src, /ipRateLimit\(/, '未登录可调的接口没有限流');
});

test('**注册框真的去取预填码,且玩家动过这一栏就不覆盖**', () => {
  const src = code(read('src/components/AuthForm.tsx'));
  assert.match(src, /fetch\('\/api\/auth\/referral-code\/prefill'/, '注册框没去取回落码 —— 回落照常绑上级,框里却空着');
  assert.match(src, /refTouched\.current\) return/, '预填会覆盖玩家已经在输的码');
  assert.match(src, /refTouched\.current = true/, '玩家输入没被记下 —— 预填回来时会把他输的码换掉');
  assert.match(src, /body\.refPrefilled = true/, '预填标记没提交 —— 回落归属在埋点里会被记成「玩家自己填的码」');
});

test('**预填的码提交上来,埋点仍记回落**(否则「回落还在不在跑」的信号在预填上线那天断掉)', () => {
  const src = code(read('src/app/api/auth/register/route.ts'));
  assert.match(src, /refPrefilled: z\.boolean\(\)\.optional\(\)/, '注册接口不收预填标记');
  assert.match(src, /parsed\.data\.refPrefilled === true\s*&& ref === normalizeReferralCodeInput\(touchCode\)/,
    '只信前端说「这是预填的」而不核它等于服务端算的回落码 —— 埋点口径可被随手伪造');
  assert.match(src, /\(fallbackCode && !ref\) \|\| prefilledFromTouch \? 'lastTouch'/, '预填的码没记成回落');
});
