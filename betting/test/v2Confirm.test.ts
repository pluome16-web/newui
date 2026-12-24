import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import React, { createElement, isValidElement } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

// /v2 统一确认弹层 `useV2Confirm`(v2-features T03 首用)。弹层本身换成记录器;真开合由实机看(verify/T03)。

(globalThis as { React?: typeof React }).React = React;
const req = createRequire(__filename);
type Spec = { title: string; body: ReactNode; actions?: ReactNode };
const log: string[] = [];
let opened: Spec | null = null;
const surfaces = req.resolve('../src/components/v2/common/V2Surfaces');
req.cache[surfaces] = {
  id: surfaces, filename: surfaces, loaded: true, children: [], paths: [],
  exports: { useV2Surfaces: () => ({ openPanel: (s: Spec) => { log.push('open'); opened = s; }, closePanel: () => { log.push('close'); } }) },
} as unknown as NodeJS.Module;
const { useV2Confirm } = req('../src/components/v2/common/V2Kit') as typeof import('../src/components/v2/common/V2Kit');

test('确认弹层:打开时什么都不执行;取消走公共的关闭;确认先关弹层、再执行一次', () => {
  let ask: ReturnType<typeof useV2Confirm> | undefined;
  renderToStaticMarkup(createElement(function Probe() { ask = useV2Confirm(); return null; }));
  ask!({ title: '全部已读', body: '把 3 条都标为已读?', confirmText: '好', onConfirm: () => { log.push('do'); } });
  assert.deepEqual(log, ['open']);
  const spec = opened as Spec | null;
  assert.equal(spec?.title, '全部已读');
  assert.equal(renderToStaticMarkup(createElement('div', null, spec?.body)), '<div><p>把 3 条都标为已读?</p></div>');
  assert.ok(isValidElement(spec?.actions));
  const [cancel, ok] = (spec!.actions as ReactElement).props.children as ReactElement[];
  assert.equal(cancel.props['data-action'], 'panel-close');
  assert.equal(cancel.props.onClick, undefined, '取消不该带动作');
  assert.equal(ok.props.children, '好');
  ok.props.onClick();
  assert.deepEqual(log, ['open', 'close', 'do']);
});
