'use client';
import { useEffect, useState, useRef } from 'react';
import { Alert, App, Button, Card, InputNumber, Space, Switch, Typography } from 'antd';
import { notifyTenantSave, notifyTenantSaveError } from '@/components/admin/tenantSaveNotice';



// 7 天签到周期默认值(USD):$1,$1,$2,$2,$3,$3,$8(第 7 天翻倍)
const DEFAULT_SCHEDULE = [1, 1, 2, 2, 3, 3, 8];

function normalize(raw: unknown): number[] {
  if (Array.isArray(raw) && raw.length === 7 && raw.every((n) => typeof n === 'number' && n >= 0)) {
    return raw.map((n) => Number(n));
  }
  return DEFAULT_SCHEDULE;
}

export function CheckinForm({ initialConfig }: {
  /**
   * **首屏配置,服务端直出**(2026-08-27)。七个配置表单页拉的是同一个接口
   * (`/api/admin/tenant`),现在由各自的页面在服务端取一次直接传进来 ——
   * 省掉「挂载 → useEffect → 打接口」那一整个往返,也不再有「先显示默认值、
   * 一瞬后跳成真实值」的闪动(那一下会让人以为自己的配置丢了)。
   */
  initialConfig?: Record<string, unknown> | null;
}) {
  const { message } = App.useApp();
  const [days, setDays] = useState<number[]>(
    initialConfig ? normalize((initialConfig as { checkinSchedule?: unknown }).checkinSchedule) : DEFAULT_SCHEDULE,
  );
  // **默认口径必须与 `checkinConfig.checkinEnabled` 一致(未配 = 开)** ——
  // 两边各写一个默认值的形态是「后台显示开着、玩家那边是关的」(或反过来)。
  const [enabled, setEnabled] = useState<boolean>(
    initialConfig ? (initialConfig as { checkinEnabled?: unknown }).checkinEnabled !== false : true,
  );
  const [loading, setLoading] = useState(!initialConfig);
  const [saving, setSaving] = useState(false);
  const seeded = useRef(!!initialConfig);

  useEffect(() => {
    // 首屏已由服务端直出,挂载时**不再重复拉一次**;保存后照常重新拉。
    if (seeded.current) { seeded.current = false; return; }
    (async () => {
      setLoading(true);
      try {
        const res = await fetch('/api/admin/tenant');
        const json = await res.json();
        if (!json.ok) throw new Error(json.error || '加载失败');
        setDays(normalize(json.data?.config?.checkinSchedule));
        setEnabled(json.data?.config?.checkinEnabled !== false);
      } catch (e) {
        message.error(e instanceof Error ? e.message : '加载失败');
        setDays(DEFAULT_SCHEDULE);
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function setDay(i: number, v: number) {
    setDays((prev) => prev.map((d, idx) => (idx === i ? v : d)));
  }

  async function save() {
    setSaving(true);
    try {
      const checkinSchedule = days.map((d, i) => {
        const n = Number(d);
        if (!Number.isFinite(n) || n < 0) throw new Error(`第 ${i + 1} 天金额必须为非负数`);
        return n;
      });
      const res = await fetch('/api/admin/tenant', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ checkinSchedule, checkinEnabled: enabled }),
      });
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || '保存失败');
      // 按服务端回的那一份回填 —— 签到开关打开算放松,闸开着时会被还原并转成审批单(T13b)。
      const back = () => {
        setDays(normalize(json.data?.config?.checkinSchedule));
        setEnabled(json.data?.config?.checkinEnabled !== false);
      };
      back();
      notifyTenantSave(json.data, '已保存', back);
    } catch (err) {
      notifyTenantSaveError(err);
    } finally {
      setSaving(false);
    }
  }

  const total = days.reduce((s, d) => s + (Number(d) || 0), 0);

  return (
    <Card loading={loading}>
      {/* 开关关着时**档位仍然可编辑**(2026-09-05 PO 定):运营要能先把金额配好再开。
          「关了就不让配」会逼人先开再配,而中间那段时间玩家已经能签到了 ——
          配置入口长在它所属的对象上,不该按状态把它锁掉。 */}
      <div style={{ marginBottom: 16 }}>
        <Space>
          <Switch checked={enabled} onChange={setEnabled} />
          <Typography.Text strong style={{ fontSize: 13 }}>启用每日签到</Typography.Text>
        </Space>
        <Typography.Paragraph type="secondary" style={{ fontSize: 12, margin: '6px 0 0' }}>
          关掉后玩家<b>签不了、也看不到入口</b>(个人中心菜单、账户总览待办、大厅签到条同时消失),
          直接打开 <code>/checkin</code> 会看到「暂未开放」。已经攒下的连续签到天数<b>不会被清零</b>,
          但关闭期间没法续签,重新打开后从第 1 天开始 —— 这是断签的自然结果,不是我们去改了它。
        </Typography.Paragraph>
      </div>

      {!enabled && (
        <Alert
          type="warning"
          showIcon
          style={{ marginBottom: 16 }}
          message="每日签到当前是关闭的"
          description="下面的金额可以照常编辑并保存,但在把上面的开关打开之前,玩家一分签到奖励都拿不到。"
        />
      )}

      {/* 标题由外层页头承担;此处说明含实时合计,页头给不了,故保留(2026-07-31 去重复标题) */}
      <Typography.Paragraph type="secondary">
        配置 7 天连续签到的每日奖励(单位 USD,直接到账无需打码)。玩家连续签到按天领取,
        <strong>满第 7 天后每天固定发放第 7 天金额</strong>(封顶不回落);断签则重置到第 1 天。
        前 7 天合计 <strong>${total}</strong>,第 7 天起每天 <strong>${days[6] ?? 0}</strong>。
      </Typography.Paragraph>

      <Space wrap size={[16, 16]}>
        {days.map((amount, i) => (
          <div key={i} style={{ textAlign: 'center' }}>
            <div style={{ marginBottom: 4, color: 'rgba(0,0,0,0.45)' }}>第 {i + 1} 天</div>
            <InputNumber
              min={0}
              step={1}
              value={amount}
              onChange={(v) => setDay(i, Number(v ?? 0))}
              prefix="$"
              style={{ width: 110 }}
            />
          </div>
        ))}
      </Space>

      <div style={{ marginTop: 24 }}>
        <Space>
          <Button type="primary" loading={saving} onClick={save}>
            保存签到设置
          </Button>
          <Button onClick={() => setDays(DEFAULT_SCHEDULE)}>恢复默认</Button>
        </Space>
      </div>
    </Card>
  );
}
