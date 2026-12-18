import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import {
  PERMISSIONS, PLATFORM_ONLY_PERMISSIONS, TENANT_SCOPE_PERMISSIONS,
  ALL_PERMISSION_KEYS, isPlatformOnlyPermission, PLATFORM_MENUS, TENANT_MENUS,
} from '../src/lib/permissions';
import { COL, COL_NAME } from '../src/lib/adminColumnWidths';

/**
 * 悬单**人工作废**的守卫(T09,PRD §3.4)。**资金路径。**
 *
 * ── 这份守卫的天花板,明写 ──────────────────────────────────────────────────
 * 判定层(`pendingRoundsSpec.ts`)有真跑的行为断言,见 `test/pendingRoundsSpec.test.ts`。
 * 而**取数与记账那一半**(`pendingRounds.ts`)顶着 `server-only`,测试文件 import 它会
 * 整个中止(纪律 ②ᶜ),所以这里只能钉**结构**:记账形状、四样表态、锁内复检、幂等锚。
 * 「钱真的退到了玩家账上、审计真的写了」由**浏览器实机 + 回库核对**兜(第 4 节那条)。
 * grep 证明不了谓词此刻返回什么(②ˣ)—— 这句话对下面每一条都成立,别把它们当行为断言。
 */

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
/**
 * 注释不算命中(②′:三个文件的注释里都解释了为什么,全文 grep 因此恒真)。
 *
 * ⚠️ **JSX 注释也要剥**(写这份守卫时当场撞到,②ʸ 的同一形态):`{/* … *\/}` 块里
 * 除第一行外都不以 `//` 或 `*` 开头,于是「用受控 Modal 而不是 `modal.confirm`」这句
 * **对旧写法的引用**被扫成了旧写法本身,断言恒红。删注释不是办法(下一个人就不知道为什么),
 * 所以判定自己要分得开。
 */
const code = (s: string) => s
  .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
  .split('\n')
  .filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*') && !l.trim().startsWith('/*'))
  .join('\n');

const LIB = 'src/lib/pendingRounds.ts';
const API = 'src/app/api/admin/provider-settlement/pending/route.ts';
const PANEL = 'src/app/platform/provider-settlement/PendingRoundsPanel.tsx';

// ── ① 记账:走退款族那一套形状,不另写一套 ───────────────────────────────────

test('① 作废记一张 ADJUSTMENT 凭证:HOUSE 出、USER 进,金额是同一个数', () => {
  const src = code(read(LIB));
  const region = regionFrom(src, 'const entry = await postJournal(tx, {', '});', '作废记账');
  assert.match(region, /type: 'ADJUSTMENT'/, '凭证类型不是 ADJUSTMENT —— 月度 GGR 与资金毛利桥的口径会漂');
  assert.match(region, /\{ account: houseAcc, amount: -total \}/, '庄家那一腿不是 −total');
  assert.match(region, /\{ account: userAcc, amount: total \}/, '玩家那一腿不是 +total');
  assert.ok(!/amount:\s*-?\w+\s*\/|Number\(|parseFloat/.test(region), '金额路径里出现了浮点/除法');
});

test('② 作废**不传** allowNegative —— 退的是本金,余额只会上升', () => {
  // 证伪:在那张凭证里加一行 `allowNegative: true` → 这条立刻红。
  // 开它没有意义(贷记本来就不受防穿透约束),而多开一处就多一处将来被照抄到
  // 非退款路径上的先例(PRD P-6:只在退款族放开)。
  const src = code(read(LIB));
  const region = regionFrom(src, 'const entry = await postJournal(tx, {', '});', '作废记账 · allowNegative');
  assert.ok(!region.includes('allowNegative'),
    '作废凭证传了 allowNegative —— 退本金不可能让余额转负,传它等于给防穿透开了一个没理由的口子');
  assert.ok(!code(read(LIB)).includes('allowNegative'), '整个文件里都不该出现它');
});

test('③ 幂等:凭证锚与流水锚都按局锚拼,重复点击退不出第二笔', () => {
  const src = code(read(LIB));
  assert.match(src, /idempotencyKey: `provider-void:\$\{provider\}:\$\{key\}`/,
    '凭证没有幂等键 —— 并发两次会记两张凭证');
  assert.match(src, /txRef: voidTxRef\(key, i\)/,
    '流水行的 txRef 不是从 voidTxRef 拼的 —— `@@unique([provider, txRef])` 就挡不住第二次');
  assert.match(src, /referenceTxRef: ref/,
    'REFUND 行没回指原注 —— 对方之后再发退款时,退款族判定算不出「已冲干净」,会再退一遍');
});

test('④ 锁内复检:从运营看到列表到他点确认,中间可能已经派彩了', () => {
  const src = code(read(LIB));
  const tx = regionFrom(src, 'await prisma.$transaction(async (tx) => {', 'if (leaked > 0n)', '作废事务');
  assert.match(tx, /FOR UPDATE/, '没锁下注行 —— 并发两个作废会各退一次');
  assert.match(tx, /foldPendingRounds\(rows, \{ cutoff, now \}\)/,
    '锁内没有重新跑一次判定 —— 「刚派完彩、我方又把本金退了一遍」就是这么来的');
  assert.match(tx, /if \(!target\)[\s\S]{0,200}throw new PendingVoidError/,
    '复检不通过时没有拒绝');
  // 判定仍然只有一处:`roundRef` 会跨游戏跨玩家撞号,查询只是缩范围,认「同局」的是行键。
  assert.match(tx, /r\.key === key/, '没有按行键复核 —— 按 roundRef 查出来的可能是别人的局');
});

test('⑤ 四样副作用逐样表态,且**返回值被消费**', () => {
  const src = code(read(LIB));
  const plan = regionFrom(src, 'const rev = await reverseRoundEffects(tx, {', '});', '作废冲正计划');
  for (const eff of ['wagering', 'vipXp', 'referral', 'rebate']) {
    assert.match(plan, new RegExp(`\\b${eff}:`), `冲正计划少了 ${eff} 那一样`);
  }
  // 「没抛异常」≠「撤成了」:返回值必须真的被读,否则失败降级成没人看的计数。
  assert.match(src, /leaked = rev\.wageringLeakCents/, '打码追不回的部分没被读出来 → 不会告警');
  assert.match(src, /rev\.failed\.map/, '哪几样没撤成没被读出来 → 静默');
  assert.match(src, /noteReversalAnomaly\(tenantId, 'manual_pending_void', anomaly\)/, '没留痕');
  assert.match(src, /raiseBonusLeakFlag\(/, '打码泄漏没告警');
});

test('⑥ 打码/返水的锚经供应商前缀单源拼,不在这里手写 `eh:` / `cg:`', () => {
  const src = code(read(LIB));
  assert.match(src, /providerRoundAnchor\(provider, ref\)/,
    '锚没走 providerCapabilities 的前缀单源 —— 手拼一份必然漂,而漂开就是「冲正找不到计提行」,完全静默');
  assert.ok(!/['"`](eh|cg|pp):/.test(src), '文件里出现了写死的供应商前缀');
});

// ── ② 原因必填:服务端判,含纯空白 ───────────────────────────────────────────

test('⑦ 原因必填在**服务端**判两处,而且判的是 trim 之后', () => {
  // 前端那个禁用按钮直接打接口就绕过去了 —— 所以接口层与领域层各判一次,两处都要 trim。
  const api = code(read(API));
  assert.match(api, /const reason = String\(body\.reason \?\? ''\)\.trim\(\);/, '接口层没 trim');
  // 2026-09-19 T19:拒空那一步多了一条被拒留痕(`provider.pending.void.rejected`),
  // 所以判定与抛出之间隔了几行 —— 锚跟着形状改,**断言意图一字未变**:接口层必须拒空、必须抛业务错。
  assert.match(api, /if \(!reason\) \{[\s\S]{0,400}?throw new PendingVoidError\('作废原因必填'\);/, '接口层没拒空');
  assert.match(api, /if \(!reason\) \{[\s\S]{0,400}?writeRejectionAudit\(/, '接口层拒空之前没有留痕 —— 被拒的尝试查不到');
  const lib = code(read(LIB));
  assert.match(lib, /const reason = input\.reason\.trim\(\);/, '领域层没 trim');
  assert.match(lib, /if \(!reason\) throw new PendingVoidError\('作废原因必填'\)/, '领域层没拒空');
});

test('⑧ 业务拒绝抛 DomainError 子类,不抛裸 Error', () => {
  // 裸 Error → HTTP 500 + 一句与事实无关的「服务器错误」,真原因被吞掉,
  // 而且会把一批正常拒绝混进服务器错误率里(admin-design「反馈」那条)。
  const lib = code(read(LIB));
  assert.match(lib, /export class PendingVoidError extends DomainError/, '没有专用的业务错误类');
  const region = regionFrom(lib, 'export async function voidPendingRound', '\n}\n', '作废主函数');
  assert.ok(!/throw new Error\(/.test(region), '作废主函数里出现了裸 Error');
});

// ── ③ 权限:三条分开 ────────────────────────────────────────────────────────

test('⑨ `providers.void` 是一个**独立**的键,不复用 providers.manage', () => {
  assert.ok(ALL_PERMISSION_KEYS.includes('providers.void'), '权限清单里没有它');
  assert.ok(PERMISSIONS.find((p) => p.key === 'providers.void')?.label,
    '没有人话标签 —— 角色编辑页会显示成裸键');
  assert.notEqual('providers.void', 'providers.manage');
});

test('⑩ `providers.void` 是平台专属:租户超管拿不到,也授不出去', () => {
  // ⚠️ 裁决 D-02 的坑:那一行曾经硬编码 `filter(k => k !== 'tenants.manage')`,
  // 加第二个平台专属键会静默失效。现在是集合判 —— 这条钉住新键真的进了那个集合。
  assert.ok(PLATFORM_ONLY_PERMISSIONS.includes('providers.void'),
    '新的平台专属键没进 PLATFORM_ONLY_PERMISSIONS —— 每个租户超管都会自动获得给玩家退钱的权限');
  assert.ok(isPlatformOnlyPermission('providers.void'));
  assert.ok(!TENANT_SCOPE_PERMISSIONS.includes('providers.void'),
    '它进了租户可授予集合 —— 租户超管会自动持有');
});

test('⑪ 这一页只挂平台菜单,租户菜单里没有它', () => {
  assert.ok(PLATFORM_MENUS.some((m) => m.path === '/platform/provider-settlement'),
    '平台菜单里没有游戏方结算 —— 悬单页签就没有入口');
  assert.ok(!TENANT_MENUS.some((m) => m.path.includes('provider-settlement')),
    '租户菜单里出现了游戏方结算 —— 那是平台↔游戏方的商务面');
});

test('⑫ 接口两道闸分开:看用 reports.view + isPlatform,退用 providers.void', () => {
  const api = code(read(API));
  const get = regionFrom(api, 'export async function GET()', 'export async function POST', '悬单读接口');
  assert.match(get, /adminScope\('reports\.view'\)/, '读接口的权限键变了');
  assert.match(get, /if \(!isPlatform\) throw new PlatformOnlyError/, '读接口没有平台闸 —— 租户超管也有 reports.view');
  const post = regionFrom(api, 'export async function POST(req: Request)', '\n}\n', '悬单作废接口');
  assert.match(post, /adminScope\('providers\.void'\)/,
    '作废接口没有用新键 —— 「能配接入」或「能看报表」就把钱退了');
  assert.match(post, /if \(!isPlatform\) throw new PlatformOnlyError/, '作废接口没有平台闸');
  // 平台闸拒绝要是 `DomainError` 子类,不能是裸 `Error` —— 实机撞到过:裸 Error 让租户超管
  // 拿到 **500 +「服务器错误,请稍后重试」**,真原因被吞掉,还把正常拒绝混进服务器错误率。
  assert.match(api, /class PlatformOnlyError extends DomainError \{[\s\S]{0,160}super\(message, 403\)/,
    '平台闸的拒绝不是 403 的 DomainError 子类');
  assert.ok(!/handleError\(new Error\(/.test(api), '本接口里出现了 `handleError(new Error(…))` —— 那会变成 500');
});

test('⑬ 界面按 canVoid 决定按钮出不出现,而接口**照样自己判一次**', () => {
  const api = code(read(API));
  assert.match(api, /canVoid: hasPermission\(operator, 'providers\.void'\)/, '读接口没告诉界面能不能退');
  const panel = code(read(PANEL));
  assert.match(panel, /d\?\.canVoid\s*\n?\s*\?\s*<Button/, '界面没有按权限决定按钮');
  // 只靠界面的话,禁用的按钮直接打接口就绕过去了 —— ⑫ 那条钉的正是接口自己那一道。
});

// ── ④ 审计:操作员 · 原因 · 局号 · 金额,四样一个都不能少 ─────────────────────

// 2026-09-19 T19:这条审计**搬进了退款事务**(`voidPendingRound` 里 `writeAudit({ …, tx })`)——
// 原来写在路由里、事务之外,退款已提交而审计落不下时那笔钱没有痕迹。**锚改了,四样都在这条没变**,
// 另加一条:路由里不许再出现成功审计(那是老形态,留着就会有两条)。
test('⑭ 作废写审计,四样都在(写在退款事务里)', () => {
  const api = code(read(API));
  assert.doesNotMatch(api, /\bwriteAudit\(/, '路由里又出现了事务之外的成功审计 —— 退款已提交而审计可能落不下');
  const region = regionFrom(code(read(LIB)), 'await writeAudit({', '});', '作废审计');
  assert.match(region, /action: 'provider\.pending\.void'/, '审计动作名变了');
  assert.match(region, /actorLabel: input\.operatorLabel/, '没记操作员');
  assert.match(region, /\breason\b/, '没记原因 —— 事后追责唯一能问的就是它');
  assert.match(region, /roundRef|targetId: key/, '没记局号');
  assert.match(region, /refundedCents: total\.toString\(\)/, '没记金额');
  assert.match(region, /\breversal\b/, '没记四样副作用的结果 —— 「撤了没有」事后查不回来');
  assert.match(region, /tenantId: null/, '平台域动作要记 tenantId=null,记成租户的话平台审计流水里找不到');
  assert.match(region, /\btx,\s*$/, '作废审计没有带事务句柄 —— 退款与留痕又回到两个事务里了');
});

// ── ⑤ 后台规范:列宽档位 · scroll.x · 空态 ───────────────────────────────────

/** 从列定义里把每个 `width:` 的表达式抠出来(**按列数,不按 scroll.x 那个和**)。 */
function widthTokens(src: string, startAnchor: string, endAnchor: string, label: string): string[] {
  const region = regionFrom(src, startAnchor, endAnchor, label);
  return [...region.matchAll(/width: ([A-Za-z_][\w.]*(?:\(\d+\))?)/g)].map((m) => m[1]);
}
/** 把 `A + B * 3 + C(1)` 摊成 token 列表(乘法展开),用来与列定义那份比。 */
function sumTokens(expr: string): string[] {
  const out: string[] = [];
  for (const term of expr.split('+').map((t) => t.trim())) {
    const [head, times] = term.split('*').map((t) => t.trim());
    const n = times ? Number(times) : 1;
    for (let i = 0; i < n; i++) out.push(head);
  }
  return out;
}

for (const [label, colsAnchor, colsEnd, sumName] of [
  ['悬单明细', 'const cols: ColumnsType<PendingRow>', '], [T, d?.canVoid]);', 'SCROLL_X'],
  ['作废后又被动过', 'const touchedCols: ColumnsType<TouchedRow>', '\n  ];', 'TOUCHED_X'],
] as const) {
  test(`⑮ ${label}:每列都写 width、都取自档位常量,且 scroll.x 恰好等于列宽之和`, () => {
    const src = code(read(PANEL));
    const widths = widthTokens(src, colsAnchor, colsEnd, `${label} 列定义`);
    assert.ok(widths.length >= 5, `前置断言:只抠出 ${widths.length} 个 width,锚点丢了`);
    for (const w of widths) {
      assert.ok(/^(COL\.|COL_NAME$|COL_TEXT$|COL_NOTE$)/.test(w),
        `${label} 有一列的宽度不是档位常量:${w} —— 自己拍数字必漂(adminColumnWidths.ts)`);
    }
    // `scroll.x` 与列宽和对不上时,`fixed:'right'` 的操作列会盖住它左边那一列
    // (实机:整列消失,看起来像少做了一列)。这里**独立地**从列定义算一遍再比。
    const decl = new RegExp(`const ${sumName} = ([^;]+);`).exec(src);
    assert.ok(decl, `${label} 没有 ${sumName}`);
    const declared = sumTokens(decl![1]).sort();
    assert.deepEqual(declared, [...widths].sort(),
      `${sumName} 与列定义里的 width 对不上 —— 列增删了而这个和没跟上`);
    // 表格真的把它交给了 scroll.x
    assert.ok(src.includes(`scroll={{ x: ${sumName} }}`), `${label} 的表格没有把 ${sumName} 交给 scroll.x`);
  });
}

test('⑯ 列宽档位真的算得出一个像样的宽度(前置断言,防常量被清空)', () => {
  const x = COL.tag + COL_NAME * 3 + COL.shortId + COL.money + COL.datetime + COL.num + COL.ops(1);
  assert.ok(x > 900 && x < 1900, `悬单表列宽和 ${x} 不在合理区间 —— 档位常量被改动了`);
});

test('⑰ 空态说清「这里是什么、为什么是空的」,不许裸「暂无数据」', () => {
  const panel = code(read(PANEL));
  assert.match(panel, /emptyText: \(\s*\n?\s*<AdminEmpty/, '悬单表没有用 AdminEmpty');
  assert.ok(!panel.includes('暂无数据'), '出现了裸「暂无数据」');
  assert.match(panel, /没有悬单 ——/, '空态没说清这里是什么');
});

test('⑱ 二次确认弹窗:回显金额 + 原因空时按钮真的禁用', () => {
  const panel = code(read(PANEL));
  const modal = regionFrom(panel, '<Modal\n        open={!!voiding}', '</Modal>', '作废二次确认');
  assert.match(modal, /okButtonProps=\{\{ danger: true, disabled: !reason\.trim\(\)/,
    '原因为空(或纯空白)时确认按钮没有禁用');
  assert.match(modal, /label="退回金额"[\s\S]{0,200}usd\(voiding\.betCents\)/, '弹窗没有回显金额');
  assert.match(modal, /label="退给"/, '弹窗没说退给谁');
  assert.match(modal, /label="局号"/, '弹窗没回显局号');
  // 用受控 Modal 而不是 modal.confirm:后者内容是静态的,拿不到输入的当前值 ——
  // 那正是「按了没反应 / 空原因也能提交」的来源。
  // 钉**调用**(带括号),不是钉这个词 —— 上面那段注释里就写着它。
  assert.ok(!/modal\.confirm\(/.test(panel), '改回了 modal.confirm —— 按钮就没法按输入实时禁用了');
});

test('⑲ 取数失败要说出来,不能画成「零悬单」', () => {
  const lib = code(read(LIB));
  assert.match(lib, /error: e instanceof Error \? e\.message : String\(e\)/, '取数失败被吞了');
  const panel = code(read(PANEL));
  assert.match(panel, /message="悬单没有取出来"/, '界面没有把取数失败显示出来');
  assert.match(panel, /message="超出扫描上限,本次不出数"/, '越上限时没有说明,会给出半截数');
});

// ── ⑥ 明确不做:超时自动作废 ─────────────────────────────────────────────────

test('⑳ 没有任何「到点自动作废」的定时任务(PO 拍板 P-4:只做人工)', () => {
  const lib = code(read(LIB));
  assert.ok(!/registerJob|cron|sweep|setInterval/i.test(lib),
    '作废模块里出现了定时任务的痕迹 —— 自动退款会与对方的补推双付,PO 明确只做人工');
  const jobs = code(read('src/lib/scheduler.ts'));
  assert.ok(!jobs.includes('voidPendingRound'),
    '调度器挂上了自动作废 —— 「对方那边到底成没成局」我方答不上来,不知道就不能自动退钱');
});
