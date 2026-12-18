'use client';
import { useEffect, useState } from 'react';
import { Button, Form, Input, InputNumber, Modal, Select, Space, Typography } from 'antd';
import { centsToAmount, fmtUsd, MoneyAmountInput } from '@/components/admin';
import { toMinorUnits, ACCOUNT_CURRENCY } from '@/lib/money';
import {
  blockDef, fieldsOf, laneMeta,
  type Block, type BlockCtx, type BlockFieldDef, type BlockValue, type RuleGraph, type TierRow,
} from '@/lib/promoBlocks';

const { Text } = Typography;

// 一块积木的编辑卡。**控件形态由 `promoBlocks.fieldsOf` 说了算**,这里只负责把
// 那几种 kind 画成 antd 控件 —— 字段清单、选项、提示一律不在这一层写第二份
// (写了就会出现「面板里叫 A、回读里叫 B」,而运营会以为那是两个不同的东西)。
//
// ── 金额一律「界面收美元、配置存分」──────────────────────────────────────
// 换算走 `toMinorUnits`(十进制 BigInt,不碰浮点),回填走 `centsToAmount`。
// 页面里不许自己 `* 100` —— 那是金额红线,0.1 + 0.2 这种事在发钱的地方不能有。

export interface BlockEditorProps {
  /** 该租户上架的三方游戏(批 4a)。「每局结算」下游戏条件的选项来自它;
   *  不传 = 那一格是空的,而不是回落成自研清单(回落会让运营选到永不触发的游戏)。 */
  /** 圈游戏范围的三张清单(三方游戏 / 分类 / 场馆)。**整包传** ——
   *  拆成三个 prop 的形态是加第四张时又要改一遍三处调用点。 */
  scopes?: BlockCtx;
  block: Block | null;
  graph: RuleGraph;
  onCancel: () => void;
  onSave: (values: Record<string, BlockValue>) => void;
  onDelete: () => void;
  readOnly?: boolean;
}

export function BlockEditor({ block, graph, onCancel, onSave, onDelete, readOnly, scopes }: BlockEditorProps) {
  const [draft, setDraft] = useState<Record<string, BlockValue>>({});
  useEffect(() => { setDraft(block ? { ...block.values } : {}); }, [block]);

  if (!block) return null;
  const def = blockDef(block.type);
  if (!def) return null;
  // **字段随已填的值变**(换金额公式 → 后面的字段跟着换),所以拿 draft 算而不是 block.values。
  const fields = fieldsOf({ ...block, values: draft }, graph, scopes);

  const set = (k: string, v: BlockValue) => setDraft((d) => ({ ...d, [k]: v }));

  return (
    <Modal
      open
      title={<Space><span>{def.label}</span><Text type="secondary" style={{ fontSize: 12, fontWeight: 400 }}>{laneMeta(def.lane).label}轨道</Text></Space>}
      onCancel={onCancel}
      destroyOnHidden
      width={460}
      footer={readOnly ? <Button onClick={onCancel}>关闭</Button> : (
        <div style={{ display: 'flex', justifyContent: 'space-between' }}>
          <Button danger type="text" onClick={onDelete}>删除这块</Button>
          <Space>
            <Button onClick={onCancel}>取消</Button>
            <Button type="primary" onClick={() => onSave(draft)}>保存</Button>
          </Space>
        </div>
      )}
    >
      {def.hint ? <Text type="secondary" style={{ display: 'block', marginBottom: 12 }}>{def.hint}</Text> : null}
      <Form layout="vertical" size="middle">
        {fields.map((f) => (
          <Form.Item
            key={f.key}
            label={f.label}
            extra={f.hint}
            style={{ marginBottom: 14 }}
          >
            <FieldInput f={f} value={draft[f.key]} onChange={(v) => set(f.key, v)} disabled={readOnly} />
          </Form.Item>
        ))}
        {fields.length === 0 ? <Text type="secondary">这块积木没有要填的东西。</Text> : null}
      </Form>
    </Modal>
  );
}

function FieldInput({ f, value, onChange, disabled }: {
  f: BlockFieldDef; value: BlockValue | undefined; onChange: (v: BlockValue) => void; disabled?: boolean;
}) {
  switch (f.kind) {
    case 'enum':
    case 'op':
      return (
        <Select
          value={value === undefined || value === '' ? undefined : String(value)}
          onChange={(v) => onChange(coerceEnum(v))}
          options={(f.options ?? []).map((o) => ({ value: o.value, label: o.label }))}
          disabled={disabled} style={{ width: '100%' }} placeholder="请选择"
        />
      );
    case 'multi':
      return (
        <Select
          mode="multiple" value={(value as string[] | undefined) ?? []}
          onChange={(v) => onChange(v)}
          options={(f.options ?? []).map((o) => ({ value: o.value, label: o.label }))}
          disabled={disabled} style={{ width: '100%' }} placeholder="可多选" maxTagCount="responsive"
        />
      );
    case 'moneyStr':
    case 'moneyNum':
      return <MoneyInput f={f} value={value} onChange={onChange} disabled={disabled} />;
    case 'int':
    case 'percent':
      return (
        <InputNumber
          value={value === '' || value === undefined || value === null ? null : Number(value)}
          onChange={(v) => onChange(v === null ? '' : Math.trunc(Number(v)))}
          min={f.min} max={f.max} precision={0} disabled={disabled} style={{ width: '100%' }}
          suffix={f.kind === 'percent' ? '%' : f.suffix}
        />
      );
    case 'tiers':
      return <TiersInput value={(value as readonly TierRow[] | undefined) ?? []} onChange={onChange} disabled={disabled} />;
    case 'percents':
      return <PercentsInput value={(value as readonly number[] | undefined) ?? []} onChange={onChange} disabled={disabled} />;
    default:
      return <Input value={value == null ? '' : String(value)} onChange={(e) => onChange(e.target.value)} disabled={disabled} />;
  }
}

/** 枚举值里 `true` / `false` 要还原成布尔 —— `event.win` 在配置里是布尔不是字符串。 */
function coerceEnum(v: string): BlockValue {
  if (v === 'true') return true;
  if (v === 'false') return false;
  return v;
}

/**
 * 金额。界面单位是**美元**,落到配置里是**分**;`moneyStr` 存字符串、`moneyNum` 存整数
 * —— 两者在 DSL 里是两种类型,喂错的形态不是报错,是 zod 拒收时说一句运营看不懂的话。
 *
 * 「不限」那一档只有 `maxConvertCents` 有(配置里是 `null`),所以只在 `optional` 且
 * 是那个键时给复选框 —— 别的可选字段留空就是「没有这个键」,不需要第三种状态。
 */
function MoneyInput({ f, value, onChange, disabled }: {
  f: BlockFieldDef; value: BlockValue | undefined; onChange: (v: BlockValue) => void; disabled?: boolean;
}) {
  const unlimitedAllowed = f.key === 'maxConvertCents';
  const isUnlimited = value === null;
  const amount = value === null || value === undefined || value === '' ? '' : centsToAmount(String(value));
  return (
    <Space.Compact style={{ width: '100%' }}>
      {/* ⚠️ **不要退回成裸 `<Input value={格式化后的金额}>`** —— 那个写法让金额只填得进个位数
          (受控值恒带两位小数,再打一个数字就变成三位、被校验挡掉;理由写在组件文件头)。 */}
      <MoneyAmountInput
        cents={isUnlimited ? '' : (value as string | number | null | undefined)}
        placeholder={isUnlimited ? '不限' : f.optional ? '留空 = 不设' : '0.00'}
        disabled={disabled || isUnlimited}
        onChangeCents={(cents) => onChange(f.kind === 'moneyNum' ? (cents === '' ? '' : Number(cents)) : cents)}
      />
      {unlimitedAllowed ? (
        <Button
          type={isUnlimited ? 'primary' : 'default'}
          disabled={disabled}
          onClick={() => onChange(isUnlimited ? '' : null)}
        >
          不限
        </Button>
      ) : null}
    </Space.Compact>
  );
}

/** 分档表:充值满 X 送 Y。**按满足的最高一档发**,所以顺序无所谓、但值要能看清。 */
function TiersInput({ value, onChange, disabled }: {
  value: readonly TierRow[]; onChange: (v: BlockValue) => void; disabled?: boolean;
}) {
  const set = (i: number, patch: Partial<TierRow>) => {
    onChange(value.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  };
  return (
    <Space direction="vertical" style={{ width: '100%' }} size={6}>
      {value.map((row, i) => (
        <Space key={i} style={{ width: '100%' }}>
          {/* 分档表的两个框:清空当 0(这张表里「没填」与「0」是同一回事),所以 allowEmpty=false */}
          <MoneyAmountInput
            prefix="充满 $" style={{ width: 140 }} disabled={disabled} allowEmpty={false}
            cents={row.minCents}
            onChangeCents={(c) => set(i, { minCents: Number(c || '0') })}
          />
          <MoneyAmountInput
            prefix="送 $" style={{ width: 130 }} disabled={disabled} allowEmpty={false}
            cents={row.bonusCents}
            onChangeCents={(c) => set(i, { bonusCents: Number(c || '0') })}
          />
          <Button type="text" danger disabled={disabled} onClick={() => onChange(value.filter((_, k) => k !== i))}>删</Button>
        </Space>
      ))}
      <Button size="small" disabled={disabled} onClick={() => onChange([...value, { minCents: 0, bonusCents: 0 }])}>加一档</Button>
      {value.length === 0 ? <Text type="secondary" style={{ fontSize: 12 }}>还没有档位。至少要有一档,否则这条活动算不出金额。</Text> : null}
    </Space>
  );
}

/** 逐笔比例:第 1 笔用第 1 个,第 2 笔用第 2 个;**超出个数的那几笔不发**。 */
function PercentsInput({ value, onChange, disabled }: {
  value: readonly number[]; onChange: (v: BlockValue) => void; disabled?: boolean;
}) {
  return (
    <Space direction="vertical" style={{ width: '100%' }} size={6}>
      {value.map((p, i) => (
        <Space key={i}>
          <Text type="secondary" style={{ width: 56, display: 'inline-block' }}>第 {i + 1} 笔</Text>
          <InputNumber
            value={p} min={0} max={1000} precision={0} disabled={disabled} suffix="%"
            onChange={(v) => onChange(value.map((x, k) => (k === i ? Math.trunc(Number(v ?? 0)) : x)))}
          />
          <Button type="text" danger disabled={disabled} onClick={() => onChange(value.filter((_, k) => k !== i))}>删</Button>
        </Space>
      ))}
      <Button size="small" disabled={disabled} onClick={() => onChange([...value, 0])}>加一笔</Button>
      {value.length === 0 ? <Text type="secondary" style={{ fontSize: 12 }}>还没有比例。至少要有一笔。</Text> : null}
    </Space>
  );
}

/** 给底栏胶囊用的金额展示(与积木里同一个口径)。 */
export function moneyText(cents: string | number | null | undefined): string {
  return cents == null || cents === '' ? '未设置' : fmtUsd(String(cents));
}
