import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  ehDemoServerGate, ehDemoState, parseAdminSwitch, serializeAdminSwitch,
  EH_DEMO_BLOCKED_TEXT, EH_DEMO_SWITCH_KEY, EH_CHANNEL_LABEL,
} from '../src/lib/ehDemoSpec';

// EliteHubz 试玩通道的**行为**断言(接线在 `test/ehDemoChannel.test.ts`)。
//
// 本文件曾叫 `ppDemoSpec.test.ts`,前半段是「内置 PP 演示厅」的两道闸 ——
// PP 电子已于 2026-09-04 整家退役,那一半连同判定一起删除。
// 开关值的解析(`parseAdminSwitch` / `serializeAdminSwitch`)是当年那套形状留下来的
// 共用件,现在只有 EliteHubz 一个消费方,所以它的用例也搬到这里。

// ── 开关值的解析 ────────────────────────────────────────────────────────
test('后台开关:没有行 = 开(总闸已经是显式动作,不该再让人点第二次)', () => {
  assert.equal(parseAdminSwitch(null), true);
  assert.equal(parseAdminSwitch(undefined), true);
  assert.equal(parseAdminSwitch(''), true);
});

test('后台开关:只有显式 off 才算关;存坏的值一律当开(安全侧在总闸,不在这)', () => {
  assert.equal(parseAdminSwitch('off'), false);
  assert.equal(parseAdminSwitch(' off '), false);
  assert.equal(parseAdminSwitch('on'), true);
  assert.equal(parseAdminSwitch('garbage'), true);
});

test('序列化与解析对拍(存进去再读出来必须是同一个值)', () => {
  for (const v of [true, false]) {
    assert.equal(parseAdminSwitch(serializeAdminSwitch(v)), v);
  }
});

// ── 两道闸:总闸 × 后台开关 四种组合各一条 ────────────────────────────────

test('EH 试玩:总闸开 + 后台开 = 试玩通道(/start 传 Demo=true)', () => {
  const s = ehDemoState({ ELITEHUBZ_DEMO: '1' }, true);
  assert.equal(s.serverAllows, true);
  assert.equal(s.effective, true);
  assert.equal(s.channel, 'demo');
  assert.equal(s.blockedReason, null);
});

test('EH 试玩:总闸开 + 后台关 = 真钱通道(后台一键切回,不用登服务器)', () => {
  const s = ehDemoState({ ELITEHUBZ_DEMO: '1' }, false);
  assert.equal(s.serverAllows, true, '总闸仍是放行的');
  assert.equal(s.effective, false);
  assert.equal(s.channel, 'real');
  assert.equal(s.blockedReason, null, '不是被总闸拦的');
});

test('EH 试玩:总闸关 + 后台开 = 真钱通道,且必须给出拦截原因(防假配置面)', () => {
  const s = ehDemoState({}, true);
  assert.equal(s.adminOn, true, '后台开关本身的值要如实保留');
  assert.equal(s.effective, false);
  assert.equal(s.channel, 'real');
  assert.equal(s.blockedReason, 'envOff');
  assert.match(EH_DEMO_BLOCKED_TEXT[s.blockedReason!], /ELITEHUBZ_DEMO=1/, '拦截说明里要写清怎么才能开');
});

test('EH 试玩:总闸关 + 后台关 = 真钱通道(两道都关是生产的常态)', () => {
  const s = ehDemoState({}, false);
  assert.equal(s.effective, false);
  assert.equal(s.channel, 'real');
  assert.equal(s.blockedReason, 'envOff');
});

test('EH 总闸:自建部署最优先拦下;ELITEHUBZ_DEMO 必须恰好 =1(带空白算数)', () => {
  assert.equal(ehDemoServerGate({ DEPLOYMENT_MODE: 'instance', ELITEHUBZ_DEMO: '1' }), 'instance');
  assert.equal(ehDemoServerGate({}), 'envOff');
  assert.equal(ehDemoServerGate({ ELITEHUBZ_DEMO: '' }), 'envOff');
  assert.equal(ehDemoServerGate({ ELITEHUBZ_DEMO: '0' }), 'envOff');
  assert.equal(ehDemoServerGate({ ELITEHUBZ_DEMO: 'true' }), 'envOff');
  assert.equal(ehDemoServerGate({ ELITEHUBZ_DEMO: '11' }), 'envOff');
  assert.equal(ehDemoServerGate({ ELITEHUBZ_DEMO: ' 1 ' }), null);
  assert.equal(ehDemoServerGate({ ELITEHUBZ_DEMO: '1' }), null);
});

test('EH 试玩:没有 realProvider 这一档 —— 试玩走的是真供应商自己的通道,不存在绕过', () => {
  const reasons = Object.keys(EH_DEMO_BLOCKED_TEXT).sort();
  assert.deepEqual(reasons, ['envOff', 'instance']);
  const texts = Object.values(EH_DEMO_BLOCKED_TEXT);
  for (const t of texts) assert.ok(t.length > 10, '说明不能是空的或一个词');
  assert.equal(new Set(texts).size, texts.length, '两种原因不许共用同一句话');
});

test('EH 试玩:通道用词只有一份(玩家页标识与服务状况页都从它取)', () => {
  assert.equal(EH_CHANNEL_LABEL.demo, '试玩');
  assert.equal(EH_CHANNEL_LABEL.real, '真钱');
  assert.equal(EH_DEMO_SWITCH_KEY, 'ehDemo.adminOn');
});
