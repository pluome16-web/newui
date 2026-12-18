'use client';
import { useEffect, useState } from 'react';
import { Card, InputNumber, Switch, Button, Row, Col, Typography, App } from 'antd';
import { LOGIN_ALERT_DEFAULTS } from '@/lib/loginAlertSpec';
import { notifyTenantSave, notifyTenantSaveError } from '@/components/admin/tenantSaveNotice';

// 异地 / 新设备登录提醒的租户配置(PRD `docs/prd/2026-08-06-login-alert.md`)。
//
// 四项都必须有入口 —— 有代码读、没人能改就是**反向的假配置面**,
// 表现是运营被玩家投诉"提醒太多"却什么也做不了。
//
// 与邮件配置同页是有意的:这个功能的**真实覆盖率取决于邮箱**。
// 站内信发进的是可能已被接管的账号,只有邮件是带外通道 —— 而邮件要租户先配 SMTP。
// 两块挨着放,运营配提醒时会顺手看到"我还没配邮件"。

interface Cfg {
  enabled: boolean;
  maxPerDay: number;
  knownWindowDays: number;
  retentionDays: number;
}

// 与 `loginDeviceSpec.LOGIN_ALERT_DEFAULTS` 同值。**那边是事实源**,
// 这里只是表单在后端还没返回时的占位;两边漂了也只影响首屏那一瞬。
// 默认值只从服务端那一份来(`loginDeviceSpec` 本来就是纯层)—— 抄一份的代价见 #1。
const DEFAULTS: Cfg = LOGIN_ALERT_DEFAULTS;

export function LoginAlertForm() {
  const { message } = App.useApp();
  const [cfg, setCfg] = useState<Cfg | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch('/api/admin/tenant')
      .then((r) => r.json())
      .then((j) => {
        const raw = (j?.data?.config?.loginAlert ?? {}) as Partial<Cfg>;
        setCfg({ ...DEFAULTS, ...raw });
      })
      .catch(() => setCfg({ ...DEFAULTS }));
  }, []);

  function set<K extends keyof Cfg>(k: K, v: Cfg[K]) {
    setCfg((c) => (c ? { ...c, [k]: v } : c));
  }

  async function save() {
    if (!cfg) return;
    setSaving(true);
    try {
      const res = await fetch('/api/admin/tenant', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ loginAlert: cfg }),
      });
      const j = await res.json();
      if (!j.ok) throw new Error(j.error || '保存失败');
      notifyTenantSave(j.data, '登录提醒配置已保存', () => window.location.reload());
    } catch (e) {
      notifyTenantSaveError(e);
    } finally {
      setSaving(false);
    }
  }

  if (!cfg) return <Card loading title="异地 / 新设备登录提醒" />;

  return (
    // 保存按钮放**表单末尾**,不放 Card 的 extra —— 这一页四个 Tab 并排,
    // 运营在 Tab 之间来回切时,保存键会跟着从右上角跳到左下角。
    // 另外三个 Tab(站点基础 / 风险与额度 / 邮件服务)都在末尾,以它们为准。
    <Card title="异地 / 新设备登录提醒">
      <Typography.Paragraph type="secondary" style={{ marginBottom: 16 }}>
        玩家在陌生设备或陌生国家登录成功后,发一条站内信;绑定并验证过邮箱的,再发一封邮件。
        <b>邮件是带外通道</b> —— 账号真被接管时,接管者看得到站内信,而真主人只在邮箱里看得到。
        没配邮件服务时自动退化成只发站内信,不报错。
      </Typography.Paragraph>

      <Row gutter={[16, 16]}>
        <Col xs={24} sm={12} lg={6}>
          <div style={{ marginBottom: 4 }}>开启提醒</div>
          <Switch checked={cfg.enabled} onChange={(v) => set('enabled', v)} />
          <div style={{ color: 'rgba(0,0,0,0.45)', fontSize: 12, marginTop: 4 }}>
            关闭后<b>不发信,但登录记录照常留</b> —— 事后追查仍查得到。
          </div>
        </Col>

        <Col xs={24} sm={12} lg={6}>
          <div style={{ marginBottom: 4 }}>每人提醒上限</div>
          <InputNumber
            min={0} max={50} step={1} precision={0} style={{ width: '100%' }} addonAfter="条 / 24 小时"
            value={cfg.maxPerDay} onChange={(v) => set('maxPerDay', Number(v ?? 0))}
          />
          <div style={{ color: 'rgba(0,0,0,0.45)', fontSize: 12, marginTop: 4 }}>
            滚动 24 小时窗口,<b>0 = 不限</b>。这道闸防的是提醒变成噪音 ——
            玩家一天收到三四条之后就不看了,真被盗那次的那条也不会被看。
          </div>
        </Col>

        <Col xs={24} sm={12} lg={6}>
          <div style={{ marginBottom: 4 }}>已知设备回看窗口</div>
          <InputNumber
            min={1} max={3650} step={1} precision={0} style={{ width: '100%' }} addonAfter="天"
            value={cfg.knownWindowDays} onChange={(v) => set('knownWindowDays', Number(v ?? 1))}
          />
          <div style={{ color: 'rgba(0,0,0,0.45)', fontSize: 12, marginTop: 4 }}>
            这么久没用过的设备再次登录,算「新设备」。调小=更敏感也更吵。
          </div>
        </Col>

        <Col xs={24} sm={12} lg={6}>
          <div style={{ marginBottom: 4 }}>登录记录保留</div>
          <InputNumber
            min={1} max={3650} step={1} precision={0} style={{ width: '100%' }} addonAfter="天"
            value={cfg.retentionDays} onChange={(v) => set('retentionDays', Number(v ?? 1))}
          />
          <div style={{ color: 'rgba(0,0,0,0.45)', fontSize: 12, marginTop: 4 }}>
            超期的记录每天由清理任务删除。玩家安全中心与用户详情里看到的就是这些行。
          </div>
        </Col>
      </Row>

      <div style={{ marginTop: 24 }}>
        <Button type="primary" loading={saving} onClick={save}>保存</Button>
      </div>
    </Card>
  );
}
