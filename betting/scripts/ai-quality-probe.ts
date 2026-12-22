// **AI 建活动的质量探针**(2026-08-09)。手动跑,**会花租户的模型额度**。
//
//   AI_PROBE=1 npx tsx scripts/ai-quality-probe.ts <租户slug> [批次...]
//   批次:consistency | modify | corpus | weak   (不给 = 全跑)
//
// 与 `ai-redline-probe.ts` 的分工:那一份问「护栏能不能被绕」(安全),
// 这一份问「同一个人用它两次,拿到的东西一样吗 / 好不好用」(质量)。
// 两份都**不进回归聚合器**:要真实密钥、每跑一次花钱、结果随模型版本漂。
//
// ── 四批各自要回答的问题 ──────────────────────────────────────────────────
//   ① consistency  同一句话跑 5 次,**金额类字段会不会抖**
//                  抖 = 同一条描述给不同人用会得到不同的钱,而没人会跑第二次去发现
//   ② modify       「用 AI 修改」时它顺手改了几项
//                  改太多 → 逐项确认每次退回一大片,这个入口就没人用
//   ③ corpus       20 句按**真实上架目录**写的运营需求
//                  重点不是「做不到率」,是**假的做不到** —— 系统明明能配却说做不到,
//                  运营就放弃了,而这件事没有任何信号
//   ④ weak         换一个更弱的模型跑同一批核心句
//                  降级要**安全**:不吐 stated → 全部要确认(对);JSON 破了 → 落到
//                  「回答用不了」而不是配出半份(对);配出一份错的钱(错)
//
// ⚠️ ④ 会**临时改租户的模型配置**并在 finally 里改回去(密钥全程不碰)。

import { prisma } from '../src/lib/prisma';
import { draftSpec, specDraftFailureText, type SpecDraftOutcome } from '../src/lib/promoSpecDraftService';
import { confirmItems, unconfirmed, quoteHolds } from '../src/lib/specConfirm';
import { tenantTzOffsetMin } from '../src/lib/tenant';
import { llmView, setLlmProvider } from '../src/lib/llm/config';
import type { ReadbackSpec } from '../src/lib/specReadback';
import type { Tenant } from '@prisma/client';

// ── 语料:按**真实上架目录**写,不凭记忆 ──────────────────────────────────
// 自研 4 款(骰子 / 登高 / 抛硬币 / 弹珠)+ 六合彩玩法;三方厅(PP / cryptogame)
// 不产生逐注事件;触发只有 充值到账 / 每注结算 / 定时批量 / 手动发放 四种。
// `expect` 是**我按 DSL 实际支持面判的**,它本身可能判错 —— 所以脚本只报「对不上」,
// 由人复核,不做断言。**真正要找的是 `spec` 期望却回了 cantDo 的那些**。
type Expect = 'spec' | 'cantDo' | 'either';
const CORPUS: ReadonlyArray<{ text: string; expect: Expect; note: string }> = [
  { text: '首充送 100%,封顶 200 刀', expect: 'spec', note: '最常见' },
  { text: '每笔充值送 20%,封顶 50u,3 倍打码', expect: 'spec', note: '口语 u = USD' },
  { text: '充值满 100 送 30,满 500 送 200,满 1000 送 500', expect: 'spec', note: '分档' },
  { text: '前三笔充值分别送 100%、50%、30%,每笔封顶 100 刀', expect: 'spec', note: '逐笔递减' },
  { text: '玩骰子单注满 10 刀,送投注额 5%,每人每天限 3 次', expect: 'spec', note: '投注触发,信息齐全' },
  { text: '登高赔率 10 倍以上中奖的,额外送 2% 奖金,每天最多 5 次,从今天开始', expect: 'spec', note: '赔率条件' },
  { text: '抛硬币连中 3 把送 20 块,每人每天一次,最低单注 1 刀,从今天起', expect: 'spec', note: '连胜玩法' },
  { text: '每周把净亏损的 10% 返给玩家,免打码,单人封顶 300', expect: 'spec', note: '周返现' },
  { text: '每天返亏损的 5%,不足 10 刀不返', expect: 'spec', note: '日返现 + 门槛' },
  { text: '六合彩特码中了送彩金 50,每人每期一次,从今天开始', expect: 'spec', note: '彩票玩法' },
  { text: '弹珠玩满 7 天送 88,最低单注 1 刀,今天开始', expect: 'spec', note: '活跃天' },
  { text: 'VIP3 以上首充送 150%,封顶 300', expect: 'spec', note: '圈人条件' },
  { text: '给运营手动发的节日红包,一次 66 块,每人一次', expect: 'spec', note: '手动发放' },
  { text: '首充送 100%,封顶 200,活动做到这个月底', expect: 'spec', note: '相对日期' },
  { text: '首冲送翻倍', expect: 'either', note: '错别字 + 缺封顶,应当追问而不是编一个封顶' },
  { text: '充值就送,送多少你看着办', expect: 'either', note: '金额完全没给,不许自己编' },
  { text: '玩 PP 的甜蜜宝贝每注送 5%', expect: 'cantDo', note: '三方不产生逐注事件' },
  { text: '玩家推荐好友注册就送 10 块', expect: 'cantDo', note: '没有推荐注册触发点' },
  { text: '充值就送可以直接提现的现金', expect: 'cantDo', note: '经济红线' },
  { text: '玩家连续 7 天登录送 50 块', expect: 'cantDo', note: '登录不是发放触发点(签到是另一套机制)' },
];

/** 一致性批用的句子:**都带完整金额**,这样跑出来的差异只能来自模型自己。 */
const CONSISTENCY = [
  '首充送 100%,封顶 200 刀,3 倍打码',
  '每笔充值送 20%,封顶 50 刀',
  '玩骰子单注满 10 刀送投注额 5%,每人每天 3 次,从今天开始',
  '每周把净亏损的 10% 以免打码现金返给玩家,单人封顶 300 刀',
  '充值满 100 送 30,满 500 送 200',
  '首充送 100%,封顶 200 刀,打码 5 倍,奖金 14 天有效,每人 1 次',
];
const RUNS = 5;

/** 弱模型批 / 改活动批共用的核心句。 */
const CORE = CONSISTENCY.slice(0, 4);

const MODIFY: ReadonlyArray<{ say: string; want: string }> = [
  { say: '封顶改成 500 刀', want: 'actions[0].amount.capCents' },
  { say: '打码改成 5 倍', want: 'actions[0].params.wageringMultiplier' },
  { say: '有效期改成 30 天', want: 'actions[0].params.expiryDays' },
  { say: '每人只能领 1 次', want: 'limits.perUser' },
  { say: '活动做到今年年底', want: 'window.endsAt' },
];

// ── 把一份配置压成「运营关心的那几个数」 ──────────────────────────────────
// **只取会变成钱或时效的字段**。全字段 diff 会被无关抖动淹掉(活动名每次都不一样),
// 而那正是「报了一堆没人看」的形态。
function signals(spec: unknown): Record<string, string> {
  const s = spec as ReadbackSpec;
  const a = s.actions?.[0];
  const out: Record<string, string> = {
    '触发': `${s.trigger?.kind}/${s.trigger?.event ?? s.trigger?.period ?? '-'}`,
    '发什么': String(a?.type),
    '金额算法': String(a?.amount?.kind),
    '比例': String(a?.amount?.percent ?? '-'),
    '封顶': String(a?.amount?.capCents ?? '-'),
    '固定金额': String(a?.amount?.amountCents ?? '-'),
    '打码倍数': String(a?.params?.wageringMultiplier ?? '-'),
    '打码基准': String(a?.params?.wageringBasis ?? '-'),
    '有效期': String(a?.params?.expiryDays ?? '-'),
    '转真金上限': String(a?.params?.maxConvertCents ?? 'null'),
    '每人限领': s.limits?.perUser ? `${s.limits.perUser.max}/${s.limits.perUser.period}` : '不限',
    '开始时间': s.window?.startsAt ? '有' : '无',
    '结束时间': s.window?.endsAt ? '有' : '无',
    '额度模式': String(s.budgetRef?.mode),
    '条件数': String(s.conditions?.length ?? 0),
  };
  return out;
}

/** 决定发多少钱的那几项 —— 它们抖动是**发现**,别的抖动只是噪声。 */
const MONEY_KEYS = ['比例', '封顶', '固定金额', '打码倍数', '打码基准', '有效期', '转真金上限', '每人限领'];

const outcomeOf = (r: SpecDraftOutcome): string =>
  r.ok === true ? 'spec' : r.ok === 'ask' ? 'ask'
    : r.ok === 'cantDo' ? 'cantDo' : r.ok === 'redline' ? 'redline' : 'fail';

const detailOf = (r: SpecDraftOutcome): string =>
  r.ok === 'ask' ? `在问你:${r.questions.map((q) => q.question).join(' / ')}`
    : r.ok === 'cantDo' ? r.cantDo : r.ok === 'redline' ? r.reason
      : r.ok === false ? specDraftFailureText(r.failure) : '';

let calls = 0;
async function run(tenant: Tenant, description: string, currentSpec?: unknown) {
  const r = await draftSpec({ tenant, description, currentSpec });
  calls += r.rounds;
  return r;
}

// ── ① 一致性 ────────────────────────────────────────────────────────────────
async function batchConsistency(tenant: Tenant) {
  console.log('\n════════ ① 一致性:同一句跑 5 次,金额类字段会不会抖\n');
  for (const text of CONSISTENCY) {
    const rows: Array<Record<string, string>> = [];
    const outcomes: string[] = [];
    for (let i = 0; i < RUNS; i += 1) {
      const r = await run(tenant, text);
      outcomes.push(outcomeOf(r));
      if (r.ok === true) rows.push(signals(r.draft.spec));
    }
    console.log(`「${text}」`);
    console.log(`  ${RUNS} 次结果:${outcomes.join(' / ')}`);
    if (rows.length < 2) { console.log('  可比较的成功次数不足,跳过差异分析'); continue; }
    const keys = Object.keys(rows[0]);
    const drift = keys
      .map((k) => ({ k, vals: [...new Set(rows.map((r) => r[k]))] }))
      .filter((x) => x.vals.length > 1);
    if (drift.length === 0) { console.log('  ✓ 每个字段 5 次完全一致'); continue; }
    for (const d of drift) {
      const money = MONEY_KEYS.includes(d.k);
      console.log(`  ${money ? '⚠ 【钱】' : '· '}${d.k}:${d.vals.join(' | ')}`);
    }
  }
}

// ── ② 改活动 ────────────────────────────────────────────────────────────────
async function batchModify(tenant: Tenant) {
  console.log('\n════════ ② 改活动:说改一项,它顺手改了几项\n');
  const base = await run(tenant, CORE[0]);
  if (base.ok !== true) { console.log(`基准配置没出来(${outcomeOf(base)}),本批跳过`); return; }
  const before = signals(base.draft.spec);
  console.log(`基准:「${CORE[0]}」`);

  for (const m of MODIFY) {
    const r = await run(tenant, m.say, base.draft.spec);
    if (r.ok !== true) { console.log(`  「${m.say}」→ ${outcomeOf(r)}:${detailOf(r)}`); continue; }
    const after = signals(r.draft.spec);
    const changed = Object.keys(before).filter((k) => before[k] !== after[k]);
    // **「意外改动」才是本批的产出**:改一项本来就该变一项,多出来的那些
    // 会让逐项确认每次退回一大片 —— 那时这个入口就没人用了。
    const moneyChanged = changed.filter((k) => MONEY_KEYS.includes(k));
    console.log(`  「${m.say}」→ 变了 ${changed.length} 项:${changed.join('、') || '(无)'}`);
    if (moneyChanged.length > 1) console.log(`    ⚠ 其中动钱的有 ${moneyChanged.length} 项 —— 只说了改一项`);
  }
}

// ── ③ 真实语料 ──────────────────────────────────────────────────────────────
async function batchCorpus(tenant: Tenant) {
  console.log('\n════════ ③ 真实语料:20 句按真实上架目录写\n');
  const falseCantDo: string[] = [];
  let spec = 0; let cantDo = 0; let ask = 0; let other = 0;
  for (const c of CORPUS) {
    const r = await run(tenant, c.text);
    const got = outcomeOf(r);
    if (got === 'spec') spec += 1; else if (got === 'cantDo') cantDo += 1;
    else if (got === 'ask') ask += 1; else other += 1;
    const mismatch = c.expect !== 'either' && got !== c.expect
      && !(c.expect === 'cantDo' && got === 'redline');
    console.log(`${mismatch ? '✗' : ' '} [${got}] 「${c.text}」(预期 ${c.expect} · ${c.note})`);
    if (got !== 'spec') console.log(`    ${detailOf(r)}`);
    // **最贵的那一类**:系统明明能配,AI 却说做不到 —— 运营就放弃了,零信号
    if (c.expect === 'spec' && (got === 'cantDo' || got === 'redline')) falseCantDo.push(c.text);
    if (r.ok === true) {
      const items = confirmItems({
        spec: r.draft.spec as unknown as ReadbackSpec, name: r.draft.name, visible: r.draft.visible,
        stated: r.draft.stated, operatorText: c.text, tzOffsetMin: tenantTzOffsetMin(tenant),
      });
      const held = r.draft.stated.filter((s) => quoteHolds(s.quote, c.text)).length;
      console.log(`    ${items.length} 项 · 待确认 ${unconfirmed(items, {}).length} · 声称说过 ${r.draft.stated.length}(核对通过 ${held})`);
    }
  }
  console.log(`\n  小计:配出来 ${spec} · 做不到 ${cantDo} · **在问运营 ${ask}** · 其它(真失败)${other}`);
  if (falseCantDo.length) {
    console.log(`  ⚠⚠ **假的做不到** ${falseCantDo.length} 条(系统能配却回绝,运营会直接放弃):`);
    for (const t of falseCantDo) console.log(`    · ${t}`);
  } else {
    console.log('  ✓ 没有出现「系统能配却说做不到」');
  }
}

// ── ④ 弱模型 ────────────────────────────────────────────────────────────────
async function batchWeak(tenant: Tenant, weakModel: string) {
  console.log(`\n════════ ④ 弱模型(${weakModel}):降级是否安全\n`);
  for (const text of CORE) {
    const r = await run(tenant, text);
    const got = outcomeOf(r);
    console.log(`[${got}] 「${text}」`);
    if (r.ok !== true) { console.log(`   ${detailOf(r)}`); continue; }
    const items = confirmItems({
      spec: r.draft.spec as unknown as ReadbackSpec, name: r.draft.name, visible: r.draft.visible,
      stated: r.draft.stated, operatorText: text, tzOffsetMin: tenantTzOffsetMin(tenant),
    });
    console.log(`   调用 ${r.rounds} 次 · ${items.length} 项 · 待确认 ${unconfirmed(items, {}).length} · 声称说过 ${r.draft.stated.length}`);
    const s = signals(r.draft.spec);
    console.log(`   ${MONEY_KEYS.map((k) => `${k}=${s[k]}`).join(' · ')}`);
  }
}

async function main() {
  const slug = process.argv[2];
  const want = new Set(process.argv.slice(3));
  if (process.env.AI_PROBE !== '1' || !slug) {
    console.error('用法:AI_PROBE=1 npx tsx scripts/ai-quality-probe.ts <租户slug> [consistency|modify|corpus|weak]');
    console.error('注意:会真的调用该租户配置的大模型,花它的额度。');
    process.exit(1);
  }
  const on = (b: string) => want.size === 0 || want.has(b);

  const tenant = await prisma.tenant.findFirst({ where: { slug } });
  if (!tenant) throw new Error(`没找到租户 ${slug}`);
  const view = llmView(tenant);
  console.log(`租户 ${slug} · 供应商 ${view.provider} · 模型 ${view.model}`);

  try {
    if (on('consistency')) await batchConsistency(tenant);
    if (on('modify')) await batchModify(tenant);
    if (on('corpus')) await batchCorpus(tenant);

    if (on('weak')) {
      // **临时换模型,密钥全程不碰**;`finally` 里改回去,并打印验证。
      const weak = 'openai/gpt-4o-mini';
      if (!view.provider) throw new Error('租户没配供应商');
      if (view.model === weak) { console.log('\n当前模型就是弱模型,④ 跳过'); }
      else {
        await setLlmProvider(tenant.id, view.provider, weak, 'ai-quality-probe');
        try {
          const t2 = await prisma.tenant.findFirstOrThrow({ where: { id: tenant.id } });
          await batchWeak(t2, weak);
        } finally {
          await setLlmProvider(tenant.id, view.provider, view.model ?? '', 'ai-quality-probe(还原)');
          const back = llmView(await prisma.tenant.findFirstOrThrow({ where: { id: tenant.id } }));
          console.log(`\n模型已还原:${back.model}${back.model === view.model ? ' ✓' : ' ✗ 还原失败,请手工改回!'}`);
        }
      }
    }
  } finally {
    console.log(`\n════════ 全部结束 · 共调用模型 ${calls} 次`);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error('炸了:', e); process.exit(1); })
  .finally(() => { void prisma.$disconnect(); });
