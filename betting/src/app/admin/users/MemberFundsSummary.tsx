'use client';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Skeleton, Typography } from 'antd';
import { fmtUsd, useAdminTime } from '@/components/admin';
import { FUNDS_ROWS, type FundsColumn } from '@/lib/memberFundsSpec';
import { ACCOUNT_CURRENCY } from '@/lib/money';

const { Text } = Typography;

// 用户详情「概览」页签里的资金汇总(PRD 2026-10-03-member-funds-and-ledger §3.1)。
// 两列:历史累计 / 今日(站点时区 0 点起)。行序与名字只来自 `memberFundsSpec.FUNDS_ROWS`,这里不另写一份。

/** 接口经 BigInt 安全序列化后,分一律是字符串。 */
type Wire<T> = { [K in keyof T]: string };
interface SummaryWire {
  lifetime: Wire<FundsColumn>;
  today: Wire<FundsColumn>;
  rebatePendingCents: string;
  balances: { currency: string; balance: string }[];
  todayStartsAt: string;
}

const grid = { display: 'grid', gridTemplateColumns: '1fr 120px 110px', columnGap: 8, rowGap: 6, alignItems: 'baseline' } as const;
const num = { fontFamily: 'ui-monospace, Menlo, monospace', textAlign: 'right', fontVariantNumeric: 'tabular-nums' } as const;

export function MemberFundsSummary({ userId, open }: { userId: string | null; open: boolean }) {
  const T = useAdminTime();
  const [data, setData] = useState<SummaryWire | null>(null);
  const [failed, setFailed] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!userId) return;
    setData(null); setFailed(null);
    fetch(`/api/admin/users/${userId}/funds-summary`)
      .then((r) => r.json())
      .then((j) => { if (j.ok) setData(j.data as SummaryWire); else setFailed(j.error || '加载失败'); })
      .catch(() => setFailed('网络错误'));
  }, [userId]);

  useEffect(() => { if (open) load(); }, [open, load]);

  return (
    <div style={{ marginBottom: 16 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 8 }}>
        <Text strong>资金汇总</Text>
        {data && <Text type="secondary" style={{ fontSize: 12 }}>今日 = {T.dateTime(data.todayStartsAt)} 起</Text>}
      </div>
      {failed ? (
        // 汇总拉不到不影响上面的基本信息;原因透出来,给一个重试。
        <Alert type="error" showIcon message={`资金汇总加载失败:${failed}`}
          action={<Button size="small" onClick={load}>重试</Button>} />
      ) : !data ? (
        <Skeleton active paragraph={{ rows: 4 }} title={false} />
      ) : (
        <div style={grid}>
          <Text type="secondary" style={{ fontSize: 12 }}>指标</Text>
          <Text type="secondary" style={{ ...num, fontSize: 12 }}>历史累计</Text>
          <Text type="secondary" style={{ ...num, fontSize: 12 }}>今日</Text>
          {FUNDS_ROWS.map((row) => {
            const isWinLoss = row.key === 'platformWinLossCents';
            const tone = (v: string) => (isWinLoss ? (BigInt(v) >= 0n ? '#16a34a' : '#ef4444') : undefined);
            return [
              <Text key={`${row.key}-l`}>{row.label}</Text>,
              <Text key={`${row.key}-a`} style={{ ...num, color: tone(data.lifetime[row.key]) }}>{fmtUsd(data.lifetime[row.key])}</Text>,
              <Text key={`${row.key}-t`} style={{ ...num, color: tone(data.today[row.key]) }}>{fmtUsd(data.today[row.key])}</Text>,
            ];
          })}
          <Text>当前余额</Text>
          <Text style={num}>
            {data.balances.length === 0 ? '$0.00' : data.balances.map((b) => (b.currency === ACCOUNT_CURRENCY ? fmtUsd(b.balance) : `${b.currency} ${b.balance}`)).join(' · ')}
          </Text>
          <Text type="secondary" style={num}>—</Text>
        </div>
      )}
      {data && (
        <Text type="secondary" style={{ fontSize: 12, display: 'block', marginTop: 8 }}>
          返水待领取 {fmtUsd(data.rebatePendingCents)}(计提了还没领,不算进上面的「返水」)· 提款只算已完成,按申请时间归日 ·
          平台输赢 = 总投注 − 派彩,正数为平台赢
        </Text>
      )}
    </div>
  );
}
