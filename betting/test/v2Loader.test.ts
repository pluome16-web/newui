import test from 'node:test';
import assert from 'node:assert/strict';
import { createV2Loader, type V2ListState, type V2Page } from '../src/lib/v2/loader';
import type { V2Result } from '../src/lib/v2/api';

// /v2 列表取数状态机(T01):切筛选 / 加载更多 / 快速连切不混进上一轮的结果;失败停在失败态,不自动重试。

type Row = { id: string; v?: string };
type Reply = V2Result<V2Page<Row, number>>;
const page = (ids: string[], next: number | null = null, total?: number): Reply => ({ ok: true, data: { items: ids.map((id) => ({ id })), next, total } });
const fail: Reply = { ok: false, status: 500, message: '服务器开小差' };

/** 手动放行的取数:`calls[i].reply(...)` 决定第 i 次什么时候回来、回什么。 */
function manual() {
  const calls: Array<{ cursor: number | null; reply: (r: Reply) => Promise<void> }> = [];
  const load = (cursor: number | null) => new Promise<Reply>((done) => {
    calls.push({ cursor, reply: async (r) => { done(r); await new Promise((f) => setImmediate(f)); } });
  });
  return { calls, load };
}
function setup() {
  let state: V2ListState<Row> | null = null;
  const loader = createV2Loader<Row, number>((s) => { state = s; });
  return { loader, get: () => state!, ids: () => state!.items.map((x) => x.id) };
}

test('旧请求作废:快速连切筛选,先点的后回来也不显示', async () => {
  const { loader, get, ids } = setup();
  const a = manual(); const b = manual();
  void loader.open(a.load);
  void loader.open(b.load);
  await b.calls[0].reply(page(['b1']));
  await a.calls[0].reply(page(['a1'], 20, 99));
  assert.deepEqual(ids(), ['b1'], '显示了上一个筛选的结果');
  assert.equal(get().total, null);
  assert.equal(get().hasMore, false);
});

test('旧请求作废:上一轮后回来的失败,不把这一轮打成失败态', async () => {
  const { loader, get } = setup();
  const a = manual(); const b = manual();
  void loader.open(a.load);
  void loader.open(b.load);
  await b.calls[0].reply(page(['b1']));
  await a.calls[0].reply(fail);
  assert.equal(get().phase, 'ready', '上一个筛选的失败盖住了这一轮');
});

test('旧请求作废:加载更多 / 静默刷新还没回来就切筛选,回来的那页不拼进新列表', async () => {
  const { loader, ids } = setup();
  const a = manual(); const b = manual();
  void loader.open(a.load);
  await a.calls[0].reply(page(['a1'], 20));
  void loader.more();
  void loader.refresh();
  void loader.open(b.load);
  await b.calls[0].reply(page(['b1']));
  await a.calls[1].reply(page(['a2']));
  await a.calls[2].reply(page(['a0', 'a1']));
  assert.deepEqual(ids(), ['b1'], '上一个筛选的下一页混进来了');
});

test('页面走了:还没回来的请求不再写状态', async () => {
  const { loader, get } = setup();
  const a = manual();
  void loader.open(a.load);
  loader.close();
  await a.calls[0].reply(page(['a1']));
  assert.equal(get().phase, 'loading');
});

test('加载更多:带上接口给的游标、接在尾巴上、去重、到底停;加载中再点不重复发', async () => {
  const { loader, get, ids } = setup();
  const a = manual();
  void loader.open(a.load);
  await a.calls[0].reply(page(['1', '2'], 20, 3));
  void loader.more(); void loader.more();
  assert.equal(a.calls.length, 2, '连点发了两次');
  assert.equal(a.calls[1].cursor, 20);
  await a.calls[1].reply(page(['2', '3'], null, 3));
  assert.deepEqual(ids(), ['1', '2', '3']);
  assert.equal(get().hasMore, false);
  void loader.more();
  assert.equal(a.calls.length, 2, '到底了还在发');
});

test('失败:首屏失败停在失败态、不自动重试,点重试从头取', async () => {
  const { loader, get, ids } = setup();
  const a = manual();
  void loader.open(a.load);
  await a.calls[0].reply(fail);
  assert.equal(get().phase, 'failed');
  assert.deepEqual(get().error, { status: 500, message: '服务器开小差' });
  assert.equal(a.calls.length, 1, '自动重试了');
  void loader.retry();
  assert.equal(get().phase, 'loading');
  await a.calls[1].reply(page(['1']));
  assert.deepEqual(ids(), ['1']);
});

test('失败:加载更多失败时已有的行留着,再点从同一页续', async () => {
  const { loader, get, ids } = setup();
  const a = manual();
  void loader.open(a.load);
  await a.calls[0].reply(page(['1'], 20));
  void loader.more();
  await a.calls[1].reply(fail);
  assert.equal(get().phase, 'ready');
  assert.equal(get().more, 'failed');
  assert.deepEqual(ids(), ['1']);
  void loader.more();
  assert.equal(a.calls[2].cursor, 20);
  await a.calls[2].reply(page(['2']));
  assert.deepEqual(ids(), ['1', '2']);
});

test('静默刷新:状态就地更新、新的插最前、已加载的不丢;失败不打扰', async () => {
  const { loader, get, ids } = setup();
  const a = manual();
  void loader.open(a.load);
  await a.calls[0].reply(page(['1', '2'], 20, 2));
  void loader.refresh();
  await a.calls[1].reply({ ok: true, data: { items: [{ id: '0' }, { id: '1', v: 'new' }], next: 20, total: 3 } });
  assert.deepEqual(ids(), ['0', '1', '2']);
  assert.equal(get().items[1].v, 'new');
  assert.equal(get().total, 3);
  void loader.refresh();
  await a.calls[2].reply(fail);
  assert.equal(get().phase, 'ready');
  assert.deepEqual(ids(), ['0', '1', '2']);
});
