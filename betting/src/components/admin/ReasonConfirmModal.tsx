'use client';
import type { ReactNode } from 'react';
import { Button, Form, Input, Modal, Tooltip, Typography } from 'antd';
import { useIsomorphicLayoutEffect } from './isomorphicLayoutEffect';

const { Text } = Typography;

/**
 * **动钱 / 不可逆动作的二次确认弹窗:关键数字回显 + 原因必填。**
 * (2026-09-19,战役「风控与审计整改」批 1 · T19)
 *
 * `.claude/rules/admin-design.md`「弹层选型决策表」把这一档写死成 Modal 二次确认 ——
 * `Popconfirm` 放不下原因输入框,而**没有原因的资金动作事后追责无从问起**。
 * 三个落点共用这一个组件(整期冲正 / 标记打款失败 / 撤销奖金),**不许各页再抄一遍**:
 * 抄出来的三份会各自演化成三种「原因必填」的判定,而服务端只有一种。
 *
 * ## 三条口径(少一条这个弹窗就退回成一个普通表单)
 *
 * ① **确认键在原因为空时置灰,且悬停说得出为什么。** `disabled` 的元素不触发鼠标事件,
 *    `<Tooltip><Button disabled /></Tooltip>` 的提示根本不弹 —— 所以 Tooltip 包在外层
 *    可交互的 `<span>` 上,里面那颗按钮 `pointerEvents: 'none'`(先例:`LotteryClient` 的
 *    `DisabledWithReason`)。**一个点不动又不说话的按钮,运营只会以为页面坏了。**
 * ② **清空输入框走 layout effect,不写在「打开弹窗」那个 onClick 里。** 那一刻弹窗里的
 *    `<Form>` 还没挂(`destroyOnHidden`,关一次销毁一次),rc-field-form 会留一条
 *    「Instance created by `useForm` is not connected to any Form element」;
 *    普通 `useEffect` 在绘制之后才跑,会闪一帧脏值(见 admin-design「配置页表单的回填时机」)。
 * ③ **前端这道只是提前告诉运营,不是唯一的闸** —— 服务端每条路径都自己判一次非空
 *    (含纯空白)。只在前端拦等于没拦:禁用的按钮直接打接口就绕过去了。
 */
export function ReasonConfirmModal({
  open, title, okText, onCancel, onOk, submitting, children,
  reasonLabel = '原因', placeholder, maxLength = 200, extra, danger = true,
}: {
  open: boolean;
  title: ReactNode;
  okText: string;
  onCancel: () => void;
  /** 收到的已经是 `.trim()` 过的非空原因。 */
  onOk: (reason: string) => void;
  submitting?: boolean;
  /** 关键数字回显:这一步会动多少钱、影响谁、能不能撤销。 */
  children?: ReactNode;
  reasonLabel?: string;
  placeholder?: string;
  maxLength?: number;
  extra?: string;
  danger?: boolean;
}) {
  const [form] = Form.useForm<{ reason?: string }>();
  // 输入框里**这一刻**的值 —— 确认键的置灰只认它,不认组件自己的 state 镜像。
  const typed = Form.useWatch('reason', form);
  const blank = !String(typed ?? '').trim();

  useIsomorphicLayoutEffect(() => {
    if (!open) return;
    form.setFieldsValue({ reason: '' });
  }, [open, form]);

  const submit = () => {
    const reason = String(form.getFieldValue('reason') ?? '').trim();
    if (!reason) return; // 置灰已经挡住;这里是「直接回车」那条路的兜底
    onOk(reason);
  };

  const okButton = (
    <Button type="primary" danger={danger} disabled={blank} loading={submitting}
      style={blank ? { pointerEvents: 'none' } : undefined} onClick={submit}>
      {okText}
    </Button>
  );

  return (
    <Modal
      open={open} title={title} onCancel={onCancel} destroyOnHidden
      footer={[
        <Button key="cancel" onClick={onCancel}>取消</Button>,
        blank
          ? (
            <Tooltip key="ok" title={`请先填写${reasonLabel} —— 这是动钱且不可撤销的操作,事后追责只能靠它`}>
              <span style={{ display: 'inline-block', cursor: 'not-allowed', marginInlineStart: 8 }}>{okButton}</span>
            </Tooltip>
          )
          : <span key="ok" style={{ display: 'inline-block', marginInlineStart: 8 }}>{okButton}</span>,
      ]}
    >
      {children ? <div style={{ marginBottom: 16 }}><Text type="secondary">{children}</Text></div> : null}
      <Form form={form} layout="vertical" preserve={false}>
        <Form.Item
          name="reason" label={reasonLabel} required extra={extra}
          rules={[{ required: true, whitespace: true, message: `请填写${reasonLabel}` }, { max: maxLength, message: `不超过 ${maxLength} 字` }]}
        >
          <Input.TextArea rows={3} maxLength={maxLength} showCount placeholder={placeholder} />
        </Form.Item>
      </Form>
    </Modal>
  );
}
