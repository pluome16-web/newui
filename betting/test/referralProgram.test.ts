import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Tenant } from '@prisma/client';
import {
  referralProgramState, referralEntryVisible,
  DEFAULT_REFERRAL_MIN_CLAIM_CENTS, DEFAULT_MILESTONE_WAGERING, DEFAULT_MILESTONE_EXPIRY_DAYS,
  referralMinClaimCents, referralMilestoneWageringMultiplier, referralMilestoneExpiryDays,
} from '../src/lib/referralConfig';
import { registeredLabel } from '../src/lib/analyticsSpec';
import { REFERRAL_CODE_INVALID_MSG, REFERRAL_CODE_MALFORMED_MSG } from '../src/lib/referralCodeSpec';
import { regionFrom } from './sliceAt';

// 推广计划的三档状态 → 玩家端说真话(2026-09-11,返佣盘点 #2)。
//
// 缺陷原形:没配返佣(本机库 6 个租户里 5 个)或运营关了开关的站点,推广页照样写
// 「享受好友投注带来的持续返佣」、摆着推广链接与二维码 —— 玩家照着拉人,一分都不会有。
// PO 批的方案:**从没配过 → 入口整项隐藏**(直链进来给兜底说明);
// **已关闭 → 保留页面**,顶部说明「已暂停,已有佣金照常领取」,收起推广链接与里程碑。
// 口径喂真数据跑(纪律 ②ˣ);入口按落点**各钉一条**(②⁷ + 玩家端规范「按屏宽形态拆开钉」)。

const ROOT = join(__dirname, '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const code = (s: string) => s.split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).join('\n');
const tenantWith = (loyalty: Record<string, unknown>) => ({ config: { loyalty } } as unknown as Tenant);
const MILESTONE = [{ invites: 5, rewardCents: 1000 }];

test('推广计划三档:从没配过 / 已暂停 / 在跑', () => {
  assert.equal(referralProgramState(null), 'unconfigured');
  assert.equal(referralProgramState(tenantWith({})), 'unconfigured');
  assert.equal(referralProgramState(tenantWith({ referralEnabled: false })), 'unconfigured',
    '没配过又关了开关 —— 仍然是「没有推广计划」,不是「暂停」(没有可领的佣金,不该留入口)');
  assert.equal(referralProgramState(tenantWith({ referralLevels: [500] })), 'on');
  assert.equal(referralProgramState(tenantWith({ referralCommissionBps: 300 })), 'on', '单级旧字段仍算配过');
  assert.equal(referralProgramState(tenantWith({ referralLevels: [500], referralEnabled: false })), 'off');
  assert.equal(referralProgramState(tenantWith({ referralMilestones: MILESTONE })), 'on', '只配了里程碑也是在跑');
  assert.equal(referralProgramState(tenantWith({ referralMilestones: MILESTONE, referralEnabled: false })), 'off');
});

test('**入口只在「从没配过」时藏** —— 已暂停的仍要能进去领已算出的佣金', () => {
  assert.equal(referralEntryVisible(tenantWith({})), false);
  assert.equal(referralEntryVisible(tenantWith({ referralLevels: [500], referralEnabled: false })), true,
    '关掉开关就把入口藏了 —— 待领的佣金从此没有门');
  assert.equal(referralEntryVisible(tenantWith({ referralLevels: [500] })), true);
});

test('个人中心菜单:桌面左菜单与移动端列表都走同一个过滤函数(各钉一条)', () => {
  const src = code(read('src/components/aurora/MemberMenu.tsx'));
  const fn = regionFrom(src, 'export function visibleMemberNav', 'export function isMemberItemActive', '菜单过滤函数');
  assert.match(fn, /it\.href !== '\/referral' \|\| view\.referralVisible/, '过滤函数没按推广开关项过滤');
  const desktop = regionFrom(src, 'export function MemberMenu(', 'export function MemberList(', '桌面左菜单');
  assert.match(desktop, /visibleMemberNav\(badges\)\.map/, '桌面左菜单没走过滤函数');
  // 勘误(2026-09-21 NFGG):手机那一半改成了按设计稿分组(账户 / 安全 / 推广 / 客服 / 设置),
  // 不再整表铺,所以它不调 `visibleMemberNav`。**但「推广给不给看」这道闸必须与桌面同一个** ——
  // 设计稿那一版用的是 `referral.programState !== 'never'`(另一套口径):租户关掉推广时
  // 桌面没有这一项、手机还留着,而两端代码单看都对。这里钉住两端用同一个字段。
  const mobile = regionFrom(src, 'export function MemberList(', null, '移动端分组列表');
  assert.match(mobile, /\{badges\.referralVisible && /, '手机端「推广」那一组没有用与桌面同一道闸(badges.referralVisible)');
  assert.doesNotMatch(mobile, /programState !== 'never' && <div>/, '手机端「推广」又按 programState 判显隐了 —— 那是另一套口径');
  assert.doesNotMatch(desktop + mobile, /\{MEMBER_NAV\.map\(/, '又直接渲染整张导航表了 —— 一端藏了另一端还在');
});

test('两个外壳都按同一个判定给菜单喂「显不显示推广」(桌面外壳与移动端账户页各一条)', () => {
  for (const f of ['src/app/(member)/layout.tsx', 'src/app/(member)/account/page.tsx']) {
    assert.match(code(read(f)), /referralVisible: referralEntryVisible\(tenant\)/, `${f} 没按统一判定喂菜单`);
  }
});

test('头像下拉:顶栏按同一个判定传 showReferral,下拉按它过滤', () => {
  assert.match(code(read('src/components/aurora/TopBar.tsx')), /showReferral=\{referralEntryVisible\(tenant\)\}/,
    '顶栏没把统一判定传给头像下拉');
  const um = code(read('src/components/aurora/UserMenu.tsx'));
  assert.match(um, /MENU\.filter\(\(e\) => e\.href !== '\/referral' \|\| showReferral\)/, '头像下拉没按开关过滤');
  assert.match(um, /\{items\.map\(\(e\) =>/, '头像下拉仍在渲染未过滤的整张表');
});

test('推广页:接口给出档位 · 没配过只给兜底说明 · 已暂停时收起推广链接与里程碑', () => {
  assert.match(code(read('src/app/api/account/referrals/route.ts')), /programState: referralProgramState\(tenant\)/,
    '接口没把推广计划的档位发给页面 —— 页面只能照旧招揽');
  const page = code(read('src/app/(member)/referral/ReferralClient.tsx'));
  assert.match(page, /if \(data\.programState === 'unconfigured'\) \{/, '没配过的站点没有兜底分支');
  assert.match(page, /本站暂未开放推广返佣/);
  assert.match(page, /const paused = data\.programState === 'off'/);
  assert.match(page, /推广返佣已暂停/, '已暂停时没有说明');
  assert.match(page, /\{!paused && \(\s*<Card title="我的推广链接">/, '已暂停时推广链接还摆着');
  assert.match(page, /\{!paused && data\.milestones\.length > 0 && \(/, '已暂停时里程碑还摆着');
  const head = code(read('src/app/(member)/referral/page.tsx'));
  assert.match(head, /subtitle=\{subtitleOf\(referralProgramState\(tenant\)/, '页头副标题没跟着档位走');
  assert.match(head, /if \(state === 'unconfigured'\) return '本站暂未开放推广返佣'/);
});

// ── 返佣盘点 #7–#19 跟进(2026-09-14,PO 按推荐批)────────────────────────────

test('#10 **推广页的钱只有一个写法**:待结算金额后面不再挂「USD」', () => {
  const page = code(read('src/app/(member)/referral/ReferralClient.tsx'));
  const pending = regionFrom(page, '{formatUsd(data.pendingUsd)}', '</p>', '推广页 · 待结算金额');
  assert.doesNotMatch(pending, />USD</, '待结算金额后面又挂了「USD」—— 与 $ 重复,同一个数两种写法');
});

test('#10 **领取成功的提示走 formatUsd**(原来是「已领取 12.34 USD」)', () => {
  const page = code(read('src/app/(member)/referral/ReferralClient.tsx'));
  assert.match(page, /claimed \?\? \[\]\)\.map\(\(c: \{ amount: string; currency: string \}\) => formatUsd\(c\.amount\)\)/,
    '领取成功提示没走 formatUsd');
});

// 盘点 #10 点名的是「三种写法」,第一轮只改了待结算与领取提示两处,实机才看见累计卡与明细仍是
// 「4.50」「+0.80 USD」。以下三处按落点各钉一条(纪律 ②⁷),合成一条的话漏改一处照样绿。
test('#10 「累计返佣」卡走 formatUsd,不再单列币种', () => {
  const page = code(read('src/app/(member)/referral/ReferralClient.tsx'));
  const card = regionFrom(page, 'data.earningsTotals.map((t) =>', '</Card>', '推广页 · 累计返佣卡');
  assert.match(card, /\{formatUsd\(t\.total\)\}/, '累计返佣卡没走 formatUsd');
  assert.doesNotMatch(card, />\{t\.currency\}</, '累计返佣卡又单列了币种 —— 与 $ 重复');
});

test('#10 佣金明细 · 按天列表走 formatUsd,不再挂币种', () => {
  // 2026-09-17 明细改为按天一行(PO 9A),两端同一个列表 —— 原「手机卡片流 / 电脑表格」两条合成这一条,
  // 金额口径不变:一律 formatUsd,不挂币种。
  const page = code(read('src/app/(member)/referral/ReferralClient.tsx'));
  // 勘误(2026-09-23,PRD 2026-09-23-pc-nfgg-desktop):电脑端「佣金明细」卡按原型在标题右侧带一行小字(`extra`),起点锚点去掉了收尾的 `>`。
  const list = regionFrom(page, '<Card title="佣金明细"', 'data.earningsNext && <MoreButton', '推广页 · 佣金明细');
  assert.match(list, /\+\{formatUsd\(e\.amount\)\}/, '佣金明细当天合计没走 formatUsd');
  assert.match(list, /\+\{formatUsd\(c\.amount\)\}/, '佣金明细各大类没走 formatUsd');
  assert.doesNotMatch(list, /currency/, '佣金明细又挂了币种');
});


test('第 1 条(PO 定 A)**注册框的提示不许说「清空 = 不绑上级」** —— 清空后仍按推广来源回落', () => {
  for (const [name, msg] of [['邀请码不存在', REFERRAL_CODE_INVALID_MSG], ['邀请码格式不对', REFERRAL_CODE_MALFORMED_MSG]] as const) {
    assert.match(msg, /清空这一栏/, `${name}那句没告诉玩家清空也能继续注册`);
    assert.doesNotMatch(msg, /不绑|没有邀请码可以清空/, `${name}那句又暗示「清空就不绑上级」—— 与来源回落的实际行为相反`);
  }
  const kb = read('docs/knowledge-base-player.md');
  assert.doesNotMatch(kb, /清空 = 不绑定上级/, '知识库又写回「清空 = 不绑定上级」—— AI 客服会拿错的规则回答玩家');
  assert.match(kb, /清空并不等于「不要上级」/, '知识库没说清清空之后仍可能按推广来源绑定');
});

test('#12 **返佣设置表单的默认值只引用 referralConfig 那一份**', () => {
  const form = code(read('src/app/admin/referrals/ReferralSettingsForm.tsx'));
  // 2026-09-17:「建议比例 5%」随旧的按净亏计佣退役(新规则比例无默认值,运营必须填),不在这张清单里了。
  for (const name of ['DEFAULT_REFERRAL_MIN_CLAIM_CENTS', 'DEFAULT_MILESTONE_WAGERING', 'DEFAULT_MILESTONE_EXPIRY_DAYS']) {
    assert.match(form, new RegExp(`\\b${name}\\b[^\\n]*\\)`), `表单没用 ${name} —— 又在自己抄默认值`);
  }
  assert.doesNotMatch(form, /DEFAULT_REFERRAL_BPS\s*=\s*\d/, '表单又抄了一份默认比例');
  assert.doesNotMatch(form, /useState\((1|30)\)|useState<number>\(1\)|useState<number\[\]>\(\[5\]\)/, '表单初值又写成了字面数字');
  assert.doesNotMatch(form, /\|\| 30\)|: 1,\n|: 30,\n/, '表单回填 / 保存的兜底又写成了字面数字');
  // 服务端读取函数与表单是同一个数(喂真配置跑一遍,纪律 ②ˣ)
  const empty = tenantWith({});
  assert.equal(referralMinClaimCents(empty), BigInt(DEFAULT_REFERRAL_MIN_CLAIM_CENTS));
  assert.equal(referralMilestoneWageringMultiplier(empty), DEFAULT_MILESTONE_WAGERING);
  assert.equal(referralMilestoneExpiryDays(empty), DEFAULT_MILESTONE_EXPIRY_DAYS);
});

test('#13 **注册事件分三档**:经邀请码 / 经推广来源回落 / 直接注册', () => {
  assert.equal(registeredLabel({ referred: false }), '直接注册');
  assert.equal(registeredLabel({ referred: true, referredVia: 'code' }), '经邀请码注册');
  assert.equal(registeredLabel({ referred: true, referredVia: 'lastTouch' }), '经推广来源回落注册');
  // 2026-08-05 之前的事件没有 referredVia,那时还没有回落,有上级一律是经邀请码
  assert.equal(registeredLabel({ referred: true }), '经邀请码注册');
  const q = code(read('src/lib/analyticsQuery.ts'));
  assert.match(q, /case 'user\.registered': return registeredLabel\(p\);/, '行为数据明细没接三档摘要');
});
