import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';

/**
 * TW3 · 「我的通知」的**未读数只有一个口径**(战役「风控与审计整改」G3 走查清单 #13)。
 *
 * 头像红点 / 头像菜单项读的是 `?countOnly=1`,「我的通知」页里的「N 条未读」读的是列表接口的 `unread`,
 * 「全部已读」按未读数标 —— 三处必须是同一个数。各数一遍的形态是「角标说 3、页面里只有 2 条未读」,
 * 而两边代码单看都对、typecheck 与单测都看不见。
 *
 * ── ① 行为:喂真实形状的数据进去跑(不 grep 源码;纪律 ②ˣ)────────────────────────
 * `lib/notifications.ts` 带 `server-only` 且要连库。做法是把 `./prisma` 换成一个**内存替身**
 * (只实现这几个函数用到的 `findMany` / `count` / `createMany`),`where` 由一个小求值器**真的**解释
 * (`tenantId` / `audience` / `targetUserId` / `id.notIn` / `OR`)—— 求值器**遇到不认识的键就抛**,
 * 所以「某个维度悄悄没参与筛选」只会表现成**数字对不上**,而不是求值器替它兜住。
 * 替身只替换数据库,判定代码(受众条件 · 未读的算法 · 谁读过谁)是真的。
 *
 * ── ② 接线:钉「谁调它」(纪律 ②⁗)────────────────────────────────────────────────
 * 函数写对、接错地方,故障形态一模一样。
 */

const ROOT = new URL('..', import.meta.url).pathname;
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const code = (s: string) => s.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*') && !l.trim().startsWith('/*')).join('\n');

// ── 内存替身 ────────────────────────────────────────────────────────────────

interface N { id: string; tenantId: string; audience: string; targetUserId: string | null; senderType: string; senderLabel: string; title: string; body: string; createdAt: Date }
interface R { notificationId: string; readerId: string }
type Where = { [k: string]: unknown };

const db: { notifications: N[]; reads: R[] } = { notifications: [], reads: [] };

function matches(row: Record<string, unknown>, where: Where): boolean {
  for (const [key, cond] of Object.entries(where)) {
    if (cond === undefined) continue;
    if (key === 'OR') { if (!(cond as Where[]).some((w) => matches(row, w))) return false; continue; }
    if (key === 'notificationId' && typeof cond === 'object' && cond !== null) {
      const c = cond as { in?: string[] };
      if (!c.in) throw new Error(`替身求值器不认识 notificationId 条件 ${JSON.stringify(cond)}`);
      if (!c.in.includes(row.notificationId as string)) return false;
      continue;
    }
    if (key === 'tenantId' || key === 'audience' || key === 'targetUserId' || key === 'readerId' || key === 'notificationId') {
      if (row[key] !== cond) return false; continue;
    }
    if (key === 'id') {
      const c = cond as { notIn?: string[]; in?: string[] };
      if (c.notIn && c.notIn.includes(row.id as string)) return false;
      if (c.in && !c.in.includes(row.id as string)) return false;
      if (!c.notIn && !c.in) throw new Error(`替身求值器不认识 id 条件 ${JSON.stringify(cond)}`);
      continue;
    }
    throw new Error(`替身求值器不认识条件键 ${key} —— 新加的筛选维度要先教会它,否则「维度没参与筛选」会被静默放过`);
  }
  return true;
}

const fakePrisma = {
  $use: () => undefined,
  notification: {
    findMany: async (a: { where: Where; orderBy?: unknown; take?: number; select?: unknown }) => {
      const rows = db.notifications.filter((n) => matches(n as unknown as Record<string, unknown>, a.where)).sort((x, y) => y.createdAt.getTime() - x.createdAt.getTime());
      return typeof a.take === 'number' ? rows.slice(0, a.take) : rows;
    },
    count: async (a: { where: Where }) => db.notifications.filter((n) => matches(n as unknown as Record<string, unknown>, a.where)).length,
  },
  notificationRead: {
    findMany: async (a: { where: Where }) => db.reads.filter((r) => matches(r as unknown as Record<string, unknown>, a.where)),
    createMany: async (a: { data: R[]; skipDuplicates?: boolean }) => {
      for (const d of a.data) if (!db.reads.some((r) => r.notificationId === d.notificationId && r.readerId === d.readerId)) db.reads.push({ ...d });
      return { count: a.data.length };
    },
  },
};

const req = createRequire(__filename);
function install(id: string, exports: unknown) {
  const filename = req.resolve(id);
  req.cache[filename] = { id: filename, filename, loaded: true, exports, children: [], paths: [] } as unknown as NodeJS.Module;
}
install('../src/lib/prisma', { prisma: fakePrisma });
const lib = req('../src/lib/notifications') as typeof import('../src/lib/notifications');

// ── 夹具:两个租户、三个操作员、玩家收件箱的干扰项 ───────────────────────────────

const TA = 'tenant-A';
const TB = 'tenant-B';
const X = 'op-X'; // 租户 A 的操作员
const Y = 'op-Y'; // 租户 A 的另一个操作员
const Z = 'op-Z'; // 租户 B 的操作员
let seq = 0;
function add(tenantId: string, audience: string, targetUserId: string | null = null, title = `n${++seq}`): string {
  const id = `nid-${++seq}`;
  db.notifications.push({ id, tenantId, audience, targetUserId, senderType: 'SYSTEM', senderLabel: '系统', title, body: 'b', createdAt: new Date(2026, 8, 21, 0, 0, seq) });
  return id;
}
function reset(): void {
  db.notifications = []; db.reads = []; seq = 0;
}
/** 一批可见通知 + 一部分已读 + 别人的定向通知 + 别的租户的 + 玩家收件箱的干扰项。 */
function scenario() {
  reset();
  const n1 = add(TA, 'OPERATORS');            // A 全体运营
  const n2 = add(TA, 'OPERATORS');
  const n3 = add(TA, 'OPERATOR', X);          // 只发给 X
  const n4 = add(TA, 'OPERATOR', Y);          // 只发给 Y
  const n5 = add(TB, 'OPERATORS');            // 别的租户
  const n6 = add(TA, 'USERS');                // 玩家群发:不是运营的
  const n7 = add(TA, 'USER', X);              // 发给「id 恰好等于 X」的玩家:audience 没钉死就会串进 X 的收件箱
  db.reads.push({ notificationId: n1, readerId: X }); // X 读过 n1
  return { n1, n2, n3, n4, n5, n6, n7 };
}

// ── ① 行为 ────────────────────────────────────────────────────────────────

test('①a 未读数 = 可见范围内、他还没读过的条数(X:n2 + n3 = 2;n1 已读、n4 是 Y 的、n5 是别的租户、n6 / n7 是玩家的)', async () => {
  scenario();
  assert.equal(await lib.countUnreadForOperator(TA, X), 2);
});

test('①b 换操作员数字不同(别人的定向通知不计入):Y 看到 n1 n2 n4 = 3;同租户另一个人的已读不影响我', async () => {
  scenario();
  assert.equal(await lib.countUnreadForOperator(TA, Y), 3, 'Y 的未读数不对 —— 操作员维度没参与计数(别人已读的被算成了我已读,或别人的定向信混进来了)');
  assert.notEqual(await lib.countUnreadForOperator(TA, X), await lib.countUnreadForOperator(TA, Y));
});

test('①c 别的租户的通知不计入:租户 B 的 Z 只看得到 n5', async () => {
  scenario();
  assert.equal(await lib.countUnreadForOperator(TB, Z), 1);
  // 把租户写错(用 A 的租户 id 去问 B 的操作员)只应看到 A 的全体运营通知,不会看到 B 的
  assert.equal(await lib.countUnreadForOperator(TA, Z), 2);
});

test('①d **角标数 = 列表里 read === false 的条数**(同一批数据,两个函数给同一个数;一批可见通知 + 一部分已读 + 别人的 + 别租户的)', async () => {
  scenario();
  for (const [tenantId, who] of [[TA, X], [TA, Y], [TB, Z]] as const) {
    const badge = await lib.countUnreadForOperator(tenantId, who);
    const { items, unread } = await lib.listForOperator(tenantId, who);
    assert.equal(unread, items.filter((i) => !i.read).length,
      `${who}:列表接口的 unread 与列表里未读的条数对不上 —— 页面说 ${unread}、列表里数出 ${items.filter((i) => !i.read).length}`);
    assert.equal(badge, unread, `${who}:角标数 ${badge} ≠ 「我的通知」页里的未读数 ${unread} —— 两处各数了一遍,口径漂了`);
  }
});

test('①e 列表里的通知与计数用同一份可见范围:X 的列表恰好是 n1 n2 n3(没有玩家的 n6 / n7,没有 Y 的 n4,没有 B 的 n5)', async () => {
  const s = scenario();
  const { items } = await lib.listForOperator(TA, X);
  assert.deepEqual(items.map((i) => i.id).sort(), [s.n1, s.n2, s.n3].sort());
});

test('①f 未读数是**全量**口径,不是「这 50 条里的未读」:60 条未读、只露出 50 条,数仍是 60;「全部已读」把 60 条全标掉', async () => {
  reset();
  for (let i = 0; i < 60; i++) add(TA, 'OPERATORS');
  const { items, unread } = await lib.listForOperator(TA, X, 50);
  assert.equal(items.length, 50, '前置断言:列表只露出 50 条');
  assert.equal(unread, 60, '未读数被列表长度截断了 —— 收件箱里有 60 条未读,角标却说 50');
  assert.equal(await lib.countUnreadForOperator(TA, X), 60);
  await lib.markAllReadForOperator(TA, X);
  assert.equal(await lib.countUnreadForOperator(TA, X), 0, '「全部已读」只标了列表里露出来的那 50 条 —— 点了全部已读角标还挂着一截');
  // 只标了 X 自己:同租户的 Y 仍是 60 条未读
  assert.equal(await lib.countUnreadForOperator(TA, Y), 60, '「全部已读」把别的操作员的未读也标掉了');
});

test('①g 标一条已读后数字少 1;重复标同一条不会再少(幂等)', async () => {
  const s = scenario();
  assert.equal(await lib.countUnreadForOperator(TA, X), 2);
  await lib.markRead(X, [s.n2]);
  assert.equal(await lib.countUnreadForOperator(TA, X), 1);
  await lib.markRead(X, [s.n2]);
  assert.equal(await lib.countUnreadForOperator(TA, X), 1);
});

test('①h 全部读完:数是 0(角标不画,「未读通知」那一项不出现)', async () => {
  const s = scenario();
  await lib.markRead(X, [s.n2, s.n3]);
  assert.equal(await lib.countUnreadForOperator(TA, X), 0);
});

// ── ② 接线 ────────────────────────────────────────────────────────────────

test('②a 共用受众条件:列表与计数都走 operatorInboxAudience,且租户条件写在各自的查询点上', () => {
  const src = code(read('src/lib/notifications.ts'));
  const list = regionFrom(src, 'export async function listForOperator(', 'export async function markAllReadForOperator(', '后台收件箱列表');
  assert.match(list, /\.\.\.operatorInboxAudience\(operatorId\)/, '列表没走共用受众条件');
  assert.match(list, /where: \{ tenantId,/, '列表查询点上没写租户条件');
  assert.match(list, /unread: await countUnreadForOperator\(tenantId, operatorId\)/,
    'listForOperator 的 unread 不再由 countUnreadForOperator 给 —— 页面里的未读数与角标会各算一遍');
  const count = regionFrom(src, 'export async function countUnreadForOperator(', 'export async function listForOperator(', '未读计数');
  assert.match(count, /\.\.\.operatorInboxAudience\(operatorId\)/, '未读计数没走共用受众条件 —— 换个人的定向信会串进来');
  assert.match(count, /where: \{ tenantId,/, '未读计数的查询点上没写租户条件');
  const all = regionFrom(src, 'export async function markAllReadForOperator(', 'export async function markRead(', '全部已读');
  assert.match(all, /\.\.\.operatorInboxAudience\(operatorId\)/, '「全部已读」没走共用受众条件');
  assert.match(all, /where: \{ tenantId,/, '「全部已读」的查询点上没写租户条件');
});

test('②b 接口:GET ?countOnly=1 只回 { unread },且调的是 countUnreadForOperator,不另写查询', () => {
  const src = code(read('src/app/api/admin/notifications/route.ts'));
  const branch = regionFrom(src, "searchParams.get('countOnly')", "searchParams.get('batches')", '未读数读口');
  assert.match(branch, /jsonOk\(\{ unread: await countUnreadForOperator\(op\.tenantId, op\.id\) \}\)/, '读口没调 countUnreadForOperator');
  assert.doesNotMatch(branch, /prisma\./, '读口自己写了查询 —— 口径要只有 countUnreadForOperator 一份');
  // 顺序:必须在平台早退(`op.tenantId === null`)之后,否则 op.tenantId 可能是 null
  assert.ok(src.indexOf("op.tenantId === null") < src.indexOf("searchParams.get('countOnly')"), 'countOnly 分支排在平台早退之前');
});

test('②c 「全部已读」走 markAllReadForOperator(全量),返回的 unread 走同一个计数函数', () => {
  const src = code(read('src/app/api/admin/notifications/read/route.ts'));
  assert.match(src, /if \(body\.all\) await markAllReadForOperator\(op\.tenantId, op\.id\)/, '全部已读没走全量标记 —— 超过 50 条未读时会留下一截');
  assert.match(src, /unread: await countUnreadForOperator\(op\.tenantId, op\.id\)/, '标已读后回的 unread 不是同一个计数函数');
  assert.doesNotMatch(src, /listForOperator/, '标已读接口又回去读列表了 —— 「全部已读」会再次被列表长度截断');
});

test('②d 外壳:租户侧才取数(平台没有收件箱),取的是 ?countOnly=1,轮询 + 事件双通道', () => {
  const src = code(read('src/app/admin/AdminShell.tsx'));
  assert.match(src, /const canSeeInbox = !isPlatform;/, '未读通知的可见条件不是「租户侧」—— 平台操作员没有收件箱');
  assert.match(src, /fetch\('\/api\/admin\/notifications\?countOnly=1'\)/, '外壳没取未读数');
  assert.match(src, /setUnreadInbox\(j\.data\.unread \?\? 0\)/, '外壳没接读口的 unread 字段');
  assert.match(src, /if \(!canSeeInbox\) return;/, '未读数的轮询没挂 canSeeInbox —— 平台操作员也在每 60 秒打一次读口');
  assert.match(src, /window\.addEventListener\(INBOX_CHANGED_EVENT, pull\)/, '外壳没监听「标已读」事件 —— 角标要等下一轮轮询才消');
  assert.match(src, /window\.removeEventListener\(INBOX_CHANGED_EVENT, pull\)/, '外壳没在卸载时摘掉监听');
});

test('②e 外壳:头像菜单里有「我的通知」(不挂权限、只租户侧、走本侧前缀),有未读时带条数', () => {
  const src = code(read('src/app/admin/AdminShell.tsx'));
  const menu = regionFrom(src, "key: 'inbox', icon:", "key: 'security'", '头像菜单里的「我的通知」');
  assert.match(menu, /'我的通知'/, '头像菜单里没有「我的通知」');
  assert.match(menu, /router\.push\(`\$\{ADMIN_PREFIX\[side\]\}\/inbox`\)/, '「我的通知」没按本侧前缀落到 /inbox');
  assert.match(menu, /unreadInbox > 0/, '菜单项没有未读条数');
  const before = src.slice(0, src.indexOf("key: 'inbox', icon:"));
  assert.match(before.slice(-120), /canSeeInbox \? \[\{\s*$/, '菜单项没挂「只租户侧」的闸');
  assert.doesNotMatch(menu, /permissions\.includes|hasPermission|canSeePage/, '「我的通知」被挂上了权限判断 —— 它不看权限键');
});

test('②f 外壳:头像红点 —— 有未读才画,没有未读什么都不画', () => {
  const src = code(read('src/app/admin/AdminShell.tsx'));
  assert.match(src, /canSeeInbox && unreadInbox > 0\s*\?\s*<Badge dot><Avatar size="small" icon=\{<UserOutlined \/>\} \/><\/Badge>\s*:\s*<Avatar size="small" icon=\{<UserOutlined \/>\} \/>/,
    '头像红点没有按「有未读才画」接线');
});

test('②g 我的通知页标已读之后派发事件;事件名单源(两端都从 adminInboxSpec 取,不写字面量)', () => {
  const inbox = code(read('src/app/admin/inbox/OperatorInbox.tsx'));
  assert.match(inbox, /window\.dispatchEvent\(new Event\(INBOX_CHANGED_EVENT\)\)/, '标已读之后没通知外壳');
  assert.match(inbox, /import \{ INBOX_CHANGED_EVENT \} from '@\/lib\/adminInboxSpec'/);
  const shell = code(read('src/app/admin/AdminShell.tsx'));
  assert.match(shell, /import \{ INBOX_CHANGED_EVENT \} from '@\/lib\/adminInboxSpec'/);
  assert.doesNotMatch(inbox + shell, /['"]inbox:changed['"]/, '事件名被写成了字面量 —— 改一边另一边静默断了');
  assert.match(read('src/lib/adminInboxSpec.ts'), /INBOX_CHANGED_EVENT = 'inbox:changed'/);
});

test('②h 顶栏待办条**没有**「未读通知」这一项(1350 宽实测放不下,退路是只留头像红点与菜单项);想加回来先重量', () => {
  const src = code(read('src/app/admin/AdminShell.tsx'));
  const todos = regionFrom(src, 'const TODOS:', '];', '待办条(找 inbox)');
  assert.ok(!todos.split('\n').some((l) => l.includes("key: 'inbox'")),
    '待办条里又出现了「未读通知」—— 1350 宽下它会让原来放得下的组合超出、最坏组合把头像挤到屏外(verify/tw3/宽度实测.md);要加回来先重量,再改这条');
  // 反方向:未读的落点(头像红点 + 头像菜单)都在 —— 去掉顶栏那一项不能同时丢了提示
  assert.match(src, /canSeeInbox && unreadInbox > 0\s*\?\s*<Badge dot>/, '头像红点没了');
  assert.match(src, /label: unreadInbox > 0 \?/, '头像菜单项的未读条数没了');
});

test('②i 拆页(拆页纪律 1、5):原「消息中心」提供的三件事各有落点 —— 发站内信 / 公告管理留在原页,收件箱由「我的通知」页渲染;两个方向都钉', () => {
  // 原页面提供:① 发送站内信 ② 公告管理 ③ 操作员收件箱(平台通知页签)
  const center = code(read('src/app/admin/notifications/AdminNotificationsClient.tsx'));
  assert.match(center, /key: 'send', label: '发送站内信', children: <Card><TenantSend \/><\/Card>/, '消息中心丢了「发送站内信」');
  assert.match(center, /key: 'ann', label: '公告管理', children: <Announcements \/>/, '消息中心丢了「公告管理」');
  // 反方向:消息中心不再渲染收件箱、不再有「平台通知」页签(同一份收件箱不许在两个页面各有一份)
  assert.doesNotMatch(center, /OperatorInbox/, '消息中心还在渲染 / 定义收件箱 —— 收件箱只该在「我的通知」页');
  assert.doesNotMatch(center, /label: '平台通知'/, '消息中心还有「平台通知」页签');
  assert.doesNotMatch(center, /key: 'inbox'/, '消息中心还有收件箱页签的 key');
  // 落点:新页面真的渲染了那个组件(不是「文件存在」)
  const page = code(read('src/app/admin/inbox/page.tsx'));
  assert.match(page, /<OperatorInbox\b/, '「我的通知」页没有渲染 OperatorInbox —— 文件在但没人渲染正是能力消失的形态');
  // 只搬不抄:全仓只有一处定义
  const def = /function OperatorInbox\b/;
  assert.match(code(read('src/app/admin/inbox/OperatorInbox.tsx')), def);
  assert.doesNotMatch(center, def);
});

test('②j 「我的通知」不是权限菜单项:不进 permissions.ts 的菜单表(只进头像菜单),页面自己不带权限键', () => {
  assert.doesNotMatch(read('src/lib/permissions.ts'), /\/admin\/inbox/, '「我的通知」被登记进了权限菜单表 —— 它不属于任何权限');
  const page = code(read('src/app/admin/inbox/page.tsx'));
  assert.match(page, /await pageGuard\(undefined, \{ side: 'tenant' \}\);/, '页面准入不是「不带权限键 + 只租户侧」');
});

test('②k 首屏直出:页面调的是列表接口同一个读侧函数,客户端用它播种、挂载时不再拉一次', () => {
  const page = code(read('src/app/admin/inbox/page.tsx'));
  assert.match(page, /await listForOperator\(op\.tenantId, op\.id\)/, '页面没在服务端调 listForOperator —— 首屏会退回「挂载后再拉」');
  assert.match(code(read('src/app/api/admin/notifications/route.ts')), /await listForOperator\(op\.tenantId, op\.id\)/, '列表接口没调 listForOperator —— 页面与接口不是同一个读侧');
  const client = code(read('src/app/admin/inbox/OperatorInbox.tsx'));
  assert.match(client, /useState<Notif\[\]>\(initial\?\.items \?\? \[\]\)/, '客户端没有用服务端数据播种列表 —— 首屏会退回空列表');
  assert.match(client, /useState\(initial\?\.unread \?\? 0\)/, '客户端没有用服务端数据播种未读数');
  assert.match(client, /if \(!initial\) void load\(\)/, '播种了还在挂载时再拉一次 —— 白白多一个往返');
});
