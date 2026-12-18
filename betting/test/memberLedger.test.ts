import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { regionFrom } from './sliceAt';
import { ledgerCategoryFilter, LEDGER_CATEGORIES, REBATE_CREDIT_REASONS } from '../src/lib/ledgerCategorySpec';
import { ledgerNoteOf } from '../src/lib/ledgerNoteSpec';
import { fundsColumn, FUNDS_ROWS, type FundsColumn } from '../src/lib/memberFundsSpec';
import { MEMBER_LEDGER_EXPORT_MAX, MEMBER_LEDGER_STATUS_TEXT } from '../src/lib/memberLedgerSpec';
import { memberLedgerCsv } from '../src/lib/memberLedgerCsv';

// 会员资金视图(PRD 2026-10-03-member-funds-and-ledger):用户详情资金汇总 + 后台会员账变。
// 口径都在纯层,断言写在行为上;接线另钉一条(纯函数守卫不覆盖接线,纪律 ②⁗)。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const code = (p: string) => read(p).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).join('\n');

// ── 类型分组:玩家端与后台同一份 ────────────────────────────────────────────

test('类型分组:五档各自的账本筛选条件(与玩家端「交易记录」改前逐字段一致)', () => {
  assert.deepEqual(ledgerCategoryFilter('deposit'), { types: ['DEPOSIT'] });
  assert.deepEqual(ledgerCategoryFilter('withdraw'), { types: ['WITHDRAWAL'] });
  assert.deepEqual(ledgerCategoryFilter('game'), { types: ['BET', 'PAYOUT'] });
  assert.deepEqual(ledgerCategoryFilter('other'), { types: ['ADJUSTMENT'] });
  assert.deepEqual(ledgerCategoryFilter('vip'), { types: ['ADJUSTMENT'], reasons: ['rebate', 'rebate_claim', 'vip_reward'] });
  assert.deepEqual(ledgerCategoryFilter(''), {}, '「全部」= 不筛');
  assert.deepEqual(ledgerCategoryFilter('nonsense'), {}, '认不出来 = 不筛,不许抛错');
  assert.deepEqual(LEDGER_CATEGORIES.map((c) => c.key), ['deposit', 'withdraw', 'game', 'vip', 'other']);
});

test('类型分组接线:玩家接口与后台账变都从 ledgerCategorySpec 取,不许各写一份', () => {
  const player = code('src/app/api/wallet/history/route.ts');
  assert.match(player, /ledgerCategoryFilter\(sp\.get\('type'\)\)/, '玩家「交易记录」没走共用分组');
  assert.doesNotMatch(player, /const CATEGORY\b/, '玩家接口里又写回了一份分组表');
  assert.match(code('src/lib/adminMemberLedger.ts'), /ledgerCategoryFilter\(args\.category\)/, '后台会员账变没走共用分组');
});

// ── 返水「已到账」:只算真正进了余额的 ──────────────────────────────────────

test('返水到账 reason:现行只有领取,另加三种存量;不含礼金', () => {
  assert.ok(REBATE_CREDIT_REASONS.includes('rebate_claim'), '漏了玩家领取 —— 现行唯一的入账方式');
  for (const legacy of ['rebate', 'rakeback', 'rakeback_claim']) {
    assert.ok(REBATE_CREDIT_REASONS.includes(legacy), `漏了存量入账 ${legacy}`);
  }
  assert.ok(!REBATE_CREDIT_REASONS.includes('vip_reward'), '礼金混进了返水 —— 资金汇总里礼金单独一行,会算两次');
});

test('返水到账接线:资金汇总只认会员余额账户上 REBATE_CREDIT_REASONS 的分录', () => {
  const body = regionFrom(read('src/lib/adminMemberFunds.ts'), 'async function rebateCreditedCents', '\n}\n', '返水到账');
  assert.match(body, /type: 'USER'/, '没限定会员余额账户 —— 计提用的待结算账户也会被算进来');
  assert.match(body, /REBATE_CREDIT_REASONS\.map/, '返水 reason 清单不是从共用口径取的');
});

// ── 备注 ────────────────────────────────────────────────────────────────────

test('备注:只取给人看的那句话,认不出来返回 null(页面显示「—」)', () => {
  assert.equal(ledgerNoteOf({ reason: 'admin_adjust', opReason: '补发活动奖励' }), '补发活动奖励');
  assert.equal(ledgerNoteOf({ reason: 'withdrawal_rejected', rejectNote: '收款地址有误' }), '收款地址有误');
  assert.equal(ledgerNoteOf({ reason: 'deposit_reversed', reverseNote: '银行拒付' }), '银行拒付');
  assert.equal(ledgerNoteOf({ reason: 'vip_reward', rewardType: 'WEEKLY', periodKey: '2026-W40' }), '周礼金 · 2026-W40');
  assert.equal(ledgerNoteOf({ reason: 'vip_reward', rewardType: 'LEVEL_UP' }), '升级礼金');
  assert.equal(ledgerNoteOf({ reason: 'admin_adjust', opReason: '   ' }), null, '空白原因不算备注');
  assert.equal(ledgerNoteOf({ reason: 'rebate_claim', amount: 100 }), null);
  assert.equal(ledgerNoteOf(null), null);
});

// ── 资金汇总一列 ────────────────────────────────────────────────────────────

test('资金汇总:平台输赢 = 总投注 − 派彩,恒等于玩家端净输赢的相反数', () => {
  const money = { stakeCents: 10_000_00n, payoutCents: 9_600_00n, netCents: -400_00n, depositCents: 5_000_00n, completedWithdrawalCents: 1_200_00n };
  const col = fundsColumn({ money, effectiveBetCents: 9_000_00n, rebateCreditedCents: 80_00n, vipRewardCents: 50_00n });
  assert.equal(col.platformWinLossCents, 400_00n);
  assert.equal(col.platformWinLossCents, -money.netCents, '平台输赢与玩家端净输赢不是相反数 —— 两边会对不上');
  assert.equal(col.totalBetCents, money.stakeCents);
  assert.equal(col.withdrawalCents, money.completedWithdrawalCents);
  assert.equal(col.depositCents, money.depositCents);
});

test('资金汇总的行表覆盖每一个指标,且只有这七个(当前余额单独一行)', () => {
  const keys = FUNDS_ROWS.map((r) => r.key).sort();
  const sample: FundsColumn = fundsColumn({
    money: { stakeCents: 0n, payoutCents: 0n, netCents: 0n, depositCents: 0n, completedWithdrawalCents: 0n },
    effectiveBetCents: 0n, rebateCreditedCents: 0n, vipRewardCents: 0n,
  });
  assert.deepEqual(keys, Object.keys(sample).sort(), '有指标算了却没画出来,或画了一行没人算');
  assert.deepEqual(FUNDS_ROWS.map((r) => r.label), ['充值', '提款', '返水', '总投注', '有效投注', 'VIP 礼金', '平台输赢']);
});

test('三处共用一份钱的口径:资金汇总、风险画像、玩家端「我的数据」都调 memberMoneyTotals', () => {
  // 2026-10-04:资金汇总改成批量(列表一页、详情一个人都调 `memberFundsColumns`),核心跟着批量化。
  assert.match(code('src/lib/adminMemberFunds.ts'), /memberMoneyTotalsMany\(tenant, userIds, window\)/, '资金汇总没走共用核心');
  assert.match(code('src/lib/playerStats.ts'), /memberMoneyTotals\(tenant, userId, window\)/, '玩家端「我的数据」没走共用核心');
  const risk = regionFrom(read('src/lib/riskProfile.ts'), 'export async function getRiskProfile', '\n}\n', '风险画像');
  assert.match(risk, /memberMoneyTotals\(tenant, userId,/, '风险画像没走共用核心 —— 累计提现 / 总投注会与资金汇总对不上');
  assert.match(risk, /withdrawnUsd: Math\.round\(withdrawnCents\)/);
  assert.match(risk, /const withdrawnCents = Number\(money\.completedWithdrawalCents\)/, '风险画像的累计提现没读共用核心');
  assert.match(risk, /wageredUsd: Math\.round\(Number\(money\.stakeCents\)\)/, '风险画像的总投注没读共用核心');
  assert.doesNotMatch(code('src/lib/riskProfile.ts'), /wageredPoints/, '风险画像又读回了只算自研与六合彩的 wageredPoints');
  assert.doesNotMatch(risk, /status: \{ in: \['PENDING', 'COMPLETED'\] \}/, '风险画像又把审核中的提现算进累计提现了');
});

test('共用核心:已完成提现只认 COMPLETED,三个游戏来源都在', () => {
  const src = code('src/lib/memberMoneyTotals.ts');
  assert.match(src, /type: 'WITHDRAWAL', status: 'COMPLETED'/, '提现不是只算已完成');
  for (const m of ['gameRound', 'providerTransaction', 'lotteryBet', 'depositOrder', 'transaction']) {
    assert.ok(src.includes(`prisma.${m}.`), `共用核心漏了 ${m} 这一源`);
  }
});

// ── 账变:余额按整个账户累加,时间窗只筛输出行 ─────────────────────────────

test('账变时间筛选:加在窗口函数外面 —— 筛完「变动后余额」仍从第一笔累加', () => {
  const fn = regionFrom(read('src/lib/ledger.ts'), 'export async function getUserLedgerHistory', '\n}\n', '账变查询');
  const cte = regionFrom(fn, 'WITH ap AS (', '\n    )', '账变窗口');
  assert.doesNotMatch(cte, /createdAt" >=|createdAt" </, '时间条件进了窗口函数里 —— 余额会从窗口起点算起,全部算错');
  assert.match(fn, /WHERE TRUE \$\{typeSql\} \$\{reasonSql\} \$\{fromSql\} \$\{toSql\}/, '时间条件没加在外层');
  assert.match(fn, /Math\.min\(Math\.max\(opts\.limit \?\? 20, 1\), opts\.maxLimit \?\? 100\)/, '默认每页上限不再是 100');
});

test('账变一行:变动前余额 = 变动后余额 − 变动金额', () => {
  const body = regionFrom(read('src/lib/adminMemberLedger.ts'), 'async function toRows', '\n}\n', '账变行');
  assert.match(body, /balanceBeforeCents: it\.balanceAfter - it\.amount/);
  assert.match(body, /kind: ledgerKindLabel\(it\.type, it\.metadata\)/, '类型名不是共用的 ledgerKindLabel');
  assert.match(body, /note: ledgerNoteOf\(it\.metadata\)/, '备注不是共用的 ledgerNoteOf');
});

test('打款失败退回:不再落到兜底「调整」', () => {
  assert.match(code('src/lib/ledger.ts'), /if \(reason === 'payout_failed'\) return '打款失败退回';/);
});

// ── 导出 ────────────────────────────────────────────────────────────────────

test('导出 CSV:与页面同列同序,金额纯数字,负数仍是数字,开头带 BOM', () => {
  const csv = memberLedgerCsv([
    {
      createdAt: '2026-10-03T02:00:00.000Z', kind: '管理员调整', amountCents: -1234n,
      balanceBeforeCents: 5000n, balanceAfterCents: 3766n, refKind: 'other', refValue: null,
      status: 'COMPLETED', note: '=cmd 误操作',
    },
  ], 480);
  assert.ok(csv.startsWith('﻿'), '没有 BOM —— Excel 打开中文是乱码');
  const [header, row] = csv.slice(1).split('\r\n');
  assert.equal(header, '时间(UTC+8),类型,变动金额,变动前余额,变动后余额,关联单号,状态,备注,币种');
  const cells = row.split(',');
  assert.equal(cells[0], '2026-10-03 10:00:00', '时间没按站点时区');
  assert.equal(cells[2], '-12.34', '负数金额被转成了文本(前置单引号)或带了货币符号');
  assert.equal(cells[3], '50.00');
  assert.equal(cells[6], '已完成');
  assert.equal(cells[7], "'=cmd 误操作", '备注是运营手填的,公式开头必须中和');
  assert.equal(cells[8], 'USD');
});

test('导出上限与注单导出同一个数,接口超限拒绝而不截断', () => {
  assert.equal(MEMBER_LEDGER_EXPORT_MAX, 20_000);
  const body = regionFrom(read('src/lib/adminMemberLedger.ts'), 'export async function exportMemberLedger', '\n}\n', '账变导出');
  assert.match(body, /if \(probe\.total > MEMBER_LEDGER_EXPORT_MAX\) throw new MemberLedgerExportTooLargeError/);
});

test('状态文字与 STATUS_TAGS 注册表逐项一致(页面画的标签与 CSV 写的是同一句话)', () => {
  const reg = read('src/components/admin/index.tsx');
  for (const [key, text] of Object.entries(MEMBER_LEDGER_STATUS_TEXT)) {
    const m = new RegExp(`\\n\\s+${key}: \\{ color: '[a-z]+', text: '([^']+)' \\}`).exec(reg);
    assert.ok(m, `STATUS_TAGS 里找不到 ${key}`);
    assert.equal(text, m![1], `${key}:CSV 写「${text}」而页面标签是「${m![1]}」`);
  }
});

// ── 隔离与权限 ──────────────────────────────────────────────────────────────

test('账变 / 资金汇总:会员先按会话里的租户查归属再取数', () => {
  assert.match(code('src/lib/adminMemberLedger.ts'), /where: \{ id: userId, tenantId \}/, '会员归属没按租户查');
  for (const f of ['src/app/api/admin/member-ledger/route.ts', 'src/app/api/admin/member-ledger/export/route.ts', 'src/app/api/admin/member-ledger/members/route.ts']) {
    assert.match(code(f), /adminScope\('transactions\.view', \{ tenantOnly: true \}\)/, `${f} 的权限不是「查看交易」`);
  }
  const fs = code('src/app/api/admin/users/[id]/funds-summary/route.ts');
  assert.match(fs, /adminScope\('users\.view', \{ tenantOnly: true \}\)/);
  assert.match(fs, /memberOfTenant\(tenant\.id, params\.id\)/, '资金汇总没先查会员归属');
});

test('选人框不按邮箱搜(没有「查看用户」权限的人不能拿邮箱试出谁是会员)', () => {
  const body = regionFrom(read('src/lib/adminMemberLedger.ts'), 'export async function searchMembers', '\n}\n', '选人框');
  assert.doesNotMatch(body, /email/, '选人框按邮箱搜了');
});

// ── 邮箱:打码 + 查看留痕 ───────────────────────────────────────────────────

test('邮箱:列表只下发打码值,完整邮箱只经「查看」接口,且先写审计再返回', () => {
  const list = code('src/lib/adminUserList.ts');
  assert.match(list, /emailMasked: maskEmail\(u\.email\)/);
  assert.doesNotMatch(list, /\bemail: u\.email\b/, '列表接口下发了完整邮箱');
  const route = code('src/app/api/admin/users/[id]/email/route.ts');
  assert.match(route, /writeAudit\(\{/, '查看完整邮箱没留痕');
  assert.doesNotMatch(route, /writeAuditBestEffort/, '查看个人数据的审计不许「尽力而为」—— 写不进去就不给');
  assert.ok(route.indexOf('writeAudit({') < route.indexOf('jsonOk({ email: user.email })'), '先返回了明文、后写审计');
  assert.match(route, /export async function POST/, '查看邮箱用了 GET —— 明文会进浏览器历史与中间层缓存');
});

// ── 用户详情:两个页签 + 入口 ───────────────────────────────────────────────

test('用户详情:两个页签,概览里有资金汇总与「查看账变」,按权限显隐', () => {
  const d = code('src/app/admin/users/Profile360Drawer.tsx');
  assert.match(d, /key: 'overview', label: '概览'/);
  assert.match(d, /key: 'profile', label: '画像与明细'/);
  const overview = regionFrom(d, "key: 'overview', label: '概览'", "key: 'profile', label: '画像与明细'", '概览页签');
  assert.match(overview, /<MemberFundsSummary userId=\{userId\} open=\{open\} \/>/, '概览里没有资金汇总');
  assert.match(overview, /\{canViewLedger && userId && \(/, '「查看账变」没按权限显隐');
  assert.match(overview, /href=\{`\/admin\/member-ledger\?userId=\$\{encodeURIComponent\(userId\)\}`\}/, '「查看账变」没带上这个会员');
  assert.match(code('src/app/admin/users/page.tsx'), /const canViewLedger = hasPermission\(op, 'transactions\.view'\)/);
});

test('会员账变在「资金管理」菜单里,紧挨「交易记录」', () => {
  const src = read('src/lib/permissions.ts');
  const tx = src.indexOf("{ path: '/admin/transactions', label: '交易记录'");
  const ml = src.indexOf("{ path: '/admin/member-ledger', label: '会员账变', perm: 'transactions.view', group: 'txn' }");
  assert.ok(tx > 0 && ml > tx, '「会员账变」不在菜单里,或不在「交易记录」后面');
  assert.ok(!src.slice(tx + 1, ml).includes("{ path: '"), '「会员账变」与「交易记录」之间插了别的菜单');
});

test('会员账变页未选会员时是选人框,不是列表 —— 对 admin-design「进页即加载」的**有意偏离**,别改回去', () => {
  // 每一行的变动前 / 后余额要从这个会员的第一笔流水累加,没有会员就算不出来(PRD 2026-10-03 §10,
  // PO 2026-10-03 定在 `.claude/rules/admin-design.md` 列表页第 2 条加例外)。「照规范改成进页就列全租户」
  // 会得到一张没有余额列、或余额全错的表 —— 这条断言就是为了让那次「顺手统一」当场红。
  const c = code('src/app/admin/member-ledger/MemberLedgerClient.tsx');
  assert.match(c, /\{!member \? \(\s*<AdminEmpty text="账变按会员查看/, '未选会员时不再是选人提示');
  assert.match(code('src/app/api/admin/member-ledger/route.ts'), /if \(!userId\) return jsonError\('请先选择会员', 400\);/,
    '接口不再要求会员 —— 有人把它改成了全租户账变');
});
