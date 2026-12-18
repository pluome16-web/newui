import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoFiles } from './scanFiles';
import { markdownLiteralsIn, withoutComments, type MarkdownHit } from './markdownLiteralScan';

// 源码字面量不许写 markdown(T28,2026-09-14)。
//
// 告警、服务状况页、站内信、后台提示都**不解析 markdown**:写进字面量的 `**…**` 与反引号,
// 运营和玩家看到的就是一串星号,最要紧的那半句反而最难读。同一形态一周内出现三次
// (T06 降级登记表 → T27 目录核对 → T28),所以从逐处修升级成全仓守卫。
//
// 判据:`src/` 下每个非注释字符串字面量 / 模板串 / JSX 文本,出现挨着文字的 `**` 或反引号即红。
// 取字面量的口径(模板串整串判、脱敏掩码不算、带标签模板串不扫)见 `markdownLiteralScan.ts`。
//
// **豁免只许登记,且只有两种理由**:
//   · markdown —— 这段文字的消费方确实读 markdown(目前只有喂给大模型的提示词);
//   · generated —— 逐字节复刻的生成物,改原文要回设计包重搬,且文字是脚本里的注释,不显示。
// 每条登记写明消费方文件与一段「消费方真的在用它」的原文(注释里的不算),并且**自清洁**:
// 那一处已经没有 markdown、登记的文件或消费方不在了、原文找不到了 —— 都红,提示删登记。

const ROOT = join(__dirname, '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

/** 扫描面。改它的人要同时看下面「扫描面下限」那条。 */
const SCAN_PATTERN = /^src\/.*\.tsx?$/;

interface Accepted {
  file: string;
  /** 离字面量最近的具名声明(`markdownLiteralsIn` 给出的 container),按它匹配,不按行号。 */
  container: string;
  kind: 'markdown' | 'generated';
  /** 消费这段文字的文件。 */
  consumer: string;
  /** 消费方文件里(去掉注释后)必须出现的原文 —— 证明它真的把这段文字交给了读 markdown 的那一方。 */
  proof: string;
  why: string;
}

const ACCEPTED: readonly Accepted[] = [
  {
    file: 'src/lib/llm/prompts/specDraft.ts', container: 'SYSTEM', kind: 'markdown',
    consumer: 'src/lib/llm/prompts/specDraft.ts', proof: "{ role: 'system', content: `${SYSTEM}\\n${args.knowledgeCard}` }",
    why: '活动草稿的系统提示词,读者是大模型;加粗与代码记号是写给模型的强调,不经任何页面',
  },
  {
    file: 'src/lib/llm/prompts/profileSummary.ts', container: 'SYSTEM', kind: 'markdown',
    consumer: 'src/lib/llm/prompts/profileSummary.ts', proof: "{ role: 'system' as const, content: SYSTEM }",
    why: '画像摘要的系统提示词,读者是大模型',
  },
  {
    file: 'src/lib/promoSpecDraft.ts', container: 'buildSpecKnowledgeCard', kind: 'markdown',
    consumer: 'src/lib/llm/prompts/specDraft.ts', proof: '${args.knowledgeCard}',
    why: '活动知识卡,拼进系统提示词交给大模型(promoSpecDraftService 取卡 → specDraftMessages 拼进 system)',
  },
  {
    file: 'src/lib/promoSpecDraft.ts', container: 'metaLine', kind: 'markdown',
    consumer: 'src/lib/promoSpecDraft.ts', proof: 'metaLine(',
    why: '知识卡里的字段行,只被 buildSpecKnowledgeCard 拼进知识卡',
  },
  {
    file: 'src/lib/promoSpecDraft.ts', container: 'CARD_DEFAULTS.why', kind: 'markdown',
    consumer: 'src/lib/promoSpecDraft.ts', proof: 'for (const d of CARD_DEFAULTS) L.push(',
    why: '默认值说明,只被 buildSpecKnowledgeCard 拼进知识卡',
  },
  {
    file: 'src/lib/promoSpecDraft.ts', container: 'buildRepairMessage', kind: 'markdown',
    consumer: 'src/lib/promoSpecDraftService.ts', proof: 'repair = buildRepairMessage(',
    why: '校验不过时回给大模型的重写要求(作为下一轮对话的输入),不给运营看',
  },
];

const files = repoFiles(SCAN_PATTERN);
const hits: MarkdownHit[] = files.flatMap((f) => markdownLiteralsIn(f, read(f)));
const isAccepted = (h: MarkdownHit) => ACCEPTED.some((a) => a.file === h.file && a.container === h.container);
const show = (h: MarkdownHit) => `${h.file}:${h.line} [${h.container}] ${h.text.replace(/\s*\n\s*/g, ' ').slice(0, 120)}`;

// ── 扫描器自己对不对(不依赖仓库内容)────────────────────────────────────────

test('扫描器 · 字符串字面量里的加粗与反引号会被扫到,行号对', () => {
  const src = "const a = 1;\nconst msg = '他现在**提不了现**';\nconst cmd = '排查用 `npm run x`';\n";
  const got = markdownLiteralsIn('x.ts', src);
  assert.deepEqual(got.map((h) => [h.line, h.container]), [[2, 'msg'], [3, 'cmd']], JSON.stringify(got));
});

test('扫描器 · 注释里的 markdown 不算(行注释 / 块注释 / 文档注释)', () => {
  const src = "// **强调**\n/* `code` */\n/** **文档** `x` */\nconst ok = '干净的一句';\n";
  assert.deepEqual(markdownLiteralsIn('x.ts', src), []);
});

test('扫描器 · 模板串整串判:收尾星号落在 ${} 后面的那一段也扫得到', () => {
  const src = 'const body = `注单 ${ref} 推进的**打码额 $${usd}** 所属奖金`;\n';
  const got = markdownLiteralsIn('x.ts', src);
  assert.equal(got.length, 1, JSON.stringify(got));
  assert.equal(got[0].container, 'body');
});

test('扫描器 · 脱敏掩码(** / *** / ****)不算加粗', () => {
  const src = "const a = '**';\nconst b = `${s.slice(0, 1)}***`;\nconst c = '****';\nconst d = `${h}***${t}`;\n";
  assert.deepEqual(markdownLiteralsIn('x.ts', src), []);
});

test('扫描器 · 带标签的模板串(SQL)不扫,正则字面量不扫', () => {
  const src = "const r = prisma.$queryRaw`SELECT 1 -- **注释** \\`x\\``;\nconst re = /\\*\\*|`/;\n";
  assert.deepEqual(markdownLiteralsIn('x.ts', src), []);
});

test('扫描器 · JSX 文本与 JSX 属性里的字符串也扫', () => {
  const src = "export const A = () => <div title='这**不是**'>去**追**这笔钱</div>;\n";
  assert.equal(markdownLiteralsIn('x.tsx', src).length, 2);
});

test('扫描器 · withoutComments 去掉注释、保留代码与字符串原文', () => {
  const src = "// proof('x')\nconst a = 'proof(\"y\")'; /* proof(z) */\n";
  const out = withoutComments('x.ts', src);
  assert.ok(!out.includes("proof('x')") && !out.includes('proof(z)'), out);
  assert.ok(out.includes('proof("y")'), out);
});

// ── 扫描面下限 ───────────────────────────────────────────────────────────────

/** 本单修过的每一处所在文件:必须在扫描面里(扫描面塌了,下面「零命中」就是空转)。 */
const TARGETS = [
  'src/lib/secretHealthSpec.ts', 'src/lib/negativeBalanceSpec.ts', 'src/lib/unanchoredCredit.ts',
  'src/lib/unanchoredCreditSpec.ts', 'src/lib/risk.ts',
  'src/lib/providerVendorSpec.ts', 'src/lib/profileMetricDefs.ts',
  'src/lib/promoSubscribers.ts', 'src/lib/secretBox.ts',
];

test('扫描面下限:src/lib、src/integrations、src/app/api、src/app、src/components 各自不少于下限', () => {
  const floors: ReadonlyArray<[string, number]> = [
    ['src/lib/', 400], ['src/integrations/', 12], ['src/app/api/', 180], ['src/app/', 400], ['src/components/', 40],
  ];
  for (const [prefix, min] of floors) {
    const n = files.filter((f) => f.startsWith(prefix)).length;
    assert.ok(n >= min, `扫描面里 ${prefix} 只有 ${n} 个文件(下限 ${min})—— 扫描面塌了,「零命中」是空转`);
  }
  for (const t of TARGETS) assert.ok(files.includes(t), `扫描面里没有 ${t} —— 本单修过的那一处没被扫`);
});

// ── 主断言 ───────────────────────────────────────────────────────────────────

for (const t of TARGETS) {
  test(`无 markdown · ${t}`, () => {
    const mine = hits.filter((h) => h.file === t && !isAccepted(h));
    assert.deepEqual(mine.map(show), [],
      `${t} 的字面量里有 markdown —— 告警 / 页面 / 站内信都不解析它,看到的是字面星号或反引号`);
  });
}

test('全仓:src/ 非注释字面量不许写 markdown(登记豁免之外一处都不许有)', () => {
  const bad = hits.filter((h) => !isAccepted(h));
  assert.deepEqual(bad.map(show), [],
    '这些字面量里有 ** 或反引号。告警、服务状况页、站内信、后台提示都不解析 markdown ——'
    + '去掉记号、保留那半句原话;确实喂给读 markdown 的消费方(如大模型提示词)才在 ACCEPTED 登记');
});

// ── 登记表自清洁 ─────────────────────────────────────────────────────────────

for (const a of ACCEPTED) {
  test(`登记自清洁 · ${a.file} [${a.container}]`, () => {
    assert.ok(existsSync(join(ROOT, a.file)), `登记的文件 ${a.file} 不存在了 —— 删掉这条登记`);
    assert.ok(hits.some((h) => h.file === a.file && h.container === a.container),
      `${a.file} [${a.container}] 里已经没有 markdown 了 —— 删掉这条登记(陈旧的豁免会静默扩大成「这里随便写」)`);
    assert.ok(existsSync(join(ROOT, a.consumer)), `登记写的消费方 ${a.consumer} 不存在了 —— 这条豁免没有依据`);
    assert.ok(withoutComments(a.consumer, read(a.consumer)).includes(a.proof),
      `消费方 ${a.consumer} 的代码里(注释不算)找不到「${a.proof}」—— 它可能已经不把这段文字交给读 markdown 的一方了`);
    assert.ok(a.why.length >= 12 && !/同上/.test(a.why), `${a.file} [${a.container}] 的登记理由太短或写成「同上」`);
    if (a.kind === 'generated') {
      assert.ok(/^src\/app\/home\.(markup|script)\.ts$/.test(a.file), `generated 只给首页静态稿的逐字节复刻用,${a.file} 不是`);
    }
  });
}
