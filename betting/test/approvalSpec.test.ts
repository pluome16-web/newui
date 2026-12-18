import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contentHashOf } from '../src/lib/promoRules';
import {
  ALWAYS_ON_ACTION_KEYS, APPROVAL_ACTIONS, APPROVAL_ACTION_KEYS, APPROVAL_EXPIRY_MS, APPROVAL_EXECUTING_TIMEOUT_MS,
  DEFAULT_REQUIRED_APPROVERS, MIN_APPROVERS_TO_ENABLE,
  actionLabel, alwaysOnFloorOk, approvePermissionOf, isAlwaysOnAction, submitPermissionOf,
  approvalGate, canEnableApprovals, canReduceApprovers, cancelScopeOnConfigChange, requirementsFeasible,
  dedupeKeyOf, isControlWeakened, needsApproval, parseApprovalConfig, payloadHashOf,
  requiredFor, staleVerdict, ALWAYS_REQUIRED_ACTIONS, isAlwaysRequired, storedRequiredFor,
} from '../src/lib/approvalSpec';

// 统一审批闸的口径守卫。
//
// 这一层的每条判定错了都**不报错**,只是让闸看起来在守、其实拦不住谁 ——
// 或者反过来,把一个租户永久锁死。所以下面断的不是「能不能跑」,是「拦没拦住那件事」。

const cfgOn = (required: Record<string, number> = {}) =>
  parseApprovalConfig({ enabled: true, required });
const cfgOff = () => parseApprovalConfig({ enabled: false, required: {} });

// ── 开关解析:显式 0 与「缺失」必须是两件事 ──────────────────────────────────
test('缺字段 = 平台默认,不是 0 —— 反了的话新加的动作类型会默认不需要审批', () => {
  const cfg = parseApprovalConfig({ enabled: true, required: {} });
  for (const key of APPROVAL_ACTION_KEYS) {
    assert.equal(requiredFor(cfg, key), DEFAULT_REQUIRED_APPROVERS, `${key} 缺字段时没回落到默认`);
  }
});

test('显式 0 = 该类不需要审批(与「缺失」区分开)', () => {
  const cfg = cfgOn({ 'user.adjust': 0 });
  assert.equal(needsApproval(cfg, 'user.adjust'), false);
  assert.equal(needsApproval(cfg, 'withdrawal.approve'), true, '别的类不该被连坐');
});

// 这条 8-02 当场抓到过一个真缺陷:原实现 `Number(v)`,而 `Number(null)` 与 `Number('')`
// 都是 0 —— 0 在本口径里的含义是「不需要审批」。也就是配置里一个 null 会**静默关掉那类闸**。
test('**非法值一律回落默认,绝不许算成 0** —— 0 的含义是「不需要审批」', () => {
  const bad: Record<string, unknown> = {
    'user.adjust': -3, 'promo.activate': 'x', 'withdrawal.approve': null, 'deposit.manualCredit': '',
  };
  const cfg = parseApprovalConfig({ enabled: true, required: bad });
  for (const key of APPROVAL_ACTION_KEYS) {
    assert.equal(requiredFor(cfg, key), DEFAULT_REQUIRED_APPROVERS,
      `${key}=${JSON.stringify(bad[key])} 被当成了合法值,该类审批闸被静默关闭`);
    assert.equal(needsApproval(cfg, key), true, `${key} 的闸没了`);
  }
});

test('合法的数字串照收(配置面走 JSON,前端可能传 "2")', () => {
  const cfg = parseApprovalConfig({ enabled: true, required: { 'user.adjust': '2', 'promo.activate': 0, 'withdrawal.approve': '0' } });
  assert.equal(requiredFor(cfg, 'user.adjust'), 2);
  assert.equal(requiredFor(cfg, 'promo.activate'), 0, '显式数字 0 仍然要认');
  assert.equal(requiredFor(cfg, 'withdrawal.approve'), 0, '显式字符串 "0" 也要认');
});

test('**总开关关着时一切都是 0** —— 这是「关掉就跟今天完全一样」的唯一依据(固定开启的那几类除外)', () => {
  const cfg = parseApprovalConfig({ enabled: false, required: { 'user.adjust': 3 } });
  // 勘误(2026-09-20,T15):原来这里断的是「**每一类**都是 0」。`lottery.void` 起有了
  // **固定开启**这一档(不读总开关),所以判据拆成两半 —— 合起来仍然覆盖每一个 key,
  // 少写一半的形态是「新加一个固定开启的动作,而没有人验它关着总开关时还要不要人批」。
  let alwaysOn = 0;
  for (const key of APPROVAL_ACTION_KEYS) {
    if (isAlwaysOnAction(key)) {
      assert.ok(requiredFor(cfg, key) >= 1, `${key} 是固定开启的一类,总开关关着也必须 ≥ 1 人批`);
      alwaysOn++;
      continue;
    }
    assert.equal(requiredFor(cfg, key), 0, `${key} 在总开关关着时应当是 0`);
  }
  assert.ok(alwaysOn > 0, '一个固定开启的动作都没有 —— 上面那半个循环在空转');
});

test('固定开启:配置里写 0 / 负数 / 缺字段,有效人数一律回落到 1(总开关开着关着都一样)', () => {
  for (const key of ALWAYS_ON_ACTION_KEYS) {
    for (const enabled of [true, false]) {
      for (const raw of [0, -3, undefined, null, '']) {
        const cfg = parseApprovalConfig({ enabled, required: { [key]: raw } });
        assert.ok(requiredFor(cfg, key) >= 1,
          `${key}(总开关 ${enabled ? '开' : '关'},配置写 ${String(raw)})算出来是 ${requiredFor(cfg, key)} —— 一个人就能整期退款了`);
        assert.equal(needsApproval(cfg, key), true);
      }
      // 调高照常生效(固定开启不是「锁死 1 人」)
      assert.equal(requiredFor(parseApprovalConfig({ enabled, required: { [key]: 3 } }), key), 3);
    }
  }
  assert.ok(ALWAYS_ON_ACTION_KEYS.length > 0, '固定开启清单是空的 —— 这一组在空转');
});

test('固定开启:保存时不许调成 0(判的是配置里写的那个数,不是算出来的有效值)', () => {
  for (const key of ALWAYS_ON_ACTION_KEYS) {
    const bad = alwaysOnFloorOk(parseApprovalConfig({ enabled: true, required: { [key]: 0 } }));
    assert.equal(bad.ok, false, `${key} 被允许调成 0`);
    assert.match(bad.reason!, /至少要 1 个人/, '拒绝文案要说清「至少 1 个人」,否则运营不知道该填几');
    assert.match(bad.reason!, new RegExp(actionLabel(key)), '拒绝文案要点名是哪一类');
    assert.equal(alwaysOnFloorOk(parseApprovalConfig({ enabled: true, required: { [key]: 1 } })).ok, true);
    assert.equal(alwaysOnFloorOk(parseApprovalConfig({ enabled: false, required: { [key]: 3 } })).ok, true, '调高照样允许,总开关关着也一样');
  }
});

test('固定开启:非固定开启的那几类,调成 0 仍然允许(这道闸不许误伤别人)', () => {
  const cfg = parseApprovalConfig({ enabled: true, required: Object.fromEntries(
    APPROVAL_ACTION_KEYS.map((k) => [k, isAlwaysOnAction(k) ? 1 : 0]),
  ) });
  assert.equal(alwaysOnFloorOk(cfg).ok, true);
});

// ⚠️ **勘误(2026-09-18,批 3)**:这条原来断言「总开关关着时**一切**都是 0」。
// 那句话在当时是对的,现在只对**大多数**动作成立 —— PRD `2026-09-18-promo-p0-coverage.md`
// 推翻清单第 4 条明确改了这条语义:**活动自己配了「发放前人工审核」的那笔钱,
// 不受租户总开关影响**。原语义下的形态是:运营在积木台勾了审核、界面显示得好好的、
// 而租户没开总开关 → required=0 → **钱直接发出去,零报错** —— 典型假配置面。
//
// 所以这里拆成两条断言,**两个方向各钉一条**(合成一条的话,把 `ALWAYS_REQUIRED_ACTIONS`
// 清空照样绿,而那正是「审核被静默关掉」的形态)。
test('**总开关关着时,普通动作都是 0** —— 这是「关掉就跟今天完全一样」的依据', () => {
  const cfg = parseApprovalConfig({ enabled: false, required: { 'user.adjust': 3 } });
  for (const key of APPROVAL_ACTION_KEYS) {
    if (isAlwaysRequired(key)) continue;
    assert.equal(requiredFor(cfg, key), 0, `${key} 在总开关关着时不该还要审`);
  }
});

test('**总开关关着,活动发放审核仍然要审**(PRD §3.3C:活动自己要求的,不由总开关决定)', () => {
  const cfg = parseApprovalConfig({ enabled: false, required: {} });
  assert.ok(ALWAYS_REQUIRED_ACTIONS.length > 0, '不受总开关影响的动作清单是空的 —— 这道语义被拆掉了');
  for (const key of ALWAYS_REQUIRED_ACTIONS) {
    assert.ok(requiredFor(cfg, key) >= 1, `${key} 在总开关关着时被降成 0 —— 那笔钱会直接发出去`);
    assert.equal(needsApproval(cfg, key), true, `${key} 的闸没了`);
  }
});

test('**这一类的人数调不到 0**(调得到 0 = 一条静默关掉活动审核的路)', () => {
  // 运营仍可把人数**调高**,只是调不到 0 —— 与「显式 0 = 不要」那条通用口径刻意不同。
  const cfg = parseApprovalConfig({ enabled: true, required: { 'promo.applicationApprove': 0 } });
  assert.equal(requiredFor(cfg, 'promo.applicationApprove'), 1);
  const cfg2 = parseApprovalConfig({ enabled: true, required: { 'promo.applicationApprove': 2 } });
  assert.equal(requiredFor(cfg2, 'promo.applicationApprove'), 2);
});

// ── storedRequiredFor:回显存储值,不受总开关状态影响(T16,D-394) ─────────────
// 背景:总开关关掉后 `requiredFor` 把非固定类显示成 0(闸的有效语义),而运营重开总开关时
// 前端 `defaultsOnGateToggle` 会把"看起来是 0"的类别垫成默认 1 人 —— 如果这个 0 其实是
// "配过 2、只是被闸挡住了显示",原本配的 2 人就被悄悄压成了 1。`storedRequiredFor` 就是为了
// 让页面回显**真实存着的数字**,不受总开关状态污染。
test('**核心修复**:配过非默认人数时,关闸不许把存储值显示成 0(这是本单要防的降级路径)', () => {
  const cfg = parseApprovalConfig({ enabled: false, required: { 'user.adjust': 2 } });
  assert.equal(requiredFor(cfg, 'user.adjust'), 0, '有效值:总开关关着,这类动作现在不需要审(语义不该变)');
  assert.equal(storedRequiredFor(cfg, 'user.adjust'), 2, '存储值:配置里存的仍是 2,不该被总开关状态污染成 0');
});

test('总开关开着时,存储值与有效值(requiredFor)完全一致 —— 差异只在总开关关着的时候', () => {
  for (const enabled of [true]) {
    const cfg = parseApprovalConfig({ enabled, required: { 'user.adjust': 3, 'promo.activate': 0 } });
    for (const key of APPROVAL_ACTION_KEYS) {
      assert.equal(storedRequiredFor(cfg, key), requiredFor(cfg, key), `${key}:总开关开着时两者不该不一致`);
    }
  }
});

// D-394 裁定(方案 B):「从没配置过」与「显式存了默认值 1」在这一层本来就无法区分 ——
// `parseApprovalConfig` 缺失时已经回落成 `DEFAULT_REQUIRED_APPROVERS`(与 `requiredFor` 同一份
// 「别发明第二种心智」)。`storedRequiredFor` 不发明第二套语义,从没配过的类别回显 1,不是 0。
test('从没配置过的类别:存储值显示 1(=DEFAULT_REQUIRED_APPROVERS),不是 0 —— 这是既有设计,不是本单的新缺陷', () => {
  const cfg = parseApprovalConfig({ enabled: false, required: {} });
  for (const key of APPROVAL_ACTION_KEYS) {
    if (isAlwaysOnAction(key)) continue;
    assert.equal(storedRequiredFor(cfg, key), DEFAULT_REQUIRED_APPROVERS,
      `${key}:从没配过时存储值应为 ${DEFAULT_REQUIRED_APPROVERS}`);
  }
});

test('固定开启类:storedRequiredFor 与 requiredFor 行为一致(下限 1,不受本单改动影响)', () => {
  for (const key of ALWAYS_ON_ACTION_KEYS) {
    for (const enabled of [true, false]) {
      for (const raw of [0, -3, undefined, null, '']) {
        const cfg = parseApprovalConfig({ enabled, required: { [key]: raw } });
        assert.equal(storedRequiredFor(cfg, key), requiredFor(cfg, key),
          `${key}(enabled=${enabled}, raw=${String(raw)}):固定开启类的存储值应与有效值一致(都回落到下限 1)`);
        assert.ok(storedRequiredFor(cfg, key) >= 1, `${key} 的存储值跌破了下限 1`);
      }
      assert.equal(storedRequiredFor(parseApprovalConfig({ enabled, required: { [key]: 3 } }), key), 3, '调高照样如实回显');
    }
  }
});

test('显式配 0(非固定类):存储值与有效值(闸开着时)一致,都是 0 —— 这不是「从没配过」', () => {
  const cfg = parseApprovalConfig({ enabled: true, required: { 'user.adjust': 0 } });
  assert.equal(storedRequiredFor(cfg, 'user.adjust'), 0);
  assert.equal(requiredFor(cfg, 'user.adjust'), 0);
});

test('enabled 只认 true —— "true"/1/undefined 都当关(fail-safe 方向:默认不挡人)', () => {
  for (const v of ['true', 1, undefined, null]) {
    assert.equal(parseApprovalConfig({ enabled: v }).enabled, false, `enabled=${String(v)} 不该当成开`);
  }
});

// ── 注册表自洽 ──────────────────────────────────────────────────────────────
test('每个动作都登记了提交侧权限与目标类型(缺一个 = 那类动作提交时无权限闸)', () => {
  for (const a of APPROVAL_ACTIONS) {
    assert.ok(a.submitPermission.includes('.'), `${a.key} 的 submitPermission 不像权限键`);
    assert.ok(a.label.length > 0 && a.targetType.length > 0);
  }
  assert.equal(new Set(APPROVAL_ACTION_KEYS).size, APPROVAL_ACTION_KEYS.length, 'key 有重复');
});

test('**六合彩只有「封盘后作废」并进来了** —— 开奖审核仍是它自己那套(T15 改锚,不是放宽)', () => {
  // 勘误(2026-09-20,T15):原来这条断的是「**没有**任何 `lottery.` 开头的 key」,依据是
  // 用户 2026-08-02「不合并」的决定。那半个决定被 PRD
  // `docs/prd/2026-09-18-funds-entry-and-internal-control.md` §3.5 推翻:**封盘后作废并入**,
  // **开奖审核不并入**。所以判据从「一个都没有」改成「**恰好这一个**」——
  // 改成「至少有一个」或者直接删掉的话,下一个人顺手把开奖审核也并进来不会有任何东西红。
  assert.deepEqual(
    APPROVAL_ACTION_KEYS.filter((k) => k.startsWith('lottery.')).sort(), ['lottery.void'],
    '六合彩这边只许有「封盘后作废」一个审批动作;开奖审核(录号 / 复核)仍走 LotteryDraw.reviewedBy 那套',
  );
});

test('六合彩封盘后作废:批准权限是 `lottery.review`(不是 `approvals.review`)', () => {
  // 写死成 `approvals.review` 的形态是:六合彩复核员在开奖管理页点「确认作废」被 403,
  // 而他恰恰是唯一该批这一类的人(审批待办页的菜单权限他没有,进都进不去)。
  assert.equal(approvePermissionOf('lottery.void'), 'lottery.review');
  assert.equal(submitPermissionOf('lottery.void'), 'lottery.manage', '发起要的是「六合彩管理」,与页面上那颗按钮同一把');
});

test('固定开启(不读总开关)的动作恰好是四类:六合彩封盘后作废 + 活动发放审核 + 差错单复核关闭 + 商户出金登记', () => {
  // 勘误(合并 2026-09-20):原来这里断言「只有 lottery.void 是固定开启」。活动线(批 3)同期加了 `promo.applicationApprove`,
  // 语义同一档(活动自己要求审核的钱不能因租户没开总开关就直接发出去),合并时收成注册表 `alwaysOn` 这一列,所以清单是**两类**。
  // 仍然逐个点名、不放宽成「至少有一个」:再多一个被顺手标成固定开启的动作,这条要红。
  // ⚠️ 勘误(T30,2026-09-24):加了第三类 `recon.exceptionClose`——「登记为商户出金」不论金额一律双人,
  // 不看总开关(PRD §4.2:这是「把钱转出去」的判断型关闭),与前两类同一档。
  // ⚠️ 勘误(T10e,2026-09-28):加了第四类 `recon.merchantWithdrawalRegister`——登记生效等于「认下余额少掉的这笔」,
  // 与差错台「登记为商户出金」同一档(那一侧本来就不论金额一律双人),不能因租户没开总开关就退回一个人。
  const EXPECTED = ['lottery.void', 'promo.applicationApprove', 'recon.exceptionClose', 'recon.merchantWithdrawalRegister'];
  for (const k of EXPECTED) {
    assert.equal(isAlwaysOnAction(k), true, `${k} 应当是固定开启`);
    assert.ok(ALWAYS_ON_ACTION_KEYS.includes(k as never));
  }
  // 反向:别的动作不许被顺手标成固定开启 —— 那会让「关掉审批闸」对它们失效,
  // 而运营在页面上把开关拨到关之后会以为一切都直接执行了。
  for (const k of APPROVAL_ACTION_KEYS) {
    if (EXPECTED.includes(k)) continue;
    assert.equal(isAlwaysOnAction(k), false, `${k} 被标成了固定开启 —— 总开关对它失效了`);
  }
  assert.deepEqual([...ALWAYS_ON_ACTION_KEYS].sort(), [...EXPECTED].sort(), '固定开启清单与预期不一致');
  assert.equal(isAlwaysOnAction('lottery.voidX'), false, '认不出来的 key 不许当成固定开启(拼错一个字母不该凭空多一道闸)');
});

// ── 指纹与去重键 ────────────────────────────────────────────────────────────
test('payload 指纹键序无关 —— 否则前端字段顺序一变就成了「另一条请求」', () => {
  assert.equal(
    payloadHashOf({ a: 1, b: { c: 2, d: [3, 4] } }),
    payloadHashOf({ b: { d: [3, 4], c: 2 }, a: 1 }),
  );
});

test('数组顺序**有关**(收件人 [A,B] 与 [B,A] 是同一批,但 payload 里的顺序变化仍视为不同内容)', () => {
  assert.notEqual(payloadHashOf({ x: [1, 2] }), payloadHashOf({ x: [2, 1] }));
});

test('**与营销侧内容指纹是同一份实现** —— 两份稳定序列化会静默漂移', () => {
  const sample = { spec: { kind: 'deposit', tiers: [{ min: 1, pct: 50 }] }, n: null };
  assert.equal(payloadHashOf(sample), contentHashOf(sample),
    '审批闸与营销活动算出了不同的哈希:去重键与内容指纹会同时失灵,且不报错');
});

test('去重键:有目标用 id,没目标用 payloadHash(群发就是后者)', () => {
  const h = payloadHashOf({ title: 'x' });
  assert.equal(dedupeKeyOf('tx-1', h), 'id:tx-1');
  assert.equal(dedupeKeyOf(null, h), `hash:${h}`);
  assert.notEqual(dedupeKeyOf(null, h), dedupeKeyOf(null, payloadHashOf({ title: 'y' })),
    '两份不同内容的群发被当成同一件事,第二条会被误挡');
});

// ── 惰性过期 / 执行中断 ─────────────────────────────────────────────────────
const at = (msAgo: number) => new Date(Date.UTC(2026, 7, 2, 12) - msAgo);
const NOW = new Date(Date.UTC(2026, 7, 2, 12));

test('7 天整不算过期,超一毫秒才算(边界不能宽也不能严)', () => {
  const base = { status: 'PENDING', executingAt: null };
  assert.equal(staleVerdict({ ...base, createdAt: at(APPROVAL_EXPIRY_MS) }, NOW), null);
  assert.equal(staleVerdict({ ...base, createdAt: at(APPROVAL_EXPIRY_MS + 1) }, NOW)?.status, 'EXPIRED');
});

test('**EXECUTING 卡死会被判为 FAILED** —— 否则执行途中崩一次,这行永远不能批也不能重提', () => {
  const v = staleVerdict(
    { status: 'EXECUTING', createdAt: at(1000), executingAt: at(APPROVAL_EXECUTING_TIMEOUT_MS + 1) },
    NOW,
  );
  assert.equal(v?.status, 'FAILED');
  assert.match(v!.failReason, /执行中断/);
});

test('EXECUTING 未超时 = 仍在途,不许提前判死', () => {
  assert.equal(
    staleVerdict({ status: 'EXECUTING', createdAt: at(1000), executingAt: at(APPROVAL_EXECUTING_TIMEOUT_MS - 1) }, NOW),
    null,
  );
});

test('终态行不参与过期判定(已 APPROVED 的老行不该被重新盖成 EXPIRED)', () => {
  assert.equal(staleVerdict({ status: 'APPROVED', createdAt: at(APPROVAL_EXPIRY_MS * 5), executingAt: null }, NOW), null);
});

// ── 四道闸 ──────────────────────────────────────────────────────────────────
const gate = (o: Partial<Parameters<typeof approvalGate>[0]>) =>
  approvalGate({ status: 'PENDING', requestedBy: 'op-a', approvedBy: [], requiredCount: 1, approverId: 'op-b', ...o });

test('**提交人不能批自己的** —— 闸的全部意义就在这一条', () => {
  const r = gate({ approverId: 'op-a' });
  assert.equal(r.ok, false);
  assert.match((r as { reason: string }).reason, /自己/);
});

test('同一人批两次只计一次(否则一个人就能凑满 2 人)', () => {
  const r = gate({ approvedBy: ['op-b'], requiredCount: 2, approverId: 'op-b' });
  assert.equal(r.ok, false);
});

test('人数 1:别人批一次即达标', () => {
  const r = gate({});
  assert.ok(r.ok && r.satisfied);
});

test('人数 2:第一个人批完**不达标**,第二个不同的人批完才达标', () => {
  const first = gate({ requiredCount: 2 });
  assert.ok(first.ok && !first.satisfied, '第一个人就达标了 —— 人数配置没生效');
  const second = gate({ requiredCount: 2, approvedBy: ['op-b'], approverId: 'op-c' });
  assert.ok(second.ok && second.satisfied);
});

test('非 PENDING 一律拒(防重复批准 / 批一条已撤回的)', () => {
  for (const status of ['EXECUTING', 'APPROVED', 'REJECTED', 'CANCELLED', 'EXPIRED', 'FAILED']) {
    assert.equal(gate({ status }).ok, false, `${status} 竟然还能批`);
  }
});

// ── 防锁死 ──────────────────────────────────────────────────────────────────
test('**只有 1 名审批人时不许开闸** —— 开了就再也解不开(平台代批已被产品否决)', () => {
  assert.equal(canEnableApprovals(1).ok, false);
  assert.equal(canEnableApprovals(0).ok, false);
  assert.equal(canEnableApprovals(MIN_APPROVERS_TO_ENABLE).ok, true);
});

test('拒绝开闸时必须说清缺什么,不能只说「不行」', () => {
  const r = canEnableApprovals(1);
  assert.match(r.reason!, /至少 2 名/);
  assert.match(r.reason!, /操作员管理/, '没告诉人去哪补');
});

/** 「每一类各剩 n 个人批得了」。T14 起批准权限按动作配,减人门槛因此是**逐类**判的。 */
const C = (n: number): Record<string, number> => Object.fromEntries(APPROVAL_ACTION_KEYS.map((k) => [k, n]));

test('**闸开着时不许把审批人减到门槛以下**(停用最后一名审批人 = 全线卡死)', () => {
  assert.equal(canReduceApprovers(cfgOn(), C(1), C(9)).ok, false);
  assert.equal(canReduceApprovers(cfgOn(), C(2), C(9)).ok, true);
});

test('闸关着时随便减 —— 不该拿一个没开的闸去挡人事操作(固定开启的那几类除外)', () => {
  // 勘误(2026-09-20,T15):原来这里传的是 `C(0)`(减到一个审批人都不剩)并断言放行。
  // 固定开启的那几类**不受总开关管**,把它们减到凑不齐仍然要拒 —— 否则停用最后一位
  // `lottery.review` 持有人之后,封盘后作废从此谁也批不了,而没有任何页面会提示。
  // 所以这一条改成:**固定开启的那几类凑得齐**时,闸关着随便减。
  const enough = Object.fromEntries(ALWAYS_ON_ACTION_KEYS.map((k) => [k, 2]));
  assert.equal(canReduceApprovers(cfgOff(), { ...C(0), ...enough }, C(9)).ok, true);
});

test('固定开启:总开关**关着**也要判减人门槛(减到凑不齐就拒,并点名是哪一类)', () => {
  for (const key of ALWAYS_ON_ACTION_KEYS) {
    // 只剩 1 名批得了这一类的人 → 提交人不能批自己的 → 凑不齐
    const r = canReduceApprovers(cfgOff(), { ...C(9), [key]: 1 }, C(9));
    assert.equal(r.ok, false, `${key}:总开关关着时减人门槛没判 —— 这一类会变成谁也批不了`);
    assert.match(r.reason!, new RegExp(actionLabel(key)), '拒绝文案要点名是哪一类');
    assert.equal(canReduceApprovers(cfgOff(), { ...C(9), [key]: 2 }, C(9)).ok, true, '凑得齐就该放行');
    // 文案不许说「审批闸已开启」—— 这一档的总开关是**关着**的,说了运营会跑去关一个
    // 本来就关着的开关,而关它对固定开启的这一类没有用。
    assert.ok(!r.reason!.includes('审批闸已开启'), `总开关关着时的拒绝文案说了「审批闸已开启」:${r.reason}`);
    assert.match(r.reason!, /固定开启/, '要说清这一类为什么不受总开关影响');
    assert.match(r.reason!, /补一名/, '要给一条他做得到的自救路径');
  }
});

test('固定开启:总开关**开着**时,拒绝文案仍按原来那句说(不许被上一条改坏)', () => {
  for (const key of ALWAYS_ON_ACTION_KEYS) {
    const r = canReduceApprovers(cfgOn(), { ...C(9), [key]: 1 }, C(9));
    assert.equal(r.ok, false);
    assert.match(r.reason!, /审批闸已开启/, '总开关开着时那句话是真的,不该被一起改掉');
    assert.match(r.reason!, new RegExp(actionLabel(key)));
  }
});

/**
 * **固定开启的那一类:改前就凑不齐的,不许算在这次改动头上**(T15)。
 *
 * 这一条是实测逼出来的(`e2e-approval-semantics-http` 当场红):固定开启的那一类**每个租户都有**,
 * 而绝大多数租户一个 `lottery.review` 持有人都没有(根本不玩六合彩)。不看改前值的话,
 * 这道闸会把所有这样的租户从此**停用 / 删除 / 改角色一个都做不了** —— 与六合彩毫无关系,
 * 拒绝文案也解释不清。与 T14 给 `requirementsFeasible` 收窄成「这一次调高的那几类」是同一条教训。
 *
 * 两个方向各一条(纪律 ②⁷):本来就凑不齐 → 放行 · **这一次弄坏的** → 仍然拒。
 */
test('固定开启:改前就凑不齐 → 这次改动放行(不玩六合彩的租户不该连停用一个无关账号都做不成)', () => {
  for (const key of ALWAYS_ON_ACTION_KEYS) {
    // 改前 0 名、改后仍 0 名 —— 不是这次改动造成的
    assert.equal(canReduceApprovers(cfgOff(), { ...C(9), [key]: 0 }, { ...C(9), [key]: 0 }).ok, true);
    // 改前 1 名(已经凑不齐)、改后 0 名 —— 还是不是这次造成的(它本来就坏着)
    assert.equal(canReduceApprovers(cfgOff(), { ...C(9), [key]: 0 }, { ...C(9), [key]: 1 }).ok, true);
  }
});

test('固定开启:**这一次**把它从凑得齐弄成凑不齐 → 仍然拒(上一条不许把闸整个放掉)', () => {
  for (const key of ALWAYS_ON_ACTION_KEYS) {
    const r = canReduceApprovers(cfgOff(), { ...C(9), [key]: 1 }, { ...C(9), [key]: 2 });
    assert.equal(r.ok, false, `${key}:改前凑得齐、改后凑不齐,这次就是罪魁祸首,必须拒`);
    assert.match(r.reason!, new RegExp(actionLabel(key)));
  }
});

test('拒绝减人时要给出自救路径(关闸 或 补人)', () => {
  assert.match(canReduceApprovers(cfgOn(), C(1), C(9)).reason!, /关闭审批闸|调低这一类的人数|补一名/);
});

// ── T14:减人门槛与「设人数」共用同一个判定(原来只看总数 ≥ 2)──────────────────
test('**要 3 人批的那一类,减到只剩 3 名审批人就该拒**(旧判据「总数 ≥ 2」在这里会放行)', () => {
  const cfg = cfgOn({ 'user.adjust': 3 });
  // 3 名审批人 → 提交人不能批自己的 → 最多凑 2 < 3 → 凑不齐
  assert.equal(canReduceApprovers(cfg, C(3), C(9)).ok, false, '旧判据只看总数 ≥ 2,这一步会被放行而那一类从此永远凑不齐');
  assert.equal(canReduceApprovers(cfg, C(4), C(9)).ok, true);
});

test('拒绝减人时要点名**是哪一类、还剩几人**(只说「不行」的话运营不知道去改哪个数)', () => {
  const r = canReduceApprovers(cfgOn({ 'user.adjust': 3 }), C(3), C(9));
  assert.match(r.reason!, /调整用户余额/, '没说是哪一类');
  assert.match(r.reason!, /只剩 3 名/, '没说还剩几人');
});

test('`required = 0` 的那一类不参与减人门槛(它本来就不需要审批)', () => {
  const cfg = cfgOn(Object.fromEntries(APPROVAL_ACTION_KEYS.map((k) => [k, 0])));
  // 固定开启的那几类设不到 0(`alwaysOnFloorOk` 拒),它们的有效人数仍是 1 —— 给够人。
  const enough = Object.fromEntries(ALWAYS_ON_ACTION_KEYS.map((k) => [k, 2]));
  assert.equal(canReduceApprovers(cfg, { ...C(0), ...enough }, C(9)).ok, true);
});

// ── T14:保存人数时的可行性判定 ─────────────────────────────────────────────
test('**设一个凑不齐的人数要当场拒**,并说出这一类最多能要求几人', () => {
  const prev = cfgOn({ 'user.adjust': 1 });
  const next = cfgOn({ 'user.adjust': 5 });
  const r = requirementsFeasible(prev, next, C(3));
  assert.equal(r.ok, false);
  assert.match(r.reason!, /调整用户余额/);
  assert.match(r.reason!, /只有 3 名/);
  assert.match(r.reason!, /最多只能要求 2 人/);
});

test('调低 / 调成 0 不受可行性判定管(那是放松,走审批或单人锁死出口)', () => {
  const prev = cfgOn({ 'user.adjust': 9 });
  assert.equal(requirementsFeasible(prev, cfgOn({ 'user.adjust': 5 }), C(3)).ok, true, '9 → 5 仍凑不齐,但那是放松,不该被这条拦');
  assert.equal(requirementsFeasible(prev, cfgOn({ 'user.adjust': 0 }), C(3)).ok, true);
});

test('**维持原值(没调)不许拦** —— 拦了的话存量超配的租户连单人自救都做不成', () => {
  // 被 `e2e-control-weakening-http` 当场抓到的一条:0 名审批人而各类都要求 1 人的租户,
  // 想用单人锁死出口把某一类调到 0 时,这次保存里**没动过**的其余各类会把整次保存拒掉 ——
  // 而那正是 Q8 那个出口要解的锁(纪律:两处设计互相打架时,先看哪一处是自救路径)。
  const stuck = cfgOn({ 'user.adjust': 9 });
  assert.equal(requirementsFeasible(stuck, stuck, C(3)).ok, true);
  const locked = cfgOn();
  assert.equal(requirementsFeasible(locked, cfgOn({ 'user.adjust': 0 }), C(0)).ok, true,
    '0 名审批人时把某一类关掉,不许被其余没动过的类连坐');
});

test('开闸(0 → N)按可行性判:人不够就不许开', () => {
  const off = cfgOff();
  assert.equal(requirementsFeasible(off, cfgOn(), C(1)).ok, false, '只有 1 名审批人时开闸 = 谁也批不了');
  assert.equal(requirementsFeasible(off, cfgOn(), C(2)).ok, true);
});

test('关总开关不受可行性判定管(有效人数全部变 0 = 不需要审批)', () => {
  assert.equal(requirementsFeasible(cfgOn({ 'user.adjust': 9 }), cfgOff(), C(0)).ok, true);
});

// ── 关闸的在途撤销范围(反向死锁) ──────────────────────────────────────────
test('**关总开关 → 在途申请都进撤销范围**(不撤就是反向死锁);固定开启的那几类**不进**', () => {
  const scope = cancelScopeOnConfigChange(cfgOn(), cfgOff());
  const want = APPROVAL_ACTION_KEYS.filter((k) => !isAlwaysOnAction(k));
  assert.deepEqual([...scope].sort(), [...want].sort());
  // 反向那一半单独断(纪律 ②⁷):固定开启的那几类被关总开关扫掉的话,
  // 一张正在等人批的作废申请会凭空消失,而那一期的钱还冻着 —— 关总开关不该动它。
  for (const k of ALWAYS_ON_ACTION_KEYS) {
    assert.ok(!scope.includes(k), `${k} 是固定开启的一类,关总开关时它的在途申请不该被撤销`);
  }
});

// ⚠️ **勘误(2026-09-18,批 3)**:原来断言「关总开关 → **所有**类型都进撤销范围」。
// 现在少了一类:**活动发放审核的在途请求不取消**(PRD §5 批 3 明确定的连带)——
// 它由活动配置要求,不由总开关要求,所以「从要审变成不要审」这个撤销判据对它不成立。
// 撤了的形态是:管理员关一次总开关,所有等着人工审的活动奖励被一起作废,
// 而玩家那边只看到申请莫名其妙没了。
test('**关总开关 → 除活动发放审核外,所有类型的在途申请都进撤销范围**(不撤就是反向死锁)', () => {
  const scope = cancelScopeOnConfigChange(cfgOn(), cfgOff());
  const expected = APPROVAL_ACTION_KEYS.filter((k) => !isAlwaysRequired(k));
  assert.deepEqual([...scope].sort(), [...expected].sort());
});

test('**关总开关不会撤销活动发放审核的在途请求**(它不由总开关要求)', () => {
  const scope = cancelScopeOnConfigChange(cfgOn(), cfgOff());
  for (const key of ALWAYS_REQUIRED_ACTIONS) {
    assert.ok(!scope.includes(key), `${key} 的在途请求被关闸撤销了 —— 玩家等着的那笔钱会凭空作废`);
  }
});

test('单类人数归零 → 只撤这一类,别的不受牵连', () => {
  const scope = cancelScopeOnConfigChange(cfgOn(), cfgOn({ 'user.adjust': 0 }));
  assert.deepEqual(scope, ['user.adjust']);
});

test('开闸 / 调高人数 → 撤销范围为空(不该把刚提的申请扫掉)', () => {
  assert.deepEqual(cancelScopeOnConfigChange(cfgOff(), cfgOn()), []);
  assert.deepEqual(cancelScopeOnConfigChange(cfgOn(), cfgOn({ 'user.adjust': 3 })), []);
});

// ── 降低管控的告警判定 ──────────────────────────────────────────────────────
test('关总开关 / 调低人数 = 降低管控,要挂告警条', () => {
  assert.equal(isControlWeakened(cfgOn(), cfgOff()), true);
  assert.equal(isControlWeakened(cfgOn({ 'user.adjust': 2 }), cfgOn({ 'user.adjust': 1 })), true);
});

test('开闸 / 调高人数 不算降低,不挂告警(告警要稀有才有用)', () => {
  assert.equal(isControlWeakened(cfgOff(), cfgOn()), false);
  assert.equal(isControlWeakened(cfgOn(), cfgOn({ 'user.adjust': 5 })), false);
});
