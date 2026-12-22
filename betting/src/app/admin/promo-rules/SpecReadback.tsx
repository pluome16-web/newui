'use client';
import { Alert, Descriptions, Space, Typography } from 'antd';
import { fmtUsd, useAdminTime } from '@/components/admin';
import { readbackSpec, type ReadbackLine, type ReadbackSpec } from '@/lib/specReadback';

const { Text } = Typography;

// 活动配置的**人话回读**渲染(批 2)。
//
// 判定全在 `src/lib/specReadback.ts`(纯层,喂真实 spec 跑);这里只负责画。
// 分开的理由是纪律 ②ˣ:「这份配置到底在说什么」是口径,口径要能单独喂数据验证,
// 不能只能通过打开页面间接看。
//
// **两个消费方**(2026-09-11 更新):① 积木台右栏的「逐项核对」卡,常驻;
// ② AI 那条路的逐项确认(`specConfirm.confirmItems` 用同一份 `readbackSpec` 产清单)。
// 抄一份的形态是:确认时说的与核对时说的不一样,而运营两处都看过、以为自己核对过了。

/** 金额一律走共享的 `fmtUsd` —— 回读层刻意只给分,不自己拼 $(不许有第二套金额格式化)。 */
function renderValue(l: ReadbackLine) {
  // 比较词单独一段 —— 它不属于数值本身(拼进数值会让金额格式化拿到中文而抛异常)
  const op = l.op ? <Text type="secondary" style={{ marginRight: 4 }}>{l.op}</Text> : null;
  if (l.kind === 'money') {
    return <span>{op}<Text strong style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>{fmtUsd(l.value)}</Text></span>;
  }
  if (l.kind === 'percent') return <span>{op}<Text strong>{l.value}%</Text></span>;
  return <span>{op}<Text>{l.value}</Text></span>;
}

export function SpecReadback({ spec, notes, onPick }: {
  spec: ReadbackSpec;
  /** 「AI 给了但没被采纳」之类的提示,按 DSL 路径挂到对应行下面(批 5 用)。 */
  notes?: Record<string, string>;
  /**
   * 点某一行「去改」时回调,参数是这一行的 DSL 路径(2026-09-12 用户提)。
   *
   * ⚠️ **不传就是纯只读** —— AI 那条路的确认清单用的是同一个组件,那里不该能改值。
   * 传了也**不在这里改**:调用方拿着路径把人送回画布上那块积木,改值仍然发生在操作面。
   * 右栏保持零输入控件,`test/specConfirm.test.ts` ⑤ 钉着这条职责划分。
   */
  onPick?: (path: string) => void;
}) {
  // 起止日按租户时区切(X21 §3.4)—— 与积木台底栏 / 设置弹窗同一个时区来源。
  const { tzOffsetMin } = useAdminTime();
  const blocks = readbackSpec(spec, tzOffsetMin);
  return (
    <Space direction="vertical" style={{ width: '100%' }} size={12}>
      {blocks.map((b) => (
        <div key={b.key}>
          <Descriptions
            size="small" column={1} bordered
            title={<Text style={{ fontSize: 13 }}>{b.title}</Text>}
          >
            {b.lines.map((l) => (
              <Descriptions.Item key={`${b.key}:${l.path}:${l.label}`} label={l.label}>
                <Space direction="vertical" size={0} style={{ width: '100%' }}>
                  {onPick ? (
                    <button
                      type="button" className="pb-rb-pick"
                      title={`去改「${l.label}」`} aria-label={`去改「${l.label}」`}
                      onClick={() => onPick(l.path)}
                    >
                      <span>{renderValue(l)}</span>
                      <span className="pb-rb-pick-go">去改</span>
                    </button>
                  ) : renderValue(l)}
                  {l.note ? <Text type="secondary" style={{ fontSize: 12 }}>{l.note}</Text> : null}
                  {notes?.[l.path] ? <Text type="warning" style={{ fontSize: 12 }}>{notes[l.path]}</Text> : null}
                </Space>
              </Descriptions.Item>
            ))}
          </Descriptions>
          {/* 警示紧跟在它说的那一块下面 —— 统一堆到页面底部的话,运营看到时已经想不起来
              它说的是哪一段(免打码现金 / 不限次 / 无结束时间是三件完全不同的事)。 */}
          {b.warn ? <Alert type="warning" showIcon style={{ marginTop: 6 }} message={b.warn} /> : null}
        </div>
      ))}
    </Space>
  );
}
