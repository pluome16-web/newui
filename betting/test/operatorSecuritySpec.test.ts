import test from 'node:test';
import assert from 'node:assert/strict';
import {
  FORCE_BIND_NOTICE, SUPER_DISABLE_REJECT, RESET_NOT_ENABLED, RESET_REASON_REQUIRED, RESET_REASON_MAX,
  OPERATOR_ALERT_PERMISSION, LOCK_VIA,
  mustBindTwoFactor, operatorManageVerdict, operatorManageMessage, resetTwoFactorVerdict, resetTwoFactorGreyReason,
  pickHolders, alertRecipientIds, lockNotice, lockViaText, deviceAlertNotice, resetNotice,
  lockedRetryText, LOGIN_LOCKED_FALLBACK, operatorIsLocked,
  operator2faPolicy, parsePlatformOperator2fa, parseTenantOperator2faMode, loginRequiresTotp,
} from '../src/lib/operatorSecuritySpec';
import { alertTitle } from '../src/lib/loginDeviceSpec';

// 操作员账号安全的纯层(战役「风控与审计整改」批 3 · T36,PRD `2026-09-20-operator-account-security`)。
// 断言写在**行为**上:喂真实形状的数据进去跑,不 grep 源码(纪律 ②ˣ)。
// 「接进了路由 / 外壳」那一半在 `test/operatorSecurityWiring.test.ts`,「真发一遍」在 E2E。

// ── ③ 强制两步验证的条件 ───────────────────────────────────────────────────

test('③ 强制条件(开关开着):只有「超管 且 没开 2FA」才强制 —— 四个象限各一条', () => {
  assert.equal(mustBindTwoFactor({ isSuper: true, twoFactorEnabled: false }, true), true, '超管没开 2FA 必须强制');
  assert.equal(mustBindTwoFactor({ isSuper: true, twoFactorEnabled: true }, true), false, '超管开了 2FA 不强制(绑定后放行)');
  assert.equal(mustBindTwoFactor({ isSuper: false, twoFactorEnabled: false }, true), false, '非超管不受影响');
  assert.equal(mustBindTwoFactor({ isSuper: false, twoFactorEnabled: true }, true), false, '非超管开了 2FA 更不强制');
});

test('⑥ 开关关着:谁都不强制(PRD 2026-09-24 §3.2)', () => {
  for (const isSuper of [true, false]) for (const twoFactorEnabled of [true, false]) {
    assert.equal(mustBindTwoFactor({ isSuper, twoFactorEnabled }, false), false, `isSuper=${isSuper} 2fa=${twoFactorEnabled}`);
  }
});

test('③ 「超管」只认 isSuper 这一列 —— 传进来的对象里带着角色名也不改结果(PRD §-1 第 3 问)', () => {
  // 形状上 `mustBindTwoFactor` 不收角色,这条是给下一个想「顺手加上超级管理员角色名那一路」的人:
  // 加了就要改签名,而改签名会让下面这条与守卫里的调用点一起红。
  const roleNamedSuper = { isSuper: false, twoFactorEnabled: false, role: { name: '超级管理员' } };
  assert.equal(mustBindTwoFactor(roleNamedSuper, true), false);
});

// ── ④ 三道账号闸 ──────────────────────────────────────────────────────────

const T1 = 'tenant-1';
const ME = { id: 'me', tenantId: T1, isSuper: false };
const meSuper = { id: 'me', tenantId: T1, isSuper: true };
const other = (over: Partial<{ id: string; tenantId: string | null; isSuper: boolean }> = {}) =>
  ({ id: 'other', tenantId: T1, isSuper: false, ...over });

test('④ 闸 1 同组织:跨租户 / 租户管理员对平台账号 / 平台对租户账号 一律 403「无权操作」', () => {
  for (const [actor, target] of [
    [ME, other({ tenantId: 'tenant-2' })],
    [ME, other({ tenantId: null })],
    [{ ...ME, tenantId: null }, other()],
  ] as const) {
    const v = operatorManageVerdict(actor, target);
    assert.deepEqual(v, { ok: false, block: 'other-org', status: 403 });
  }
  assert.equal(operatorManageMessage('other-org', 'edit'), '无权操作');
  assert.equal(operatorManageMessage('other-org', 'reset2fa'), '无权操作');
});

test('④ 闸 2 非超管不能动超管;超管可以动超管', () => {
  assert.deepEqual(operatorManageVerdict(ME, other({ isSuper: true })), { ok: false, block: 'super', status: 403 });
  assert.deepEqual(operatorManageVerdict(meSuper, other({ isSuper: true })), { ok: true });
});

test('④ 闸 3 不能动自己(超管也不行)', () => {
  assert.deepEqual(operatorManageVerdict(ME, { id: 'me', tenantId: T1, isSuper: false }), { ok: false, block: 'self', status: 400 });
  assert.deepEqual(operatorManageVerdict(meSuper, { id: 'me', tenantId: T1, isSuper: true }), { ok: false, block: 'self', status: 400 });
});

test('④ 三道闸的**顺序**:跨组织先于超管先于自己(顺序反了,跨组织的人会拿到「不能改自己」这种与事实无关的话)', () => {
  // 目标既是别组织的、又是超管、又恰好 id 相同:必须报 other-org
  assert.equal(operatorManageVerdict(ME, { id: 'me', tenantId: 'tenant-2', isSuper: true }).ok, false);
  const v = operatorManageVerdict(ME, { id: 'me', tenantId: 'tenant-2', isSuper: true });
  assert.equal(v.ok === false && v.block, 'other-org');
  // 同组织、超管、且是自己:非超管的视角先撞「超管」
  const v2 = operatorManageVerdict(ME, { id: 'me', tenantId: T1, isSuper: true });
  assert.equal(v2.ok === false && v2.block, 'super');
});

test('④ PATCH 用的文案(kind=edit)与改造前逐字一致 —— 改文案是产品决定,不是重构顺手', () => {
  assert.equal(operatorManageMessage('super', 'edit'), '无权修改超级管理员');
  assert.equal(operatorManageMessage('self', 'edit'), '不能修改自己的账号(请联系其他管理员)');
});

// ── ④ 重置的全部前置判定 ──────────────────────────────────────────────────

const enabledTarget = (over: Partial<{ id: string; tenantId: string | null; isSuper: boolean; twoFactorEnabled: boolean }> = {}) =>
  ({ id: 'other', tenantId: T1, isSuper: false, twoFactorEnabled: true, ...over });

test('④ 重置:合法请求通过,原因被 trim', () => {
  const v = resetTwoFactorVerdict({ actor: ME, target: enabledTarget(), reason: '  本人手机丢失,电话核实  ' });
  assert.deepEqual(v, { ok: true, reason: '本人手机丢失,电话核实' });
});

test('④ 重置:三道账号闸各自拒绝(带重置专用文案)', () => {
  const cross = resetTwoFactorVerdict({ actor: ME, target: enabledTarget({ tenantId: 'tenant-2' }), reason: 'x' });
  assert.equal(cross.ok === false && cross.status, 403);
  assert.equal(cross.ok === false && cross.message, '无权操作');

  const sup = resetTwoFactorVerdict({ actor: ME, target: enabledTarget({ isSuper: true }), reason: 'x' });
  assert.equal(sup.ok === false && sup.status, 403);
  assert.match(sup.ok === false ? sup.message : '', /只有超级管理员能重置超级管理员/);

  const self = resetTwoFactorVerdict({ actor: ME, target: enabledTarget({ id: 'me' }), reason: 'x' });
  assert.equal(self.ok === false && self.status, 400);
  assert.match(self.ok === false ? self.message : '', /不能重置自己/);
});

test('④ 重置:原因必填 —— 空串 / 纯空白 / 没传 / 非字符串 都拒,超长也拒', () => {
  for (const reason of ['', '   ', '\n\t ', undefined, null, 123, {}]) {
    const v = resetTwoFactorVerdict({ actor: ME, target: enabledTarget(), reason });
    assert.equal(v.ok, false, `reason=${JSON.stringify(reason)} 不该通过`);
    assert.equal(v.ok === false && v.message, RESET_REASON_REQUIRED);
  }
  const tooLong = resetTwoFactorVerdict({ actor: ME, target: enabledTarget(), reason: 'x'.repeat(RESET_REASON_MAX + 1) });
  assert.equal(tooLong.ok, false);
  assert.equal(resetTwoFactorVerdict({ actor: ME, target: enabledTarget(), reason: 'x'.repeat(RESET_REASON_MAX) }).ok, true);
});

test('④ 重置:目标没开 2FA → 明确提示且标记 noop(路由据此不写审计);且排在账号闸与原因**之后**', () => {
  const v = resetTwoFactorVerdict({ actor: ME, target: enabledTarget({ twoFactorEnabled: false }), reason: '本人手机丢失' });
  assert.deepEqual(v, { ok: false, status: 400, message: RESET_NOT_ENABLED, noop: true });
  // 没权限的人不该靠这句话探出别的组织里谁开了 2FA
  const cross = resetTwoFactorVerdict({ actor: ME, target: enabledTarget({ tenantId: 'tenant-2', twoFactorEnabled: false }), reason: 'x' });
  assert.equal(cross.ok === false && cross.message, '无权操作');
});

test('④ 界面置灰与服务端**同一份判定**:每种组合下「按钮可点 ⇔ 接口放行」', () => {
  for (const meIsSuper of [false, true]) {
    for (const tSuper of [false, true]) {
      for (const tEnabled of [false, true]) {
        for (const sameId of [false, true]) {
          const me = { id: 'me', isSuper: meIsSuper };
          const target = { id: sameId ? 'me' : 'other', isSuper: tSuper, twoFactorEnabled: tEnabled };
          const grey = resetTwoFactorGreyReason(me, target);
          const server = resetTwoFactorVerdict({
            actor: { ...me, tenantId: T1 }, target: { ...target, tenantId: T1 }, reason: '有原因',
          });
          assert.equal(grey === null, server.ok,
            `me.super=${meIsSuper} target.super=${tSuper} 2fa=${tEnabled} self=${sameId}:界面说${grey === null ? '可点' : `灰(${grey})`},接口说${server.ok ? '放行' : '拒绝'}`);
          if (grey !== null && !server.ok) assert.equal(grey, server.message, '灰的理由必须就是接口拒绝的话');
        }
      }
    }
  }
});

// ── 收件人(①②共用)──────────────────────────────────────────────────────

test('收件人:持权限者 = 超管列为真 或 角色权限含 operators.manage;两者都没有的不收', () => {
  const ops = [
    { id: 'a', isSuper: true, perms: [] },
    { id: 'b', isSuper: false, perms: ['users.view', OPERATOR_ALERT_PERMISSION] },
    { id: 'c', isSuper: false, perms: ['users.view'] },
    { id: 'd', isSuper: false, perms: [] },
  ];
  assert.deepEqual(pickHolders(ops, OPERATOR_ALERT_PERMISSION), ['a', 'b']);
});

test('收件人:本人在前、去重;本人不要求持权限;持权限的本人不重复', () => {
  assert.deepEqual(alertRecipientIds('self', ['x', 'y']), ['self', 'x', 'y']);
  assert.deepEqual(alertRecipientIds('self', ['x', 'self', 'y']), ['self', 'x', 'y']);
  assert.deepEqual(alertRecipientIds('self', []), ['self']);
});

// ── 文案 ────────────────────────────────────────────────────────────────

const ALL_TEXTS = () => {
  const out: string[] = [FORCE_BIND_NOTICE, SUPER_DISABLE_REJECT, RESET_NOT_ENABLED, RESET_REASON_REQUIRED, LOGIN_LOCKED_FALLBACK];
  const t0 = new Date('2026-09-21T10:00:00Z');
  out.push(lockedRetryText(new Date(t0.getTime() + 7 * 60_000), t0));
  for (const via of LOCK_VIA) {
    const n = lockNotice({ accountEmail: 'op@x.test', via, untilText: '9 月 20 日 10:15', ipMasked: '203.0.113.*' });
    out.push(n.title, n.body, lockViaText(via));
  }
  for (const [d, c] of [[true, false], [false, true], [true, true]] as const) {
    const n = deviceAlertNotice({
      title: alertTitle({ newDevice: d, newCountry: c }), accountEmail: 'op@x.test', whenText: '9 月 20 日 10:15',
      countryName: '中国', deviceLabel: 'Chrome · Windows', ipMasked: '203.0.113.*', newDevice: d, newCountry: c,
    });
    out.push(n.title, n.body);
  }
  for (const wasSuper of [true, false]) {
    const n = resetNotice({ actorEmail: 'admin@x.test', reason: '手机丢失', wasSuper });
    out.push(n.title, n.body);
  }
  return out;
};

test('文案:不写 markdown 记号、不写方位词(站内信 / 页头都不解析 markdown,方位随屏宽变)', () => {
  for (const t of ALL_TEXTS()) {
    assert.doesNotMatch(t, /\*\*|`|^#{1,6} /m, `文案里有 markdown 记号:${t}`);
    assert.doesNotMatch(t, /右下角|左上角|左边|右边|上方|下方|左侧|右侧/, `文案里有方位词:${t}`);
  }
});

test('文案 ①:锁号通知写明 谁的账号 · 因什么 · 锁到几点 · 脱敏 IP;三个来源各有各的说法', () => {
  const texts = new Set<string>();
  for (const via of LOCK_VIA) {
    const n = lockNotice({ accountEmail: 'op@x.test', via, untilText: '9 月 20 日 10:15', ipMasked: '203.0.113.*' });
    assert.match(n.body, /op@x\.test/);
    assert.ok(n.body.includes(lockViaText(via)), `三个来源的说法要各不相同,「${via}」的原因没进正文`);
    assert.match(n.body, /9 月 20 日 10:15/);
    assert.match(n.body, /203\.0\.113\.\*/);
    texts.add(lockViaText(via));
  }
  assert.equal(texts.size, LOCK_VIA.length);
  // 取不到时间 / IP:不许写成 undefined / null
  const n = lockNotice({ accountEmail: 'op@x.test', via: 'login_password', untilText: null, ipMasked: null });
  assert.doesNotMatch(n.body, /undefined|null/);
  assert.match(n.body, /来源 IP:未知/);
});

test('文案 ②:陌生设备提醒的标题复用玩家侧那一份分档,正文带 设备 / 地点 / 脱敏 IP / 处置提示', () => {
  const n = deviceAlertNotice({
    title: alertTitle({ newDevice: true, newCountry: true }), accountEmail: 'op@x.test', whenText: '9 月 20 日 10:15',
    countryName: '中国', deviceLabel: 'Chrome · Windows', ipMasked: '203.0.113.*', newDevice: true, newCountry: true,
  });
  assert.equal(n.title, `后台账号${alertTitle({ newDevice: true, newCountry: true })}`);
  assert.ok(n.body.includes('地点:中国(首次)'), n.body);
  assert.ok(n.body.includes('设备:Chrome · Windows(首次)'), n.body);
  assert.match(n.body, /203\.0\.113\.\*/);
  assert.match(n.body, /立即修改密码并联系管理员/);
  // 没命中的那一维不标「首次」
  const onlyDevice = deviceAlertNotice({
    title: alertTitle({ newDevice: true, newCountry: false }), accountEmail: 'op@x.test', whenText: 't',
    countryName: null, deviceLabel: 'Safari · iOS', ipMasked: null, newDevice: true, newCountry: false,
  });
  assert.match(onlyDevice.body, /地点:未知\n/);
  assert.doesNotMatch(onlyDevice.body, /地点:[^\n]*首次/);
});

test('文案 ④:被重置的超管被告知下次登录要重新绑定;非超管被告知可以重新开启', () => {
  const sup = resetNotice({ actorEmail: 'admin@x.test', reason: '手机丢失', wasSuper: true });
  assert.match(sup.body, /admin@x\.test/);
  assert.match(sup.body, /手机丢失/);
  assert.match(sup.body, /重新登录后需要先绑定新的两步验证/);
  const normal = resetNotice({ actorEmail: 'admin@x.test', reason: '手机丢失', wasSuper: false });
  assert.doesNotMatch(normal.body, /需要先绑定/);
  assert.match(normal.body, /重新开启/);
});

// ── ⑤ 锁定期内的拒绝话术(TW4 · 走查 #12)────────────────────────────────────

const NOW = new Date('2026-09-21T10:00:00Z');
const at = (min: number, extraMs = 0) => new Date(NOW.getTime() + min * 60_000 + extraMs);

test('⑤ 锁定话术:「约 N 分钟」的 N 由「解锁时刻 − 此刻」算出,换解锁时刻就换数(不是写死)', () => {
  const t7 = lockedRetryText(at(7), NOW);
  const t25 = lockedRetryText(at(25), NOW);
  assert.match(t7, /约 7 分钟后可再试/);
  assert.match(t25, /约 25 分钟后可再试/);
  assert.notEqual(t7, t25, '两个不同的解锁时刻给出了同一句话 —— 分钟数被写死了');
  // 锁 15 分钟是 auth.ts 的常量;话术里的 15 只许是算出来的 —— 喂 7 与 25 时结果里不能出现 15
  assert.doesNotMatch(t7 + t25, /15/);
});

test('⑤ 锁定话术:同一个解锁时刻,「此刻」往后走,数字跟着变小(读了此刻)', () => {
  const until = at(20);
  const early = lockedRetryText(until, NOW);
  const later = lockedRetryText(until, new Date(NOW.getTime() + 12 * 60_000));
  assert.match(early, /约 20 分钟/);
  assert.match(later, /约 8 分钟/);
});

test('⑤ 锁定话术:向上取整、至少 1 分钟(剩 1 秒也不说「约 0 分钟」)', () => {
  assert.match(lockedRetryText(at(0, 1_000), NOW), /约 1 分钟/);
  assert.match(lockedRetryText(at(14, 30_000), NOW), /约 15 分钟/, '14 分 30 秒向上取整成 15');
  assert.match(lockedRetryText(at(15), NOW), /约 15 分钟/, '整 15 分钟不多进一位');
  assert.match(lockedRetryText(at(15, 1), NOW), /约 16 分钟/, '多出 1 毫秒就要进一位');
});

test('⑤ 锁定话术:解锁时刻空 / 已过 / 正好到 → 回落成原句(不含「约」),不编造数字', () => {
  for (const until of [null, undefined, at(-1), at(0)]) {
    const t = lockedRetryText(until, NOW);
    assert.equal(t, LOGIN_LOCKED_FALLBACK);
    assert.equal(t, '登录失败次数过多,账户已临时锁定,请稍后再试', '回落句必须是这句话原来的全部内容,一字不改');
    assert.doesNotMatch(t, /约|\d/);
  }
});

test('⑤ 接口拒绝超管自己关两步验证的那句话不改(TW4 只改页面不再拼接它)', () => {
  assert.equal(SUPER_DISABLE_REJECT, '超级管理员的两步验证只能由另一位管理员替你重置');
});

// ── ⑥ 操作员列表的锁定状态(2026-09-21,战役「风控与审计整改」T-tw78 #15)────────

test('⑥ operatorIsLocked:此刻是不是还在锁定窗口内(喂真实数据形状,两个方向各一条)', () => {
  const NOW6 = Date.parse('2026-09-21T12:00:00Z');
  // 没锁过 / 空值:一律不算锁定。
  assert.equal(operatorIsLocked(null, NOW6), false);
  assert.equal(operatorIsLocked(undefined, NOW6), false);
  assert.equal(operatorIsLocked('', NOW6), false);
  // 还在锁定窗口内(解锁时刻在未来)。
  assert.equal(operatorIsLocked('2026-09-21T12:05:00Z', NOW6), true);
  // 已过期(解锁时刻在过去)—— 与「还在锁定」是完全相反的分支,必须各自能走到。
  assert.equal(operatorIsLocked('2026-09-21T11:59:00Z', NOW6), false);
  // 恰好等于此刻:不算「还在锁定」(严格大于,与 `auth.ts#isLocked` 同一句判定)。
  assert.equal(operatorIsLocked('2026-09-21T12:00:00Z', NOW6), false);
  // 脏值(解析不出时间)按「没有锁定」处理,不抛错、不误判成锁定。
  assert.equal(operatorIsLocked('not-a-date', NOW6), false);
});

// ── ⑥ 后台两步验证开关(PRD `docs/prd/2026-09-24-operator-2fa-switch.md`)──────────────────

test('⑥ 平台总开关:只有明确写成 0 才算关,缺失 / 其它值一律开(fail-closed)', () => {
  assert.equal(parsePlatformOperator2fa('0'), false);
  for (const raw of [undefined, null, '1', '', 'false', 'off', ' 0']) {
    assert.equal(parsePlatformOperator2fa(raw as string | null | undefined), true, `值 ${JSON.stringify(raw)} 应按开启`);
  }
});

test('⑥ 租户覆盖:只认 on / off,其余一律视为跟随平台', () => {
  assert.equal(parseTenantOperator2faMode({ security: { operator2fa: 'on' } }), 'on');
  assert.equal(parseTenantOperator2faMode({ security: { operator2fa: 'off' } }), 'off');
  for (const cfg of [null, undefined, {}, { security: null }, { security: 'off' }, { security: { operator2fa: 'OFF' } },
    { security: { operator2fa: false } }, { security: { operator2fa: 0 } }, { operator2fa: 'off' }]) {
    assert.equal(parseTenantOperator2faMode(cfg), null, `配置 ${JSON.stringify(cfg)} 应按跟随平台`);
  }
});

test('⑥ 生效矩阵:平台开/关 × 租户覆盖 跟随/开/关 × 租户侧/平台侧操作员', () => {
  const modes = [null, 'on', 'off'] as const;
  for (const platformEnabled of [true, false]) for (const tenantMode of modes) {
    const tenantSide = operator2faPolicy({ platformEnabled, tenantMode, isPlatformOperator: false });
    const expected = tenantMode === null ? platformEnabled : tenantMode === 'on';
    assert.equal(tenantSide, expected, `租户侧:平台=${platformEnabled} 覆盖=${tenantMode}`);
    const platformSide = operator2faPolicy({ platformEnabled, tenantMode, isPlatformOperator: true });
    assert.equal(platformSide, platformEnabled, `平台侧操作员不受租户覆盖影响:平台=${platformEnabled} 覆盖=${tenantMode}`);
  }
});

test('⑥ 覆盖为「强制开启」时,平台总开关关了该租户仍要码;覆盖为「关闭」时,平台开着该租户也不要', () => {
  assert.equal(operator2faPolicy({ platformEnabled: false, tenantMode: 'on', isPlatformOperator: false }), true);
  assert.equal(operator2faPolicy({ platformEnabled: true, tenantMode: 'off', isPlatformOperator: false }), false);
});

test('⑥ 登录要不要问码:开关开着且真绑过才问;关着时绑过也不问', () => {
  const bound = { twoFactorEnabled: true, twoFactorSecret: 'SECRET' };
  assert.equal(loginRequiresTotp(bound, true), true);
  assert.equal(loginRequiresTotp(bound, false), false, '关闭 = 已绑的也不问(PO 2026-09-24)');
  assert.equal(loginRequiresTotp({ twoFactorEnabled: false, twoFactorSecret: 'SECRET' }, true), false, '只拿了密钥没确认开启的不问');
  assert.equal(loginRequiresTotp({ twoFactorEnabled: true, twoFactorSecret: null }, true), false);
});
