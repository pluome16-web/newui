import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LLM_PROVIDERS, PROVIDERS, endpointFor, isLlmProvider } from '../src/lib/llm/providers';

// 大模型管道 · 守卫(PRD §5 验收标准的可执行版本)。
//
// 分两类:① 注册表/适配层的**行为**断言(喂真实形状进去跑);
//        ② **接线**断言(纯函数写对、接错地方,故障形态一模一样 —— ②⁗)。

// ── 注册表 ────────────────────────────────────────────────────────────────
test('三家供应商都在注册表里,且 base URL 全是官方 https 常量', () => {
  assert.deepEqual([...LLM_PROVIDERS], ['openai', 'claude', 'openrouter']);
  for (const p of LLM_PROVIDERS) {
    const d = PROVIDERS[p];
    assert.match(d.baseUrl, /^https:\/\//, `${p} 的 base URL 不是 https`);
    assert.ok(d.defaultModel, `${p} 没有默认模型`);
    assert.ok(d.suggestedModels.length > 0, `${p} 没有建议模型清单`);
  }
});

test('请求形状按各家规范:Claude 的 system 必须是顶层字段,不能混在 messages 里', () => {
  const msgs = [
    { role: 'system' as const, content: '你是助手' },
    { role: 'user' as const, content: '你好' },
  ];
  const body = PROVIDERS.claude.body({ model: 'claude-sonnet-5', messages: msgs, maxTokens: 100 }) as Record<string, unknown>;
  assert.equal(body.system, '你是助手', 'Claude 的 system 没有提到顶层 —— 混在 messages 里对方会拒');
  assert.deepEqual((body.messages as unknown[]).length, 1, 'system 没有从 messages 里摘掉');

  // OpenAI / OpenRouter 相反:system 就留在 messages 里
  const oa = PROVIDERS.openai.body({ model: 'gpt-4o-mini', messages: msgs, maxTokens: 100 }) as Record<string, unknown>;
  assert.equal((oa.messages as unknown[]).length, 2, 'OpenAI 的 system 被错误地摘走了');
});

test('用量字段归一化:三家字段名不同,出来必须是同一套', () => {
  const oa = PROVIDERS.openai.parse({ choices: [{ message: { content: 'hi' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
  assert.deepEqual(oa, { text: 'hi', usage: { inputTokens: 10, outputTokens: 5 } });

  const cl = PROVIDERS.claude.parse({ content: [{ type: 'text', text: 'hi' }], usage: { input_tokens: 10, output_tokens: 5 } });
  assert.deepEqual(cl, { text: 'hi', usage: { inputTokens: 10, outputTokens: 5 } });

  const or = PROVIDERS.openrouter.parse({ choices: [{ message: { content: 'hi' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
  assert.deepEqual(or, { text: 'hi', usage: { inputTokens: 10, outputTokens: 5 } });
});

test('响应缺字段时用量归零而不是 NaN(NaN 进数据库 = 整月账目变成 NaN)', () => {
  const r = PROVIDERS.openai.parse({ choices: [{ message: { content: 'hi' } }] });
  assert.equal(r.usage.inputTokens, 0);
  assert.ok(Number.isFinite(r.usage.outputTokens));
});

test('endpointFor 拼出的地址过出站闸;环境变量覆盖也要过', () => {
  for (const p of LLM_PROVIDERS) assert.match(endpointFor(p), /^https:\/\//);
  // 部署方可信 ≠ 部署方不会写错。写错的形态是我方服务器去请求一个内网地址。
  const key = 'LLM_BASE_URL_OPENAI';
  const old = process.env[key];
  try {
    process.env[key] = 'http://169.254.169.254';
    assert.throws(() => endpointFor('openai'), /出站地址被拒绝/, '环境变量覆盖绕过了出站闸');
  } finally {
    if (old === undefined) delete process.env[key]; else process.env[key] = old;
  }
});

test('E2E 的本地放行口子**只开回环**:内网/元数据地址即使开旗也照样拦', () => {
  // 这个口子是为了让 E2E 能指向本机假服务。它最危险的写法是"开旗 = 关掉出站闸" ——
  // 那样生产上误设一个环境变量,这批要堵的洞就原样回来了。
  // 所以口子只开回环(只能打到这台机器自己),下面逐个确认别的段没被顺带放开。
  const key = 'LLM_BASE_URL_OPENAI';
  const oldUrl = process.env[key];
  const oldFlag = process.env.LLM_E2E_ALLOW_LOCAL;
  try {
    process.env.LLM_E2E_ALLOW_LOCAL = '1';
    process.env[key] = 'http://127.0.0.1:9999';
    assert.doesNotThrow(() => endpointFor('openai'), '开旗后回环仍被拦,E2E 无法进行');

    for (const bad of ['http://169.254.169.254', 'http://10.0.0.5', 'http://192.168.1.1', 'http://172.16.0.1']) {
      process.env[key] = bad;
      assert.throws(() => endpointFor('openai'), /出站地址被拒绝/,
        `开旗后 ${bad} 被放行了 —— 这个口子变成了关掉出站闸的总开关`);
    }
  } finally {
    if (oldUrl === undefined) delete process.env[key]; else process.env[key] = oldUrl;
    if (oldFlag === undefined) delete process.env.LLM_E2E_ALLOW_LOCAL; else process.env.LLM_E2E_ALLOW_LOCAL = oldFlag;
  }
});

test('未知供应商名不被认作合法', () => {
  assert.equal(isLlmProvider('gemini'), false);
  assert.equal(isLlmProvider('openai'), true);
});

// ── 接线守卫 ──────────────────────────────────────────────────────────────
const client = readFileSync('src/lib/llm/client.ts', 'utf8');

test('唯一出口真的挂了三道闸:未配置 / 红线 / 上限', () => {
  assert.match(client, /isLlmReady\(/, 'client 没有判"租户配了没有"');
  assert.match(client, /assertOutboundClean\(/, 'client 没有接数据红线 —— 红线就只是一份文档');
  assert.match(client, /checkCaps\(/, 'client 没有接月度上限');
  // 顺序也承重:红线要在**花钱之前**扫。
  // ⚠️ 这里必须锚**调用点**而不是函数名:第一版写的是
  // `client.indexOf('assertOutboundClean') < client.indexOf('await fetch(')`,
  // 而 `assertOutboundClean` 在文件顶部的 import 行里也出现 —— indexOf 找到的永远是
  // 那一行,恒小于 fetch 的位置,**这条断言恒真**。证伪时把红线块真的挪到 fetch 之后,
  // 测试纹丝不动才发现(②ˣ:名字还在,但它指的东西变了)。
  const callSite = client.indexOf('for (const m of args.messages) assertOutboundClean');
  assert.ok(callSite > 0, '找不到红线扫描的调用点 —— 断言锚失效了,先修断言');
  assert.ok(callSite < client.indexOf('await fetch('),
    '红线扫描排在了请求发出之后 —— 那时候数据已经出去了');
});

test('每条出口路径都记流水:成功 / 供应商报错 / 解析失败 / 超时,四条都有', () => {
  const calls = client.match(/recordUsage\(/g) ?? [];
  assert.ok(calls.length >= 4, `只有 ${calls.length} 处记流水 —— 失败路径漏记 = 账面上这次调用不存在,但账单上存在`);
  // 失败分支必须带 ok: false
  assert.match(client, /ok: false, error:/, '失败流水没有标记失败');
});

test('**不自动重试** —— 重试一次就是再花一次租户的钱', () => {
  assert.doesNotMatch(client, /for\s*\(.*retry|retries|maxAttempts/i, 'client 里出现了重试循环');
  assert.match(client, /不自动重试|不做重试/, '没有把"不重试"这个决定写下来 —— 下一个人会顺手加上');
});

test('供应商错误原样透出(不许被改写成"连接失败")', () => {
  assert.match(client, /res\.status/, '错误里没有带状态码');
  assert.doesNotMatch(client, /message: ['"]连接失败['"]/, '把真实错误改写成了笼统文案');
});

test('超时是固定值,不可由租户配置', () => {
  assert.match(client, /const TIMEOUT_MS = 30_000/);
  assert.doesNotMatch(client, /config.*timeout|timeoutMs.*tenant/i, '超时变成了可配项 —— 会有人配 5 分钟然后把连接池堆死');
});

test('密钥永不出现在读侧:配置视图返回布尔,不返回密文也不返回明文', () => {
  const cfg = readFileSync('src/lib/llm/config.ts', 'utf8');
  const view = cfg.slice(cfg.indexOf('export function llmView'), cfg.indexOf('export function isLlmReady'));
  assert.match(view, /configured: !!c\.apiKey/, '视图没有把密钥收敛成布尔');
  assert.doesNotMatch(view, /apiKey: c\.apiKey|decryptSecret/, '配置视图里出现了密钥本体');

  const route = readFileSync('src/app/api/admin/llm/route.ts', 'utf8');
  assert.doesNotMatch(route, /llmCredentials|decryptSecret/, '接口层直接取了解密后的密钥');
});

test('密钥的每次变更都写审计,且审计里不含密钥', () => {
  const cfg = readFileSync('src/lib/llm/config.ts', 'utf8');
  const fn = cfg.slice(cfg.indexOf('export async function setLlmApiKey'));
  const body = fn.slice(0, fn.indexOf('\n}'));
  assert.match(body, /writeAudit\(/, '换密钥没有留痕 —— 月底对不上账时无从查起');
  assert.match(body, /llm\.key\.(set|replace|clear)/, '审计动作名没有区分设置/更换/清除');
  assert.doesNotMatch(body, /metadata:[^}]*apiKey/, '审计 metadata 里带了密钥');
});

test('本月已用与超限判定**共用一个查询**(两处各算一遍必然对不上)', () => {
  const usage = readFileSync('src/lib/llm/usage.ts', 'utf8');
  const check = usage.slice(usage.indexOf('export async function checkCaps'));
  assert.match(check.slice(0, check.indexOf('\n}')), /monthUsage\(/, '超限判定自己又算了一遍用量');

  // 读侧 2026-08-27 搬到了 `src/lib/adminLlmView.ts`(页面要服务端直出首屏 ——
  // 服务端组件不能 HTTP 调自己的接口)。**事实没变,位置变了**,守卫跟着走。
  const readSide = readFileSync('src/lib/adminLlmView.ts', 'utf8')
    + readFileSync('src/app/api/admin/llm/route.ts', 'utf8');
  assert.match(readSide, /monthUsage\(/, '读侧没有把本月已用返回给界面 —— 流水就成了只写不读的表');

  const ui = readFileSync('src/app/admin/llm/LlmClient.tsx', 'utf8');
  assert.match(ui, /本月用量/, '界面上没有本月用量 —— "让租户看得见花了多少"就是一句空话');
});

test('「测试连接」也记流水(它同样花租户的钱)', () => {
  const route = readFileSync('src/app/api/admin/llm/route.ts', 'utf8');
  assert.match(route, /feature: 'test'/, '测试连接没有带 feature 标识');
  const usage = readFileSync('src/lib/llm/usage.ts', 'utf8');
  assert.match(usage, /LLM_FEATURES[\s\S]{0,200}test:/, 'test 不在 feature 常量表里 —— 那它就是自由文本');
});

test('feature 是常量表不是自由文本(否则月底按功能分账分不动)', () => {
  const usage = readFileSync('src/lib/llm/usage.ts', 'utf8');
  assert.match(usage, /export const LLM_FEATURES = \{/);
  assert.match(usage, /export type LlmFeature = keyof typeof LLM_FEATURES/, 'feature 没有被类型收紧');
});

test('用量明细有保留策略,且归档按 id 删而不是按窗口条件删', () => {
  const arc = readFileSync('src/lib/llm/archive.ts', 'utf8');
  assert.match(arc, /USAGE_RETENTION_DAYS = 90/);
  assert.match(arc, /id: \{ in: rows\.map/, '归档按窗口条件删 —— 会把本轮还没聚合到的行一起删掉');
  // 归档 job 必须真的被调度,否则保留策略是死代码
  const sch = readFileSync('src/lib/scheduler.ts', 'utf8');
  assert.match(sch, /archiveLlmUsage\(/, '归档没有接进调度器 —— 流水表会无限涨且零信号');
  assert.match(sch, /key: 'llm-usage-archive'/);
});

test('用量表不进灾备捕获(逐次调用一行,捕获=每次 AI 调用放大一条上报)', () => {
  const rep = readFileSync('src/lib/reporting.ts', 'utf8');
  assert.match(rep, /'LlmUsage', 'LlmUsageMonth'/);
});

test('后台入口存在且被收敛在租户侧(平台超管不该替租户配他自己的 key)', () => {
  const perms = readFileSync('src/lib/permissions.ts', 'utf8');
  assert.match(perms, /path: '\/admin\/llm'/, '菜单里没有入口 —— 运营点不到就是假配置面');
  assert.match(perms, /'\/admin\/llm',/, '没有登记为租户专属页');
  const dep = readFileSync('src/lib/deploymentConfig.ts', 'utf8');
  assert.match(dep, /llm\.apiKey/, '部署指南漏列 AI 密钥 —— 新人照着配完发现 AI 功能不能用');
});

test('配置页**没有 base URL 输入框**(那是 SSRF 入口)', () => {
  const ui = readFileSync('src/app/admin/llm/LlmClient.tsx', 'utf8');
  assert.doesNotMatch(ui, /baseUrl|base URL|接口地址/i, '配置页出现了地址输入框 —— 租户就能让服务器请求任意地址');
  const route = readFileSync('src/app/api/admin/llm/route.ts', 'utf8');
  assert.doesNotMatch(route, /baseUrl/i, '接口收了 base URL 参数');
});
