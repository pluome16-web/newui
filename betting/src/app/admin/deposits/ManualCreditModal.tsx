'use client';
import { useState } from 'react';
import { Alert, App, Button, Form, Input, InputNumber, Modal, Select, Typography } from 'antd';

// 充值手工补记的**后台入口**(2026-08-10 盘点补)。
//
// ── 为什么它到今天才有 ────────────────────────────────────────────────────
// `/api/admin/deposits/manual-credit` 早就写好了(任务 #62),而**全仓零前端调用点** ——
// 运营只能 curl。而它正是「扫链漏了一笔」时唯一的补救手段:节点中断、超过监听窗口、
// 低于最小额度,这三种情况下玩家的钱到了地址却不入账,运营在后台找不到任何地方补。
//
// 这与 2026-08-03 修掉的「归集清单只能 curl 拿到」是**同一形态**(接口在、界面无),
// 那次没有数同类,于是同一个洞在隔壁又留了一个月。
// 判据推广:**新加一个后台接口时,grep 一下它的前端调用点 —— 找不到就是运营点不到。**
//
// ⚠️ 这条路径**凭运营手输的数据凭空生成余额**,链上没有任何凭据。所以:
//   · 接口侧已有:同 txHash 拒绝重复补记 + 每次实际补记写一条风控告警供复核(只告警不阻断)
//   · 界面侧要做的是**让人在按下去之前就知道这件事**,所以有下面那条常驻警示与二次确认。

const { Text } = Typography;

/** 与后台「资金托管」里的网络清单同源;补记只对已实现的链开放。 */
const NETWORKS = [
  { value: 'ETHEREUM', label: 'Ethereum' },
  { value: 'ARBITRUM', label: 'Arbitrum One' },
  { value: 'TRON', label: 'Tron (TRC20)' },
  { value: 'ARBITRUM_SEPOLIA', label: 'Arbitrum Sepolia(测试)' },
  { value: 'NILE', label: 'Tron Nile(测试)' },
];

export function ManualCreditModal({ onDone }: { onDone: () => void }) {
  const { message, modal } = App.useApp();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm();

  async function submit() {
    const v = await form.validateFields();
    // 二次确认:关键数字回显。动钱且不可逆的操作一律走这一步(后台规范「弹层选型」)。
    const ok = await new Promise<boolean>((resolve) => {
      modal.confirm({
        title: '确认补记这笔充值?',
        okText: '已核对链上,确认补记',
        okButtonProps: { danger: true },
        cancelText: '再看看',
        content: (
          <div style={{ lineHeight: 1.8 }}>
            <div>网络:<b>{NETWORKS.find((n) => n.value === v.network)?.label ?? v.network}</b></div>
            <div>金额:<b>{v.amount}</b>(代币数量,不是 USD)</div>
            <div>收款地址:<Text style={{ fontFamily: 'monospace' }}>{v.toAddress}</Text></div>
            <div>交易哈希:<Text style={{ fontFamily: 'monospace' }}>{v.txHash}</Text></div>
            <div>原因:<b>{v.reason}</b></div>
            <div style={{ marginTop: 8, color: '#d4380d' }}>
              补记会<b>立即给玩家加钱</b>,链上没有凭据可回滚。请先在区块浏览器上核对这笔转账确实到了上面这个地址。
            </div>
          </div>
        ),
        onOk: () => resolve(true),
        onCancel: () => resolve(false),
      });
    });
    if (!ok) return;

    setSaving(true);
    try {
      const res = await fetch('/api/admin/deposits/manual-credit', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...v, amount: String(v.amount) }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '补记失败');
      // 审批闸开着:接口只是**提交了审批单**(`pending`),玩家余额一分没动 —— 不能落到下面的「未入账」分支里
      // 被读成失败,也不能报成功。说清楚要几个人批、批准后才入账。
      if (json.data?.pending) {
        message.info(`已提交审批(需 ${json.data.requiredCount} 人批准),批准后才会补记入账,玩家余额暂时不变`);
        setOpen(false);
        form.resetFields();
        onDone();
        return;
      }
      // 接口返回的是 `creditCryptoTransfer` 的判定结果 —— **不是每次都真入账**:
      // 地址不属于本租户、低于最小额、确认数不足都会返回 skipped/confirming。
      // 直接报「成功」会让运营以为钱已经到了。
      const st = json.data?.status as string | undefined;
      if (st === 'credited') message.success('已补记入账,玩家余额已增加');
      else message.warning(`未入账(${st ?? '未知'}${json.data?.reason ? ` · ${json.data.reason}` : ''})—— 请核对网络/地址/金额`);
      setOpen(false);
      form.resetFields();
      onDone();
    } catch (e) {
      message.error(e instanceof Error ? e.message : '补记失败');
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Button onClick={() => setOpen(true)}>手工补记</Button>
      <Modal
        open={open} title="手工补记链上充值" width={560}
        onCancel={() => setOpen(false)} onOk={submit}
        confirmLoading={saving} okText="下一步:核对并补记" destroyOnHidden
      >
        <Alert
          type="warning" showIcon style={{ marginBottom: 16 }}
          message="这条路径没有链上凭据,凭你输入的数据直接给玩家加钱"
          description="只在扫链确实漏了一笔时用(节点中断 / 超过地址监听窗口 / 低于最小充值额)。单笔受「资金限额」页的人工入账上限管(没配 = $1,000);同一交易哈希全平台只能入账一次;每次补记都挂一条「人工入账(待复核)」风控标记;开了审批闸则先提交审批。"
        />
        <Form form={form} layout="vertical" preserve={false}>
          <Form.Item name="network" label="网络" rules={[{ required: true, message: '请选择网络' }]}>
            <Select options={NETWORKS} placeholder="这笔转账走的是哪条链" />
          </Form.Item>
          <Form.Item name="toAddress" label="收款地址(玩家的专属充值地址)" rules={[{ required: true, message: '请填写收款地址' }]}>
            <Input placeholder="0x… / T…" style={{ fontFamily: 'monospace' }} />
          </Form.Item>
          <Form.Item name="txHash" label="交易哈希" rules={[{ required: true, min: 4, message: '请填写链上交易哈希' }]}>
            <Input placeholder="0x…" style={{ fontFamily: 'monospace' }} />
          </Form.Item>
          <Form.Item
            name="amount" label="到账数量(代币,不是 USD)"
            rules={[{ required: true, message: '请填写链上实际到账的代币数量' }]}
            extra="按区块浏览器上显示的代币数量填,例如 12.5。系统按稳定币 1:1 折成美元入账。"
          >
            <InputNumber min={0} step={0.000001} stringMode style={{ width: '100%' }} placeholder="12.5" />
          </Form.Item>
          <Form.Item name="logIndex" label="日志序号(选填)" extra="同一笔交易里有多个转账时才需要;不确定就留空。">
            <InputNumber min={0} precision={0} style={{ width: '100%' }} placeholder="0" />
          </Form.Item>
          {/* **原因必填**(2026-08-30)。服务端同样校验非空(含纯空白)——
              只在前端拦等于没拦,而事后追责唯一能问的就是这一句。
              与「调整用户余额」同一条口径:自由文本,不给预置下拉 ——
              各租户口径不同,预置项只会逼运营选一个不准确的。 */}
          <Form.Item
            name="reason" label="补记原因"
            rules={[{ required: true, message: '请填写补记原因' }, { max: 200, message: '不超过 200 字' }]}
            extra="写清为什么要人工补:扫链断档 / 玩家反馈未到账并已核对链上 / 其它。会记入审计。"
          >
            <Input.TextArea rows={2} maxLength={200} showCount placeholder="例:8/30 14:00-15:00 扫链服务中断,玩家反馈未到账,已在区块浏览器核对该笔转账" />
          </Form.Item>
        </Form>
      </Modal>
    </>
  );
}
