// 画像摘要 · 服务层 E2E(betting_test 专用)。
//
// 用一个**可控的假供应商**跑通:生成 → 缓存命中 → 画像变化重算 → 留痕 → 归档。
// 重心是两条,它们失效都**不报错**:
//   ① 分桶缓存真的命中(同桶内分数变化不重新付费);
//   ② 玩家标签绝不出现在留痕里(留痕存的就是出站上下文)。
import http from 'node:http';
import { prisma } from '../src/lib/prisma';
import { setLlmProvider, setLlmApiKey } from '../src/lib/llm/config';
import { generateSummary, readSummary } from '../src/lib/profileSummary';
import { archiveLlmTraces } from '../src/lib/llm/trace';
import { tenantById } from '../src/lib/tenant';
import { fixtureTenant, fixtureUser } from './e2eFixture';
import { assertTestDb } from './assertTestDb';

// 只许连测试库(betting_test)。档位与理由:scripts/dbScriptScopes.ts
assertTestDb();

let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failed = 1;
}

const GOOD = JSON.stringify([
  { label: '价值', text: 'A 档高价值玩家' },
  { label: '趋势', text: '生命周期进入衰退' },
  { label: '流失', text: '风险偏高,主因久未下注' },
]);

interface Fake { calls: number; body: string; reply: string }

async function startFake(st: Fake) {
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      st.calls++; st.body = raw;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: st.reply } }], usage: { prompt_tokens: 50, completion_tokens: 30 } }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { port: (server.address() as { port: number }).port, close: () => new Promise<void>((r) => { server.close(() => r()); }) };
}

async function main() {
  // 夹具改为**显式共享租户**(2026-08-13):此前锚的是「含 alice 的最新租户」,
  // 而 alice 从来不是种子数据 —— 它是六合彩 E2E 的临时用户,库里之所以有,
  // 是因为那条脚本中断过。清一次测试库这里就红,详见 `scripts/e2eFixture.ts`。
  const t0 = await fixtureTenant();
  const alice = await fixtureUser('alice');

  const st: Fake = { calls: 0, body: '', reply: GOOD };
  const fake = await startFake(st);
  const savedCfg = t0.config;
  const savedTags = alice.tags;
  const savedBase = process.env.LLM_BASE_URL_OPENAI;

  try {
    process.env.LLM_BASE_URL_OPENAI = `http://127.0.0.1:${fake.port}`;
    process.env.LLM_E2E_ALLOW_LOCAL = '1';
    await setLlmProvider(t0.id, 'openai', 'gpt-4o-mini', 'e2e');
    await setLlmApiKey(t0.id, 'sk-e2e-summary', 'e2e');
    await prisma.profileSummary.deleteMany({ where: { tenantId: t0.id } });
    await prisma.llmTrace.deleteMany({ where: { tenantId: t0.id } });

    // **给玩家打一个含身份信息的标签** —— 全场最重要的夹具:
    // 它必须一路都不出现在出站上下文与留痕里。
    await prisma.user.update({
      where: { id: alice.id },
      data: { tags: ['张三的小号', '催过款 13800138000'] },
    });

    let tenant = (await tenantById(t0.id))!;

    // ── ① 首次生成 ──────────────────────────────────────────────────────
    const r1 = await generateSummary(tenant, alice.id);
    check('首次生成成功', r1.ok, r1.ok ? `${r1.data.points.length} 条` : JSON.stringify(r1.failure));
    check('首次不是缓存', r1.ok && r1.data.cached === false);
    check('真的调用了一次供应商', st.calls === 1, `calls=${st.calls}`);

    // ── ② 红线:标签不在发出去的请求体里 ─────────────────────────────────
    for (const leaked of ['张三', '13800138000', alice.id, 'alice']) {
      check(`发出去的请求体里没有「${leaked}」`, !st.body.includes(leaked));
    }

    // ── ③ 缓存命中:再点一次不花钱 ──────────────────────────────────────
    const r2 = await generateSummary(tenant, alice.id);
    check('再次生成命中缓存', r2.ok && r2.data.cached === true);
    check('**命中缓存时没有新的调用**(省钱设计成立)', st.calls === 1, `calls=${st.calls}`);

    // ── ④ 分桶行为由单测钉住,不在这里试 ─────────────────────────────────
    // **第一版这里写了「把时间往后推 3 天,应仍命中缓存」,实测红了 —— 而代码是对的。**
    // 往后推时间不只推账龄:近 30 天活跃天数、流失分都是**滚动窗口**,一起跟着动,
    // 于是桶真的跨了。这个夹具从同一个"当前时刻"派生出了好几个互相有约束的量,
    // 隔离不住要验的那一个(与项目记过的「夹具跨月界」同源)。
    //
    // 所以分桶行为交给纯函数单测(`test/profileSummary.test.ts`:同桶不变、跨桶才变、
    // 账龄压根不是指纹的字段),E2E 只验它在真实链路上「命中就不花钱」——即上面 ③。

    // ── ⑤ 跨桶:画像真的变了才重算 ──────────────────────────────────────
    await prisma.profileSummary.updateMany({
      where: { tenantId: t0.id, userId: alice.id }, data: { fingerprint: 'forced-stale' },
    });
    const r4 = await generateSummary(tenant, alice.id);
    check('指纹对不上 → 重新生成', r4.ok && r4.data.cached === false);
    check('这次真的又调了一次', st.calls === 2, `calls=${st.calls}`);

    // ── ⑥ 只读路径不花钱 ───────────────────────────────────────────────
    const ro = await readSummary(tenant, alice.id);
    check('只读端点拿得到摘要', !!ro && ro.points.length >= 3);
    check('只读路径零调用', st.calls === 2, `calls=${st.calls}`);

    // ── ⑦ 留痕:每次调用一条,且不含身份信息 ─────────────────────────────
    const traces = await prisma.llmTrace.findMany({ where: { tenantId: t0.id }, orderBy: { createdAt: 'asc' } });
    check('留痕条数 = 真实调用次数', traces.length === 2, `traces=${traces.length} calls=${st.calls}`);
    check('留痕带提示词版本', traces.every((t) => t.promptVersion >= 1));
    const traceJson = JSON.stringify(traces);
    for (const leaked of ['张三', '13800138000', 'alice']) {
      check(`留痕里没有「${leaked}」`, !traceJson.includes(leaked));
    }

    // ── ⑧ 模型返回 markdown → 判不可用,且**留痕留住原始输出** ────────────
    st.reply = '- **高价值玩家**\n- 正在衰退';
    await prisma.profileSummary.updateMany({
      where: { tenantId: t0.id, userId: alice.id }, data: { fingerprint: 'forced-stale-2' },
    });
    const r5 = await generateSummary(tenant, alice.id);
    check('markdown 输出被判为不可用(不进界面)', !r5.ok && r5.failure.kind === 'unusable',
      r5.ok ? 'ok=true' : r5.failure.kind);
    const bad = await prisma.llmTrace.findFirst({ where: { tenantId: t0.id, ok: false }, orderBy: { createdAt: 'desc' } });
    check('失败留痕存了模型的原始输出(否则查不出它到底吐了什么)',
      !!bad?.output && bad.output.includes('高价值玩家'));
    // 失败不该污染缓存
    const stillOld = await readSummary(tenant, alice.id);
    check('生成失败不覆盖已有的好摘要', !!stillOld && stillOld.points.length >= 3);
    st.reply = GOOD;

    // ── ⑨ 未配置密钥:明确的 not-configured ─────────────────────────────
    await setLlmApiKey(t0.id, '', 'e2e');
    tenant = (await tenantById(t0.id))!;
    const r6 = await generateSummary(tenant, alice.id);
    check('未配置时返回明确的 not-configured(不是静默失灵)',
      !r6.ok && r6.failure.kind === 'not-configured');

    // ── ⑩ 留痕归档:超期直接删 ──────────────────────────────────────────
    // 时区:改用 Prisma 写时间戳(裸 SQL 的 now() 存的是会话本地钟面,实测差 8 小时;
    // 这两处的区间够大所以结果没被翻掉,但形态相同 —— 一并收口,免得下一个人照抄)。
    await prisma.llmTrace.updateMany({
      where: { tenantId: t0.id },
      data: { createdAt: new Date(Date.now() - 90 * 24 * 3_600_000) },
    });
    const arc = await archiveLlmTraces();
    check('超期留痕被清理', arc.deleted >= 3, `deleted=${arc.deleted}`);
    const left = await prisma.llmTrace.count({ where: { tenantId: t0.id } });
    check('留痕已清空', left === 0, `left=${left}`);
  } finally {
    await prisma.profileSummary.deleteMany({ where: { tenantId: t0.id } });
    await prisma.llmTrace.deleteMany({ where: { tenantId: t0.id } });
    await prisma.llmUsage.deleteMany({ where: { tenantId: t0.id } });
    await prisma.auditLog.deleteMany({ where: { tenantId: t0.id, action: { startsWith: 'llm.' } } });
    await prisma.user.update({ where: { id: alice.id }, data: { tags: savedTags } });
    await prisma.tenant.update({ where: { id: t0.id }, data: { config: savedCfg as object } });
    if (savedBase === undefined) delete process.env.LLM_BASE_URL_OPENAI; else process.env.LLM_BASE_URL_OPENAI = savedBase;
    delete process.env.LLM_E2E_ALLOW_LOCAL;
    await fake.close();
  }
  process.exitCode = failed;
}

main().finally(() => prisma.$disconnect());
