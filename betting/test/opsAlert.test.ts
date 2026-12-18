import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  sendVerdict, resolveVerdict, parseState, parseFormat, formatAlertBody,
  channelStatus, backupVerdict, alertText, clampDetail, REPEAT_MS,
} from '../src/lib/opsAlertSpec';
import { runtimeNotices } from '../src/lib/deploymentConfig';
import { DEGRADED_OF } from '../src/lib/cronDegraded';
import { regionFrom } from './sliceAt';

// 运维告警通道(2026-08-24 生产级差距评估第一批修复)的守卫。
//
// 这条链路的失败形态**全部是静默的** —— 配错了、没接上、节流写反了,
// 表现都是"群里很安静",而"很安静"与"通道好着只是没故障"在任何界面上都同形。
// 所以判据全部抽在纯层,这里逐条真跑。

// ── 节流 ────────────────────────────────────────────────────────────────────

test('告警节流:首次必发', () => {
  const v = sendVerdict(null, 1_000_000, 'warn');
  assert.equal(v.send, true);
  assert.equal(v.send && v.kind, 'first');
});

test('告警节流:状态读不出来(库挂了)也必发 —— 那正是最该告警的时刻', () => {
  // fail-open 是有意的:宁可重复发,不可因为记不住而不发。
  const v = sendVerdict(null, 0, 'critical');
  assert.equal(v.send, true, '状态为 null 时被节流掉了 —— 数据库故障将不会有任何告警');
});

test('告警节流:间隔内不重复发', () => {
  const now = 1_000_000;
  const prev = { lastSentAt: now - 60_000, firstAt: now - 60_000, count: 1 };
  assert.equal(sendVerdict(prev, now, 'critical').send, false, 'critical 一分钟就重复发 = 会被人静音');
  assert.equal(sendVerdict(prev, now, 'warn').send, false);
});

test('告警节流:超过间隔后重复提醒,且保留首次时刻(用来算「已持续多久」)', () => {
  const first = 1_000_000;
  const prev = { lastSentAt: first, firstAt: first, count: 1 };
  const now = first + REPEAT_MS.critical + 1;
  const v = sendVerdict(prev, now, 'critical');
  assert.equal(v.send, true);
  assert.equal(v.send && v.kind, 'repeat');
  assert.equal(v.send && v.nextState.firstAt, first, 'firstAt 被覆盖了 —— 「已持续 N 分钟」会永远显示 0');
  assert.equal(v.send && v.nextState.count, 2);
});

test('告警节流:warn 比 critical 稀疏', () => {
  const first = 1_000_000;
  const prev = { lastSentAt: first, firstAt: first, count: 1 };
  const now = first + REPEAT_MS.critical + 1; // 过了 critical 的间隔,没过 warn 的
  assert.equal(sendVerdict(prev, now, 'critical').send, true);
  assert.equal(sendVerdict(prev, now, 'warn').send, false);
});

test('恢复通知:没发过告警就不发恢复 —— 否则收到的人会去找一条不存在的告警', () => {
  assert.equal(resolveVerdict(null), false);
  assert.equal(resolveVerdict({ lastSentAt: 1, firstAt: 1, count: 1 }), true);
});

test('状态解析:坏数据当成没有状态(而不是抛),于是退回「首次必发」', () => {
  assert.equal(parseState(null), null);
  assert.equal(parseState('不是 json'), null);
  assert.equal(parseState('{"lastSentAt":"x"}'), null);
  assert.deepEqual(parseState('{"lastSentAt":5,"firstAt":3}'), { lastSentAt: 5, firstAt: 3, count: 1 });
});

// ── 消息成文:每种格式各钉一条 ───────────────────────────────────────────────
//
// **不合并成一条 `some`**:四种格式是四个各自会出错的落点,合并之后删掉其中一种
// 照样绿,而那一种的故障形态是「页面显示已配置、群里一条都收不到」(纪律 ②⁷)。

const A = { key: 'k', severity: 'critical' as const, title: '备份停了', detail: '已经 30 小时' };

test('消息成文:slack 用 text 字段', () => {
  const b = formatAlertBody('slack', A, 'first');
  assert.equal(typeof b.text, 'string');
  assert.match(String(b.text), /备份停了/);
});

test('消息成文:discord 用 content 字段', () => {
  const b = formatAlertBody('discord', A, 'first');
  assert.equal(typeof b.content, 'string');
  assert.match(String(b.content), /备份停了/);
});

test('消息成文:飞书要 msg_type + content.text 的嵌套形状', () => {
  const b = formatAlertBody('feishu', A, 'first') as { msg_type: string; content: { text: string } };
  assert.equal(b.msg_type, 'text');
  assert.match(b.content.text, /备份停了/);
});

test('消息成文:json(默认)带结构化字段,给自建接收端用', () => {
  const b = formatAlertBody('json', A, 'first');
  assert.equal(b.key, 'k');
  assert.equal(b.severity, 'critical');
  assert.equal(b.title, '备份停了');
});

test('消息成文:恢复通知的 severity 是 resolved,不是原来的档', () => {
  const b = formatAlertBody('json', A, 'resolved');
  assert.equal(b.severity, 'resolved', '恢复通知还标着 critical —— 收到的人会以为又出事了');
});

test('消息成文:重复提醒带「已持续多久」,首次不带', () => {
  assert.match(alertText(A, 'repeat', 42), /已持续 42 分钟/);
  assert.doesNotMatch(alertText(A, 'first'), /已持续/);
});

test('格式解析:认不出的值退回 json,不抛', () => {
  assert.equal(parseFormat(undefined), 'json');
  assert.equal(parseFormat('SLACK'), 'slack');
  assert.equal(parseFormat('乱填'), 'json');
});

// ── 通道状态 ────────────────────────────────────────────────────────────────

test('通道状态:没配 = 未配置,且说明里要讲清后果', () => {
  const s = channelStatus({});
  assert.equal(s.configured, false);
  assert.match(s.configured === false ? s.detail : '', /不会有人被通知|主动打开/);
});

test('通道状态:内网地址被出站地址闸拒绝(SSRF 面)', () => {
  const s = channelStatus({ OPS_ALERT_WEBHOOK: 'http://169.254.169.254/latest/meta-data/' });
  assert.equal(s.configured, false, '云厂商元数据地址被当成了合法的告警通道');
  assert.equal(s.configured === false ? s.reason : '', 'unsafe');
});

test('通道状态:配好了只回主机名 —— webhook 地址本身就是凭据', () => {
  const s = channelStatus({ OPS_ALERT_WEBHOOK: 'https://open.feishu.cn/open-apis/bot/v2/hook/SECRET', OPS_ALERT_FORMAT: 'feishu' });
  assert.equal(s.configured, true);
  assert.equal(s.configured === true ? s.host : '', 'open.feishu.cn');
  assert.equal(s.configured === true ? s.format : '', 'feishu');
  assert.doesNotMatch(JSON.stringify(s), /SECRET/, '通道状态把完整地址回出去了 —— 那是凭据');
});

// ── 备份看门狗判据 ──────────────────────────────────────────────────────────

test('备份判据:从来没有过 = 严重(不是「稍晚」,是此刻任何事故都不可逆)', () => {
  const v = backupVerdict(null, new Date('2026-08-24T00:00:00Z'));
  assert.equal(v.level, 'critical');
  assert.match(v.detail, /从未成功备份/);
});

test('备份判据:超过阈值 = 严重,且说明里带上实际过了多久', () => {
  const now = new Date('2026-08-24T00:00:00Z');
  const last = new Date(now.getTime() - 40 * 3_600_000);
  const v = backupVerdict(last, now, 26);
  assert.equal(v.level, 'critical');
  assert.match(v.detail, /40 小时前/);
});

test('备份判据:阈值内 = 正常(不许常亮 —— 一页里有一条永远黄的,整页就没人看了)', () => {
  const now = new Date('2026-08-24T00:00:00Z');
  assert.equal(backupVerdict(new Date(now.getTime() - 3 * 3_600_000), now, 26).level, 'ok');
  // 边界:恰好等于阈值不算陈旧
  assert.equal(backupVerdict(new Date(now.getTime() - 26 * 3_600_000), now, 26).level, 'ok');
});

// ── 接线(判据写对了,接错地方故障形态一模一样 —— 纪律 ②⁗)────────────────────

test('接线:通道没配时,服务状况页必须挂一条提醒', () => {
  // 真跑 runtimeNotices,而不是 grep 源码:它是页面拿到那条提醒的唯一来源。
  const notices = runtimeNotices({});
  const hit = notices.find((n) => n.key === 'OPS_ALERT_WEBHOOK');
  assert.ok(hit, '通道没配而页面上一条提醒都没有 —— 「配置面存在但没人读」的告警版本');
  assert.equal(hit.level, 'warn');
});

test('接线:通道配好之后那条提醒必须消失(否则会变成一条永远挂着的黄)', () => {
  const notices = runtimeNotices({ OPS_ALERT_WEBHOOK: 'https://hooks.slack.com/services/x/y/z' });
  assert.equal(notices.find((n) => n.key === 'OPS_ALERT_WEBHOOK'), undefined);
});

test('接线:备份看门狗的降级判据真的会命中(服务状况页那一半)', () => {
  const pred = DEGRADED_OF['backup-watchdog'];
  assert.ok(pred, '看门狗没登记降级判据 —— 通道没配的实例上,页面是唯一的信号');
  assert.equal(pred({ stale: false, detail: '上次成功备份 3 小时前' }), null, '正常时也标黄 = 整页没人看');
  assert.match(String(pred({ stale: true, detail: '从未成功备份过' })), /从未成功备份过/);
});

test('接线:调度器在「抛错」和「没干成」两条路径上都报告了', () => {
  // 只钉其中一条的话,另一条静默失效 —— 而两条的表现都是"群里很安静"。
  const src = readFileSync('src/lib/scheduler.ts', 'utf8');
  const region = regionFrom(src, 'export async function runDueJobs', 'push({ key: job.key, ran })', 'runDueJobs 主体');
  assert.match(region, /await notify\(job, degraded \?/, '「跑完了但没干成」这条路径没有报告');
  assert.match(region, /await notify\(job, \{ kind: 'threw'/, '「任务抛错」这条路径没有报告');
});

test('接线:备份脚本成功后必须打心跳(不打的话看门狗会一直报假警)', () => {
  const src = readFileSync('scripts/db-backup.mjs', 'utf8');
  assert.match(src, /backup:lastOk/, '备份脚本不写心跳 —— 看门狗看不到它跑过');
  const main = regionFrom(src, 'function main() {', '\nmain();', 'db-backup 的 main');
  assert.match(main, /heartbeat\(env, name, mb\)/, '心跳没有被 main 调用');
  // 心跳必须在上传成功之后:提前打的话,上传失败时看门狗仍然显示"备份正常"。
  assert.ok(
    main.indexOf("aws") < main.indexOf('heartbeat(env, name, mb)'),
    '心跳打在上传之前 —— 上传失败也会显示备份正常,这正是要防的静默形态',
  );
});

test('接线:备份看门狗登记进了调度器(没登记 = 判据写了没人跑)', () => {
  // scheduler.ts 引用链上有 server-only,测试文件 import 它会整个中止 → 只能扫源码。
  // 所以这条只作为「登记存在」的下限,真正的行为判据在上面的纯函数用例里。
  const src = readFileSync('src/lib/scheduler.ts', 'utf8');
  assert.match(src, /key: 'backup-watchdog'/, '看门狗没进 JOBS —— 它永远不会被执行');
  assert.match(src, /backupVerdict\(/, '看门狗没有调用判据函数');
});

// ── 出网内容的长度闸 ────────────────────────────────────────────────────────
//
// `detail` 有一路来源是异常原文,而告警是往**平台之外**发的 —— 数据库驱动的报错
// 有可能把参数值带进消息里。不截断的话,这就成了一条把业务数据推到 IM 群的通道,
// 而且没有任何东西会提示你它发生了。

test('出网闸:超长说明被截断,且留下明确记号(两种出网形态各钉一条)', () => {
  const long = { key: 'k', severity: 'warn' as const, title: 't', detail: 'x'.repeat(5000) };
  const text = alertText(long, 'first');
  assert.ok(text.length < 1000, `说明没有被截断(${text.length} 字符)—— 异常原文可能带业务数据出网`);
  assert.match(text, /已截断/, '截断了却不说,看到的人会以为信息就这么多');
});

test('出网闸:json 形态的 detail 也要过同一道闸(它同样出网)', () => {
  const long = { key: 'k', severity: 'warn' as const, title: 't', detail: 'y'.repeat(5000) };
  const b = formatAlertBody('json', long, 'first');
  assert.ok(String(b.detail).length < 1000, 'json 形态绕过了长度闸');
});

test('出网闸:正常长度的说明一字不改', () => {
  assert.equal(clampDetail('上次成功备份 3 小时前'), '上次成功备份 3 小时前');
});
