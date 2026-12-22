import test from 'node:test';
import assert from 'node:assert/strict';
import { specDraftMessages, SPEC_PROMPT_VERSION } from '../src/lib/llm/prompts/specDraft';
import { extractJson } from '../src/lib/llm/prompts/extractJson';
import { buildSpecKnowledgeCard, buildRepairMessage } from '../src/lib/promoSpecDraft';

// AI 直接生成活动配置的**提示词组装**。这一层最容易出的错不是措辞,而是
// **少拼了一段** —— 少了知识卡,模型不知道系统能配什么,表现为「AI 老是配不出来」;
// 自修那一轮少了知识卡或历史,表现为「越修越离谱」。两者都不会报错。

const CARD = buildSpecKnowledgeCard({ today: '2026-08-08', tzOffsetMin: 480 });

function build(over: Partial<Parameters<typeof specDraftMessages>[0]> = {}) {
  return specDraftMessages({ knowledgeCard: CARD, description: '首充送 100%', history: [], ...over });
}

test('提示词有版本号 —— 没有版本号的留痕不叫回放,叫存档', () => {
  assert.equal(typeof SPEC_PROMPT_VERSION, 'number');
  assert.ok(SPEC_PROMPT_VERSION >= 1);
});

test('系统消息里拼进了知识卡(少了它,模型不知道系统能配什么)', () => {
  const [sys] = build();
  assert.equal(sys.role, 'system');
  assert.ok(sys.content.includes(CARD), '知识卡没拼进去');
});

test('输出格式契约只写在提示词里,知识卡不再重复一份', () => {
  const [sys] = build();
  assert.ok(sys.content.includes('"cantDo"'), '提示词里要有输出格式');
  assert.ok(!CARD.includes('"cantDo"'), '知识卡里不该再有一份格式契约 —— 两份必然漂');
});

test('输出契约里有 stated,并且明说编造原话会被查出来', () => {
  const [sys] = build();
  assert.ok(sys.content.includes('"stated"'), '没有 stated —— 运营自己说过的项也会被要求再确认一遍');
  assert.match(sys.content, /只列运营\*\*原话里真的出现过\*\*的字段/, '没告诉模型 stated 该怎么填');
  assert.match(sys.content, /系统会拿原话逐条核对/, '没告诉模型「编原话没用」—— 它会为了少几次追问而多列');
});

test('提示词不许再让模型「拿不准就留空」—— 留空的配置整份过不了校验', () => {
  const [sys] = build();
  // 2026-08-09 实机撞出来的那条矛盾:提示词说「拿不准的不要猜,放进 questions」,
  // 而 DSL 要求这些字段必须有值 —— 带追问的配置**永远**过不了,三轮全废。
  assert.match(sys.content, /每个字段都要填上值,不许留空/, '又回到了「拿不准就留空」');
  // 但金额类仍然必须问 —— 那是「猜一个发多少钱」,两条缺一不可
  assert.match(sys.content, /唯一的例外是金额、比例、封顶/, '金额缺了也自己编,那是猜发多少钱');
});

test('运营描述与历次问答都在用户消息里(每轮全量重发,服务端不留状态)', () => {
  const [, user] = build({
    description: '每周返现 10%',
    history: [{ question: '返给谁?', answer: '只返净亏的' }, { question: '', answer: '封顶 300 刀' }],
  });
  assert.ok(user.content.includes('每周返现 10%'));
  assert.ok(user.content.includes('返给谁?'));
  assert.ok(user.content.includes('只返净亏的'));
  assert.ok(user.content.includes('封顶 300 刀'), '运营主动补充(没有对应提问)的那条也要带上');
});

test('自修那一轮:报错原文带回去,而且知识卡与历史一个都不少', () => {
  const repair = buildRepairMessage(['actions: 比例发放必须封顶']);
  const [sys, user] = build({ history: [{ question: '几倍打码?', answer: '3 倍' }], repair });
  assert.ok(sys.content.includes(CARD), '自修轮丢了知识卡 —— 会越修越离谱');
  assert.ok(user.content.includes('3 倍'), '自修轮丢了历史');
  assert.ok(user.content.includes('actions: 比例发放必须封顶'));
});

test('改活动时把当前配置带上 —— 否则「金额改成 10」不知道改的是哪一份', () => {
  const [, user] = build({ description: '金额改成 10 块', currentSpec: { trigger: { kind: 'invocation' } } });
  assert.ok(user.content.includes('invocation'));
  assert.ok(user.content.includes('已有的活动'));
});

test('新建活动时不带「当前配置」那段(带了会让模型以为在改一条不存在的活动)', () => {
  const [, user] = build();
  assert.ok(!user.content.includes('已有的活动'));
});

test('剥围栏:模型违反「不要代码块」是常态,不能判成随机失败', () => {
  const want = { spec: null, cantDo: '做不到' };
  for (const raw of [
    JSON.stringify(want),
    '```json\n' + JSON.stringify(want) + '\n```',
    '好的,这是配置:\n```\n' + JSON.stringify(want) + '\n```\n希望有帮助',
  ]) {
    assert.deepEqual(extractJson(raw), want, `没剥干净:${raw.slice(0, 30)}`);
  }
  for (const bad of ['没有 JSON', '{ 坏掉的', '']) {
    assert.equal(extractJson(bad), null, `不该解析成功:${bad}`);
  }
});
