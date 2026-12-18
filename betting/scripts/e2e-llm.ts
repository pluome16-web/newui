// 大模型管道 · 服务层 E2E(betting_test 专用)。
//
// 真 key 还没到位,所以用一个**可控的假供应商**:起一个本地 HTTP 服务,
// 按 OpenAI 的响应形状回话,通过 `LLM_BASE_URL_OPENAI` 指过去。
// 这样「请求形状对不对、流水记没记、限额拦不拦、红线拦不拦」全部可以真跑,
// 真 key 到位后只是把地址换回官方 —— 不改任何代码(PRD §2 的口径)。
//
// **本地假服务用 127.0.0.1,而出站闸禁止内网地址** —— 这不是矛盾,是设计:
// 闸只在 `endpointFor` 里拦,而 E2E 需要绕过它才能测别的东西。所以这里
// 显式关掉闸(`LLM_E2E_ALLOW_LOCAL`),并**单独有一条断言**验证闸本身还在生效。
import http from 'node:http';
import { prisma } from '../src/lib/prisma';
import { setLlmProvider, setLlmApiKey, setLlmCaps, llmView, isLlmReady } from '../src/lib/llm/config';
import { complete, failureText } from '../src/lib/llm/client';
import { monthUsage, checkCaps, capsFor } from '../src/lib/llm/usage';
import { archiveLlmUsage } from '../src/lib/llm/archive';
import { checkOutboundUrl } from '../src/lib/outboundUrl';
import { tenantById } from '../src/lib/tenant';
import { fixtureTenant } from './e2eFixture';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

interface FakeState { lastBody: unknown; lastAuth: string | null; mode: 'ok' | 'error'; calls: number }

async function startFake(state: FakeState): Promise<{ port: number; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      state.calls++;
      state.lastAuth = req.headers.authorization ?? null;
      try { state.lastBody = JSON.parse(raw); } catch { state.lastBody = raw; }
      if (state.mode === 'error') {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Incorrect API key provided' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{ message: { content: '正常' } }],
        usage: { prompt_tokens: 11, completion_tokens: 3 },
      }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  return { port, close: () => new Promise<void>((r) => { server.close(() => r()); }) };
}

async function main() {
  // 夹具改为**显式共享租户**(2026-08-13):此前锚的是「含 alice 的最新租户」,
  // 而 alice 从来不是种子数据 —— 它是六合彩 E2E 的临时用户,库里之所以有,
  // 是因为那条脚本中断过。清一次测试库这里就红,详见 `scripts/e2eFixture.ts`。
  const t0 = await fixtureTenant();
  // **自己造一个干净租户当对照,不要随便挑一个**(2026-08-09 修)。
  // 原来是 `findFirst({ id: { not: t0.id } })` —— 挑到谁完全看测试库里有什么,
  // 而这条断言说的是「另一个租户没配」。实撞:AI 探针要真实密钥,给某个租户配过之后
  // 这条就红了,报错指着租户隔离,根因却是「挑中的那个恰好配过」。
  // 要验的是**隔离**(A 的 key 不串到 B、A 的用量不算到 B 头上),
  // 那就用一个自己建的、确定没配过的 B —— 这条属性才由本脚本掌控。
  const other = await prisma.tenant.create({
    data: { slug: `llm-iso-${Date.now()}`, name: 'llm-iso' },
  });

  const state: FakeState = { lastBody: null, lastAuth: null, mode: 'ok', calls: 0 };
  const fake = await startFake(state);
  const savedBase = process.env.LLM_BASE_URL_OPENAI;
  const savedCfg = t0.config;
  const since = new Date();

  try {
    // ── ① 未配置时的形态:明确的「未配置」,不是静默失灵 ──────────────────
    await setLlmApiKey(t0.id, '');
    let tenant = (await tenantById(t0.id))!;
    check('未配置的租户:isLlmReady = false', isLlmReady(tenant) === false);
    const notCfg = await complete({ tenant, feature: 'test', messages: [{ role: 'user', content: 'hi' }] });
    check('未配置时返回明确的 not-configured(不是静默成功也不是笼统报错)',
      !notCfg.ok && notCfg.failure.kind === 'not-configured', notCfg.ok ? 'ok=true' : notCfg.failure.kind);

    // ── ② 出站地址闸仍在生效(先证明闸是真的,再关掉它测别的)───────────
    check('出站闸拦住本地地址(证明它不是摆设)',
      checkOutboundUrl(`https://127.0.0.1:${fake.port}/v1/chat/completions`).ok === false);
    check('出站闸拦住云元数据地址', checkOutboundUrl('https://169.254.169.254/').ok === false);

    // 指向假服务(仅 E2E:用 http 起本地服务,所以要临时放行)
    process.env.LLM_BASE_URL_OPENAI = `http://127.0.0.1:${fake.port}`;
    process.env.LLM_E2E_ALLOW_LOCAL = '1';

    // ── ③ 配置 + 真调用 ─────────────────────────────────────────────────
    await setLlmProvider(t0.id, 'openai', 'gpt-4o-mini', 'e2e');
    await setLlmApiKey(t0.id, 'sk-e2e-secret-key', 'e2e');
    tenant = (await tenantById(t0.id))!;
    check('配置后 isLlmReady = true', isLlmReady(tenant) === true);

    const view = llmView(tenant);
    check('读侧永不回显密钥(只有 configured 布尔)',
      view.configured === true && !JSON.stringify(view).includes('sk-e2e'),
      JSON.stringify(view).slice(0, 120));

    const r1 = await complete({ tenant, feature: 'test', maxTokens: 32, messages: [{ role: 'user', content: '回复两个字:正常' }] });
    check('调用成功并归一化了用量', r1.ok && r1.text === '正常' && r1.inputTokens === 11 && r1.outputTokens === 3,
      r1.ok ? `text=${r1.text} in=${r1.inputTokens} out=${r1.outputTokens}` : r1.failure.kind);
    check('鉴权头按 OpenAI 规范发出(Bearer + 真实密钥)', state.lastAuth === 'Bearer sk-e2e-secret-key', state.lastAuth ?? 'null');
    const body = state.lastBody as { model?: string; max_tokens?: number; messages?: unknown[] };
    check('请求体形状正确(model / max_tokens / messages)',
      body.model === 'gpt-4o-mini' && body.max_tokens === 32 && Array.isArray(body.messages));

    // ── ④ 流水:成功一条 ────────────────────────────────────────────────
    let rows = await prisma.llmUsage.findMany({ where: { tenantId: t0.id, createdAt: { gte: since } } });
    check('成功调用记了一条流水', rows.length === 1 && rows[0].ok === true && rows[0].inputTokens === 11,
      `rows=${rows.length}`);
    check('流水带 feature 标识(月底能按功能分账)', rows[0]?.feature === 'test', rows[0]?.feature);

    // ── ⑤ 数据红线:含身份信息的上下文在**发出去之前**被拦 ───────────────
    const before = state.calls;
    const red = await complete({ tenant, feature: 'test', messages: [{ role: 'user', content: '玩家 alice@example.com 的画像' }] });
    check('含邮箱的上下文被拒绝', !red.ok && red.failure.kind === 'redline', red.ok ? 'ok=true' : red.failure.kind);
    check('**被拒的调用根本没发出去**(数据没离开这台机器)', state.calls === before, `calls ${before} → ${state.calls}`);
    const redRows = await prisma.llmUsage.count({ where: { tenantId: t0.id, createdAt: { gte: since } } });
    check('红线拦截不计入用量(没花钱就不该记账)', redRows === 1, `rows=${redRows}`);

    // ── ⑥ 供应商错误原样透出 ────────────────────────────────────────────
    state.mode = 'error';
    const err = await complete({ tenant, feature: 'test', messages: [{ role: 'user', content: 'hi' }] });
    // `failureText` 是后台统一的文案出口,拿它取消息 —— 判别联合里只有部分分支带 message,
    // 直接读 `.message` 类型上就不成立(typecheck 当场拦下)。
    const errMsg = err.ok ? 'ok=true' : failureText(err.failure);
    check('供应商 401 原样透出(带状态码与原文,不是"连接失败")',
      !err.ok && err.failure.kind === 'provider'
      && errMsg.includes('401') && errMsg.includes('Incorrect API key'),
      errMsg.slice(0, 80));
    rows = await prisma.llmUsage.findMany({ where: { tenantId: t0.id, createdAt: { gte: since } }, orderBy: { createdAt: 'asc' } });
    check('**失败的调用也记流水**(失败同样花钱)', rows.length === 2 && rows[1].ok === false, `rows=${rows.length}`);
    state.mode = 'ok';

    // ── ⑦ 月度上限 ──────────────────────────────────────────────────────
    await setLlmCaps(t0.id, 2, null, 'e2e');
    tenant = (await tenantById(t0.id))!;
    const cap = await checkCaps(tenant);
    check('已用 2 次 / 上限 2 次 → 拦住,且错误里带已用与上限',
      !cap.ok && /2 \/ 2/.test(cap.reason ?? ''), cap.reason ?? 'ok');
    const capped = await complete({ tenant, feature: 'test', messages: [{ role: 'user', content: 'hi' }] });
    check('超限的调用被拒且没有发出去', !capped.ok && capped.failure.kind === 'cap-exceeded');

    // 上限口径:未配 = 平台默认;0 = 不限
    await setLlmCaps(t0.id, null, null, 'e2e');
    tenant = (await tenantById(t0.id))!;
    check('上限未配 = 平台默认(不是"不限")', capsFor(tenant).maxCalls > 0, String(capsFor(tenant).maxCalls));
    await setLlmCaps(t0.id, 0, 0, 'e2e');
    tenant = (await tenantById(t0.id))!;
    check('上限显式填 0 = 不限', capsFor(tenant).maxCalls === 0 && (await checkCaps(tenant)).ok === true);

    // ── ⑧ 本月已用 = 超限判定读的同一个数 ───────────────────────────────
    const usage = await monthUsage(tenant);
    check('本月已用与流水行数一致(界面与拦截读同一个查询)',
      usage.calls === rows.length && usage.failures === 1, `calls=${usage.calls} failures=${usage.failures}`);
    check('周期键是自然月而不是滚动 30 天', /^\d{4}-\d{2}$/.test(usage.monthKey), usage.monthKey);

    // ── ⑨ 租户隔离:A 的调用绝不可能用到 B 的 key ────────────────────────
    {
      const b = await tenantById(other.id);
      check('另一个租户没配 = 没配(不会串到 A 的 key 上)',
        b ? isLlmReady(b) === false || llmView(b).configured === false : true);
      const bUsage = await monthUsage(b!);
      check('另一个租户的用量为 0(A 的流水没算到 B 头上)', bUsage.calls === 0, `calls=${bUsage.calls}`);
    }

    // ── ⑩ 审计:密钥变更留痕且不含密钥 ──────────────────────────────────
    const audits = await prisma.auditLog.findMany({
      where: { tenantId: t0.id, action: { startsWith: 'llm.' }, createdAt: { gte: since } },
    });
    check('密钥设置/上限变更都写了审计', audits.some((a) => a.action === 'llm.key.set') && audits.some((a) => a.action === 'llm.caps.set'),
      audits.map((a) => a.action).join(','));
    check('审计里不含密钥原文', !JSON.stringify(audits).includes('sk-e2e'));

    // ── ⑪ 归档:超期明细 → 月度聚合 → 删明细 ────────────────────────────
    // 时区:改用 Prisma 写时间戳(裸 SQL 的 now() 存的是会话本地钟面,实测差 8 小时;
    // 这两处的区间够大所以结果没被翻掉,但形态相同 —— 一并收口,免得下一个人照抄)。
    await prisma.llmUsage.updateMany({
      where: { tenantId: t0.id },
      data: { createdAt: new Date(Date.now() - 200 * 24 * 3_600_000) },
    });
    const arc = await archiveLlmUsage();
    check('归档把超期明细聚合并删除', arc.deleted >= 2 && arc.archivedRows >= 1,
      `scanned=${arc.scanned} archived=${arc.archivedRows} deleted=${arc.deleted}`);
    const left = await prisma.llmUsage.count({ where: { tenantId: t0.id } });
    check('明细已清空', left === 0, `left=${left}`);
    const months = await prisma.llmUsageMonth.findMany({ where: { tenantId: t0.id } });
    const totalCalls = months.reduce((s, m) => s + m.calls, 0);
    const totalFails = months.reduce((s, m) => s + m.failures, 0);
    check('聚合后总数守恒(成功+失败都在)', totalCalls === rows.length && totalFails === 1,
      `calls=${totalCalls} failures=${totalFails} vs ${rows.length}/1`);
  } finally {
    // 复原:配置、流水、审计、环境变量
    await prisma.llmUsage.deleteMany({ where: { tenantId: t0.id } });
    await prisma.llmUsageMonth.deleteMany({ where: { tenantId: t0.id } });
    await prisma.auditLog.deleteMany({ where: { tenantId: t0.id, action: { startsWith: 'llm.' }, createdAt: { gte: since } } });
    await prisma.tenant.update({ where: { id: t0.id }, data: { config: savedCfg as object } });
    // 本脚本自己建的对照租户要删掉 —— 留着会让下一个「随便挑一个租户」的用例挑到它
    // (那正是这条断言当初红掉的机制)。
    await prisma.tenant.delete({ where: { id: other.id } }).catch(() => { /* 已被别处清掉 */ });
    if (savedBase === undefined) delete process.env.LLM_BASE_URL_OPENAI; else process.env.LLM_BASE_URL_OPENAI = savedBase;
    delete process.env.LLM_E2E_ALLOW_LOCAL;
    await fake.close();
  }
  process.exitCode = failed;
}

main().finally(() => prisma.$disconnect());
