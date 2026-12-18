'use client';

import { useCallback, useEffect, useState } from 'react';
import { App, Card, Radio, Space, Switch, Tag, Typography } from 'antd';
import type { ColumnsType } from 'antd/es/table';
import { AdminTable, AdminPageHeader, RefreshButton } from '@/components/admin';
import { COL_ADDRESS, sumColumnWidths } from '@/lib/adminColumnWidths';

const { Text, Paragraph } = Typography;

// 平台代币目录(2026-09-02)。
//
// 为什么这一页在**平台侧**而不是租户侧:合约地址是**链的事实**,不是租户的选择。
// 让每个租户各填一份,等于把整个产品里最危险的那个输入框复制 N 份 ——
// 填错一位,那个币在充值侧永远收不到(F1 那个静默形态),出款侧会把别的资产发出去。
// 租户那一侧只勾选「收哪几个」(资金托管页),而且勾选**不影响扫链**。
//
// 这一页只做两件事:**每个币能不能充值**、**每条链用哪个币出款**。
// 「登记代币」和「刷新」2026-09-02 删掉(用户:「就是一个启用和不启用」)——
// 合约地址与小数位只有一个来源:代码里的链登记表,改它需要发版,**那本该需要**。
// 所以这一页没有任何输入框,合约地址那一列是只读的事实,不是可编辑的值。

interface Net {
  network: string; label: string; family: string; isTestnet: boolean;
  effective: { symbol: string; contract: string; decimals: number; depositEnabled: boolean }[];
  payoutToken: string | null;
}

// 一链一币一行(2026-09-02 用户要求)。按链聚合成一个词(「USDT / USDC / DAI」)看着紧凑,
// 但**合约地址是这张表最该盯的东西** —— 挤在一格里没法逐个核。展开成行之后每个币的
// 合约地址、小数位各占一格,一眼能对。
interface TokenRow {
  key: string; network: string; label: string; isTestnet: boolean;
  symbol: string; contract: string; decimals: number;
  isPayout: boolean; depositEnabled: boolean;
}

export function TokenCatalogClient() {
  const { message } = App.useApp();
  const [nets, setNets] = useState<Net[]>([]);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch('/api/platform/tokens');
      const j = await r.json();
      if (!j.ok) { message.error(j.error || '读取失败'); return; }
      setNets(j.data.networks);
    } finally { setLoading(false); }
  }, [message]);

  useEffect(() => { void load(); }, [load]);

  const [toggling, setToggling] = useState<string | null>(null);

  const [togglingPayout, setTogglingPayout] = useState<string | null>(null);

  /** 把这条链的提现代币换成 r。每条链至多一个 —— 后端会把同链上原来那个取消。 */
  async function setPayout(r: TokenRow) {
    if (r.isPayout) return;                       // 已经是了,点它没有意义
    setTogglingPayout(r.key);
    try {
      const res = await fetch('/api/platform/tokens', {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ network: r.network, symbol: r.symbol, isPayout: true }),
      });
      const j = await res.json();
      if (!j.ok) { message.error(j.error || '操作失败'); return; }
      message.success(`${r.label} 的提现代币已改为 ${r.symbol} —— 玩家在这条链上提现只会收到它`, 6);
      await load();
    } finally { setTogglingPayout(null); }
  }

  async function toggle(r: TokenRow, next: boolean) {
    setToggling(r.key);
    try {
      const res = await fetch('/api/platform/tokens', {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ network: r.network, symbol: r.symbol, depositEnabled: next }),
      });
      const j = await res.json();
      if (!j.ok) { message.error(j.error || '操作失败'); return; }
      // 关掉时把边界说清楚:运维最容易误解成「以后转过来的都不认了」。
      message.success(next
        ? `${r.symbol} 已恢复充值`
        : `${r.symbol} 已关闭充值 —— 玩家在充值页选不到它了。注意:链上照扫、转过来仍会入账(地址是永久的,老玩家还会转)`,
        next ? 4 : 10);
      await load();
    } finally { setToggling(null); }
  }

  // 展开:每条链 × 每个此刻生效的币 = 一行。
  const tokenRows: TokenRow[] = nets.flatMap((n) => n.effective.map((t) => ({
    key: `${n.network}:${t.symbol}`, network: n.network, label: n.label, isTestnet: n.isTestnet,
    symbol: t.symbol, contract: t.contract, decimals: t.decimals,
    isPayout: t.symbol === n.payoutToken, depositEnabled: t.depositEnabled,
  })));

  const tokenCols: ColumnsType<TokenRow> = [
    {
      title: '链', dataIndex: 'label', width: 190,
      // 同一条链的多行只在第一行显示链名 —— 否则一屏全是重复的链名,
      // 而这张表要让人扫的是**合约地址**那一列。
      onCell: (r) => {
        const same = tokenRows.filter((x) => x.network === r.network);
        const first = same[0]?.key === r.key;
        return { rowSpan: first ? same.length : 0 };
      },
      render: (v: string, r) => <Space size={4}>{v}{r.isTestnet ? <Tag>测试网</Tag> : null}</Space>,
    },
    {
      title: '币种', width: 90,
      render: (_: unknown, r) => <Text strong>{r.symbol}</Text>,
    },
    {
      // 原来只在币种旁边挂一个金色「出款」标 —— 读起来像「这个币是用来出款的」,
      // 反而让人以为**另外那些不能充值**。拆成两列各自表态。
      //
      // 「充值」这一列现在是**可开关的**:关掉 = 玩家在充值页选不到它。
      // ⚠️ 关掉**不等于不认它** —— 扫链照扫、到账照入账(地址是永久且公开的,
      // 停用之后老玩家照样会转过来,不扫就是让那些钱静默消失)。
      title: '充值', width: 110, align: 'center',
      render: (_: unknown, r) => (
        <Switch
          size="small"
          checked={r.depositEnabled}
          loading={toggling === r.key}
          onChange={(v) => toggle(r, v)}
        />),
    },
    {
      // **每条链只有一个提现代币**,所以这里是单选不是开关 ——
      // 做成开关就会出现「两个都开」「一个都不开」这两种系统撑不住的状态。
      // 「这条链要不要开放提现」是**租户**的选择(资金托管 · 提现),不在这一页。
      title: '提现', width: 90, align: 'center',
      render: (_: unknown, r) => (
        <Radio
          checked={r.isPayout}
          disabled={togglingPayout === r.key}
          onChange={() => setPayout(r)}
        />),
    },
    {
      // 整串合约地址要能逐位核对,不截断:走地址档。
      title: '合约地址', width: COL_ADDRESS,
      render: (_: unknown, r) => <Text code copyable={{ text: r.contract }} style={{ fontSize: 12 }}>{r.contract}</Text>,
    },
    { title: '小数位', dataIndex: 'decimals', width: 80 },
  ];



  return (
    <Space direction="vertical" size={16} style={{ width: '100%' }}>
      <AdminPageHeader title="代币目录" />

      <Card title="此刻生效的币种(一链一币一行)" loading={loading} extra={<RefreshButton onClick={load} loading={loading} />}>
        <Paragraph type="secondary" style={{ marginBottom: 12 }}>
          <b>「充值」是开关</b> —— 关掉 = 玩家在充值页选不到它;
          <b>但链上照扫、转过来仍会入账</b>。充值地址是永久且公开的,老玩家还会往那儿转,
          停止扫描等于让那些钱静默消失。<br />
          <b>「提现」是单选</b> —— 每条链至多一个,玩家在这条链上提现只会收到它;
          这条链<b>要不要</b>开放提现,是租户在「资金托管 · 提现」里的选择,不在这一页。<br />
          合约地址与小数位来自<b>代码里的链登记表</b>,这一页改不了 ——
          真要让系统多认或不认一个币只能改代码,那是个需要发版的决定,<b>而它本该需要</b>。
        </Paragraph>
        <AdminTable ghost rowKey="key" columns={tokenCols} dataSource={tokenRows} pagination={false} scroll={{ x: sumColumnWidths(tokenCols) }} />
      </Card>


    </Space>
  );
}
