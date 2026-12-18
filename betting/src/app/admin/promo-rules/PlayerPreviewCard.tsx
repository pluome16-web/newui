'use client';
import { Alert, Card, Space, Tag, Typography } from 'antd';

const { Text } = Typography;

// 「玩家会看到什么」。**句子由服务端拼好**(`promoPlayerCopy`,与玩家活动页同一份),
// 这里只摆版式 —— 后台是 antd、玩家页是 Aurora,能共享的是「说什么」不是「长什么样」。
//
// 为什么这一步值得做:2026-08-01 实撞过一次 —— 后台向导、执行器、8 组 E2E、408 条单测、
// 后台实机**全绿**,而玩家活动页把投注类活动渲染成充值奖励:文案说充值额、限领说
// 「每人 1 次」、按钮写「去充值」。三句话对玩家全错,且默认可达。
// 没有任何东西站在玩家那一侧看过 —— 这张卡就是那一侧。

export interface PlayerPreview {
  name: string;
  kind: 'deposit' | 'cashback' | 'bet' | 'challenge';
  headline: string;
  chips: string[];
  eventTerms: string[];
  tiers: Array<{ min: string; bonus: string }> | null;
  ladderPercents: number[] | null;
  endsAt: string | null;
  /** 非空 = 这条活动根本不会出现在玩家活动页上,原因在这句话里。 */
  hidden: string | null;
}

const KIND_LABEL: Record<PlayerPreview['kind'], string> = {
  deposit: '充值送', cashback: '返现', bet: '投注送', challenge: '游戏挑战',
};

export function PlayerPreviewCard({ data }: { data: PlayerPreview }) {
  return (
    <Space direction="vertical" size={8} style={{ width: '100%' }}>
      {/* 「玩家根本看不到」必须最先说 —— 摆一张漂亮的卡而它不会出现,
          比不预览更糟:运营刚刚亲眼确认过。 */}
      {data.hidden ? (
        <Alert type="warning" showIcon message="玩家活动页上不会有这条活动" description={data.hidden} />
      ) : null}

      <Card size="small" title={<Space><span>{data.name}</span><Tag>{KIND_LABEL[data.kind]}</Tag></Space>}>
        <Text>{data.headline}</Text>
        {data.chips.length > 0 ? (
          <div style={{ marginTop: 8 }}>
            <Space wrap size={4}>{data.chips.map((c) => <Tag key={c}>{c}</Tag>)}</Space>
          </div>
        ) : null}

        {data.tiers ? (
          <div style={{ marginTop: 10 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>档位明细</Text>
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
              {data.tiers.map((t) => <li key={t.min}>满 ${t.min} 送 ${t.bonus}</li>)}
            </ul>
          </div>
        ) : null}

        {data.ladderPercents ? (
          <div style={{ marginTop: 10 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>前 {data.ladderPercents.length} 次充值</Text>
            <div style={{ marginTop: 4 }}>
              <Space wrap size={4}>
                {data.ladderPercents.map((p, i) => <Tag key={i}>第 {i + 1} 次 {p}%</Tag>)}
              </Space>
            </div>
          </div>
        ) : null}

        {/* 参与条件**逐条列全,不截断** —— 截掉的可能正是决定发不发钱的那一条,
            玩家照着做拿不到钱(玩家页同样不折叠,两处一致)。 */}
        {data.eventTerms.length > 0 ? (
          <div style={{ marginTop: 10 }}>
            <Text type="secondary" style={{ fontSize: 12 }}>参与条件</Text>
            <ul style={{ margin: '4px 0 0', paddingLeft: 18 }}>
              {data.eventTerms.map((t) => <li key={t}>{t}</li>)}
            </ul>
          </div>
        ) : null}
      </Card>

      <Text type="secondary" style={{ fontSize: 12 }}>
        这几句话就是玩家在活动页读到的原话(与玩家端同一份文案)。看着不对就回上面改配置,别去改文案。
      </Text>
    </Space>
  );
}
