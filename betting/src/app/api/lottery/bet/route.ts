import { z } from 'zod';
import { requireUser } from '@/lib/auth';
import { placeBets } from '@/lib/lottery';
import { loadLotteryConfig } from '@/lib/lottery';
import { expandLianma, expandLianxiao, expandLianwei, PLAY_BY_CODE, type Zodiac } from '@/lib/lotteryRules';
import { toMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import { tenantById } from '@/lib/tenant';
import { evaluateBetRisk } from '@/lib/risk';
import { noteRiskEvalFailure } from '@/lib/riskEvalSignal';
import { jsonOk, jsonError, handleError } from '@/lib/api';
import { ipRateLimit } from '@/lib/rateLimit';

// 投注。号码/固定/位置玩法:传 entries[{option, amount}]——每项=一张投注单、各自金额(客户端由每单金额套用)。
// 连码/连肖/连尾:传 combo(sub/n + 选中项)+ amount(每单金额),服务端用 rules.expand* 展开成 N 张单(不信客户端组合数)。
const schema = z.object({
  drawId: z.string(),
  play: z.string(),
  amount: z.union([z.string(), z.number()]).optional(), // 连码/连肖/连尾:每组合金额
  entries: z.array(z.object({ option: z.string(), amount: z.union([z.string(), z.number()]) })).max(80).optional(),
  combo: z.object({
    sub: z.string().optional(),
    n: z.number().int().min(1).max(5).optional(),
    numbers: z.array(z.number().int().min(1).max(49)).optional(),
    zodiacs: z.array(z.string()).optional(),
    tails: z.array(z.number().int().min(0).max(9)).optional(),
  }).optional(),
});

export async function POST(req: Request) {
  try {
    const rl = await ipRateLimit(req, `lbet`, 120, 1 * 60 * 1000);
    if (!rl.ok) return jsonError('下注过于频繁,请稍后再试', 429);
    const user = await requireUser();
    const parsed = schema.safeParse(await req.json());
    if (!parsed.success) return jsonError('参数错误');
    const { drawId, play, amount, entries: rawEntries, combo } = parsed.data;
    if (!PLAY_BY_CODE.has(play)) return jsonError('未知玩法');

    const cfg = await loadLotteryConfig(user.tenantId);
    const maxSel = cfg.maxSelections;
    const kind = PLAY_BY_CODE.get(play)!.kind;
    let entries: Array<{ option: string; amountCents: bigint }> = [];

    if (kind === 'combo') {
      // 组合玩法:每组合金额相同(amount);服务端展开。
      let amountCents: bigint;
      try { amountCents = toMinorUnits(amount ?? 0, ACCOUNT_CURRENCY); } catch { return jsonError('金额格式不正确'); }
      if (amountCents <= 0n) return jsonError('金额必须大于 0');
      let optionKeys: string[] = [];
      if (play === 'lianma') {
        const sub = combo?.sub as '2ALL' | '3ALL' | 'TE2' | '3OF2' | undefined;
        const nums = combo?.numbers ?? [];
        if (!sub || nums.length === 0) return jsonError('请选择连码子玩法与号码');
        if (nums.length > maxSel) return jsonError(`最多选 ${maxSel} 个号码`);
        optionKeys = expandLianma(sub, nums);
      } else if (play === 'lianxiao') {
        const n = combo?.n ?? 0; const zs = (combo?.zodiacs ?? []) as Zodiac[];
        if (n < 1 || zs.length < n) return jsonError('生肖数量不足');
        if (zs.length > maxSel) return jsonError(`最多选 ${maxSel} 个生肖`);
        optionKeys = expandLianxiao(n, zs);
      } else if (play === 'lianwei') {
        const n = combo?.n ?? 0; const ts = combo?.tails ?? [];
        if (n < 1 || ts.length < n) return jsonError('尾数数量不足');
        if (ts.length > maxSel) return jsonError(`最多选 ${maxSel} 个尾数`);
        optionKeys = expandLianwei(n, ts);
      }
      entries = optionKeys.map((option) => ({ option, amountCents }));
    } else {
      // 号码/固定/位置玩法:每项独立金额,去重(同选项取末次金额)。
      const byOption = new Map<string, bigint>();
      for (const e of rawEntries ?? []) {
        let c: bigint;
        try { c = toMinorUnits(e.amount, ACCOUNT_CURRENCY); } catch { return jsonError('金额格式不正确'); }
        if (c > 0n) byOption.set(e.option, c);
      }
      entries = [...byOption.entries()].map(([option, amountCents]) => ({ option, amountCents }));
    }
    if (entries.length === 0) return jsonError('未选择投注项');

    const res = await placeBets({ tenantId: user.tenantId, userId: user.id, drawId, play, entries });

    // 投注后 best-effort 风控评估(同 engine 缝,不阻断投注)。彩票投注也计入频次/穿透(H6 触发点)。
    try {
      const tenant = await tenantById(user.tenantId);
      if (tenant) await evaluateBetRisk({ tenant, userId: user.id, currency: ACCOUNT_CURRENCY, betAmount: res.totalCents });
    } catch (e) { await noteRiskEvalFailure('bet', user.tenantId, e); }

    return jsonOk({ groupId: res.groupId, count: res.count, totalCents: res.totalCents });
  } catch (e) {
    return handleError(e);
  }
}
