'use client';
import { useCallback, useEffect, useState } from 'react';
import { App, Alert, Button, Space } from 'antd';

/**
 * 差错台列表页顶部熔断横幅(T8a 第③段,战役「对账优化」)。有 `OPEN` 熔断记录时显示,
 * 每条一行;没有 OPEN 记录时不渲染(不占位置)。「放行」「数据源有问题,重跑」各带二次确认,
 * 按 `.claude/rules/admin-design.md`:危险色按钮 + 关键数字回显,不用颜色区分两个动作。
 *
 * 维度未接入放行/重跑(如 D02/D03,T8b 才会登记)时点按钮会拿到接口的明确拒绝文案,
 * 直接 toast 出来,不假装成功——见 `reconCircuitBreakActions.ts` 头部注释。
 */

interface CircuitBreakItem {
  id: string; dimension: string; dimensionLabel: string; windowDate: string;
  candidateCount: number; threshold: number; trigger: string; createdAt: string;
}

async function fetchJson(url: string, init?: RequestInit) {
  const res = await fetch(url, init);
  const json = await res.json();
  if (!json.ok) throw new Error(json.error || '操作失败');
  return json.data;
}

export function CircuitBreakBanner({ onReleasedOrRerun }: { onReleasedOrRerun?: () => void }) {
  const { message, modal } = App.useApp();
  const [items, setItems] = useState<CircuitBreakItem[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await fetchJson('/api/admin/reconciliation/circuit-breaks');
      setItems(data.items);
    } catch {
      // 横幅加载失败不阻塞列表本身,静默保留上一次的值(与页面其余角标同一条口径)
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function act(item: CircuitBreakItem, action: 'release' | 'rerun') {
    setBusyId(item.id);
    try {
      const data = await fetchJson('/api/admin/reconciliation/circuit-breaks', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: item.id, action }),
      });
      if (data.judgeError) {
        message.warning(`已${action === 'release' ? '放行' : '重跑'},但立即判定失败(${data.judgeError}),会在下一轮自动重试`);
      } else if (action === 'release') {
        message.success(`已放行,本轮建了 ${data.judge?.builtExceptions ?? 0} 张差错单`);
      } else {
        message.success(
          data.judge?.status === 'circuit_broken'
            ? '已重跑,仍超过门槛,已再次熔断,请稍后到列表处理'
            : `已重跑,本轮建了 ${data.judge?.builtExceptions ?? 0} 张差错单`,
        );
      }
      await load();
      onReleasedOrRerun?.();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '操作失败');
    } finally {
      setBusyId(null);
    }
  }

  function confirm(item: CircuitBreakItem, action: 'release' | 'rerun') {
    const isRelease = action === 'release';
    modal.confirm({
      title: isRelease
        ? `确认这是真实差异,放行「${item.dimensionLabel} · ${item.windowDate}」这一轮?`
        : `确认数据源有问题,重跑「${item.dimensionLabel} · ${item.windowDate}」这一轮?`,
      content: (
        <Space direction="vertical" style={{ width: '100%' }}>
          <span>候选 {item.candidateCount} 张,门槛 {item.threshold} 张</span>
          <span>
            {isRelease ? '放行后这一轮不看门槛,立即逐笔建单。' : '重跑会先让取数层重新跑一遍这个窗口,再重新判定;仍超门槛会再次熔断。'}
          </span>
        </Space>
      ),
      okButtonProps: { danger: true },
      okText: isRelease ? '确认,放行' : '确认,重跑',
      onOk: () => act(item, action),
    });
  }

  if (items.length === 0) return null;

  return (
    <Space direction="vertical" style={{ width: '100%', marginBottom: 12 }} size={8}>
      {items.map((item) => (
        <Alert
          key={item.id}
          type="warning"
          showIcon
          message={
            `${item.dimensionLabel} ${item.windowDate} 这一轮准备新建 ${item.candidateCount} 张差错单,`
            + `超过 ${item.threshold} 张的门槛,已暂停建单`
          }
          action={
            <Space>
              <Button size="small" loading={busyId === item.id} onClick={() => confirm(item, 'release')}>
                确认是真差异,放行
              </Button>
              <Button size="small" danger loading={busyId === item.id} onClick={() => confirm(item, 'rerun')}>
                数据源有问题,重跑
              </Button>
            </Space>
          }
        />
      ))}
    </Space>
  );
}
