import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isValidTxHash, TX_HASH_SHAPE } from '../src/lib/fundsMath';
import { compileGraph, defaultValues, emptyGraph, fieldsOf, type Block, type RuleGraph } from '../src/lib/promoBlocks';
import { RuleSpecSchema } from '../src/lib/promoRules';

const read = (f: string) => readFileSync(f, 'utf8');
const strip = (s: string) => s.split('\n').filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*')).join('\n');

// 2026-08-12 全量盘点查出的四条「能力在、接不到人手上」。每条各钉一条,不合并 ——
// 它们分属四个子系统,会各自回退。

test('**Tron 的交易哈希必须判为合法** —— 判错的代价是钱已上链而单子永远挂着', () => {
  const tron = 'b'.repeat(64);      // TRON:不带 0x
  const evm = `0x${'a'.repeat(64)}`;
  assert.equal(isValidTxHash(tron, 'TRON'), true, '改前这里是 false:签名器已广播,回报被拒,单子停在排队中');
  assert.equal(isValidTxHash(evm, 'EVM'), true);
  // 不许放宽成「谁都收」:拿 EVM 的形状当 Tron 的会让运营填错也过
  assert.equal(isValidTxHash(tron, 'EVM'), false, 'EVM 单据不该接受不带 0x 的哈希');
  assert.equal(isValidTxHash(evm, 'TRON'), false);
  assert.equal(isValidTxHash('nope', 'EVM'), false);
  // 链族未知时两种都放行:钱已在链上,拒绝回报不会把钱收回来,只会让单子永远挂着
  assert.equal(isValidTxHash(tron), true);
  assert.equal(isValidTxHash(evm), true);
  // 提示文案由这里出,后台表单不许另写一句
  assert.match(TX_HASH_SHAPE.TRON.hint, /不带 0x/);
});

test('**服务层与后台表单都不许再写死 EVM 那条正则**', () => {
  for (const [f, why] of [
    ['src/lib/withdrawals.ts', '服务层(自动出款的回报走这里)'],
    ['src/app/admin/withdrawals/WithdrawalsManager.tsx', '后台回填表单(人工打款走这里)'],
  ] as Array<[string, string]>) {
    assert.doesNotMatch(strip(read(f)), /\/\^0x\[0-9a-fA-F\]\{64\}\$\//,
      `${f}: ${why} 又写死了 EVM 正则 —— Tron 会被挡死`);
    assert.match(strip(read(f)), /isValidTxHash/, `${f} 没走共用判定`);
  }
});

test('**链上找回失败不许再被吞掉** —— 钱已出去而单子挂着,是最坏的静默', () => {
  const src = strip(read('src/lib/withdrawals.ts'));
  assert.doesNotMatch(src, /markPayoutSent\([\s\S]{0,400}?\)\s*\.catch\(\(\)\s*=>\s*\{\s*\}\)/,
    '链上探针回写 SENT 失败又被 `.catch(() => {})` 吞了');
  assert.match(src, /logPayoutRecoveryFailure/, '没有留痕函数 —— 失败必须能在审计日志里查到');
});

test('**「最多转真金」必须在积木台里点得到** —— 否则那道没收上限等于不存在', () => {
  // 2026-09-11 随积木台重写:原来钉的是「四步向导第三步有没有这个输入框」,
  // 向导已退役。**钉的东西没变** —— 运营必须被问到这一项,而且填了要真的落进配置。
  // 改成钉积木台的话,三种触发下都要问得到(它是奖励积木自己的字段,不随触发变)。
  for (const triggerType of ['trigger.deposit', 'trigger.sweep', 'trigger.manual']) {
    const g: RuleGraph = emptyGraph();
    const t: Block = { id: 't', type: triggerType, values: defaultValues(triggerType), state: 'filled', guessed: [] };
    const r: Block = { id: 'r', type: 'reward.bonus', values: defaultValues('reward.bonus'), state: 'filled', guessed: [] };
    g.blocks = [t, r];
    assert.ok(fieldsOf(r, g).some((f) => f.key === 'maxConvertCents'),
      `${triggerType}:锁定奖金积木里没有「最多能转成真金」这一项 —— 运营被问不到,就永远是不限`);
  }

  // 填了要真的落进配置里(不是只画个框)。
  // **走 `RuleSpecSchema.parse` 而不是裸 cast** —— 顺带钉住积木台产出的仍是一份合法配置。
  const g: RuleGraph = emptyGraph();
  const t: Block = { id: 't', type: 'trigger.deposit', values: {}, state: 'filled', guessed: [] };
  const mk = (maxConvert: string | null): Block => ({
    id: 'r', type: 'reward.bonus', state: 'filled', guessed: [],
    values: {
      formula: 'percentOf', percent: 100, capCents: '5000',
      wageringMultiplier: 3, wageringBasis: 'BONUS', wageringScope: 'ALL_GAMES',
      expiryDays: 7, maxConvertCents: maxConvert,
    },
  });
  const paramsOf = (graph: RuleGraph) => RuleSpecSchema.parse(compileGraph(graph)).actions[0].params as Record<string, unknown>;
  assert.equal(paramsOf({ ...g, blocks: [t, mk('20000')] }).maxConvertCents, '20000',
    '填了 200 美元却没进配置 —— 假配置面');
  assert.equal(paramsOf({ ...g, blocks: [t, mk(null)] }).maxConvertCents, null,
    '选了「不限」应仍为不限 —— 但那是运营选的,不是没人问过');
});

test('**从玩家账上扣钱的动作,原因必须服务端校验非空**', () => {
  // 冲正(充值退回)与风控处置结论。与「驳回提现原因必填」「调整余额原因必填」同一判据。
  assert.match(strip(read('src/app/api/admin/deposits/[id]/route.ts')),
    /refine\([\s\S]{0,200}?reason[\s\S]{0,120}?trim\(\)\.length > 0/,
    '充值冲正的原因又变回可空了');
  assert.match(strip(read('src/app/api/admin/risk/route.ts')),
    /if \(!\(resolution \?\? ''\)\.trim\(\)\) return jsonError/,
    '风控处置结论又变回不要求填了');
});

test('**服务端要原因,界面就必须有地方填** —— 收紧一端而不管另一端 = 这个动作彻底做不了', () => {
  // 2026-08-12 实机验收当场撞到:上面那条把冲正原因改成必填之后,后台的冲正还是个
  // `Popconfirm`(装不下输入框),`act(id,'reverse')` 一个字都不传 —— 于是**冲正 100% 失败**。
  // 这正是本批在修的那类缺陷(后端做完、界面够不着)的镜像:我自己犯了一次。
  // 判据钉在「运营填得到 + 真的传出去」,不钉具体组件 —— 换成抽屉/独立页都该绿。
  const src = strip(read('src/app/admin/deposits/DepositsClient.tsx'));
  // 2026-09-19 T11:`act` 的第三个参数从裸字符串改成对象(确认到账还要带实到金额 / 链上哈希),冲正传 `{ reason: … }`;判据不变:原因要真的传出去。
  assert.match(src, /act\(\s*[\w.]+\s*,\s*'reverse'\s*,\s*\{\s*reason:\s*\w/,
    '冲正没有把原因传给接口 —— 服务端必填,前端不传 = 永远失败');
  assert.match(src, /placeholder="冲正原因\(必填\)/, '冲正弹窗没有原因输入框');
  assert.match(src, /disabled: !reverseReason\.trim\(\)/, '原因为空时确认键还能点 —— 让人白撞一次服务端拒绝');
  assert.doesNotMatch(src, /Popconfirm[^>]{0,120}冲正/, '冲正又退回 Popconfirm —— 那里塞不下必填原因');
  // 拒绝要说得清:路由不许把校验原因压成一句「参数错误」
  assert.match(strip(read('src/app/api/admin/deposits/[id]/route.ts')),
    /parsed\.error\.issues\[0\]\?\.message/, '校验失败的原因没透给运营');
});

test('**审计的来源 IP 由 helper 自己取** —— 靠每个调用点记得传,它迟早是空的', () => {
  const src = strip(read('src/lib/audit.ts'));
  assert.match(src, /ip: args\.ip \?\? currentRequestIp\(\)/, 'writeAudit 不再自己取来源 IP');
  assert.match(src, /catch \{\s*return undefined/, '非请求上下文(定时任务/脚本)必须安全返回空,而不是抛');
});
