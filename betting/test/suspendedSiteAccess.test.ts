import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { playerAccessOf } from '../src/lib/playerAccessSpec';
import { V2_SUSPENDED_PAGES, safeV2Next, v2SuspendedNext } from '../src/lib/v2/nextPath';
import { repoFiles } from './scanFiles';

/**
 * 停用站点的玩家:能登录、看余额、提现,别的一律当未登录(v2-features X1,D-768 / D-778 / D-786)。
 *
 * 两半:① 真的跑 `auth.ts` 的取人函数(替身只有库、cookie、Host;替身按会话哈希、玩家 id 真查);
 * ② 放行名单逐个钉:放行函数在哪个文件、哪个方法里、用几次,多一个少一个都红。
 */
const require = createRequire(import.meta.url);

// ── 名单(唯一一份)。要改先找 PO。──────────────────────────────────────────

/** 接口:文件 → 放行的方法。同文件里没列出的方法必须仍用严格的 `requireUser`。 */
const API: Record<string, string[]> = {
  'auth/logout': ['POST'],
  'account/profile': ['GET'],
  'wallet': ['GET'],
  'wallet/history': ['GET'],
  'wallet/withdraw': ['GET', 'POST'],
  'wallet/addresses': ['GET', 'POST', 'DELETE'],
  'account/payment-password': ['POST'],
  // 改登录密码是「不许改资料」的唯一例外:余额还在站里,玩家得能保住账号
  'account/password': ['POST'],
  // 安全中心页读状态 + 会话列表与踢设备
  'account/email': ['GET'],
  'account/2fa/recovery-codes': ['GET'],
  'account/login-events': ['GET'],
  'account/sessions': ['GET'],
  'account/sessions/revoke': ['POST'],
};
/** 页面与外壳:文件 → 取人的次数。 */
const VIEWS: Record<string, number> = {
  'src/components/aurora/TopBar.tsx': 1,
  'src/components/aurora/pc/PcNav.tsx': 1,
  'src/components/aurora/MobileTabBar.tsx': 1,
  'src/app/(member)/layout.tsx': 1,
  'src/components/wallet/WalletShell.tsx': 2,
  'src/app/(member)/wallet/page.tsx': 1,
  'src/app/(member)/wallet/withdraw/page.tsx': 1,
  'src/app/(member)/wallet/addresses/page.tsx': 1,
  'src/app/(member)/account/security/page.tsx': 1,
  'src/app/v2/layout.tsx': 1,
  'src/app/v2/(auth)/signedIn.ts': 1,
  'src/app/v2/me/page.tsx': 1,
  'src/app/v2/withdraw/page.tsx': 1,
  'src/app/v2/addresses/page.tsx': 1,
};
/** /v2 用「停用也算已登录」当登录闸的页。登录 / 注册页也用它,但只判去处。 */
const V2_PAGES: Record<string, number> = {
  'src/app/v2/me/page.tsx': 1,
  'src/app/v2/funds/page.tsx': 3,
  'src/app/v2/withdraw/page.tsx': 1,
  'src/app/v2/addresses/page.tsx': 1,
  'src/app/v2/security/page.tsx': 1,
  'src/app/v2/(auth)/login/page.tsx': 1,
  'src/app/v2/(auth)/register/page.tsx': 1,
};
/** 只问「是不是停用站点上已登录」的地方:拿不到玩家数据,只用来决定去处与要不要请他登录。 */
const ASKS: Record<string, number> = {
  'src/app/login/page.tsx': 1,
  'src/app/(promo)/layout.tsx': 1,
  'src/app/page.tsx': 1,
  'src/app/games/page.tsx': 1,
  'src/app/games/category/[cat]/page.tsx': 1,
  'src/app/games/provider/[provider]/page.tsx': 1,
};

// 只丢整行注释,不按块注释成对删:注释里写着 `/play/*` 这种地址时会把后面一大段真代码一起吃掉。
const code = (p: string) => readFileSync(p, 'utf8').split('\n').filter((l) => !/^\s*(\/\/|\/\*|\*)/.test(l)).join('\n');
const files = repoFiles(/^src\/.*\.tsx?$/).filter((f) => f !== 'src/lib/auth.ts');
/** 每个文件里这个名字出现几次(不算 import 那一行;改名引入、当值传出去也算出现)。 */
const usesOf = (re: RegExp, list = files) => {
  const out: Record<string, number> = {};
  for (const f of list) {
    const src = code(f).replace(/^import \{[^}]*\} from [^\n]*$/gm, (l) => (/\bas\b/.test(l) ? l : ''));
    const n = src.match(re)?.length ?? 0;
    if (n) out[f] = n;
  }
  return out;
};
const sorted = (o: Record<string, number>) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : 1)));
const LENIENT = /\b(?:getUser|requireUser)EvenIfSiteSuspended\b/g;

test('名单:放行函数的调用方不多不少', () => {
  assert.ok(files.length > 900, `扫描面塌了(${files.length})`);
  const want = { ...VIEWS };
  for (const [r, m] of Object.entries(API)) want[`src/app/api/${r}/route.ts`] = m.length;
  assert.deepEqual(sorted(usesOf(LENIENT)), sorted(want), '多出来的 = 有人在名单外放行;少的 = 名单内漏了');
});

test('名单:接口逐个方法核 —— 列出的放行,同文件没列出的仍严格', () => {
  for (const [r, methods] of Object.entries(API)) {
    const parts = code(`src/app/api/${r}/route.ts`).split(/^export async function (?=[A-Z]+\()/m).slice(1);
    assert.ok(parts.length > 0, `${r} 没切出方法`);
    for (const p of parts) {
      const m = /^[A-Z]+/.exec(p)![0];
      if (methods.includes(m)) assert.match(p, /await (?:getUser|requireUser)EvenIfSiteSuspended\(\)/, `${r} ${m} 停用后用不了`);
      else assert.match(p, /await requireUser\(\)/, `${r} ${m} 不在名单里,要用严格的 requireUser`);
    }
    for (const m of methods) assert.ok(parts.some((p) => p.startsWith(`${m}(`)), `${r} 没有 ${m}`);
  }
});

test('名单:/v2 的页面与只问是否停用的地方,不多不少', () => {
  assert.deepEqual(sorted(usesOf(/\bsignedInEvenIfSuspended\(\)/g, files.filter((f) => f !== 'src/app/v2/(auth)/signedIn.ts'))), sorted(V2_PAGES));
  assert.deepEqual(sorted(usesOf(/\bisSignedInOnSuspendedSite\b/g)), sorted(ASKS));
  const open = Object.keys(V2_PAGES).filter((f) => !f.includes('(auth)')).map((f) => f.replace('src/app', '').replace('/page.tsx', ''));
  assert.deepEqual([...V2_SUSPENDED_PAGES].sort(), ['/v2', ...open].sort(), '登录页放行回跳的页与页面自己的登录闸不一致 —— 会来回跳');
});

test('会话身份只有 auth.ts 能换成玩家:别处直接读会话的只有根布局(只判有没有会话)', () => {
  assert.deepEqual(Object.keys(usesOf(/\bgetSessionUserId\(/g)).sort(), ['src/app/layout.tsx', 'src/lib/session.ts']);
});

/** 进钱、玩钱、注册各自的停用闸(与取人函数是两道,都要在)。 */
const GATES: Record<string, number> = {
  'src/app/api/auth/register/route.ts': 1,
  'src/games/engine.ts': 1,
  'src/games/minigames/engine.ts': 1,
  'src/integrations/cryptogame/wallet.ts': 1,
  'src/integrations/elitehubz/wallet.ts': 2,
  'src/lib/deposits.ts': 3,
  'src/lib/lottery.ts': 1,
};
test('资金入口自己的停用闸一条不少', () => {
  const gates = usesOf(/\b(?:assertTenantOperationalFresh|tenantSuspendedFresh)\(/g);
  delete gates['src/lib/tenant.ts'];
  assert.deepEqual(sorted(gates), sorted(GATES));
});

// ── 判定口径 ────────────────────────────────────────────────────────────

test('档位:只认 ACTIVE 与 SUSPENDED 两种站点状态;玩家自己被停用一律拒绝', () => {
  assert.equal(playerAccessOf('ACTIVE', 'ACTIVE'), 'full');
  assert.equal(playerAccessOf('ACTIVE', 'SUSPENDED'), 'suspendedSite');
  for (const s of ['CLOSED', 'DELETED', 'PENDING', 'suspended', '', null, undefined]) assert.equal(playerAccessOf('ACTIVE', s), 'none', `站点状态 ${s} 被放行`);
  for (const u of ['SUSPENDED', 'CLOSED', 'WHATEVER', '']) for (const s of ['ACTIVE', 'SUSPENDED']) assert.equal(playerAccessOf(u, s), 'none', `玩家状态 ${u} 被放行`);
});

test('停用站点登录后去哪:仍开放的页照去,别的去资金明细;站外地址不放行', () => {
  for (const p of ['/v2', '/v2/me', '/v2/withdraw', '/v2/funds?type=withdraw', '/v2/addresses', '/v2/security']) assert.equal(v2SuspendedNext(p), p);
  for (const p of ['/v2/deposit', '/v2/me/x', '/v2/bets', '/v2/games/slots?play=x', '/v2/withdrawal', '/v2/withdraw/x', '/v2/messages?tab=notices']) assert.equal(v2SuspendedNext(p), '/v2/funds', p);
  assert.equal(v2SuspendedNext('https://evil.example'), safeV2Next('https://evil.example'));
  assert.equal(v2SuspendedNext(null), '/v2');
});

// ── 真的跑取人函数 ──────────────────────────────────────────────────────

const sha = (t: string) => createHash('sha256').update(t).digest('hex');
const site = { status: 'ACTIVE' as string };
const player = { status: 'ACTIVE' as string };
let token: string | undefined;
let host = 'ta';
const put = (id: string, exports: unknown) => {
  const filename = require.resolve(id);
  require.cache[filename] = { id: filename, filename, loaded: true, exports } as unknown as NodeJS.Module;
};
class Redirected extends Error { constructor(readonly to: string) { super(to); } }
put('next/headers', { cookies: () => ({ get: (n: string) => (n === 'bs_session' && token ? { value: token } : undefined) }), headers: () => ({ get: () => null }) });
put('next/navigation', { redirect: (to: string) => { throw new Redirected(to); } });
put('../src/lib/prisma.ts', {
  prisma: {
    $use: () => undefined,
    session: { findUnique: async ({ where }: { where: { tokenHash: string } }) => (where.tokenHash === sha('good') ? { id: 's1', userId: 'u1', expiresAt: new Date(Date.now() + 60_000), lastSeenAt: new Date() } : null) },
    user: {
      findUnique: async ({ where, include }: { where: { id: string }; include: { tenant: { select: Record<string, boolean> } } }) => {
        if (where.id !== 'u1') return null;
        const t: Record<string, unknown> = { id: 'ta', slug: 'ta', name: '甲站', status: site.status };
        return { id: 'u1', tenantId: 'ta', username: 'alice', status: player.status, tenant: Object.fromEntries(Object.keys(include.tenant.select).map((k) => [k, t[k]])) };
      },
    },
  },
});
put('../src/lib/tenantCache.ts', { cachedTenantByHost: async () => null, cachedTenantBySlug: async () => ({ id: host }), cachedTenantById: async () => null, bumpTenantCache: async () => undefined });

const auth = require('../src/lib/auth.ts') as typeof import('../src/lib/auth');
const signedIn = require('../src/app/v2/(auth)/signedIn.ts') as typeof import('../src/app/v2/(auth)/signedIn');
const loginPage = (require('../src/app/login/page.tsx') as { default: () => Promise<unknown> }).default;

async function ask(s: { site?: string; player?: string; token?: string; host?: string }) {
  site.status = s.site ?? 'ACTIVE'; player.status = s.player ?? 'ACTIVE'; token = 'token' in s ? s.token : 'good'; host = s.host ?? 'ta';
  const no = (e: Error) => (e.message === 'UNAUTHENTICATED' ? null : Promise.reject(e));
  return {
    strict: (await auth.getCurrentUser())?.id ?? null, need: (await auth.requireUser().catch(no))?.id ?? null,
    lenient: (await auth.getUserEvenIfSiteSuspended())?.id ?? null, needLenient: (await auth.requireUserEvenIfSiteSuspended().catch(no))?.id ?? null,
    onSuspended: await auth.isSignedInOnSuspendedSite(),
    v2: await signedIn.signedInHere(), v2Lenient: await signedIn.signedInEvenIfSuspended(),
    login: await loginPage().then(() => 'stay', (e: unknown) => (e instanceof Redirected ? e.to : Promise.reject(e))),
  };
}
const IN = { strict: 'u1', need: 'u1', lenient: 'u1', needLenient: 'u1', onSuspended: false, v2: true, v2Lenient: true, login: '/?auth=login' };
const OUT = { strict: null, need: null, lenient: null, needLenient: null, onSuspended: false, v2: false, v2Lenient: false, login: '/?auth=login' };

test('正常站点:两套函数都给人,登录页照旧', async () => assert.deepEqual(await ask({}), IN));
test('停用站点:默认函数当未登录,只有放行那套给人;登录页改去钱包页', async () => {
  assert.deepEqual(await ask({ site: 'SUSPENDED' }), { ...OUT, lenient: 'u1', needLenient: 'u1', onSuspended: true, v2Lenient: true, login: '/wallet' });
});
test('未知站点状态:两套都拒绝', async () => assert.deepEqual(await ask({ site: 'CLOSED' }), OUT));
test('玩家自己被停用 / 注销:站点正常或停用都拒绝', async () => {
  for (const p of ['SUSPENDED', 'CLOSED']) for (const s of ['ACTIVE', 'SUSPENDED']) assert.deepEqual(await ask({ player: p, site: s }), OUT, `${p} / ${s}`);
});
test('没有会话、会话对不上:两套都拒绝', async () => {
  for (const t of [undefined, 'bad']) assert.deepEqual(await ask({ site: 'SUSPENDED', token: t }), OUT);
});
test('会话租户与当前域名不一致:/v2 两种判法都当未登录', async () => {
  for (const s of ['ACTIVE', 'SUSPENDED']) { const r = await ask({ site: s, host: 'tb' }); assert.deepEqual([r.v2, r.v2Lenient], [false, false], s); }
});
test('返回的站点信息不带状态(调用方拿到的形状不变)', async () => {
  await ask({ site: 'SUSPENDED' });
  assert.deepEqual((await auth.getUserEvenIfSiteSuspended())!.tenant, { id: 'ta', slug: 'ta', name: '甲站' });
});
test('被拒的旧站页面都经 /login 走,名单里的文件都在', () => {
  for (const f of [...Object.keys(VIEWS), ...Object.keys(V2_PAGES), ...Object.keys(ASKS)]) assert.ok(existsSync(f), f);
  for (const p of ['(member)/account', '(member)/account/profile', '(member)/wallet/deposit', '(member)/notifications', '(member)/referral', 'lottery/[code]', 'minigames/[code]', 'games/[game]', 'games/launch/[code]']) {
    assert.match(code(`src/app/${p}/page.tsx`), /redirect\('\/login'\)/, p);
  }
});
