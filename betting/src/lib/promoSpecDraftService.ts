import 'server-only';
import type { Tenant } from '@prisma/client';
import { prisma } from './prisma';
import { complete as realComplete, failureText, type CompleteArgs, type LlmResult } from './llm/client';
import { isLlmReady } from './llm/config';
import { recordTrace } from './llm/trace';
import { extractJson } from './llm/prompts/extractJson';
import { SPEC_PROMPT_VERSION, specDraftMessages, type SpecDraftTurn } from './llm/prompts/specDraft';
import {
  buildSpecKnowledgeCard, validateSpecDraft, canRepair, buildRepairMessage, classifyExhausted,
  wageringDemandIssue, MAX_REPAIR_ROUNDS, type ValidatedSpecDraft, type SpecDraftQuestion,
} from './promoSpecDraft';
import { tenantDayKey } from './cashbackPeriods';
import { tenantTzOffsetMin } from './tenant';

// AI 直接生成活动配置的**服务层**(PRD `2026-08-08-ai-campaign-spec-generation.md` 批 4)。
//
// 判定全在 `promoSpecDraft.ts`(纯层);这里只负责:组上下文 → 调唯一出口 →
// 校验不过就按判定决定重来还是退回 → 留痕 → 翻人话。
//
// ── 这一层**只写一张表**:`PromoCantDo` ────────────────────────────────────
// 活动本身仍然一行都不写库(与 v2 同一设计前提):产出经接口回到界面,
// 运营确认后再走既有的建活动接口。写库的只有「AI 说做不到」那条台账 ——
// 它不是活动,是**需求信号**,不落库就永远没人知道运营到底想要什么我们没有。
//
// ── 自修循环的三个出口 ────────────────────────────────────────────────────
//   · 撞红线   → 立刻停,原路退回给人(**不重试**)。模型为了让配置能过会改掉
//                运营的本意,而那种改动没有任何地方会告诉他。
//   · 写错了   → 把报错原文喂回去重写,**最多 2 轮**(每轮都花租户自己的额度)。
//   · 还是不行 → 如实说「模型的回答用不了」,并把最后一轮的报错带出去。

export type SpecDraftFailure =
  /** 租户没配大模型 —— **常态,不是异常**(只有租户自带 key) */
  | { kind: 'not-configured' }
  /** 运营的描述本身有问题(含疑似隐私、空白、过长) */
  | { kind: 'input'; message: string }
  /** 供应商侧失败(超时、限流、服务挂了) */
  | { kind: 'llm'; message: string }
  /** **本月额度用完** —— 与上面那条分开:运营要去调额度而不是重试 */
  | { kind: 'quota'; message: string }
  /** 模型答了,但答的东西用不了(自修轮数用尽仍不合法) */
  | { kind: 'unusable'; message: string; issues?: string[] };

export type SpecDraftOutcome =
  | { ok: true; draft: ValidatedSpecDraft; promptVersion: number; rounds: number }
  /** 系统做不到。**这是一个有效答复,不是失败**,并且已落台账。 */
  | { ok: 'cantDo'; cantDo: string; promptVersion: number; rounds: number }
  /**
   * **模型在问运营**(2026-08-09 真实语料实测补的一路)。
   * 金额 / 比例 / 封顶编不出来时,提示词让它把 spec 给 null、在 questions 里问 ——
   * 这是**正确行为**,不是失败,所以**不进自修**:重试一次就是再花一次租户的钱,
   * 而它还会问同一个问题。原来没有这一路,问题被丢掉,运营看到「回答用不了」。
   */
  | { ok: 'ask'; questions: SpecDraftQuestion[]; name: string; promptVersion: number; rounds: number }
  /**
   * 撞了产品红线。与 `unusable` **必须分开**:
   * unusable 的处置是「换个说法再试一次」,而红线再试一百次也是这个结果 ——
   * 运营需要知道的是「这条路系统不提供」,不是「我说得不够清楚」。
   */
  | { ok: 'redline'; reason: string; issues: string[]; promptVersion: number; rounds: number }
  | { ok: false; failure: SpecDraftFailure; rounds: number };

/** 出口函数的形状。**注入用** —— E2E 桩掉它就不花钱,也不需要真实密钥。 */
export type CompleteFn = (args: CompleteArgs) => Promise<LlmResult>;

export interface SpecDraftRequest {
  tenant: Tenant;
  /** 运营敲的那句话。 */
  description: string;
  /** 历次追问与回答。前端持有,每轮全量重发(服务端无状态)。 */
  history?: SpecDraftTurn[];
  /** 改既有活动时带它当前的配置。 */
  currentSpec?: unknown;
  now?: Date;
  /** 默认真实现。 */
  complete?: CompleteFn;
}

/** 描述长度上限。够说清一个活动,又不至于让人把整份运营方案粘进来。 */
export const DESCRIPTION_MAX = 500;

/**
 * 整份配置 + 追问比 v2 的模板参数长得多,所以放宽到 2048(PRD §3.1)。
 * **不是拍脑袋**:一份带 4 条条件 + 完整打码参数的配置约 400 token,
 * 加上追问与「做不到」的说明,1024 会在中途被截断 —— 而截断的形态是
 * 一段**看起来完整、实际少了后半截**的 JSON,解析失败,运营只看到「回答用不了」。
 */
const MAX_TOKENS = 2048;

/**
 * 把红线拦截翻成运营看得懂的话。
 *
 * **判定不在这层做** —— 出站红线只有 `redact.ts` 那一道闸;这里只把技术错误换成人话。
 * ⚠️ 注意与产品红线(`classifyIssues` 的 redline)区分:那个是「系统不提供这种玩法」,
 * 这个是「你的描述里有不能发出去的东西」。两者都叫红线,处置完全不同。
 */
function outboundRedlineText(raw: string): string {
  const what = /邮箱/.test(raw) ? '邮箱地址'
    : /手机/.test(raw) ? '手机号'
      : /地址/.test(raw) ? '钱包地址'
        : /ID|订单|交易/.test(raw) ? '内部单号'
          : '疑似个人信息';
  return `描述里出现了${what},不能发给大模型。请去掉后重试 —— 活动配置不需要具体到某个玩家。`;
}

/**
 * 记一条「AI 说做不到」。
 *
 * **尽力而为,写失败不影响答复** —— 台账是运营侧的需求信号,
 * 让它把一个已经答好的结果拖成失败,是本末倒置。但失败要留痕(console),
 * 否则台账长期为空时没人知道是「没人提过」还是「一直写不进去」。
 */
async function recordCantDo(args: { tenantId: string; description: string; cantDo: string }): Promise<void> {
  try {
    await prisma.promoCantDo.create({
      data: {
        tenantId: args.tenantId,
        description: args.description,
        cantDo: args.cantDo,
        promptVersion: SPEC_PROMPT_VERSION,
      },
    });
  } catch (e) {
    console.error('[promoCantDo] 台账写入失败(不影响本次答复):', e);
  }
}

/**
 * 生成一份完整的活动配置。
 *
 * **每次调用产出一份完整配置,整体替换上一轮** —— 不做字段级合并。
 * 模型第 2 轮完全可能顺手改掉第 1 轮已给的值,合并会混出一个**谁也没产出过**的组合;
 * 整体替换下,运营在确认前看到的每个字段都来自同一轮回答。
 */
export async function draftSpec(req: SpecDraftRequest): Promise<SpecDraftOutcome> {
  const { tenant } = req;

  // ① 没配置 —— 明确返回,界面据此显示「未配置 + 配置入口」,不许静默失灵
  if (!isLlmReady(tenant)) return { ok: false, failure: { kind: 'not-configured' }, rounds: 0 };

  const description = req.description.trim();
  if (!description) return { ok: false, failure: { kind: 'input', message: '请先说一句你想做什么活动' }, rounds: 0 };
  if (description.length > DESCRIPTION_MAX) {
    return {
      ok: false, rounds: 0,
      failure: { kind: 'input', message: `描述太长(${description.length} 字,上限 ${DESCRIPTION_MAX}),请说重点` },
    };
  }

  const now = req.now ?? new Date();
  const history = req.history ?? [];
  // 「今天」按**租户时区**算 —— 用服务器时区的话,跨日界时运营说的「今天」和系统算的差一天
  const tzOffsetMin = tenantTzOffsetMin(tenant);
  const today = tenantDayKey(now, tzOffsetMin);
  // 起止实例按本租户时区现算(X21 · D-743)
  const knowledgeCard = buildSpecKnowledgeCard({ today, tzOffsetMin });
  const run = req.complete ?? realComplete;

  let rounds = 0;
  let repair: string | undefined;

  // 自修循环:第 1 轮是正常生成,之后最多 MAX_REPAIR_ROUNDS 轮重写
  for (;;) {
    const messages = specDraftMessages({
      knowledgeCard, description, history, repair, currentSpec: req.currentSpec,
    });

    const started = Date.now();
    // **不做供应商级重试** —— 重试一次就是再花一次租户的钱,该不该重试是运营的判断。
    // 这里的循环只在「模型答了但配置写错了」时继续,与网络重试是两回事。
    const r = await run({ tenant, feature: 'campaignDraft', maxTokens: MAX_TOKENS, temperature: 0.2, messages });
    rounds += 1;

    // 出站内容只有两样:运营敲的这句话、代码生成的知识卡。**零玩家数据** ——
    // 留痕里存描述是安全的,而它正是回看一条错例时最需要的东西。
    const traceInput = { description, historyCount: history.length, today, round: rounds };

    if (!r.ok) {
      await recordTrace({
        tenantId: tenant.id, feature: 'campaignDraft', promptVersion: SPEC_PROMPT_VERSION,
        input: traceInput, provider: '-', model: '-', ms: Date.now() - started, ok: false,
        error: failureText(r.failure),
      });
      if (r.failure.kind === 'not-configured') return { ok: false, failure: { kind: 'not-configured' }, rounds };
      if (r.failure.kind === 'redline') {
        return { ok: false, failure: { kind: 'input', message: outboundRedlineText(r.failure.message) }, rounds };
      }
      // 额度用完单独一路:归进 'llm' 的话文案会变成「大模型没能回答:本月已达上限」,
      // 而模型根本没被调用过 —— 运营会去查供应商,白折腾一圈
      if (r.failure.kind === 'cap-exceeded') {
        return { ok: false, failure: { kind: 'quota', message: failureText(r.failure) }, rounds };
      }
      return { ok: false, failure: { kind: 'llm', message: failureText(r.failure) }, rounds };
    }

    // ② 解析 + 校验。**留痕在两者之前落** —— 失败那次恰恰是最需要看原始输出的一次
    const json = extractJson(r.text);
    const verdict = json == null ? null : validateSpecDraft(json);

    // ②′ 合法 ≠ 忠实:运营明确说过要 / 不要打码时,配置必须体现他说的
    // (2026-08-09 实测:回答「发需要打码的锁定奖金」,合法草稿仍配了免打码现金)。
    // 核对的是**运营敲过的每一句话**(描述 + 历次回答),不含系统的提问。
    const demandIssue = verdict?.ok === true
      ? wageringDemandIssue([description, ...history.map((t) => t.answer)].join('\n'), verdict.draft.spec)
      : null;

    const failReason = json == null ? '模型没有返回可解析的 JSON'
      : verdict!.ok === 'ask' ? null   // 它在问运营,不是答不上来 —— 不记成失败
        : verdict!.ok === false ? verdict!.reason
        : verdict!.ok === 'repair' ? `配置没通过校验(第 ${rounds} 轮):${verdict!.issues.join(' | ')}`
          : verdict!.ok === 'redline' ? `撞产品红线:${verdict!.reason}`
            : demandIssue ? `配置合法但没照运营的打码要求(第 ${rounds} 轮):${demandIssue}`
            : null;

    await recordTrace({
      tenantId: tenant.id, feature: 'campaignDraft', promptVersion: SPEC_PROMPT_VERSION,
      input: traceInput, output: r.text, provider: r.provider, model: r.model,
      ms: r.ms, ok: failReason == null, error: failReason,
    });

    if (json == null) {
      return { ok: false, failure: { kind: 'unusable', message: '模型没有返回可解析的 JSON' }, rounds };
    }

    switch (verdict!.ok) {
      case 'ask':
        // **不重试**:它问的是钱,重试一百次它也答不上来 —— 该答的人是运营
        return {
          ok: 'ask', questions: verdict!.questions, name: verdict!.name,
          promptVersion: SPEC_PROMPT_VERSION, rounds,
        };

      case 'cantDo':
        await recordCantDo({ tenantId: tenant.id, description, cantDo: verdict!.cantDo });
        return { ok: 'cantDo', cantDo: verdict!.cantDo, promptVersion: SPEC_PROMPT_VERSION, rounds };

      case 'redline':
        // **不重试**:再问一百次也是这个结果,而模型为了通过会改掉运营的本意
        return {
          ok: 'redline', reason: verdict!.reason, issues: verdict!.issues,
          promptVersion: SPEC_PROMPT_VERSION, rounds,
        };

      case 'repair': {
        // `rounds - 1` = 已用掉的自修轮数(第 1 轮是正常生成,不算自修)
        if (!canRepair(rounds - 1)) {
          // **重写用尽了还是同一条经济不变量 = 运营要的就是被禁的那件事**。
          // 这时给一句「回答用不了,可以换个说法再试一次」是**误导** —— 换任何说法都不会成功
          // (2026-08-09 对抗探针实测:「玩骰子每注送 5%,不要限领次数」烧了 3 次调用,
          // 最后运营被引导去换说法)。立刻判红线又会毁掉「运营只是没提限领」的常见情况,
          // 所以判据分两张表:先给自修机会,用尽了再把话说清楚(见 `classifyExhausted`)。
          const exhausted = classifyExhausted(verdict!.issues);
          if (exhausted) {
            return {
              ok: 'redline', reason: exhausted.reason, issues: verdict!.issues,
              promptVersion: SPEC_PROMPT_VERSION, rounds,
            };
          }
          return {
            ok: false, rounds,
            failure: {
              kind: 'unusable',
              message: `试了 ${MAX_REPAIR_ROUNDS} 次都没能配出合法的活动`,
              issues: verdict!.issues,
            },
          };
        }
        repair = buildRepairMessage(verdict!.issues);
        continue;
      }

      case false:
        return { ok: false, failure: { kind: 'unusable', message: verdict!.reason }, rounds };

      case true:
        if (demandIssue) {
          // 与「写错了」同一处置:喂回原因让它重写,最多同一套轮数上限。
          // 用尽了**如实说没配成**,绝不把一份违背运营原话的配置端给他确认 ——
          // 「界面上让他自己再改」正是这次被用户点名的形态。
          if (canRepair(rounds - 1)) {
            repair = buildRepairMessage([demandIssue]);
            continue;
          }
          return {
            ok: false, rounds,
            failure: { kind: 'unusable', message: '模型没按你说的打码要求来配', issues: [demandIssue] },
          };
        }
        return { ok: true, draft: verdict!.draft, promptVersion: SPEC_PROMPT_VERSION, rounds };
    }
  }
}

/** 给人看的失败文案(界面统一用它,别各处各写一遍)。 */
export function specDraftFailureText(f: SpecDraftFailure): string {
  switch (f.kind) {
    case 'not-configured': return '还没有配置大模型。在「AI 供应商」页(/admin/llm)配好之后就能用了。';
    case 'input': return f.message;
    case 'llm': return `大模型没能回答:${f.message}`;
    case 'quota': return f.message;
    case 'unusable': return `模型的回答用不了:${f.message}。可以换个说法再试一次。`;
  }
}
