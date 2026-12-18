import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { diffTenantConfig, summarizeChanges, auditActionFor, MONEY_GATE_PATHS } from '../src/lib/configAudit';

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

// ── 为什么这一批是「喂真实形状跑一遍」而不是 grep 源码 ────────────────────────
// 纪律 ②ˣ:判定口径必须能真跑。源码 grep 能证明 `diffTenantConfig` 这个符号出现过,
// 永远证明不了它此刻算出来的是什么 —— 本仓库为此栽过(判定改错两次而守卫两次全绿)。

test('① 资金闸的改动记的是「从多少到多少」,不是「有人改了设置」', () => {
  const before = { gameLimits: { maxBetCents: 500_000 }, adjustLimits: { maxPerTxCents: 100_000 } };
  const after = { gameLimits: { maxBetCents: 20_000 }, adjustLimits: { maxPerTxCents: 50_000_000 } };
  const changes = diffTenantConfig(before, after);

  const bet = changes.find((c) => c.path === 'gameLimits.maxBetCents');
  assert.ok(bet, '单笔最高投注的改动没被记下来');
  assert.equal(bet.label, '单笔最高投注', '记的是原始路径而不是人话 —— 运营读不懂');
  assert.equal(bet.from, '$5,000.00');
  assert.equal(bet.to, '$200.00');
  assert.equal(bet.gate, true);

  // 这条是本次修复的**动机本身**:调高调额上限 → 走一笔 → 调回来。
  const adj = changes.find((c) => c.path === 'adjustLimits.maxPerTxCents');
  assert.equal(adj?.from, '$1,000.00');
  assert.equal(adj?.to, '$500,000.00', '调额上限被调到 50 万,审计里必须看得见这个数');
});

test('②「未设」与「0」不许长得一样 —— 三态是全站口径', () => {
  // 留空 = 回退平台默认;0 = 不限。把 undefined 显示成 0 的话,
  // 审计会把「取消了上限」和「恢复默认」记成同一件事,而这两件事后果相反。
  const a = diffTenantConfig({}, { gameLimits: { maxBetCents: 0 } });
  assert.equal(a[0].from, '未设');
  assert.equal(a[0].to, '$0.00');

  const b = diffTenantConfig({ gameLimits: { maxBetCents: 0 } }, {});
  assert.equal(b[0].from, '$0.00');
  assert.equal(b[0].to, '未设');
});

test('③ 金额在各量级上格式都对(含 zod 上限、零头、负数)', () => {
  // 分→元用**字符串切**而不是 `cents/100`,与「金额禁用浮点」同一条铁律。
  // ⚠️ 这里**不宣称**「浮点在当前上限内会算错」—— zod 把分值卡在 1e12 以内,
  // 那个区间里 `toFixed(2)` 其实也还原得回来。选字符串的理由是口径统一 + 上限将来放宽时不用回来重想,
  // 而这条用例断的是**输出本身**(纯函数测试里不许写没验证过的论断)。
  const at = (cents: number) => diffTenantConfig({}, { adjustLimits: { maxPerTxCents: cents } })[0].to;
  assert.equal(at(0), '$0.00');
  assert.equal(at(7), '$0.07');          // 不足一元:补零那一段最容易写错
  assert.equal(at(99), '$0.99');
  assert.equal(at(100), '$1.00');
  assert.equal(at(100_000), '$1,000.00');
  assert.equal(at(99_999_999_99), '$99,999,999.99');
  assert.equal(at(1_000_000_000_000), '$10,000,000,000.00'); // zod 允许的最大值
});

test('④ 密钥类字段只留「变了」,不留值', () => {
  // 这条防的不是今天 —— 是「某天有人往 PUT 的 zod 里加了个 secret 字段」。
  // 判据按词形,不按登记表:登记表要靠人记得加,而这正是要防的那种依赖。
  const c = diffTenantConfig({ mail: { smtpPassword: 'old-pw' } }, { mail: { smtpPassword: 'new-pw' } });
  assert.equal(c.length, 1, '密钥改了却一条都没记 —— 「谁动过它」本身是要留痕的');
  assert.equal(c[0].from, '***');
  assert.equal(c[0].to, '***');
  assert.ok(!JSON.stringify(c).includes('new-pw'), '密钥明文进了审计表');
  assert.ok(!JSON.stringify(c).includes('old-pw'), '密钥明文进了审计表');
});

test('⑤ 动了资金闸就换动作名,否则查不出来', () => {
  const gate = diffTenantConfig({}, { gameLimits: { maxBetCents: 1 } });
  assert.equal(auditActionFor(gate), 'tenant.limits.update');
  const plain = diffTenantConfig({ brandName: 'A' }, { brandName: 'B' });
  assert.equal(auditActionFor(plain), 'tenant.update',
    '改个品牌名也算限额变更的话,这个动作名就筛不出东西了');
  // 没登记的新键**照样记**(只是没有中文名)—— 白名单只管可读性,不管记不记。
  assert.equal(plain[0].path, 'brandName');
  assert.equal(plain[0].from, 'A');

  // **空串要看得见,且与「未设」区分**(实机拍到:`brandName  → 新值`,箭头左边空白,
  // 读起来像这一列坏了)。空串 = 键在但值为空;未设 = 键不存在,回退平台默认 —— 两回事。
  const emptied = diffTenantConfig({ brandName: '' }, { brandName: '审计验收' });
  assert.equal(emptied[0].from, '(空)');
  assert.ok(!summarizeChanges(emptied).includes('  →'), '空串渲染成了空白,详情列会出现悬空的箭头');
  const unset = diffTenantConfig({}, { brandName: 'X' });
  assert.equal(unset[0].from, '未设', '「键不存在」和「值是空串」被记成了同一件事');
});

test('⑥ 没实际改动时说清「没改」,不留一条看起来像改过的空记录', () => {
  const same = { gameLimits: { maxBetCents: 500_000 }, loyalty: { vipTiers: [{ n: 1 }] } };
  const c = diffTenantConfig(same, structuredClone(same));
  assert.deepEqual(c, [], '值没变却报出了变更 —— 深层对象要按值比,不是按引用比');
  assert.equal(summarizeChanges(c), '无实际改动');
});

test('⑦ 大数组不许把审计行撑爆,但资金闸不许被挤掉', () => {
  // ⚠️ 资金闸必须**排在插入顺序的最后**,否则这条用例证明不了任何事:
  // 路径集合是 `new Set([...before.keys(), ...after.keys()])`,把资金闸放在 before 里
  // 或放在 after 的开头,它天然就是第一个 —— 去掉排序照样绿(第一版就是这么写的,
  // 证伪时当场全绿才发现)。这是纪律 ②⁶:先问「这个初始状态下,走到与不走到结果一样吗」。
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (let i = 0; i < 60; i++) after[`junk${i}`] = i;   // 60 个无关键,超过 MAX_CHANGES(40)
  after.gameLimits = { maxBetCents: 1 };                 // 资金闸最后插入
  const c = diffTenantConfig(before, after);
  assert.ok(c.length <= 40, `没有截断,记了 ${c.length} 条`);
  assert.ok(c.some((x) => x.path === 'gameLimits.maxBetCents'),
    '资金闸被无关改动挤出了审计 —— 截断必须先丢无关紧要的那些');
  assert.equal(c[0].gate, true, '资金闸没有排在最前');

  // 单个超长值要截断,别把整包 vipTiers 塞进 jsonb
  const big = diffTenantConfig({}, { loyalty: { vipTiers: Array.from({ length: 200 }, (_, i) => ({ tier: i })) } });
  assert.ok(big[0].to.length <= 130, `长值没截断,${big[0].to.length} 字符`);
});

test('⑧ 接线:PUT 真的在用它,且改前快照取自行锁内', () => {
  // 纯函数写对、接错地方,故障形态一模一样(纪律 ②⁗)。
  const route = read('src/app/api/admin/tenant/route.ts');
  assert.match(route, /action: auditActionFor\(changes\)/,
    'PUT 还在写死 action 名 —— 动了限额也筛不出来');
  // 2026-09-19(T13a):metadata 里在 `summary` / `changes` 之外多了有放松项时才写的 `weakened` / `weakenedPaths`,
  // 所以不再钉整个对象字面量的形状,钉「summary 与 changes 仍进 metadata」这件事本身;放松那两个键另有守卫(controlWeakening.test.ts)。
  assert.match(route, /metadata: \{\s*summary: summarizeChanges\(changes\), changes,/,
    'PUT 没把变更写进 metadata —— 那就还是「有人改了租户设置」');
  // **改前快照必须在 updateTenantConfig 的回调里取**:锁外先读一次的话,
  // 中间夹进来的别人的写入会被算成本次改的,而审计是最不能撒谎的那张表。
  // 回调 2026-09-19(T13b)改成 async —— 放松管控要在**锁内**查在途审批单并建单。
  const cb = route.slice(route.indexOf('updateTenantConfig(tenant.id, async (cfg) => {'));
  assert.match(cb.slice(0, 200), /before = structuredClone\(cfg\)/,
    '改前快照不在行锁内取了 —— 审计会把别人的改动算到这次操作头上');

  // 审计页要显示 summary,否则「记下来了但没人读得懂」只算修了一半。
  // 2026-09-21(T31):详情渲染搬进了纯层 `auditDetailSpec.renderAuditDetail`(意图不变:有 summary 就优先显示它),
  // 所以钉两处 —— 页面真的走它 · 纯层里 summary 字段仍被取来当详情格那一行。
  assert.match(read('src/app/admin/audit/AuditTable.tsx'), /renderAuditDetail\(/,
    '审计页不再走 renderAuditDetail —— 详情列会被 JSON 结构噪音占满');
  assert.match(read('src/lib/auditDetailSpec.ts'), /text\(metadata\.summary\)/,
    '详情渲染不再取 metadata.summary —— 租户配置改动的那句人话不显示了');

  // 登记表别空掉(空了的话所有改动都退化成原始路径,而 action 名永远是 tenant.update)
  assert.ok(MONEY_GATE_PATHS.length >= 15, `资金闸登记表只剩 ${MONEY_GATE_PATHS.length} 条 —— 是不是被清空了`);
  for (const p of ['gameLimits.maxBetCents', 'adjustLimits.maxPerTxCents', 'withdrawal.autoApprove']) {
    assert.ok(MONEY_GATE_PATHS.includes(p), `${p} 不在资金闸登记表里`);
  }
});
