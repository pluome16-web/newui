import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { regionFrom } from './sliceAt';
import {
  compareInboundIp, compareEgressIp, nextIpRecord, parseIpRecord, resolveEgressIp,
  inboundIpChangedAlert, inboundIpStableAlert, egressIpChangedAlert, egressIpStableAlert, ehIpCardLines,
  EH_IP_STATE_KEY, EH_INBOUND_IP_ALERT_KEY, EH_EGRESS_IP_ALERT_KEY, KNOWN_INBOUND_MAX, type IpRecord,
} from '../src/lib/elitehubzIpWatchSpec';
import { CONFIG_ITEMS, ENV_NOT_CONFIG } from '../src/lib/deploymentConfig';

// EliteHubz 两端 IP 变更告警(游戏接入生产就绪战役 T16,2026-09-06)。
// 判定在纯层,三条口径各自一条用例、**分开写**(合成一条的话删掉其中一个分支照样绿,纪律 ②⁷):
//   相同不告警 / 不同告警 / 首次没有旧值不告警。

const read = (p: string) => readFileSync(p, 'utf8');
const NOW = new Date('2026-09-06T03:00:00Z');
const rec = (ip: string, known: string[] = [ip], prev: string | null = null): IpRecord =>
  ({ ip, since: '2026-09-05T00:00:00Z', prev, known });

// ── 入站:三条分开 ─────────────────────────────────────────────────────────────

test('入站 · 相同不告警:同一来源再次到达是 same,记录只把地址挪到最前、since 不动', () => {
  const prev = rec('188.166.177.123');
  const c = compareInboundIp(prev, '188.166.177.123');
  assert.equal(c.kind, 'same');
  const next = nextIpRecord(prev, '188.166.177.123', c, NOW);
  assert.equal(next.since, prev.since, '相同时 since 不许被刷新 —— 否则「自何时起」永远是刚才');
  assert.equal(next.prev, null);
});

test('入站 · 不同告警:新地址出现是 changed,prev 是上一个当前值;记录换成新值并保留旧值', () => {
  const prev = rec('188.166.177.123');
  const c = compareInboundIp(prev, '203.0.113.9');
  assert.equal(c.kind, 'changed');
  assert.equal(c.kind === 'changed' && c.prev, '188.166.177.123');
  const next = nextIpRecord(prev, '203.0.113.9', c, NOW);
  assert.equal(next.ip, '203.0.113.9');
  assert.equal(next.prev, '188.166.177.123');
  assert.equal(next.since, NOW.toISOString());
  assert.deepEqual(next.known, ['203.0.113.9', '188.166.177.123']);
});

test('入站 · 首次没有旧值不告警:没有记录时是 first,不是 changed', () => {
  const c = compareInboundIp(null, '188.166.177.123');
  assert.equal(c.kind, 'first');
  const next = nextIpRecord(null, '188.166.177.123', c, NOW);
  assert.equal(next.prev, null, '首次记录不许伪造一个「上一个值」');
  assert.deepEqual(next.known, ['188.166.177.123']);
});

test('入站 · 见过的地址来回切不再告警(对方多出口是常态),集合有上限', () => {
  const prev = rec('1.1.1.1', ['1.1.1.1', '2.2.2.2'], '2.2.2.2');
  assert.equal(compareInboundIp(prev, '2.2.2.2').kind, 'same', '在集合里的旧地址回来了 = 相同,不是变了');
  assert.equal(compareInboundIp(prev, '3.3.3.3').kind, 'changed');
  // 上限:塞满之后再来一个新的,最久没见的被淘汰
  let r: IpRecord = rec('10.0.0.1');
  for (let i = 2; i <= KNOWN_INBOUND_MAX + 1; i++) {
    const ip = `10.0.0.${i}`;
    r = nextIpRecord(r, ip, compareInboundIp(r, ip), NOW);
  }
  assert.equal(r.known.length, KNOWN_INBOUND_MAX);
  assert.ok(!r.known.includes('10.0.0.1'), '最早那个应被淘汰');
});

// ── 出站:三条分开(只与上一次比,来回切本身就该告警)──────────────────────────

test('出站 · 相同不告警', () => {
  assert.equal(compareEgressIp(rec('137.66.5.186'), '137.66.5.186').kind, 'same');
});

test('出站 · 不同告警', () => {
  const c = compareEgressIp(rec('137.66.5.186'), '137.66.9.9');
  assert.equal(c.kind, 'changed');
  assert.equal(c.kind === 'changed' && c.prev, '137.66.5.186');
  const next = nextIpRecord(rec('137.66.5.186'), '137.66.9.9', c, NOW, 'APP_EGRESS_IP');
  assert.equal(next.source, 'APP_EGRESS_IP');
  assert.equal(next.prev, '137.66.5.186');
});

test('出站 · 首次没有旧值不告警', () => {
  assert.equal(compareEgressIp(null, '137.66.5.186').kind, 'first');
});

test('出站 · 取值顺序:APP_EGRESS_IP 两种形态都认;FLY_PUBLIC_IP 只在 Fly 上退用;都没有 = 取不到', () => {
  assert.deepEqual(resolveEgressIp({ APP_EGRESS_IP: ' 137.66.5.186 ', FLY_PUBLIC_IP: '2a09::1' }, 'fly'), { ip: '137.66.5.186', source: 'APP_EGRESS_IP' });
  assert.deepEqual(resolveEgressIp({ APP_EGRESS_IP: '1.2.3.4' }, 'generic'), { ip: '1.2.3.4', source: 'APP_EGRESS_IP' });
  assert.deepEqual(resolveEgressIp({ FLY_PUBLIC_IP: '2a09::1' }, 'fly'), { ip: '2a09::1', source: 'FLY_PUBLIC_IP' });
  assert.deepEqual(resolveEgressIp({ FLY_PUBLIC_IP: '2a09::1' }, 'generic'), { ip: null, source: null }, '自托管不许拿 FLY_PUBLIC_IP —— 它不是这台机器的');
  assert.deepEqual(resolveEgressIp({}, 'generic'), { ip: null, source: null });
});

// ── 文案:说得出哪一端变了、该找谁(上一战役 L-11)────────────────────────────

test('告警文案 · 入站:标题带旧 → 新与「白名单若已配需要更新」,正文说清变的是对方、找 EliteHubz、按白名单配没配分三档', () => {
  const a = inboundIpChangedAlert('1.1.1.1', '2.2.2.2', undefined);
  assert.equal(a.key, EH_INBOUND_IP_ALERT_KEY);
  assert.equal(a.severity, 'warn');
  assert.match(a.title, /EliteHubz 回调来源 IP 变了:1\.1\.1\.1 → 2\.2\.2\.2;白名单若已配需要更新/);
  assert.match(a.detail, /变的是对方/);
  assert.match(a.detail, /EliteHubz 对接人/);
  assert.match(a.detail, /未配/);
  assert.match(inboundIpChangedAlert('1.1.1.1', '2.2.2.2', '2.2.2.2,1.1.1.1').detail, /已配且已含 2\.2\.2\.2/);
  assert.match(inboundIpChangedAlert('1.1.1.1', '2.2.2.2', '1.1.1.1').detail, /已配但不含 2\.2\.2\.2/);
  assert.doesNotMatch(a.detail, /\*\*/, '告警正文是纯文本,不许 markdown 星号');
  // 收掉告警用的标题说「现在是什么」,同一个 key
  const s = inboundIpStableAlert('2.2.2.2');
  assert.equal(s.key, a.key);
  assert.match(s.title, /已稳定在 2\.2\.2\.2/);
});

test('告警文案 · 出站:标题带旧 → 新与「要报 EliteHubz 加白名单」,正文说清变的是我方、去找对方;FLY_PUBLIC_IP 来源要说明它不是对方看到的 IPv4', () => {
  const a = egressIpChangedAlert('137.66.5.186', '137.66.9.9', 'APP_EGRESS_IP');
  assert.equal(a.key, EH_EGRESS_IP_ALERT_KEY);
  assert.match(a.title, /我方出站 IP 变了:137\.66\.5\.186 → 137\.66\.9\.9 —— 要报 EliteHubz 加白名单/);
  assert.match(a.detail, /变的是我方/);
  assert.match(a.detail, /报给 EliteHubz 对接人/);
  assert.match(a.detail, /与对方挂了长得一样/, '要提醒运维:这种红灯与对方故障同形(L-11)');
  assert.match(egressIpChangedAlert('a', 'b', 'FLY_PUBLIC_IP').detail, /机器公网 IPv6/);
  assert.match(egressIpChangedAlert('a', 'b', 'FLY_PUBLIC_IP').detail, /fly machine egress-ip list/);
  assert.equal(egressIpStableAlert('137.66.9.9').key, a.key);
  assert.doesNotMatch(a.detail, /\*\*/);
});

// ── 服务状况页那两行 ───────────────────────────────────────────────────────────

test('卡片两行 · 没有记录 / 没有配置时各自写清「尚无记录」「未配置,无法检测」,顺序固定入站在前', () => {
  const [inbound, egress] = ehIpCardLines({
    inbound: null, inboundSeenAt: null, allowCsv: '', egress: null, egressNow: { ip: null, source: null }, now: NOW.getTime(),
  });
  assert.match(inbound, /^入站最近来源 IP:尚无记录/);
  assert.match(inbound, /白名单未配/);
  assert.match(egress, /^出站 IP:未配置,无法检测/);
  assert.match(egress, /APP_EGRESS_IP/);
});

test('卡片两行 · 有记录时带当前值、多久前、此前值、白名单项数;出站与上次核对不一致要说下一轮会告警', () => {
  const [inbound, egress] = ehIpCardLines({
    inbound: rec('2.2.2.2', ['2.2.2.2', '1.1.1.1'], '1.1.1.1'),
    inboundSeenAt: new Date(NOW.getTime() - 5 * 60_000),
    allowCsv: '1.1.1.1, 2.2.2.2',
    egress: { ...rec('137.66.5.186'), source: 'APP_EGRESS_IP' },
    egressNow: { ip: '137.66.9.9', source: 'APP_EGRESS_IP' },
    now: NOW.getTime(),
  });
  assert.match(inbound, /入站最近来源 IP:2\.2\.2\.2/);
  assert.match(inbound, /5 分钟前/);
  assert.match(inbound, /此前 1\.1\.1\.1/);
  assert.match(inbound, /白名单已配 2 项/);
  assert.match(egress, /出站 IP:137\.66\.9\.9/);
  assert.match(egress, /与上次核对的 137\.66\.5\.186 不一致,下一轮拨测会告警/);
  const [, same] = ehIpCardLines({
    inbound: null, inboundSeenAt: null, allowCsv: undefined,
    egress: { ...rec('2a09::1'), source: 'FLY_PUBLIC_IP' }, egressNow: { ip: '2a09::1', source: 'FLY_PUBLIC_IP' }, now: NOW.getTime(),
  });
  assert.match(same, /与上次核对一致/);
  assert.match(same, /非对方看到的 IPv4 出口/, 'FLY_PUBLIC_IP 来源要在页面上说清它不是对方看到的那个');
});

test('记录的序列化往返:坏值 / 缺字段回落,不炸', () => {
  assert.equal(parseIpRecord(null), null);
  assert.equal(parseIpRecord('not json'), null);
  assert.equal(parseIpRecord('{"ip":""}'), null);
  const r = parseIpRecord(JSON.stringify(rec('1.1.1.1', ['1.1.1.1', '9.9.9.9'], '9.9.9.9')));
  assert.deepEqual(r?.known, ['1.1.1.1', '9.9.9.9']);
  assert.deepEqual(parseIpRecord('{"ip":"1.1.1.1"}')?.known, ['1.1.1.1'], '老形状没有 known 时至少含当前值');
  assert.equal(EH_IP_STATE_KEY.inbound, 'elitehubz:lastCallbackIp');
  assert.equal(EH_IP_STATE_KEY.egress, 'elitehubz:lastEgressIp');
});

// ── 接线守卫(纯函数写对、接错地方,故障形态一模一样 —— 纪律 ②⁗)────────────────

const ROUTE = 'src/app/api/integrations/elitehubz/wallet/[action]/route.ts';
// 2026-09-06(T10)锚点跟着验签改法一起改:单把密钥的 `ehSign(...) !== sign` 变成了
// 双密钥的 `ehVerifySign(...)`,`keyHit === null` 才是「没通过」那一行。
// 锚点取 `if (keyHit === null) {`(唯一一处),`regionFrom` 找不到会直接失败而不是切出空串。
const SIGN_CHECK = 'if (keyHit === null) {';

test('守卫 · 来源 IP 只在验签通过之后记录:验签之前那段不许出现记录点', () => {
  const src = read(ROUTE);
  const before = regionFrom(src, 'export async function POST', SIGN_CHECK, 'T16 记录点位置');
  assert.ok(before.length > 800, `验签之前那段只切出 ${before.length} 字 —— 锚点形态变了,守卫会空转`);
  assert.doesNotMatch(before, /lastCallbackIp/, '验签之前出现了来源 IP 记录 —— 任何人都能刷基线');
  assert.doesNotMatch(before, /noteCallbackSourceIp\(/, '验签之前调了记录点 —— 任何人都能刷基线');
  // 验签之后那段必须真的调了(只钉「之前没有」的话,把那一行整个删掉照样绿)
  const after = regionFrom(src, SIGN_CHECK, 'try {', 'T16 记录点接线');
  assert.match(after, /await noteCallbackSourceIp\(ip\);/, '验签之后没有记录来源 IP —— 入站变更告警永远不会响');
});

test('守卫 · 出站核对搭在 elitehubz-status-probe 上(不另开任务的理由见 elitehubzIpWatch.ts 文件头)', () => {
  const src = read('src/lib/scheduler.ts');
  const job = regionFrom(src, "key: 'elitehubz-status-probe'", "\n  {\n", 'T16 出站核对接线');
  assert.match(job, /await watchEgressIp\(now\);/, '拨测任务里没有调出站核对 —— 出站变更告警永远不会响');
  assert.match(job, /return probeEliteHubzStatus\(now\);/, '拨测的返回形状不许变(cronDegraded 读它)');
});

test('守卫 · 服务状况页 EliteHubz 卡真的拿到并渲染了那两行', () => {
  const health = read('src/lib/serviceHealth.ts');
  const card = regionFrom(health, 'export async function ehChannelService', '\nexport async function ', 'T16 卡片取数');
  assert.match(card, /readEhIpLines\(\)/, 'EliteHubz 卡没有读那两行');
  assert.match(card, /detail: v\.detail, lines \}/, '读了但没放进返回值 —— 页面上看不到');
  const client = read('src/app/admin/services/ServicesClient.tsx');
  assert.match(client, /lines\?: string\[\]/, '前端类型没有 lines');
  assert.match(client, /\(s\.lines \?\? \[\]\)\.map\(/, '前端没有渲染 lines —— 后端给了页面也不显示');
});

test('守卫 · 记录出口:变了 → 报警、相同 → 收掉,两条各自都走 reportCondition;首次两样都不做', () => {
  const src = read('src/lib/elitehubzIpWatch.ts');
  for (const fn of ['noteCallbackSourceIp', 'watchEgressIp'] as const) {
    const body = regionFrom(src, `export async function ${fn}`, '\nexport async function ', `T16 ${fn}`);
    assert.match(body, /if \(change\.kind === 'changed'\) \{[\s\S]*?reportCondition\([^)]*\), true\)/, `${fn}:变了没有报警`);
    assert.match(body, /if \(change\.kind === 'same'\) await reportCondition\([^)]*\), false\)/, `${fn}:相同没有收掉告警`);
  }
  assert.match(src, /if \(!ip\) return 'skipped';/, '取不到来源 IP 时不许记(「取不到」不是一个地址)');
});

test('守卫 · APP_EGRESS_IP 已登记进部署清单、FLY_PUBLIC_IP 走豁免并写明理由;.env.example 有样例', () => {
  const item = CONFIG_ITEMS.find((c) => c.key === 'APP_EGRESS_IP');
  assert.ok(item, 'APP_EGRESS_IP 没进部署清单 —— 运维不知道这个开关存在');
  assert.equal(item!.where, 'env');
  assert.match(item!.impact, /未配置,无法检测/);
  assert.match(ENV_NOT_CONFIG.FLY_PUBLIC_IP ?? '', /Fly 平台注入/);
  assert.match(read('.env.example'), /^APP_EGRESS_IP=""/m);
});

// 「交接文档 §3 有 EliteHubz 上线:白名单切换节」已并进 test/handover.test.ts(2026-09-11 T09):
// 11 个必含片段是 G1-12 ~ G1-22,步骤表 ≥ 8 行与「每一步都写了漏了会怎样」各一条结构测试。
