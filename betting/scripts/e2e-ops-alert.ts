// 运维告警通道 E2E(betting_test 专用)。
//
// ── 为什么纯函数单测不够 ──────────────────────────────────────────────────
// 判据(节流、恢复、成文)已在 `test/opsAlert.test.ts` 里逐条真跑过。这里验的是
// **接线之后的状态机**:节流状态真的落库了吗?恢复真的把它清了吗?发送失败会不会
// 把下一轮也节流掉?这三条都要真的读写数据库才看得见,而它们错了的表现全都是
// 「群里很安静」—— 与「通道好着只是没故障」在任何界面上完全同形。
//
// **不打真实外网**:出站地址闸只放行 https 公网主机,而本用例的目的不是验证 TLS,
// 是验证状态机。所以把 `fetch` 换成一个记账用的桩,把「发出去了几条、什么内容」
// 变成可断言的事实。真实通道通不通,由运维配好之后手动触发一次备份来确认
// (`.gitea/workflows/backup.yml` 的 workflow_dispatch)。
//
// 运行:DATABASE_URL=...betting_test npx tsx scripts/e2e-ops-alert.ts

import { prisma } from '../src/lib/prisma';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

const WEBHOOK = 'https://hooks.example.com/services/ops-alert-e2e';
const KEY = 'e2e-ops-alert';
const STATE_KEY = `opsalert:${KEY}`;

let sent: Array<Record<string, unknown>> = [];
let failNext = false;

// 桩装在 import 目标模块**之前** —— opsAlert.ts 里用的是全局 fetch,
// 模块加载时不会捕获引用,所以这里替换全局即可。
const realFetch = globalThis.fetch;
globalThis.fetch = (async (_url: string, init?: RequestInit) => {
  sent.push(JSON.parse(String(init?.body ?? '{}')));
  if (failNext) return new Response('boom', { status: 500 });
  return new Response('ok', { status: 200 });
}) as typeof fetch;

process.env.OPS_ALERT_WEBHOOK = WEBHOOK;
process.env.OPS_ALERT_FORMAT = 'json';

const ALERT = { key: KEY, severity: 'critical' as const, title: 'E2E 测试告警', detail: '这是一条测试' };

function check(label: string, cond: boolean, extra = '') {
  if (!cond) { console.error(`✗ ${label}${extra ? ` — ${extra}` : ''}`); process.exitCode = 1; }
  else console.log(`✓ ${label}${extra ? ` — ${extra}` : ''}`);
}

async function state() {
  const row = await prisma.systemState.findUnique({ where: { key: STATE_KEY }, select: { value: true } });
  return row?.value ?? null;
}

async function main() {
  await prisma.systemState.deleteMany({ where: { key: STATE_KEY } });

  // 动态 import:必须在 fetch 桩与环境变量就位之后再加载模块
  // (顶层 await 在本项目的 tsx 配置下不可用,所以放这里而不是文件头)。
  const { fireAlert, clearAlert, reportCondition, channelStatus } = await import('../src/lib/opsAlert');

  try {
    // ① 通道状态:配好了就该说配好了,且不许把完整地址回出去(它是凭据)
    const ch = channelStatus();
    check('①通道识别为已配置', ch.configured === true);
    check('①状态里不含完整 webhook 地址(那是凭据)', !JSON.stringify(ch).includes('ops-alert-e2e'));

    // ② 首次告警:真发出去,且状态落库
    sent = [];
    const r1 = await fireAlert(ALERT);
    check('②首次告警发出', r1 === 'sent', r1);
    check('②确实产生了一次外发', sent.length === 1, `${sent.length} 条`);
    check('②消息体带标题', String(sent[0]?.title) === 'E2E 测试告警');
    check('②节流状态已落库', (await state()) !== null);

    // ③ 立刻再报同一件事 → 被节流,不再外发
    sent = [];
    const r2 = await fireAlert(ALERT);
    check('③间隔内重复报被节流', r2 === 'throttled', r2);
    check('③没有产生第二次外发', sent.length === 0, `${sent.length} 条`);

    // ④ 恢复:发一条「已恢复」,并把状态清掉
    sent = [];
    const r3 = await clearAlert(KEY, ALERT.title);
    check('④恢复通知发出', r3 === 'sent', r3);
    check('④恢复通知标成 resolved', String(sent[0]?.severity) === 'resolved');
    check('④节流状态已清空(下次出问题要能立刻发)', (await state()) === null);

    // ⑤ 没发过告警时不发恢复 —— 否则收到的人会去找一条不存在的告警
    sent = [];
    const r4 = await clearAlert(KEY, ALERT.title);
    check('⑤没发过告警就不发恢复', r4 === 'noop', r4);
    check('⑤确实没有外发', sent.length === 0);

    // ⑥ 恢复之后再出问题 → 按首次处理,立即发(不受上一轮节流影响)
    sent = [];
    const r5 = await fireAlert(ALERT);
    check('⑥恢复后再次出问题立即发', r5 === 'sent', r5);
    await prisma.systemState.deleteMany({ where: { key: STATE_KEY } });

    // ⑦ **发送失败不许写状态** —— 写了的话这一次的失败会把下一轮也节流掉,
    //    故障期反而更安静,而那正是最需要提醒的时候。
    sent = [];
    failNext = true;
    const r6 = await fireAlert(ALERT);
    check('⑦外发失败如实返回 failed', r6 === 'failed', r6);
    check('⑦失败后没有写节流状态(否则故障期会更安静)', (await state()) === null);
    failNext = false;
    const r7 = await fireAlert(ALERT);
    check('⑦下一轮仍然会尝试发送', r7 === 'sent', r7);

    // ⑧ reportCondition 的两个方向
    await prisma.systemState.deleteMany({ where: { key: STATE_KEY } });
    sent = [];
    await reportCondition(ALERT, true);
    check('⑧出问题时报警', sent.length === 1);
    sent = [];
    await reportCondition(ALERT, false);
    check('⑧恢复时报恢复', sent.length === 1 && String(sent[0]?.severity) === 'resolved');
    check('⑧恢复后状态清空', (await state()) === null);

    // ⑨ 没配通道时**不报错、也不假装发出去** —— 「没配」是常态,由页面提醒兜底
    delete process.env.OPS_ALERT_WEBHOOK;
    sent = [];
    const r8 = await fireAlert(ALERT);
    check('⑨没配通道时返回 no-channel 而不是抛错', r8 === 'no-channel', r8);
    check('⑨没配通道时没有任何外发', sent.length === 0);
  } finally {
    await prisma.systemState.deleteMany({ where: { key: STATE_KEY } });
    globalThis.fetch = realFetch;
  }

  console.log(process.exitCode ? '\n运维告警通道 E2E:有失败\n' : '\n运维告警通道 E2E:全部通过\n');
}

main().then(() => process.exit(process.exitCode ?? 0)).catch((e) => { console.error(e); process.exit(1); });
